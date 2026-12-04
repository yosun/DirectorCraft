#!/usr/bin/env node
// AWSCraft Live bridge: a small local process that lets the browser read (and, only when asked, change) a real AWS account
// WITHOUT the browser ever holding credentials. Credentials stay in the user's AWS CLI profile; this process shells out to `aws`.
//
//   node scripts/aws-bridge.mjs --profile <name> [--port 8788] [--allow-write] [--origin <origin>]... [--max-monthly-usd 100]
//
// Design: docs/aws-live-mode.md. Plain Node, no dependencies, imports nothing from the TypeScript sources.
// Nothing in this file was run against a real AWS account in this build: every test uses a fake `runner`.
import { execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const DEFAULT_PORT = 8788;
export const DEFAULT_ORIGINS = ['http://localhost:5173'];
export const DEFAULT_MAX_MONTHLY_USD = 100;
export const MAX_BODY_BYTES = 256 * 1024;
const GLOBAL_REGION = 'us-east-1';
const MAX_PAGES = 50;
const MAX_PLANS = 20;
const MAX_ITEMS = 50;

// ------------------------------------------------------------------ validation (mirrors packages/domain-aws/src/live/protocol.ts; same fixtures test both)
const REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;
const CFN_RE = /^AWS::[A-Za-z0-9]{1,64}::[A-Za-z0-9]{1,64}$/;
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.@+=,:-]{0,127}$/;
const ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const SAFE_TEXT_RE = /^[^\u0000-\u001f\u007f]+$/;
const OPERATIONS = ['create', 'update', 'delete', 'set-desired-capacity'];
const PATCH_OPS = ['add', 'replace', 'remove'];

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v, max = 2048) => typeof v === 'string' && v.length >= 1 && v.length <= max && SAFE_TEXT_RE.test(v);
const ok = (value) => ({ ok: true, value });
const bad = (error) => ({ ok: false, error });

