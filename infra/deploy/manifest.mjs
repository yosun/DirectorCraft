// Exports the deployment manifest: actual resource identifiers, AWS resource types, regions, dependencies and stack outputs.
// The manifest records facts only. AWSCraft maps these resources onto its own ontology (packages/domain-aws).
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { awsJson } from './aws-cli.mjs';
import { repoRoot } from './config.mjs';
import { walkFiles, sha256Of } from './site-files.mjs';

const execFileAsync = promisify(execFile);
export const MANIFEST_SCHEMA = 'directorcraft.deployment-manifest/v1';
const GLOBAL_TYPES = new Set(['AWS::CloudFront::Distribution', 'AWS::CloudFront::Function', 'AWS::CloudFront::OriginAccessControl', 'AWS::CloudFront::CachePolicy', 'AWS::CloudFront::ResponseHeadersPolicy']);

/** Logical IDs of other template resources that this resource references (Ref, Fn::GetAtt, DependsOn). */
export function referencesOf(template, logicalId) {
  const resource = template.Resources[logicalId];
  const edges = new Map();
  const add = (target, via) => {
    if (target === logicalId || !template.Resources[target]) return;
    edges.set(`${target}\u0000${via}`, { to: target, via });
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'Ref' && typeof value === 'string') add(value, 'Ref');
      else if (key === 'Fn::GetAtt' && Array.isArray(value) && typeof value[0] === 'string') add(value[0], 'Fn::GetAtt');
      else walk(value);
    }
  };
  walk(resource.Properties ?? {});
  for (const dep of [].concat(resource.DependsOn ?? [])) add(dep, 'DependsOn');
  return [...edges.values()].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : a.via < b.via ? -1 : a.via > b.via ? 1 : 0));
}

/** The settings worth showing for each resource type. Only values from the template, never secrets. */
function settingsOf(resource) {
  const p = resource.Properties ?? {};
  switch (resource.Type) {
    case 'AWS::S3::Bucket':
      return {
        publicAccessBlocked: Boolean(p.PublicAccessBlockConfiguration?.BlockPublicAcls && p.PublicAccessBlockConfiguration?.RestrictPublicBuckets),
        versioning: p.VersioningConfiguration?.Status ?? 'Disabled',
        encryption: p.BucketEncryption?.ServerSideEncryptionConfiguration?.[0]?.ServerSideEncryptionByDefault?.SSEAlgorithm ?? null,
        objectOwnership: p.OwnershipControls?.Rules?.[0]?.ObjectOwnership ?? null,
      };
    case 'AWS::CloudFront::Distribution': {
      const d = p.DistributionConfig ?? {};
      return {
        priceClass: d.PriceClass ?? null,
        httpVersion: d.HttpVersion ?? null,
        defaultRootObject: d.DefaultRootObject ?? null,
        originAccessControl: (d.Origins ?? []).every((o) => Boolean(o.OriginAccessControlId)),
        additionalPathPatterns: (d.CacheBehaviors ?? []).map((b) => b.PathPattern),
        customErrorResponses: (d.CustomErrorResponses ?? []).length,
        logging: Boolean(d.Logging),
      };
    }
    case 'AWS::CloudFront::CachePolicy': {
      const c = p.CachePolicyConfig ?? {};
      return { minTtlSeconds: c.MinTTL ?? null, defaultTtlSeconds: c.DefaultTTL ?? null, maxTtlSeconds: c.MaxTTL ?? null, compressionEnabled: Boolean(c.ParametersInCacheKeyAndForwardedToOrigin?.EnableAcceptEncodingGzip) };
    }
    case 'AWS::CloudFront::Function':
      return { runtime: p.FunctionConfig?.Runtime ?? null };
    case 'AWS::CloudFront::ResponseHeadersPolicy': {
      const s = p.ResponseHeadersPolicyConfig?.SecurityHeadersConfig ?? {};
      return { securityHeaders: Object.keys(s).sort(), customHeaders: (p.ResponseHeadersPolicyConfig?.CustomHeadersConfig?.Items ?? []).map((h) => h.Header) };
    }
    default:
      return {};
  }
}

/** The ARN the account reported for this resource, from stack outputs or the S3 naming rule. Never guessed for other types. */
function arnFor(resource, physicalId, outputs, accountId) {
  switch (resource.Type) {
    case 'AWS::S3::Bucket':
      return outputs.BucketArn ?? `arn:aws:s3:::${physicalId}`;
    case 'AWS::CloudFront::Distribution':
      return outputs.DistributionArn ?? (accountId ? `arn:aws:cloudfront::${accountId}:distribution/${physicalId}` : null);
    case 'AWS::CloudFront::Function':
      return outputs.SpaRewriteFunctionArn ?? null;
    default:
      return null;
  }
}

