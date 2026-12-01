#!/usr/bin/env node
// One-command deployment for DirectorCraft. Run through the root scripts: `pnpm run deploy`, `pnpm run infra:diff`.
//
//   deploy   build -> validate -> synth + CloudFormation deploy -> publish -> verify live -> export manifest
//            (add --e2e to run the browser suite against the live URL at the end)
//   diff     template-level diff against the deployed stack (changes nothing)
//   synth    CDK synth (writes infra/cdk.out)
//   verify   verify the live site and re-export the manifest, without deploying
//
// Credentials come only from the AWS CLI profile in infra/hosting.config.json. Nothing here reaches the browser bundle.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { aws, awsJson } from './aws-cli.mjs';
import { awsProfile, cdkOutDir, hosting, infraDir, manifestPath, outDir, repoRoot, siteDir } from './config.mjs';
import { exportManifest } from './manifest.mjs';
import { publishSite } from './publish.mjs';
import { validateSite } from './validate-site.mjs';
import { verifyLive } from './verify-live.mjs';

const [command = 'help', ...rest] = process.argv.slice(2);
const flags = new Set(rest);
const log = (message) => console.log(`[deploy] ${message}`);
const { stackName, region, expectedAccountId } = hosting;

/** Runs a command with inherited stdio. Resolves on exit code 0, rejects otherwise. */
function run(cmd, cmdArgs, { cwd = repoRoot, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${cmdArgs.join(' ')} exited with code ${code}`))));
  });
}

/** Refuses to run unless the profile resolves to the account the configuration names. */
async function assertAccount() {
  const identity = await awsJson(['sts', 'get-caller-identity'], { profile: awsProfile });
  if (identity.Account !== expectedAccountId) {
    throw new Error(`profile ${awsProfile} resolves to account ${identity.Account}, but infra/hosting.config.json expects ${expectedAccountId}. Stopping.`);
  }
  log(`account ${identity.Account} through profile ${awsProfile}; stack ${stackName} in ${region}`);
}

async function stackOutputs() {
  const described = await awsJson(['cloudformation', 'describe-stacks', '--stack-name', stackName], { profile: awsProfile, region });
  return Object.fromEntries((described.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
}

function requireOutputs(outputs) {
  for (const key of ['SiteUrl', 'DistributionId', 'BucketName']) {
    if (!outputs[key]) throw new Error(`stack output ${key} is missing; the stack may not be deployed`);
  }
  return outputs;
}

async function buildAndValidate() {
  log('building apps/host (pnpm build)');
  await run('pnpm', ['build']);
  const report = validateSite(siteDir, { accountId: expectedAccountId });
  for (const warning of report.warnings) log(`warning: ${warning}`);
  if (!report.ok) {
    for (const problem of report.problems) log(`problem: ${problem}`);
    throw new Error(`the build failed validation with ${report.problems.length} problem(s); nothing was deployed`);
  }
  log(`build validated: ${report.files.length} files, ${report.totalBytes} bytes, index.html sha256 ${report.indexSha256.slice(0, 12)}`);
}

/**
 * Synthesizes the CDK app, then deploys the synthesized template with `aws cloudformation deploy`.
 * `cdk deploy` is not used: it needs the CDK bootstrap stack and its IAM roles, which this account does not have, and
 * bootstrapping would add an administrator-level execution role. The template is the CDK output unchanged. The call is
 * idempotent: with no changes CloudFormation reports an empty change set and succeeds.
 */
async function deployInfrastructure() {
  mkdirSync(outDir, { recursive: true });
  log(`cdk synth ${stackName}`);
  await run('pnpm', ['exec', 'cdk', 'synth', stackName, '--quiet'], { cwd: infraDir });
  const template = path.join(cdkOutDir, `${stackName}.template.json`);
  log(`aws cloudformation deploy ${stackName} in ${region}`);
  await run('aws', [
    'cloudformation', 'deploy',
    '--template-file', template,
    '--stack-name', stackName,
    '--no-fail-on-empty-changeset',
    '--profile', awsProfile,
    '--region', region,
  ]);
  // The stack is protected against accidental deletion. Setting it again is a no-op.
  await aws(['cloudformation', 'update-termination-protection', '--stack-name', stackName, '--enable-termination-protection'], { profile: awsProfile, region });
  return requireOutputs(await stackOutputs());
}

async function publish(outputs) {
  log(`publishing to s3://${outputs.BucketName}; invalidating ${outputs.DistributionId} only if a non-hashed file changed`);
  const result = await publishSite({
    siteDir,
    bucket: outputs.BucketName,
    distributionId: outputs.DistributionId,
    cacheControl: hosting.cacheControl,
    profile: awsProfile,
    region,
    log,
  });
  const invalidated = result.invalidation ? `invalidation ${result.invalidation.id} (${result.invalidation.paths.join(', ')})` : 'no invalidation needed';
  log(`publish: ${result.uploaded.length} uploaded, ${result.plan.unchanged} unchanged, ${invalidated}, ${result.pruned.length} stale hashed assets removed`);
}

async function verify(outputs) {
  log(`verifying ${outputs.SiteUrl}`);
  const result = await verifyLive({
    siteUrl: outputs.SiteUrl,
    siteDir,
    cacheControl: hosting.cacheControl,
    securityHeaders: hosting.securityHeaders,
  });
  for (const c of result.checks) log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  (${c.detail})`);
  if (!result.ok) throw new Error('live verification failed');
  log(`live verification passed: ${result.checks.length}/${result.checks.length} checks`);
  return result;
}

async function manifest() {
  const written = await exportManifest({
    profile: awsProfile,
    region,
    stackName,
    expectedAccountId,
    siteDir,
    cdkTemplatePath: path.join(cdkOutDir, `${stackName}.template.json`),
    outputPath: manifestPath,
  });
  log(`manifest written: ${manifestPath} (${written.resources.length} resources, ${written.dependencies.length} dependency edges)`);
  return written;
}

async function deploy() {
  await assertAccount();
  await buildAndValidate();
  const outputs = await deployInfrastructure();
  await publish(outputs);
  const verified = await verify(outputs);
  await manifest();
  if (flags.has('--e2e')) {
    log(`running the browser suite against ${outputs.SiteUrl}`);
    await run('pnpm', ['e2e'], { env: { ...process.env, BASE_URL: outputs.SiteUrl } });
  }
  log(`DONE  ${outputs.SiteUrl}  (${verified.checks.length} live checks passed)`);
}

const commands = {
  async deploy() {
    await deploy();
  },
  async diff() {
    await assertAccount();
    // --method template compares the synthesized template with the deployed one and creates nothing in AWS.
    await run('pnpm', ['exec', 'cdk', 'diff', stackName, '--profile', awsProfile, '--region', region, '--method', 'template'], { cwd: infraDir });
  },
  async synth() {
    await run('pnpm', ['exec', 'cdk', 'synth', stackName, '--quiet'], { cwd: infraDir });
  },
  async verify() {
    await assertAccount();
    await verify(requireOutputs(await stackOutputs()));
    await manifest();
  },
  async help() {
    console.log('usage: node infra/deploy/deploy.mjs <deploy|diff|synth|verify> [--e2e]');
  },
};

if (!commands[command]) {
  console.error(`unknown command "${command}"`);
  process.exitCode = 2;
} else {
  commands[command]().catch((err) => {
    console.error(`[deploy] ERROR: ${err.message}`);
    process.exitCode = 1;
  });
}