export const validate = {
  discoverRequest(x) {
    if (!isObj(x)) return bad('Body must be a JSON object.');
    if (!Array.isArray(x.regions) || x.regions.length < 1 || x.regions.length > 8 || !x.regions.every((r) => typeof r === 'string' && REGION_RE.test(r))) return bad('regions must be 1 to 8 AWS region names.');
    if (!Array.isArray(x.types) || x.types.length < 1 || x.types.length > 300) return bad('types must be 1 to 300 entries.');
    const types = [];
    for (const t of x.types) {
      if (!isObj(t) || typeof t.cfnType !== 'string' || !CFN_RE.test(t.cfnType)) return bad('Every type needs a CloudFormation type name such as AWS::Lambda::Function.');
      if (t.global !== undefined && typeof t.global !== 'boolean') return bad('type.global must be a boolean.');
      types.push({ cfnType: t.cfnType, global: t.global === true });
    }
    return ok({ regions: [...new Set(x.regions)], types });
  },
  refreshRequest(x) {
    if (!isObj(x)) return bad('Body must be a JSON object.');
    if (typeof x.cfnType !== 'string' || !CFN_RE.test(x.cfnType)) return bad('cfnType is not a CloudFormation type name.');
    if (typeof x.region !== 'string' || !(x.region === 'global' || REGION_RE.test(x.region))) return bad('region is not an AWS region name.');
    if (!text(x.identifier, 1024)) return bad('identifier must be 1 to 1024 printable characters.');
    return ok({ cfnType: x.cfnType, region: x.region, identifier: x.identifier });
  },
  opSpec(x) {
    if (!isObj(x)) return bad('Each item must be an object.');
    if (!text(x.id, 128)) return bad('item.id must be 1 to 128 printable characters.');
    if (!OPERATIONS.includes(x.operation)) return bad(`item.operation must be one of ${OPERATIONS.join(', ')}.`);
    if (typeof x.cfnType !== 'string' || !CFN_RE.test(x.cfnType)) return bad('item.cfnType is not a CloudFormation type name.');
    if (typeof x.region !== 'string' || !(x.region === 'global' || REGION_RE.test(x.region))) return bad('item.region is not an AWS region name.');
    const out = { id: x.id, operation: x.operation, cfnType: x.cfnType, region: x.region, costDeltaMonthlyUsd: 0 };
    if (x.operation !== 'create') {
      if (!text(x.identifier, 1024)) return bad(`A ${x.operation} item needs the resource identifier.`);
      out.identifier = x.identifier;
    }
    if (x.costDeltaMonthlyUsd !== undefined) {
      if (typeof x.costDeltaMonthlyUsd !== 'number' || !Number.isFinite(x.costDeltaMonthlyUsd)) return bad('item.costDeltaMonthlyUsd must be a finite number.');
      out.costDeltaMonthlyUsd = x.costDeltaMonthlyUsd;
    }
    if (x.operation === 'create') {
      if (!isObj(x.desiredState)) return bad('A create item needs desiredState (an object).');
      out.desiredState = x.desiredState;
    }
    if (x.operation === 'update') {
      if (!Array.isArray(x.patch) || x.patch.length < 1 || x.patch.length > 50) return bad('An update item needs patch: 1 to 50 JSON Patch operations.');
      for (const p of x.patch) {
        if (!isObj(p) || !PATCH_OPS.includes(p.op) || typeof p.path !== 'string' || !p.path.startsWith('/')) return bad('Each patch operation needs op (add, replace, remove) and a path that starts with "/".');
        if (p.op !== 'remove' && !('value' in p)) return bad('add and replace patch operations need a value.');
      }
      out.patch = x.patch.map((p) => (p.op === 'remove' ? { op: p.op, path: p.path } : { op: p.op, path: p.path, value: p.value }));
    }
    if (x.operation === 'set-desired-capacity') {
      if (x.cfnType !== 'AWS::AutoScaling::AutoScalingGroup') return bad('set-desired-capacity only applies to AWS::AutoScaling::AutoScalingGroup.');
      if (!Number.isInteger(x.desiredCapacity) || x.desiredCapacity < 0 || x.desiredCapacity > 10000) return bad('desiredCapacity must be an integer from 0 to 10000.');
      out.desiredCapacity = x.desiredCapacity;
    }
    return ok(out);
  },
  planRequest(x) {
    if (!isObj(x)) return bad('Body must be a JSON object.');
    if (x.mode !== 'planning' && x.mode !== 'live') return bad('mode must be "planning" or "live".');
    if (!Array.isArray(x.items) || x.items.length < 1 || x.items.length > MAX_ITEMS) return bad(`items must hold 1 to ${MAX_ITEMS} operations.`);
    const items = [];
    const ids = new Set();
    for (const it of x.items) {
      const r = validate.opSpec(it);
      if (!r.ok) return r;
      if (ids.has(r.value.id)) return bad(`Duplicate item id "${r.value.id}".`);
      ids.add(r.value.id);
      items.push(r.value);
    }
    return ok({ mode: x.mode, items });
  },
  applyRequest(x) {
    if (!isObj(x)) return bad('Body must be a JSON object.');
    if (typeof x.planHash !== 'string' || !/^[a-f0-9]{64}$/.test(x.planHash)) return bad('planHash must be the 64-character hash returned by /v1/plan.');
    if (x.mode !== 'live') return bad('mode must be "live".');
    if (x.confirmCost !== undefined && typeof x.confirmCost !== 'boolean') return bad('confirmCost must be a boolean.');
    if (!Array.isArray(x.items) || x.items.length < 1 || x.items.length > MAX_ITEMS) return bad(`items must hold 1 to ${MAX_ITEMS} entries.`);
    const items = [];
    for (const it of x.items) {
      if (!isObj(it) || !text(it.id, 128) || typeof it.hash !== 'string' || !/^[a-f0-9]{64}$/.test(it.hash)) return bad('Each item needs the id and hash returned by /v1/plan.');
      if (it.confirmName !== undefined && !text(it.confirmName, 1024)) return bad('confirmName must be printable text.');
      items.push({ id: it.id, hash: it.hash, ...(it.confirmName === undefined ? {} : { confirmName: it.confirmName }) });
    }
    return ok({ planHash: x.planHash, mode: 'live', confirmCost: x.confirmCost === true, items });
  },
};

// ------------------------------------------------------------------ small pure helpers
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
export const maskAccount = (s) => String(s).replace(/\b\d{12}\b/g, (m) => `********${m.slice(-4)}`);
const tokenEquals = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

/** Display name shared with the browser mapping: the Name tag, else a Name property, else the identifier. */
export function displayName(properties, identifier) {
  const tags = properties?.Tags;
  if (Array.isArray(tags)) for (const t of tags) if (isObj(t) && (t.Key === 'Name' || t.key === 'Name') && typeof (t.Value ?? t.value) === 'string' && (t.Value ?? t.value)) return t.Value ?? t.value;
  if (isObj(tags) && typeof tags.Name === 'string' && tags.Name) return tags.Name;
  if (typeof properties?.Name === 'string' && properties.Name) return properties.Name;
  return identifier;
}

const SECRET_KEY = /(pass(word|wd)?|secret|token|api[-_]?key|private[-_]?key|credential)/i;
const NOT_SECRET_SUFFIX = /(Arn|Name|Id|Type|Version|Length|Required)$/;
/** Never forward values that look like secrets to the browser (Lambda environment variables, passwords, tokens). */
export function scrubProperties(value, key = '', parent = '') {
  if (Array.isArray(value)) return value.map((v) => scrubProperties(v, key, parent));
  if (isObj(value)) {
    // Lambda Environment.Variables maps arbitrary names to values: keep the names, redact every value.
    if (key === 'Variables' && parent === 'Environment') return Object.fromEntries(Object.keys(value).map((k) => [k, '[redacted]']));
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubProperties(v, k, key);
    return out;
  }
  if (typeof value === 'string' && value && SECRET_KEY.test(key) && !NOT_SECRET_SUFFIX.test(key)) return '[redacted]';
  return value;
}

