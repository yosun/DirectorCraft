import { describe, expect, it } from 'vitest';
import { buildManifest, MANIFEST_SCHEMA, referencesOf } from './manifest.mjs';
import { cacheClassFor, contentTypeFor, HASHED_ASSET } from './site-files.mjs';

const template = {
  Resources: {
    SiteBucket: {
      Type: 'AWS::S3::Bucket',
      Properties: {
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, RestrictPublicBuckets: true },
        VersioningConfiguration: { Status: 'Enabled' },
        BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
        OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      },
    },
    Oac: { Type: 'AWS::CloudFront::OriginAccessControl', Properties: {} },
    Policy: { Type: 'AWS::CloudFront::CachePolicy', Properties: { CachePolicyConfig: { MinTTL: 0, DefaultTTL: 300, MaxTTL: 300, ParametersInCacheKeyAndForwardedToOrigin: { EnableAcceptEncodingGzip: true } } } },
    Distribution: {
      Type: 'AWS::CloudFront::Distribution',
      DependsOn: ['Oac'],
      Properties: {
        DistributionConfig: {
          PriceClass: 'PriceClass_100',
          HttpVersion: 'http2and3',
          DefaultRootObject: 'index.html',
          Origins: [{ Id: 'o', OriginAccessControlId: { 'Fn::GetAtt': ['Oac', 'Id'] }, DomainName: { 'Fn::GetAtt': ['SiteBucket', 'RegionalDomainName'] } }],
          DefaultCacheBehavior: { CachePolicyId: { Ref: 'Policy' } },
        },
      },
    },
    BucketPolicy: { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: { Ref: 'SiteBucket' }, PolicyDocument: { Statement: [{ Condition: { StringEquals: { 'AWS:SourceArn': { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':', { Ref: 'Distribution' }]] } } } }] } } },
  },
};

const stackResources = [
  { LogicalResourceId: 'SiteBucket', PhysicalResourceId: 'directorcraftweb-sitebucket-abc123', ResourceType: 'AWS::S3::Bucket', ResourceStatus: 'CREATE_COMPLETE' },
  { LogicalResourceId: 'Distribution', PhysicalResourceId: 'E2EXAMPLE', ResourceType: 'AWS::CloudFront::Distribution', ResourceStatus: 'CREATE_COMPLETE' },
  { LogicalResourceId: 'Oac', PhysicalResourceId: 'OACEXAMPLE', ResourceType: 'AWS::CloudFront::OriginAccessControl', ResourceStatus: 'CREATE_COMPLETE' },
  { LogicalResourceId: 'Policy', PhysicalResourceId: 'POLICYEXAMPLE', ResourceType: 'AWS::CloudFront::CachePolicy', ResourceStatus: 'CREATE_COMPLETE' },
];

const manifest = () =>
  buildManifest({
    generatedAt: '2026-01-01T00:00:00.000Z',
    accountId: '123456789012',
    awsProfile: 'test-profile',
    stack: { name: 'DirectorCraftWeb', region: 'us-east-2', status: 'CREATE_COMPLETE' },
    outputs: { SiteUrl: 'https://d111.cloudfront.net', BucketArn: 'arn:aws:s3:::directorcraftweb-sitebucket-abc123', DistributionArn: 'arn:aws:cloudfront::123456789012:distribution/E2EXAMPLE' },
    stackResources,
    template,
    site: { indexSha256: 'a'.repeat(64), files: [{ key: 'index.html', bytes: 1, sha256: 'a'.repeat(64) }] },
    git: { commit: 'abc1234', dirty: true },
  });

describe('referencesOf', () => {
  it('finds Ref, Fn::GetAtt and DependsOn targets, and never the resource itself', () => {
    expect(referencesOf(template, 'Distribution')).toEqual([
      { to: 'Oac', via: 'DependsOn' },
      { to: 'Oac', via: 'Fn::GetAtt' },
      { to: 'Policy', via: 'Ref' },
      { to: 'SiteBucket', via: 'Fn::GetAtt' },
    ]);
  });

  it('ignores pseudo parameters such as AWS::Partition, which are not template resources', () => {
    const refs = referencesOf(template, 'BucketPolicy').map((r) => r.to);
    expect(refs).toEqual(['Distribution', 'SiteBucket']);
  });
});

