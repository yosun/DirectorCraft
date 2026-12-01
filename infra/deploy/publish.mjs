// Publishes the validated build: uploads changed objects, invalidates only the changed non-hashed paths,
// then removes hashed assets the live HTML no longer references. Re-running with no changes uploads and invalidates nothing.
import { aws, awsJson, isNotFound } from './aws-cli.mjs';
import { HASHED_ASSET, objectSpecFor, walkFiles, sha256Of } from './site-files.mjs';

/**
 * Decides what to upload. `remoteByKey` maps an S3 key to its stored metadata ({ sha256, cacheControl, contentType }),
 * or is missing when the object does not exist yet. Hashed assets come first and index.html last, so the new HTML goes live
 * only after the assets it names are in place.
 */
export function planPublish(specs, remoteByKey) {
  const ordered = [...specs].sort((a, b) => rank(a) - rank(b) || (a.key < b.key ? -1 : 1));
  const uploads = [];
  const unchanged = [];
  for (const spec of ordered) {
    const remote = remoteByKey.get(spec.key);
    const same = remote && remote.sha256 === spec.sha256 && remote.cacheControl === spec.cacheControl && remote.contentType === spec.contentType;
    (same ? unchanged : uploads).push(spec);
  }
  const desired = new Set(specs.map((s) => s.key));
  const staleAssetKeys = [...remoteByKey.keys()].filter((k) => k.startsWith('assets/') && HASHED_ASSET.test(k) && !desired.has(k)).sort();
  return { uploads, unchanged, staleAssetKeys };
}

const rank = (spec) => (spec.hashed ? 0 : spec.cacheClass === 'html' ? 2 : 1);

/** Paths to invalidate: only non-hashed objects that changed. Hashed names are new files, so they need no invalidation. */
export function invalidationPathsFor(uploads) {
  return [...new Set(uploads.filter((u) => !u.hashed).map((u) => `/${u.key}`))].sort();
}

async function headRemote(bucket, key, opts) {
  try {
    const head = await awsJson(['s3api', 'head-object', '--bucket', bucket, '--key', key], opts);
    return {
      sha256: head.Metadata?.sha256 ?? null,
      cacheControl: head.CacheControl ?? null,
      contentType: head.ContentType ?? null,
    };
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

async function listHashedAssets(bucket, opts) {
  const page = await awsJson(['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', 'assets/'], opts);
  return (page.Contents ?? []).map((o) => o.Key);
}

/**
 * Publishes `siteDir` to `bucket` behind the distribution `distributionId`.
 * Steps: compare with what is stored, upload changes (assets first, HTML last), invalidate the changed HTML path,
 * wait for the invalidation to finish, then delete hashed assets that the live site no longer references.
 */
export async function publishSite({ siteDir, bucket, distributionId, cacheControl, profile, region, log = () => {}, dryRun = false }) {
  const opts = { profile, region };
  const files = walkFiles(siteDir);
  const specs = [];
  for (const f of files) specs.push(objectSpecFor(f, sha256Of(f.abs), cacheControl));

  const remoteByKey = new Map();
  for (const spec of specs) {
    const remote = await headRemote(bucket, spec.key, opts);
    if (remote) remoteByKey.set(spec.key, remote);
  }
  for (const key of await listHashedAssets(bucket, opts)) if (!remoteByKey.has(key)) remoteByKey.set(key, { sha256: null, cacheControl: null, contentType: null });

  const plan = planPublish(specs, remoteByKey);
  log(`publish plan: ${plan.uploads.length} to upload, ${plan.unchanged.length} unchanged, ${plan.staleAssetKeys.length} stale hashed assets`);
  if (dryRun) return { plan, uploaded: [], invalidation: null, pruned: [], dryRun: true };

  for (const spec of plan.uploads) {
    log(`upload ${spec.key} (${spec.cacheControl})`);
    await aws(
      [
        's3api', 'put-object', '--bucket', bucket, '--key', spec.key, '--body', spec.abs,
        '--content-type', spec.contentType, '--cache-control', spec.cacheControl,
        '--metadata', `sha256=${spec.sha256}`,
      ],
      opts,
    );
  }

  const paths = invalidationPathsFor(plan.uploads);
  let invalidation = null;
  if (paths.length > 0) {
    const created = await awsJson(
      ['cloudfront', 'create-invalidation', '--distribution-id', distributionId, '--invalidation-batch',
        JSON.stringify({ Paths: { Quantity: paths.length, Items: paths }, CallerReference: `dc-${Date.now()}` })],
      { profile },
    );
    invalidation = created.Invalidation?.Id ?? null;
    log(`invalidation ${invalidation} for ${paths.join(', ')}; waiting for all edge locations`);
    await aws(['cloudfront', 'wait', 'invalidation-completed', '--distribution-id', distributionId, '--id', invalidation], { profile });
  } else {
    log('no non-hashed file changed: no invalidation');
  }

  const pruned = [];
  for (let i = 0; i < plan.staleAssetKeys.length; i += 1000) {
    const batch = plan.staleAssetKeys.slice(i, i + 1000);
    await aws(['s3api', 'delete-objects', '--bucket', bucket, '--delete', JSON.stringify({ Objects: batch.map((Key) => ({ Key })), Quiet: true })], opts);
    pruned.push(...batch);
  }
  if (pruned.length) log(`removed ${pruned.length} stale hashed assets`);
  return { plan: summarize(plan), uploaded: plan.uploads.map((u) => u.key), invalidation: invalidation ? { id: invalidation, paths } : null, pruned, dryRun: false };
}

function summarize(plan) {
  return { uploads: plan.uploads.length, unchanged: plan.unchanged.length, stale: plan.staleAssetKeys.length };
}