/** Status of a Cloud Control ProgressEvent mapped to a world lifecycle. `removed` = the resource is gone. */
export function mapProgress(operation, status) {
  const op = String(operation ?? '').toUpperCase();
  const running = op === 'CREATE' ? 'creating' : op === 'DELETE' ? 'deleting' : 'updating';
  switch (status) {
    case 'PENDING': return { lifecycle: 'pending', removed: false, terminal: false };
    case 'IN_PROGRESS': case 'CANCEL_IN_PROGRESS': return { lifecycle: running, removed: false, terminal: false };
    case 'SUCCESS': return op === 'DELETE' ? { lifecycle: 'deleted', removed: true, terminal: true } : { lifecycle: 'available', removed: false, terminal: true };
    case 'FAILED': case 'CANCEL_COMPLETE': return { lifecycle: 'failed', removed: false, terminal: true };
    default: return { lifecycle: 'unknown', removed: false, terminal: false };
  }
}

// ------------------------------------------------------------------ errors and the aws runner
class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

const THROTTLE_RE = /Throttl|Rate exceeded|TooManyRequests|RequestLimitExceeded|SlowDown|Too Many Requests/i;
const CREDENTIAL_RE = /Unable to locate credentials|ExpiredToken|token (?:has )?expired|SSO session|InvalidClientTokenId|could not be found|Error when retrieving token|credentials/i;

/** Remove anything that looks like a credential from text that may reach a log or a response. */
export function redact(s, extra = []) {
  let out = String(s ?? '');
  for (const secret of extra) if (secret) out = out.split(secret).join('[redacted]');
  return out
    .replace(/\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{12,}\b/g, '[redacted]')
    .replace(/(aws_(?:secret_access_key|session_token|access_key_id)|secretaccesskey|sessiontoken|authorization|bearer)\s*["':=]*\s*[A-Za-z0-9/+=_.-]{8,}/gi, '$1=[redacted]');
}

/** The real runner: execFile with an argument array, never a shell. */
export function execRunner({ timeoutMs = 90_000, bin = 'aws' } = {}) {
  return (args) => new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell: false }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout: String(stdout), stderr: String(stderr), code: 0 });
      const missing = err.code === 'ENOENT';
      resolve({ stdout: String(stdout ?? ''), stderr: missing ? 'The aws CLI was not found on PATH.' : String(stderr || err.message), code: typeof err.code === 'number' ? err.code : missing ? 127 : 1 });
    });
  });
}

const parseJson = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
const firstLine = (s) => String(s).split('\n').map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? '';

// ------------------------------------------------------------------ the bridge
/**
 * createBridge builds the request handler. `handle({method, url, headers, body})` is a pure function of the request and the
 * injected `runner`, `now`, `sleep`, so tests drive it with no socket and no AWS.
 */