describe('buildManifest', () => {
  it('has the schema, the account, the stack and the outputs', () => {
    const m = manifest();
    expect(m.schema).toBe(MANIFEST_SCHEMA);
    expect(m.account).toEqual({ id: '123456789012', awsProfile: 'test-profile' });
    expect(m.stack).toMatchObject({ name: 'DirectorCraftWeb', region: 'us-east-2' });
    expect(m.outputs.SiteUrl).toBe('https://d111.cloudfront.net');
    expect(m.application).toMatchObject({ gitCommit: 'abc1234', gitDirty: true });
  });

  it('records real identifiers, the resource type and the region for every resource', () => {
    const byId = Object.fromEntries(manifest().resources.map((r) => [r.logicalId, r]));
    expect(byId.SiteBucket).toMatchObject({ resourceType: 'AWS::S3::Bucket', physicalId: 'directorcraftweb-sitebucket-abc123', region: 'us-east-2', status: 'CREATE_COMPLETE' });
    expect(byId.SiteBucket.arn).toBe('arn:aws:s3:::directorcraftweb-sitebucket-abc123');
    expect(byId.Distribution).toMatchObject({ resourceType: 'AWS::CloudFront::Distribution', physicalId: 'E2EXAMPLE', region: 'global' });
    expect(byId.Distribution.arn).toBe('arn:aws:cloudfront::123456789012:distribution/E2EXAMPLE');
  });

  it('does not invent ARNs for resource types whose ARN AWS did not report', () => {
    const oac = manifest().resources.find((r) => r.logicalId === 'Oac');
    expect(oac).toMatchObject({ physicalId: 'OACEXAMPLE', arn: null });
  });

  it('marks a resource absent from the stack as not deployed, with no identifier', () => {
    const m = buildManifest({
      generatedAt: 'x', accountId: '1', awsProfile: 'p', stack: { name: 's', region: 'us-east-2' }, outputs: {}, stackResources: [], template, site: { indexSha256: null, files: [] }, git: null,
    });
    const bucket = m.resources.find((r) => r.logicalId === 'SiteBucket');
    expect(bucket).toMatchObject({ physicalId: null, arn: null, status: 'NOT_DEPLOYED' });
  });

  it('shows only settings that come from the template, such as bucket privacy and distribution price class', () => {
    const byId = Object.fromEntries(manifest().resources.map((r) => [r.logicalId, r]));
    expect(byId.SiteBucket.settings).toEqual({ publicAccessBlocked: true, versioning: 'Enabled', encryption: 'AES256', objectOwnership: 'BucketOwnerEnforced' });
    expect(byId.Distribution.settings).toMatchObject({ priceClass: 'PriceClass_100', httpVersion: 'http2and3', originAccessControl: true, logging: false });
    expect(byId.Policy.settings).toMatchObject({ defaultTtlSeconds: 300, compressionEnabled: true });
  });

  it('lists the dependency edges that exist in the template', () => {
    const m = manifest();
    expect(m.dependencies).toEqual(expect.arrayContaining([
      { from: 'Distribution', to: 'Oac', via: 'DependsOn' },
      { from: 'Distribution', to: 'SiteBucket', via: 'Fn::GetAtt' },
      { from: 'BucketPolicy', to: 'SiteBucket', via: 'Ref' },
    ]));
    expect(m.resources.find((r) => r.logicalId === 'Distribution').dependsOn).toEqual(['Oac', 'Policy', 'SiteBucket']);
  });
});

describe('site file classification', () => {
  it('recognises Vite content hashes, including ones with a hyphen', () => {
    expect(HASHED_ASSET.test('assets/index-grLmB4S9.js')).toBe(true);
    expect(HASHED_ASSET.test('assets/index-DWgzPS-s.css')).toBe(true);
    expect(HASHED_ASSET.test('assets/woman-casual-BgtAHjZX.glb')).toBe(true);
    expect(HASHED_ASSET.test('assets/app.js')).toBe(false);
    expect(HASHED_ASSET.test('index.html')).toBe(false);
  });

  it('gives HTML the html class, hashed files the immutable class, and everything else the static class', () => {
    expect(cacheClassFor('index.html')).toBe('html');
    expect(cacheClassFor('assets/index-grLmB4S9.js')).toBe('hashedAssets');
    expect(cacheClassFor('robots.txt')).toBe('otherStatic');
  });

  it('sets the content type that browsers and CloudFront need, including GLB', () => {
    expect(contentTypeFor('assets/woman-casual-BgtAHjZX.glb')).toBe('model/gltf-binary');
    expect(contentTypeFor('assets/index-grLmB4S9.js')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('index.html')).toBe('text/html; charset=utf-8');
  });
});
