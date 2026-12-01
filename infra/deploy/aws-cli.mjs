// Thin wrapper around the AWS CLI. Every call names the profile explicitly and passes arguments without a shell.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Runs `aws <args>` with --profile and (optionally) --region. Returns stdout. Errors are rethrown with the CLI's stderr.
 * The CLI never prints secrets; the profile name is not a secret.
 */
export async function aws(args, { profile, region } = {}) {
  const full = [...(profile ? ['--profile', profile] : []), ...(region ? ['--region', region] : []), ...args];
  try {
    const { stdout } = await execFileAsync('aws', full, { maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    const detail = String(err.stderr || err.message || err).trim();
    throw new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${detail}`, { cause: err });
  }
}

/** Like `aws`, but parses the JSON output. An empty output is an empty object. */
export async function awsJson(args, opts) {
  const out = await aws([...args, '--output', 'json'], opts);
  return out.trim() ? JSON.parse(out) : {};
}

/** True when an error from `aws` means the object or resource does not exist. */
export const isNotFound = (err) => /\b(?:404|Not Found|NoSuchKey|NoSuchResource)\b/.test(String(err?.message ?? err));
