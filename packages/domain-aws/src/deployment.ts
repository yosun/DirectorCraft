import { z } from 'zod';
import type { Edge, EntityInstanceRegistration } from '@directorcraft/core';
import { ARCH, edgeId } from './ids';

/**
 * Reads `directorcraft.deployment-manifest/v1` (written by infra/deploy) and maps its deployed AWS resources onto the
 * AWSCraft ontology. Only the fields used here are validated; the rest of the manifest is ignored. The mapping is pure:
 * the caller supplies the manifest, so this package never reads files or AWS.
 */
export const DeploymentManifestSchema = z.object({
  schema: z.literal('directorcraft.deployment-manifest/v1'),
  stack: z.object({ name: z.string(), region: z.string() }),
  outputs: z.record(z.string(), z.string()).default({}),
  resources: z.array(
    z.object({
      logicalId: z.string(),
      resourceType: z.string(),
      physicalId: z.string().nullable(),
      arn: z.string().nullable(),
      region: z.string(),
      status: z.string(),
      dependsOn: z.array(z.string()),
      settings: z.record(z.string(), z.unknown()).default({}),
    }),
  ),
});
export type DeploymentManifest = z.infer<typeof DeploymentManifestSchema>;

export interface DeploymentScene {
  readonly entities: readonly EntityInstanceRegistration[];
  readonly edges: readonly Edge[];
}

/** AWS resource types that have an AWSCraft archetype. Supporting configuration (OAC, policies, functions) stays in the manifest. */
const ARCHETYPE_FOR_TYPE: Readonly<Record<string, { archetype: string; service: string; resourceType: string }>> = {
  'AWS::S3::Bucket': { archetype: ARCH.bucket, service: 'Amazon S3', resourceType: 'Bucket' },
  'AWS::CloudFront::Distribution': { archetype: ARCH.distribution, service: 'Amazon CloudFront', resourceType: 'Distribution' },
};

/** Entity ids are derived from the stable CloudFormation logical id, so the same manifest always yields the same scene. */
const entityId = (logicalId: string) => `deploy:${logicalId}`;

/**
 * Maps the deployed, archetype-backed resources to entities and typed edges:
 *  - each S3 bucket is `s3-bucket` and `in` its region (a logical edge, never a subnet edge);
 *  - each CloudFront distribution is `cloudfront-distribution`, with a `serves` edge to every bucket it depends on in the template.
 * Resources that are not deployed (no physical id) are skipped.
 */
export function deploymentScene(input: unknown): DeploymentScene {
  const manifest = DeploymentManifestSchema.parse(input);
  const entities: EntityInstanceRegistration[] = [];
  const edges: Edge[] = [];
  const byLogicalId = new Map(manifest.resources.map((r) => [r.logicalId, r]));
  const regions = new Set<string>();

  for (const r of manifest.resources) {
    const mapping = ARCHETYPE_FOR_TYPE[r.resourceType];
    if (!mapping || r.physicalId === null) continue;
    const id = entityId(r.logicalId);
    const common = {
      arn: r.arn,
      region: r.region,
      status: r.status,
      service: mapping.service,
      resourceType: mapping.resourceType,
      parentService: mapping.service,
      stack: manifest.stack.name,
      logicalId: r.logicalId,
    };
    if (mapping.archetype === ARCH.bucket) {
      entities.push({
        id,
        archetype: ARCH.bucket,
        label: r.physicalId,
        props: {
          ...common,
          name: r.physicalId,
          versioning: r.settings['versioning'] ?? 'Disabled',
          encryption: r.settings['encryption'] ?? null,
          blockPublicAccess: r.settings['publicAccessBlocked'] === true,
        },
      });
      // An S3 bucket is regional. It never sits in a subnet, so no subnet edge is created (R-j).
      const regionId = `region-${r.region}`;
      edges.push({ id: edgeId('in', id, regionId), type: 'in', from: id, to: regionId });
      regions.add(r.region);
    } else {
      entities.push({
        id,
        archetype: ARCH.distribution,
        label: manifest.outputs['DistributionDomainName'] ?? r.physicalId,
        props: { ...common, id: r.physicalId, domainName: manifest.outputs['DistributionDomainName'] ?? null, priceClass: r.settings['priceClass'] ?? null, httpVersion: r.settings['httpVersion'] ?? null },
      });
      for (const dep of r.dependsOn) {
        const target = byLogicalId.get(dep);
        if (target?.resourceType === 'AWS::S3::Bucket' && target.physicalId !== null) {
          edges.push({ id: edgeId('serves', entityId(r.logicalId), entityId(dep)), type: 'serves', from: entityId(r.logicalId), to: entityId(dep) });
        }
      }
    }
  }

  for (const region of regions) {
    entities.push({
      id: `region-${region}`,
      archetype: ARCH.region,
      label: region,
      props: { service: 'AWS Region', resourceType: 'Region', parentService: 'AWS Cloud', region },
    });
  }
  return { entities, edges };
}
