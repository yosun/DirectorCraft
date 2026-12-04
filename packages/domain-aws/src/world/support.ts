import type { CapabilityRegistration } from '@directorcraft/core';

type Support = NonNullable<CapabilityRegistration['support']>;

const SIM = 'runs only against the Local simulator in this build.';
const REAL = (api: string) => `Live AWS performs it through ${api} (Live is not verified: no real account has run it). In Sandbox it runs in the Local simulator.`;

/**
 * How far each AWSCraft command really goes in this build, shown on the command card. `implemented` = a Live path exists in
 * `src/live`; `simulated` = only the sandbox does it. Source of truth for the levels is the ontology (`supportOf`); a test keeps them equal.
 */
export const CAPABILITY_SUPPORT: Readonly<Record<string, Support>> = {
  'discover-account': { level: 'implemented', text: 'Live AWS reads the account through Cloud Control list and get calls (Live is not verified). In Sandbox it reads the simulated account.' },
  'create-resource': { level: 'implemented', text: REAL('Cloud Control CreateResource') },
  'create-bucket': { level: 'implemented', text: REAL('Cloud Control CreateResource') },
  'create-rds': { level: 'implemented', text: REAL('Cloud Control CreateResource') },
  'update-resource': { level: 'implemented', text: REAL('Cloud Control UpdateResource') },
  'edit-bucket': { level: 'implemented', text: REAL('Cloud Control UpdateResource') },
  'edit-rds': { level: 'implemented', text: REAL('Cloud Control UpdateResource') },
  'delete-resource': { level: 'implemented', text: REAL('Cloud Control DeleteResource, after an approved change set') },
  'set-desired-capacity': { level: 'implemented', text: REAL('autoscaling:SetDesiredCapacity') },
  'add-tag': { level: 'implemented', text: REAL('Cloud Control UpdateResource on Tags') },
  'register-target': { level: 'implemented', text: REAL('Cloud Control UpdateResource on the target group') },
  'terminate-instance': { level: 'simulated', text: `autoscaling:TerminateInstanceInAutoScalingGroup is not wired to Live; it ${SIM}` },
  'start-instance': { level: 'simulated', text: `ec2:StartInstances is not wired to Live; it ${SIM}` },
  'stop-instance': { level: 'simulated', text: `ec2:StopInstances is not wired to Live; it ${SIM}` },
  'reclassify-object': { level: 'simulated', text: 'Moves one object between storage classes in the sandbox inventory.' },
  'invoke-lambda': { level: 'simulated', text: `lambda:Invoke is not wired to Live; it ${SIM}` },
  'connect-s3-trigger': { level: 'simulated', text: `S3 notification setup is not wired to Live; it ${SIM}` },
  'agent-propose-savings': { level: 'simulated', text: `The cost agent ${SIM} Nothing changes until a person approves.` },
  'advance-simulator': { level: 'simulated', text: 'The simulator clock only exists in the Local simulator.' },
};

/** Attach the support line to every capability that has one. */
export const withSupport = <C extends { id: string }>(caps: readonly C[]): (C & { support?: Support })[] =>
  caps.map((c) => (CAPABILITY_SUPPORT[c.id] ? { ...c, support: CAPABILITY_SUPPORT[c.id]! } : c));