export function createBridge(options = {}) {
  const profile = options.profile;
  if (typeof profile !== 'string' || !PROFILE_RE.test(profile)) throw new Error('--profile is required and must be a plain AWS profile name.');
  const origins = [...new Set(options.origins?.length ? options.origins : DEFAULT_ORIGINS)];
  for (const o of origins) if (!ORIGIN_RE.test(o)) throw new Error(`Invalid --origin "${o}": use an origin such as http://localhost:5173 (no path, no wildcard).`);
  const maxMonthlyUsd = options.maxMonthlyUsd ?? DEFAULT_MAX_MONTHLY_USD;
  if (!Number.isFinite(maxMonthlyUsd) || maxMonthlyUsd < 0) throw new Error('--max-monthly-usd must be a non-negative number.');
  const cfg = {
    allowWrite: options.allowWrite === true,
    runner: options.runner ?? execRunner(),
    now: options.now ?? (() => Date.now()),
    sleep: options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    log: options.log ?? ((line) => console.log(line)),
    token: options.token ?? randomBytes(24).toString('base64url'),
    rate: { max: options.rateMax ?? 60, windowMs: options.rateWindowMs ?? 1000 },
    maxAuthFailures: options.maxAuthFailures ?? 10,
    retries: options.retries ?? 4,
  };
  const state = { port: options.port ?? DEFAULT_PORT, pinned: null, discovered: new Map(), plans: new Map(), applied: new Set(), ops: new Map(), hits: [], authFailures: [] };
  const secrets = () => [cfg.token];
  const clean = (s) => redact(s, secrets()).slice(0, 500);

  // -------- aws calls
  const base = (region) => ['--profile=' + profile, ...(region ? ['--region=' + region] : []), '--output=json', '--no-cli-pager', '--cli-connect-timeout=10'];
  /** Run one aws command with throttling backoff. Returns parsed JSON or throws HttpError(502/429/...). */
  async function aws(args, region) {
    let last;
    for (let attempt = 0; attempt <= cfg.retries; attempt++) {
      const r = await cfg.runner([...args, ...base(region)]);
      if (r.code === 0) {
        const json = parseJson(r.stdout);
        if (json === undefined && r.stdout.trim() !== '') throw new HttpError(502, 'bad-output', 'The aws CLI returned output that is not JSON.');
        return json ?? {};
      }
      const err = `${r.stderr ?? ''}\n${r.stdout ?? ''}`;
      last = err;
      if (THROTTLE_RE.test(err) && attempt < cfg.retries) { await cfg.sleep(Math.min(8000, 500 * 2 ** attempt)); continue; }
      break;
    }
    const msg = clean(firstLine(last));
    if (THROTTLE_RE.test(last)) throw new HttpError(429, 'throttled', `AWS is throttling this account. Try again shortly. (${msg})`, { retryAfterMs: 5000 });
    if (CREDENTIAL_RE.test(last) && !/AccessDenied|not authorized/i.test(last)) throw new HttpError(502, 'credentials', `The AWS CLI profile "${profile}" has no usable credentials: ${msg} Try: aws sso login --profile ${profile}`);
    if (/AccessDenied|not authorized|UnauthorizedOperation/i.test(last)) throw new HttpError(502, 'access-denied', `Access denied: ${msg}`);
    if (/UnsupportedActionException|does not support LIST|not supported for this resource/i.test(last)) throw new HttpError(502, 'unsupported-type', `Cloud Control cannot do this for the type: ${msg}`);
    if (/TypeNotFoundException|ResourceNotFoundException|NotFound/i.test(last)) throw new HttpError(502, 'not-found', msg);
    throw new HttpError(502, 'aws-failed', msg || 'The aws CLI failed.');
  }

  async function identity() {
    const j = await aws(['sts', 'get-caller-identity']);
    const account = String(j.Account ?? '');
    if (!/^\d{12}$/.test(account)) throw new HttpError(502, 'bad-output', 'sts get-caller-identity did not return an account id.');
    if (state.pinned === null) state.pinned = account;
    else if (state.pinned !== account) throw new HttpError(409, 'account-changed', `The profile now resolves to account ${maskAccount(account)}, but this bridge was pinned to ${maskAccount(state.pinned)} on its first identity call. Restart the bridge to use another account.`);
    return { account, arn: String(j.Arn ?? '') };
  }

  const cliRegion = (region) => (region === 'global' ? GLOBAL_REGION : region);
  const key = (cfnType, region, identifier) => `${cfnType}|${region}|${identifier}`;

  // -------- discovery
  async function getResource(cfnType, region, identifier) {
    const j = await aws(['cloudcontrol', 'get-resource', `--type-name=${cfnType}`, `--identifier=${identifier}`], cliRegion(region));
    const rd = j.ResourceDescription ?? {};
    return { identifier: String(rd.Identifier ?? identifier), properties: parseJson(rd.Properties ?? '{}') ?? {} };
  }
  const sparse = (props) => !isObj(props) || Object.keys(props).length <= 1;

  // `resourceModel` carries the parent identifier for a type that is listed per parent; `identifiersOnly` skips the get-resource of sparse entries (a parent is only listed to get its identifier).
  async function listCloudControl(cfnType, region, errors, truncated, { resourceModel, identifiersOnly = false } = {}) {
    const out = [];
    let token;
    for (let page = 0; page < MAX_PAGES; page++) {
      const j = await aws(['cloudcontrol', 'list-resources', `--type-name=${cfnType}`, ...(resourceModel ? [`--resource-model=${JSON.stringify(resourceModel)}`] : []), '--no-paginate', ...(token ? [`--starting-token=${token}`] : [])], cliRegion(region));
      for (const rd of j.ResourceDescriptions ?? []) {
        const identifier = String(rd.Identifier ?? '');
        if (!identifier) continue;
        let properties = parseJson(rd.Properties ?? '{}');
        if (identifiersOnly) properties = {};
        else if (sparse(properties)) {
          try { properties = (await getResource(cfnType, region, identifier)).properties; }
          catch (e) { errors.push({ cfnType, region, identifier, code: e.code ?? 'aws-failed', message: `Properties are incomplete: ${clean(e.message)}` }); properties = isObj(properties) ? properties : {}; }
        }
        out.push({ identifier, properties });
      }
      token = typeof j.NextToken === 'string' && j.NextToken ? j.NextToken : undefined;
      if (!token) return out;
    }
    truncated.push({ cfnType, region, reason: `Stopped after ${MAX_PAGES} pages; more resources exist.` });
    return out;
  }

  // Types Cloud Control lists only per parent (a record set needs its hosted zone, a listener its load balancer): list the parents first, then
  // ListResources once per parent with the parent identifier in --resource-model. Keep in step with BRIDGE_PER_PARENT_TYPES in src/live/mapping.ts.
  const PER_PARENT = {
    'AWS::ElasticLoadBalancingV2::Listener': { parentType: 'AWS::ElasticLoadBalancingV2::LoadBalancer', property: 'LoadBalancerArn' },
    'AWS::Route53::RecordSet': { parentType: 'AWS::Route53::HostedZone', property: 'HostedZoneId' },
  };
  async function listPerParent(cfnType, region, errors, truncated) {
    const { parentType, property } = PER_PARENT[cfnType];
    const parentTruncated = [];
    const parents = await listCloudControl(parentType, region, [], parentTruncated, { identifiersOnly: true });
    // A parent list that stopped early leaves parents unlisted, so the children are incomplete too (no reconcile may remove them).
    for (const t of parentTruncated) truncated.push({ cfnType, region, reason: `The ${parentType} list is incomplete: ${t.reason}` });
    const out = [];
    for (const parent of parents) {
      try {
        out.push(...(await listCloudControl(cfnType, region, errors, truncated, { resourceModel: { [property]: parent.identifier } })));
      } catch (e) {
        // No `identifier` on the entry: it marks the whole type as incomplete, so a failed parent never makes its children look deleted.
        errors.push({ cfnType, region, code: e.code ?? 'aws-failed', message: `Listing for ${property} ${parent.identifier} failed: ${clean(e.message)}` });
      }
    }
    return out;
  }

  async function discover(req) {
    const { account } = await identity();
    const resources = [];
    const errors = [];
    const truncated = [];
    for (const t of req.types) {
      const regions = t.global ? [req.regions[0]] : req.regions;
      for (const queryRegion of regions) {
        const region = t.global ? 'global' : queryRegion;
        try {
          const found = PER_PARENT[t.cfnType] ? await listPerParent(t.cfnType, region, errors, truncated) : await listCloudControl(t.cfnType, region, errors, truncated);
          for (const f of found) {
            const properties = scrubProperties(f.properties);
            resources.push({ cfnType: t.cfnType, region, identifier: f.identifier, properties });
            state.discovered.set(key(t.cfnType, region, f.identifier), displayName(properties, f.identifier));
          }
        } catch (e) {
          errors.push({ cfnType: t.cfnType, region, code: e.code ?? 'aws-failed', message: clean(e.message) });
        }
      }
    }
    return { account, resources, errors, truncated };
  }

  // -------- plan
  function planOf(mode, items) {
    const out = items.map((it) => {
      const hash = sha256(canonicalJson(it));
      const destructive = it.operation === 'delete' || (it.operation === 'update' && it.patch.some((p) => p.op === 'remove'));
      const known = it.operation === 'create' || state.discovered.has(key(it.cfnType, it.region, it.identifier));
      const warnings = [];
      if (!known) warnings.push('This resource was not discovered in this bridge session; apply will refuse it. Run discovery first.');
      if (it.operation === 'delete') warnings.push('Deleting cannot be undone by AWS.');
      return { id: it.id, hash, operation: it.operation, cfnType: it.cfnType, region: it.region, ...(it.identifier === undefined ? {} : { identifier: it.identifier }), destructive, reversible: !destructive, requiresConfirmName: destructive, warnings, costDeltaMonthlyUsd: it.costDeltaMonthlyUsd };
    });
    const totalCostDeltaMonthlyUsd = Math.round(out.reduce((s, i) => s + i.costDeltaMonthlyUsd, 0) * 100) / 100;
    const planHash = sha256(canonicalJson(out.map((i) => i.hash)));
    return { planHash, items: out, totalCostDeltaMonthlyUsd, maxMonthlyUsd, requiresConfirmCost: totalCostDeltaMonthlyUsd > maxMonthlyUsd, writable: cfg.allowWrite, applicable: cfg.allowWrite && mode === 'live' };
  }

  // -------- apply
  const clientToken = (planHash, id) => sha256(`${planHash}|${id}`).slice(0, 64);
  async function startOne(planHash, it) {
    const region = cliRegion(it.region);
    if (it.operation === 'set-desired-capacity') {
      await aws(['autoscaling', 'set-desired-capacity', `--auto-scaling-group-name=${it.identifier}`, `--desired-capacity=${it.desiredCapacity}`, '--no-honor-cooldown'], region);
      const token = `svc-${sha256(`${planHash}|${it.id}`).slice(0, 24)}`;
      state.ops.set(token, { kind: 'svc', operation: 'update', cfnType: it.cfnType, region: it.region, identifier: it.identifier, desired: it.desiredCapacity, final: null });
      return token;
    }
    const args = it.operation === 'create'
      ? ['cloudcontrol', 'create-resource', `--type-name=${it.cfnType}`, `--desired-state=${JSON.stringify(it.desiredState)}`, `--client-token=${clientToken(planHash, it.id)}`]
      : it.operation === 'update'
        ? ['cloudcontrol', 'update-resource', `--type-name=${it.cfnType}`, `--identifier=${it.identifier}`, `--patch-document=${JSON.stringify(it.patch)}`, `--client-token=${clientToken(planHash, it.id)}`]
        : ['cloudcontrol', 'delete-resource', `--type-name=${it.cfnType}`, `--identifier=${it.identifier}`, `--client-token=${clientToken(planHash, it.id)}`];
    const j = await aws(args, region);
    const ev = j.ProgressEvent ?? {};
    const token = String(ev.RequestToken ?? '');
    if (!token) throw new HttpError(502, 'bad-output', 'Cloud Control did not return a request token.');
    state.ops.set(token, { kind: 'cc', operation: it.operation, cfnType: it.cfnType, region: it.region, identifier: it.identifier ?? ev.Identifier, final: null });
    return token;
  }

  async function apply(req) {
    const plan = state.plans.get(req.planHash);
    if (!plan) throw new HttpError(409, 'unknown-plan', 'This bridge has no plan with that hash (it may have restarted). Plan again, then approve and apply.');
    if (plan.preview.requiresConfirmCost && !req.confirmCost) throw new HttpError(409, 'cost-confirmation-required', `The estimated monthly cost change ($${plan.preview.totalCostDeltaMonthlyUsd}) is above the cap of $${maxMonthlyUsd}. Send confirmCost: true to accept it.`);
    await identity();
    const results = [];
    for (const r of req.items) {
      const stored = plan.items.find((i) => i.id === r.id);
      const outItem = (extra) => results.push({ id: r.id, ...extra });
      if (!stored || plan.preview.items.find((i) => i.id === r.id)?.hash !== r.hash) { outItem({ status: 'refused', code: 'hash-mismatch', message: 'This item does not match the approved plan.' }); continue; }
      const appliedKey = `${req.planHash}|${r.id}`;
      if (state.applied.has(appliedKey)) { outItem({ status: 'refused', code: 'already-applied', message: 'This item was already applied from this plan.' }); continue; }
      if (stored.operation !== 'create') {
        const name = state.discovered.get(key(stored.cfnType, stored.region, stored.identifier));
        if (name === undefined) { outItem({ status: 'refused', code: 'not-discovered', message: 'Only resources discovered in this bridge session can be changed or deleted. Run discovery first.' }); continue; }
        const previewItem = plan.preview.items.find((i) => i.id === r.id);
        if (previewItem.requiresConfirmName && r.confirmName !== name && r.confirmName !== stored.identifier) { outItem({ status: 'refused', code: 'confirm-name', message: `Type the resource name to confirm: ${name}` }); continue; }
      }
      try {
        state.applied.add(appliedKey);
        outItem({ status: 'started', token: await startOne(req.planHash, stored) });
      } catch (e) {
        state.applied.delete(appliedKey);
        outItem({ status: 'failed', code: e.code ?? 'aws-failed', message: clean(e.message) });
      }
    }
    return { planHash: req.planHash, results };
  }

  // -------- operations
  function retryAfterMs(v) {
    if (v === undefined || v === null) return undefined;
    const t = typeof v === 'number' ? v * 1000 : Date.parse(v);
    return Number.isFinite(t) ? Math.max(0, Math.round(t - cfg.now())) : undefined;
  }
  async function poll(token) {
    const op = state.ops.get(token);
    if (!op) throw new HttpError(404, 'unknown-operation', 'This bridge did not start that operation.');
    const base = { token, operation: op.operation, cfnType: op.cfnType, region: op.region, ...(op.identifier === undefined ? {} : { identifier: op.identifier }) };
    if (op.final) return op.final;
    let res;
    if (op.kind === 'cc') {
      const j = await aws(['cloudcontrol', 'get-resource-request-status', `--request-token=${token}`], cliRegion(op.region));
      const ev = j.ProgressEvent ?? {};
      const m = mapProgress(ev.Operation ?? op.operation, ev.OperationStatus);
      const identifier = ev.Identifier ?? op.identifier;
      res = { ...base, ...(identifier === undefined ? {} : { identifier }), status: String(ev.OperationStatus ?? 'UNKNOWN'), lifecycle: m.lifecycle, removed: m.removed, terminal: m.terminal, ...(ev.StatusMessage ? { message: clean(ev.StatusMessage) } : {}), ...(ev.ErrorCode ? { errorCode: String(ev.ErrorCode) } : {}), ...(retryAfterMs(ev.RetryAfter) === undefined ? {} : { retryAfterMs: retryAfterMs(ev.RetryAfter) }) };
      if (m.terminal && m.lifecycle !== 'failed' && identifier !== undefined) {
        if (m.removed) state.discovered.delete(key(op.cfnType, op.region, identifier));
        else if (!state.discovered.has(key(op.cfnType, op.region, identifier))) state.discovered.set(key(op.cfnType, op.region, identifier), identifier);
      }
    } else {
      const j = await aws(['autoscaling', 'describe-auto-scaling-groups', `--auto-scaling-group-names=${op.identifier}`], cliRegion(op.region));
      const g = (j.AutoScalingGroups ?? [])[0];
      if (!g) res = { ...base, status: 'FAILED', lifecycle: 'failed', removed: false, terminal: true, message: 'The Auto Scaling group was not found.' };
      else {
        const insts = g.Instances ?? [];
        const settled = insts.length === op.desired && insts.every((i) => i.LifecycleState === 'InService');
        res = { ...base, status: settled ? 'SUCCESS' : 'IN_PROGRESS', lifecycle: settled ? 'available' : 'updating', removed: false, terminal: settled, message: `${insts.filter((i) => i.LifecycleState === 'InService').length} of ${op.desired} instances in service` };
      }
    }
    if (res.terminal) op.final = res;
    return res;
  }

  // -------- http-shaped handler
  const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, body: JSON.stringify(body) });
  const fail = (e) => (e instanceof HttpError
    ? json(e.status, { error: { code: e.code, message: e.message, ...e.extra } })
    : json(500, { error: { code: 'internal', message: 'The bridge hit an unexpected error.' } }));

  async function route(method, path, body) {
    if (method === 'GET' && path === '/v1/identity') {
      const { account, arn } = await identity();
      return json(200, { profile, accountMasked: maskAccount(account), arnMasked: maskAccount(arn), writable: cfg.allowWrite, maxMonthlyUsd });
    }
    const parse = (check) => {
      const j = parseJson(body);
      if (j === undefined) throw new HttpError(400, 'bad-json', 'The request body is not valid JSON.');
      const r = check(j);
      if (!r.ok) throw new HttpError(400, 'bad-request', r.error);
      return r.value;
    };
    if (method === 'POST' && path === '/v1/discover') return json(200, await discover(parse(validate.discoverRequest)));
    if (method === 'POST' && path === '/v1/refresh') {
      const r = parse(validate.refreshRequest);
      const { account } = await identity();
      const got = await getResource(r.cfnType, r.region, r.identifier);
      const properties = scrubProperties(got.properties);
      state.discovered.set(key(r.cfnType, r.region, got.identifier), displayName(properties, got.identifier));
      return json(200, { account, resource: { cfnType: r.cfnType, region: r.region, identifier: got.identifier, properties } });
    }
    if (method === 'POST' && path === '/v1/plan') {
      const r = parse(validate.planRequest);
      const preview = planOf(r.mode, r.items);
      state.plans.set(preview.planHash, { preview, items: r.items });
      while (state.plans.size > MAX_PLANS) state.plans.delete(state.plans.keys().next().value);
      return json(200, preview);
    }
    if (method === 'POST' && path === '/v1/apply') {
      if (!cfg.allowWrite) throw new HttpError(403, 'read-only', 'read-only bridge: start it with --allow-write to apply changes.');
      const r = parse(validate.applyRequest);
      return json(200, await apply(r));
    }
    const m = /^\/v1\/operations\/([A-Za-z0-9_.:-]{1,256})$/.exec(path);
    if (method === 'GET' && m) return json(200, await poll(m[1]));
    throw new HttpError(404, 'not-found', 'Unknown route.');
  }

  function cors(origin, preflightPrivate) {
    return { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '600', ...(preflightPrivate ? { 'access-control-allow-private-network': 'true' } : {}) };
  }

  async function handle({ method = 'GET', url = '/', headers = {}, body = '' }) {
    const started = cfg.now();
    const path = String(url).split('?')[0];
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
    const respond = (res, label) => {
      cfg.log(`${new Date(started).toISOString()} ${String(method).slice(0, 8)} ${(label ?? path.replace(/^(\/v1\/operations\/).*/, '$1:token')).replace(/[^\x20-\x7e]/g, '?').slice(0, 80)} ${res.status} ${cfg.now() - started}ms`);
      return res;
    };
    // DNS-rebinding guard: only the loopback host names this process listens on.
    const host = String(h.host ?? '');
    if (!new RegExp(`^(127\\.0\\.0\\.1|localhost):${state.port}$`).test(host)) return respond(json(403, { error: { code: 'bad-host', message: 'Unexpected Host header.' } }));
    const origin = h.origin;
    const allowed = origin !== undefined && origins.includes(origin);
    if (origin !== undefined && !allowed) return respond(json(403, { error: { code: 'origin-not-allowed', message: 'This origin is not allowed. Start the bridge with --origin <origin>.' } }));
    const cheaders = allowed ? cors(origin, h['access-control-request-private-network'] === 'true') : {};
    if (method === 'OPTIONS') return respond({ status: 204, headers: cheaders, body: '' });
    const send = (res) => respond({ ...res, headers: { ...res.headers, ...cheaders } });
    // rate limit (sliding window over all requests)
    const t = cfg.now();
    state.hits = state.hits.filter((x) => t - x < cfg.rate.windowMs);
    if (state.hits.length >= cfg.rate.max) return send(json(429, { error: { code: 'rate-limited', message: 'Too many requests.', retryAfterMs: cfg.rate.windowMs } }, { 'retry-after': '1' }));
    state.hits.push(t);
    state.authFailures = state.authFailures.filter((x) => t - x < 60_000);
    if (state.authFailures.length >= cfg.maxAuthFailures) return send(json(429, { error: { code: 'rate-limited', message: 'Too many failed attempts. Wait a minute.' } }, { 'retry-after': '60' }));
    const auth = String(h.authorization ?? '');
    const bearer = /^Bearer (.+)$/.exec(auth)?.[1];
    if (!bearer || !tokenEquals(bearer, cfg.token)) {
      state.authFailures.push(t);
      return send(json(401, { error: { code: 'unauthorized', message: 'Missing or wrong bridge token. Paste the token the bridge printed when it started.' } }));
    }
    if (Buffer.byteLength(String(body)) > MAX_BODY_BYTES) return send(json(413, { error: { code: 'too-large', message: `Request body is larger than ${MAX_BODY_BYTES} bytes.` } }));
    try { return send(await route(method, path, String(body))); } catch (e) { return send(fail(e)); }
  }

  // -------- real server
  let server = null;
  function listen(port = state.port) {
    return new Promise((resolve, reject) => {
      server = createServer((req, res) => {
        let size = 0;
        const chunks = [];
        let aborted = false;
        req.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) { aborted = true; res.writeHead(413, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'too-large', message: 'Request body is too large.' } })); req.destroy(); return; }
          chunks.push(c);
        });
        req.on('end', async () => {
          if (aborted) return;
          const out = await handle({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
          res.writeHead(out.status, out.headers);
          res.end(out.body);
        });
      });
      server.once('error', reject);
      // Explicit loopback address, never 0.0.0.0 or ::. A taken port fails; there is no fallback to another one.
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => { state.port = server.address().port; resolve(server.address()); });
    });
  }
  const close = () => new Promise((resolve) => { if (!server) return resolve(); server.close(() => resolve()); server.closeAllConnections?.(); });

  return { handle, listen, close, token: cfg.token, origins, get port() { return state.port; }, state };
}

