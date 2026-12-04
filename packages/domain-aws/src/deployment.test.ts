import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { ARCH } from './ids';
import { archetypes, relationships } from './model';
import { deploymentScene } from './deployment';

/** A manifest in the shape infra/deploy writes. Identifiers are placeholders, never the real deployment's. */
const manifest = (overrides: Record<string, unknown> = {}) => ({
  schema: 'directorcraft.deployment-manifest/v1',
  stack: { name: 'ExampleStack', region: 'us-east-2' },
  outputs: { DistributionDomainName: 'd111111abcdef8.cloudfront.net', DistributionId: 'EXAMPLEID' },
  resources: [
    { logicalId: 'SiteBucket', resourceType: 'AWS::S3::Bucket', physicalId: 'example-site-bucket', arn: 'arn:aws:s3:::example-site-bucket', region: 'us-east-2', status: 'CREATE_COMPLETE', dependsOn: [], settings: { publicAccessBlocked: true, versioning: 'Enabled', encryption: 'AES256' } },
    { logicalId: 'Oac', resourceType: 'AWS::CloudFront::OriginAccessControl', physicalId: 'EXAMPLEOAC', arn: null, region: 'global', status: 'CREATE_COMPLETE', dependsOn: [], settings: {} },
    { logicalId: 'Distribution', resourceType: 'AWS::CloudFront::Distribution', physicalId: 'EXAMPLEID', arn: 'arn:aws:cloudfront::111122223333:distribution/EXAMPLEID', region: 'global', status: 'CREATE_COMPLETE', dependsOn: ['Oac', 'SiteBucket'], settings: { priceClass: 'PriceClass_100', httpVersion: 'http2and3' } },
  ],
  ...overrides,
});

describe('deploymentScene', () => {
  it('maps the bucket and the distribution onto the existing AWSCraft archetypes, with the region they live in', () => {
    const scene = deploymentScene(manifest());
    const byId = Object.fromEntries(scene.entities.map((e) => [e.id, e]));
    expect(byId['deploy:SiteBucket']).toMatchObject({ archetype: ARCH.bucket, label: 'example-site-bucket' });
    expect(byId['deploy:SiteBucket']!.props).toMatchObject({ name: 'example-site-bucket', region: 'us-east-2', blockPublicAccess: true, versioning: 'Enabled', encryption: 'AES256', service: 'Amazon S3' });
    expect(byId['deploy:Distribution']).toMatchObject({ archetype: ARCH.distribution, label: 'd111111abcdef8.cloudfront.net' });
    expect(byId['region-us-east-2']).toMatchObject({ archetype: ARCH.region, label: 'us-east-2' });
  });

  it('gives the bucket a logical in-region edge and never a subnet edge, because S3 is regional (R-j)', () => {
    const scene = deploymentScene(manifest());
    expect(scene.edges).toContainEqual({ id: 'in:deploy:SiteBucket>region-us-east-2', type: 'in', from: 'deploy:SiteBucket', to: 'region-us-east-2' });
    expect(scene.edges.some((e) => e.type === 'placed-in' || e.to.startsWith('subnet'))).toBe(false);
  });

  it('derives the serves edge from the template reference, so an unreferenced bucket gets no edge', () => {
    const served = deploymentScene(manifest());
    expect(served.edges).toContainEqual({ id: 'serves:deploy:Distribution>deploy:SiteBucket', type: 'serves', from: 'deploy:Distribution', to: 'deploy:SiteBucket' });
    const unreferenced = deploymentScene(manifest({ resources: (manifest().resources as Array<Record<string, unknown>>).map((r) => (r.logicalId === 'Distribution' ? { ...r, dependsOn: ['Oac'] } : r)) }));
    expect(unreferenced.edges.some((e) => e.type === 'serves')).toBe(false);
  });

  it('leaves supporting configuration (OAC, policies, functions) and undeployed resources out of the scene', () => {
    const m = manifest();
    m.resources.push({ logicalId: 'Pending', resourceType: 'AWS::S3::Bucket', physicalId: null, arn: null, region: 'us-east-2', status: 'NOT_DEPLOYED', dependsOn: [], settings: {} } as never);
    const scene = deploymentScene(m);
    expect(scene.entities.map((e) => e.id).sort()).toEqual(['deploy:Distribution', 'deploy:SiteBucket', 'region-us-east-2'].sort());
  });

  it('is deterministic: the same manifest always yields the same entities and edges', () => {
    expect(deploymentScene(manifest())).toEqual(deploymentScene(manifest()));
  });

  it('rejects a manifest with another schema, instead of guessing at its shape', () => {
    expect(() => deploymentScene(manifest({ schema: 'something/else' }))).toThrow(ZodError);
    expect(() => deploymentScene({ schema: 'directorcraft.deployment-manifest/v1' })).toThrow(ZodError);
  });
});

describe('the mapping uses the existing AWSCraft ontology, not a parallel one', () => {
  it('registers the distribution archetype and the serves relationship in the AWS domain model', () => {
    expect(archetypes.map((a) => a.id)).toContain(ARCH.distribution);
    const serves = relationships.find((r) => r.type === 'serves');
    expect(serves?.from).toContain(ARCH.distribution);
    expect(serves?.to).toContain(ARCH.bucket);
  });

  it('only emits edges whose endpoints the relationship registrations allow', () => {
    const scene = deploymentScene(manifest());
    const archetypeOf = (id: string) => scene.entities.find((e) => e.id === id)!.archetype;
    for (const edge of scene.edges) {
      const rel = relationships.find((r) => r.type === edge.type);
      expect(rel, `relationship ${edge.type} is registered`).toBeDefined();
      expect(rel!.from, `${edge.type} source`).toContain(archetypeOf(edge.from));
      expect(rel!.to, `${edge.type} target`).toContain(archetypeOf(edge.to));
    }
  });
});