/**
 * Pure builder. `stackResources` come from CloudFormation (ListStackResources), `template` is the synthesized template.
 */
export function buildManifest({ generatedAt, accountId, awsProfile, stack, outputs, stackResources, template, site, git }) {
  const physical = new Map(stackResources.map((r) => [r.LogicalResourceId, r]));
  const resources = [];
  const dependencies = [];
  for (const logicalId of Object.keys(template.Resources).sort()) {
    const tmpl = template.Resources[logicalId];
    const live = physical.get(logicalId);
    const physicalId = live?.PhysicalResourceId ?? null;
    const refs = referencesOf(template, logicalId);
    for (const r of refs) dependencies.push({ from: logicalId, to: r.to, via: r.via });
    resources.push({
      logicalId,
      resourceType: tmpl.Type,
      physicalId,
      arn: physicalId ? arnFor(tmpl, physicalId, outputs, accountId) : null,
      region: GLOBAL_TYPES.has(tmpl.Type) ? 'global' : stack.region,
      status: live?.ResourceStatus ?? 'NOT_DEPLOYED',
      dependsOn: [...new Set(refs.map((r) => r.to))],
      settings: settingsOf(tmpl),
    });
  }
  return {
    schema: MANIFEST_SCHEMA,
    generatedAt,
    application: { name: 'DirectorCraft', source: 'apps/host', gitCommit: git?.commit ?? null, gitDirty: git?.dirty ?? null, indexSha256: site.indexSha256 },
    account: { id: accountId, awsProfile },
    stack: { ...stack },
    outputs,
    site: { files: site.files },
    resources,
    dependencies,
  };
}

/** Commit of the working tree and whether the build inputs differ from it. Untracked reviewer files outside the inputs are ignored. */
const BUILD_INPUTS = ['apps', 'packages', 'infra', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json'];
async function gitState() {
  try {
    const head = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot });
    const status = await execFileAsync('git', ['status', '--porcelain', '--', ...BUILD_INPUTS], { cwd: repoRoot });
    return { commit: head.stdout.trim() || null, dirty: status.stdout.trim().length > 0 };
  } catch {
    return { commit: null, dirty: null };
  }
}

async function listAllStackResources(opts, stackName) {
  const out = [];
  let token;
  do {
    const page = await awsJson(['cloudformation', 'list-stack-resources', '--stack-name', stackName, ...(token ? ['--next-token', token] : [])], opts);
    out.push(...(page.StackResourceSummaries ?? []));
    token = page.NextToken;
  } while (token);
  return out;
}

/**
 * Reads the live stack and writes the manifest. Refuses to write when the account differs from `expectedAccountId`.
 */
export async function exportManifest({ profile, region, stackName, expectedAccountId, siteDir, cdkTemplatePath, outputPath, generatedAt = new Date().toISOString() }) {
  const opts = { profile, region };
  const identity = await awsJson(['sts', 'get-caller-identity'], { profile });
  if (identity.Account !== expectedAccountId) throw new Error(`refusing to export: credentials are for account ${identity.Account}, expected ${expectedAccountId}`);

  const described = await awsJson(['cloudformation', 'describe-stacks', '--stack-name', stackName], opts);
  const stackInfo = described.Stacks?.[0];
  if (!stackInfo) throw new Error(`stack ${stackName} not found in ${region}`);
  const outputs = Object.fromEntries((stackInfo.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
  const stackResources = await listAllStackResources(opts, stackName);
  const template = JSON.parse(readFileSync(cdkTemplatePath, 'utf8'));
  const files = walkFiles(siteDir).map((f) => ({ key: f.key, bytes: f.bytes, sha256: sha256Of(f.abs) }));
  const indexSha256 = files.find((f) => f.key === 'index.html')?.sha256 ?? null;

  const manifest = buildManifest({
    generatedAt,
    accountId: identity.Account,
    awsProfile: profile,
    stack: {
      name: stackInfo.StackName,
      id: stackInfo.StackId,
      status: stackInfo.StackStatus,
      region,
      description: stackInfo.Description ?? null,
      terminationProtection: Boolean(stackInfo.EnableTerminationProtection),
      createdAt: stackInfo.CreationTime ?? null,
      updatedAt: stackInfo.LastUpdatedTime ?? null,
    },
    outputs,
    stackResources,
    template,
    site: { files, indexSha256 },
    git: await gitState(),
  });
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
