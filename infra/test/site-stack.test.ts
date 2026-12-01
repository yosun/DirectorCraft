import { App, CliCredentialsStackSynthesizer } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hostingConfig } from '../lib/hosting-config.ts';
import { SiteStack } from '../lib/site-stack.ts';

const app = new App({ analyticsReporting: false });
const stack = new SiteStack(app, 'DirectorCraftWebTest', {
  env: { region: hostingConfig.region },
  synthesizer: new CliCredentialsStackSynthesizer(),
  terminationProtection: true,
});
const template = Template.fromStack(stack);
const json = template.toJSON() as { Resources: Record<string, { Type: string; Properties?: any; DeletionPolicy?: string }>; Rules?: unknown };
const resourcesOf = (type: string) => Object.values(json.Resources).filter((r) => r.Type === type);
const onlyOf = (type: string) => {
  const found = resourcesOf(type);
  expect(found, `exactly one ${type}`).toHaveLength(1);
  return found[0]!;
};
const cspOf = () => onlyOf('AWS::CloudFront::ResponseHeadersPolicy').Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy as string;

describe('site stack: minimal, static-only resources', () => {
  it('contains only the resources a private static site needs (no servers, roles, logs or DNS)', () => {
    const types = Object.values(json.Resources).map((r) => r.Type).sort();
    expect(types).toEqual([
      'AWS::CloudFront::CachePolicy',
      'AWS::CloudFront::CachePolicy',
      'AWS::CloudFront::Distribution',
      'AWS::CloudFront::Function',
      'AWS::CloudFront::OriginAccessControl',
      'AWS::CloudFront::ResponseHeadersPolicy',
      'AWS::S3::Bucket',
      'AWS::S3::BucketPolicy',
    ]);
  });

  it('deploys without a CDK bootstrap stack and without the analytics metadata resource', () => {
    expect(json.Rules).toBeUndefined();
    expect(JSON.stringify(json)).not.toMatch(/cdk-bootstrap|CheckBootstrapVersion|BootstrapVersion/);
    expect(json.Resources['CDKMetadata']).toBeUndefined();
  });
});

