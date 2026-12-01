// Shared paths and settings for the deploy tooling. Values come from infra/hosting.config.json, so the CDK stack and
// these scripts cannot drift apart.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const infraDir = path.resolve(here, '..');
export const repoRoot = path.resolve(infraDir, '..');
export const outDir = path.join(infraDir, 'out');
export const cdkOutDir = path.join(infraDir, 'cdk.out');

export const hosting = JSON.parse(readFileSync(path.join(infraDir, 'hosting.config.json'), 'utf8'));

/** The AWS CLI profile. Override with DC_AWS_PROFILE only when deliberately deploying from another profile. */
export const awsProfile = process.env.DC_AWS_PROFILE || hosting.awsProfile;

export const siteDir = path.resolve(repoRoot, hosting.siteBuildDir);
export const manifestPath = path.join(outDir, 'deployment-manifest.json');
