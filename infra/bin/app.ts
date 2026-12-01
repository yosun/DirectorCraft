import { App, CliCredentialsStackSynthesizer } from 'aws-cdk-lib';
import { SiteStack } from '../lib/site-stack.ts';
import { hostingConfig } from '../lib/hosting-config.ts';

// Analytics reporting adds a CDKMetadata resource with the CDK version. The template does not need it.
const app = new App({ analyticsReporting: false });

new SiteStack(app, hostingConfig.stackName, {
  description: 'DirectorCraft static web app: private S3 origin served through CloudFront with Origin Access Control.',
  env: { region: hostingConfig.region },
  // No CDK bootstrap stack and no CDK deploy roles. The stack ships no assets, so `aws cloudformation deploy` (see
  // infra/deploy/deploy.mjs) runs it with the caller's own credentials.
  synthesizer: new CliCredentialsStackSynthesizer(),
  terminationProtection: true,
});