describe('site stack: private S3 origin', () => {
  it('blocks every form of public access and disables ACLs', () => {
    const bucket = onlyOf('AWS::S3::Bucket');
    expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(bucket.Properties.WebsiteConfiguration).toBeUndefined();
    expect(bucket.Properties.OwnershipControls.Rules).toEqual([{ ObjectOwnership: 'BucketOwnerEnforced' }]);
    expect(bucket.Properties.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe('AES256');
    expect(bucket.Properties.VersioningConfiguration).toEqual({ Status: 'Enabled' });
    expect(bucket.DeletionPolicy).toBe('Retain');
  });

  it('lets only this distribution read objects and refuses plain HTTP', () => {
    const statements = onlyOf('AWS::S3::BucketPolicy').Properties.PolicyDocument.Statement as Array<Record<string, any>>;
    const publicStatements = statements.filter((s) => s.Principal?.AWS === '*');
    expect(publicStatements).toHaveLength(1);
    expect(publicStatements[0]).toMatchObject({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
    const cloudFront = statements.filter((s) => s.Principal?.Service === 'cloudfront.amazonaws.com');
    expect(cloudFront.map((s) => s.Action).sort()).toEqual(['s3:GetObject', 's3:ListBucket']);
    for (const s of cloudFront) {
      expect(s.Effect).toBe('Allow');
      expect(s.Condition.StringEquals['AWS:SourceArn']).toBeDefined();
    }
  });

  it('uses Origin Access Control with SigV4 signing for the S3 origin', () => {
    const oac = onlyOf('AWS::CloudFront::OriginAccessControl').Properties.OriginAccessControlConfig;
    expect(oac).toMatchObject({ OriginAccessControlOriginType: 's3', SigningBehavior: 'always', SigningProtocol: 'sigv4' });
    const origins = onlyOf('AWS::CloudFront::Distribution').Properties.DistributionConfig.Origins as Array<Record<string, any>>;
    expect(origins).toHaveLength(1);
    expect(origins[0]!.OriginAccessControlId).toBeDefined();
    expect(origins[0]!.S3OriginConfig.OriginAccessIdentity).toBe('');
  });
});

describe('site stack: CloudFront distribution', () => {
  const dist = () => onlyOf('AWS::CloudFront::Distribution').Properties.DistributionConfig;

  it('is HTTPS-only, compressed, HTTP/2 and HTTP/3, on the cheapest price class, with no access logs', () => {
    const d = dist();
    expect(d.Enabled).toBe(true);
    // North America and Europe edges only: the lowest-cost price class. Changing it is a deliberate cost decision.
    expect(d.PriceClass).toBe('PriceClass_100');
    expect(d.HttpVersion).toBe('http2and3');
    expect(d.DefaultRootObject).toBe('index.html');
    expect(d.Logging).toBeUndefined();
    expect(d.CustomErrorResponses).toBeUndefined();
    expect(d.DefaultCacheBehavior.ViewerProtocolPolicy).toBe('redirect-to-https');
    expect(d.DefaultCacheBehavior.Compress).toBe(true);
  });

  it('answers client routes through the rewrite function and keeps assets on their own behaviour', () => {
    const d = dist();
    expect(d.DefaultCacheBehavior.FunctionAssociations).toEqual([
      { EventType: 'viewer-request', FunctionARN: expect.anything() },
    ]);
    const behaviours = d.CacheBehaviors as Array<Record<string, any>>;
    expect(behaviours.map((b) => b.PathPattern)).toEqual(['assets/*']);
    expect(behaviours[0]!.Compress).toBe(true);
    expect(behaviours[0]!.FunctionAssociations).toBeUndefined();
  });

  it('attaches the security headers policy to every behaviour', () => {
    const d = dist();
    expect(d.DefaultCacheBehavior.ResponseHeadersPolicyId).toBeDefined();
    expect((d.CacheBehaviors as Array<Record<string, any>>)[0]!.ResponseHeadersPolicyId).toBeDefined();
  });
});

describe('site stack: security headers and content security policy', () => {
  it('sends HSTS for one year without subdomains or preload, and frame, sniffing, referrer and server headers', () => {
    const s = onlyOf('AWS::CloudFront::ResponseHeadersPolicy').Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
    expect(s.StrictTransportSecurity).toEqual({ AccessControlMaxAgeSec: 31536000, IncludeSubdomains: false, Override: true, Preload: false });
    expect(s.FrameOptions).toEqual({ FrameOption: 'DENY', Override: true });
    expect(s.ContentTypeOptions).toEqual({ Override: true });
    expect(s.ReferrerPolicy).toEqual({ Override: true, ReferrerPolicy: 'strict-origin-when-cross-origin' });
    const removed = onlyOf('AWS::CloudFront::ResponseHeadersPolicy').Properties.ResponseHeadersPolicyConfig.RemoveHeadersConfig.Items;
    expect(removed).toEqual([{ Header: 'Server' }]);
  });

  it('pins every script source to self, forbids eval, objects, framing and wildcards', () => {
    const csp = cspOf();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-eval|wasm-unsafe-eval|https?:|\*/);
  });

  it('sends the permissions, cross-origin and framing headers from the shared configuration', () => {
    const custom = onlyOf('AWS::CloudFront::ResponseHeadersPolicy').Properties.ResponseHeadersPolicyConfig.CustomHeadersConfig.Items as Array<{ Header: string; Value: string }>;
    const byName = Object.fromEntries(custom.map((h) => [h.Header, h.Value]));
    expect(byName['Permissions-Policy']).toBe(hostingConfig.securityHeaders.permissionsPolicy);
    expect(byName['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(byName['Cross-Origin-Resource-Policy']).toBe('same-origin');
  });
});

describe('site stack: cache policies', () => {
  const policies = () => resourcesOf('AWS::CloudFront::CachePolicy').map((r) => r.Properties.CachePolicyConfig);
  const byTtl = (ttl: number) => policies().find((p) => p.DefaultTTL === ttl);

  it('caches HTML only for the configured short edge TTL', () => {
    const html = byTtl(hostingConfig.cloudFront.htmlEdgeTtlSeconds);
    expect(html).toBeDefined();
    expect(html!.MinTTL).toBe(0);
    expect(html!.MaxTTL).toBe(hostingConfig.cloudFront.htmlEdgeTtlSeconds);
  });

  it('caches content-hashed assets for one year', () => {
    const assets = byTtl(hostingConfig.cloudFront.hashedAssetsTtlSeconds);
    expect(assets).toBeDefined();
    expect(assets!.MaxTTL).toBe(hostingConfig.cloudFront.hashedAssetsTtlSeconds);
  });

  it('keys the cache on nothing but the encoding, so query strings cannot fragment or poison it', () => {
    for (const p of policies()) {
      const key = p.ParametersInCacheKeyAndForwardedToOrigin;
      expect(key.EnableAcceptEncodingGzip).toBe(true);
      expect(key.EnableAcceptEncodingBrotli).toBe(true);
      expect(key.QueryStringsConfig).toEqual({ QueryStringBehavior: 'none' });
      expect(key.HeadersConfig).toEqual({ HeaderBehavior: 'none' });
      expect(key.CookiesConfig).toEqual({ CookieBehavior: 'none' });
    }
  });
});

describe('hosting configuration is self-consistent', () => {
  const cc = hostingConfig.cacheControl;
  it('makes the origin Cache-Control agree with the edge TTLs', () => {
    expect(cc.html).toContain(`s-maxage=${hostingConfig.cloudFront.htmlEdgeTtlSeconds}`);
    expect(cc.html).toContain('must-revalidate');
    expect(cc.hashedAssets).toContain(`max-age=${hostingConfig.cloudFront.hashedAssetsTtlSeconds}`);
    expect(cc.hashedAssets).toContain('immutable');
    expect(cc.otherStatic).toContain('must-revalidate');
  });

  it('targets the account-pinned stack region and the Ohio region used by the other projects here', () => {
    expect(hostingConfig.region).toBe('us-east-2');
    expect(hostingConfig.expectedAccountId).toMatch(/^\d{12}$/);
  });
});

describe('site stack: rewrite function and outputs', () => {
  const source = readFileSync(fileURLToPath(new URL('../lib/spa-rewrite.js', import.meta.url)), 'utf8');
  // The file is CloudFront function source (no module syntax), so it is evaluated the way CloudFront evaluates it.
  const handler = new Function(`${source}\nreturn handler;`)() as (event: { request: { uri: string } }) => { uri: string };
  const rewrite = (uri: string) => handler({ request: { uri } }).uri;

  it('uses the JavaScript 2.0 runtime and ships the same source the function is built from', () => {
    const fn = onlyOf('AWS::CloudFront::Function').Properties;
    expect(fn.FunctionConfig.Runtime).toBe('cloudfront-js-2.0');
    expect(fn.FunctionCode).toBe(source);
  });

  it('answers client routes with the application shell', () => {
    for (const route of ['/', '/aws', '/aws/', '/crew/', '/aws/fixture', '/film?x=1']) {
      expect(rewrite(route), route).toBe('/index.html');
    }
  });

  it('lets files through unchanged so a missing file stays a 404', () => {
    for (const file of ['/index.html', '/assets/index-grLmB4S9.js', '/assets/woman-casual-BgtAHjZX.glb', '/favicon.ico']) {
      expect(rewrite(file), file).toBe(file);
    }
  });

  it('exports the values the deploy scripts need', () => {
    const outputs = template.toJSON().Outputs ?? {};
    expect(Object.keys(outputs)).toEqual(expect.arrayContaining(['SiteUrl', 'DistributionId', 'BucketName', 'DistributionArn', 'SpaRewriteFunctionArn']));
  });
});