// ------------------------------------------------------------------ command line
export function parseArgs(argv) {
  const o = { port: DEFAULT_PORT, origins: [], allowWrite: false, maxMonthlyUsd: DEFAULT_MAX_MONTHLY_USD };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value.`); return v; };
    if (a === '--profile') o.profile = val();
    else if (a === '--port') { o.port = Number(val()); if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('--port must be 1 to 65535.'); }
    else if (a === '--allow-write') o.allowWrite = true;
    else if (a === '--origin') o.origins.push(val());
    else if (a === '--max-monthly-usd') { o.maxMonthlyUsd = Number(val()); if (!Number.isFinite(o.maxMonthlyUsd) || o.maxMonthlyUsd < 0) throw new Error('--max-monthly-usd must be a non-negative number.'); }
    else throw new Error(`Unknown option ${a}. Usage: node scripts/aws-bridge.mjs --profile <name> [--port 8788] [--allow-write] [--origin <origin>] [--max-monthly-usd 100]`);
  }
  if (!o.profile) throw new Error('--profile <name> is required. Usage: node scripts/aws-bridge.mjs --profile <name> [--port 8788] [--allow-write]');
  return o;
}

async function main() {
  let opts;
  let bridge;
  try { opts = parseArgs(process.argv.slice(2)); bridge = createBridge(opts); } catch (e) { console.error(e.message); process.exit(2); }
  try { await bridge.listen(opts.port); } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${opts.port} on 127.0.0.1 is already in use. Pick another with --port.` : `Could not start: ${e.message}`);
    process.exit(1);
  }
  console.log(`AWSCraft bridge listening on http://127.0.0.1:${bridge.port}  profile=${opts.profile}  mode=${opts.allowWrite ? 'WRITABLE (--allow-write)' : 'read-only'}`);
  console.log(`Allowed origins: ${bridge.origins.join(', ')}`);
  console.log(`Paste this token in the app (shown once, never logged): ${bridge.token}`);
  const stop = async () => { await bridge.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
