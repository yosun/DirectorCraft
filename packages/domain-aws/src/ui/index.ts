/** Mode bar, account discovery, change sets, operations feed, generic inspector, fleet readout and help (stream UI). Registered by src/index.ts through `uiResources`. */
import type { DomainRegistration } from '@directorcraft/core';
import { FleetReadoutPanel } from '../panels';
import { help, panel, shortcut } from '../resources';
import { discoverShortcut } from '../shortcuts';
import { AccountPanel } from './AccountPanel';
import { ChangeSetsPanel } from './ChangeSetsPanel';
import { HELP_IDLE, HELP_LINE, HELP_SELECTED } from './help';
import { AwsInspectorPanel } from './InspectorPanel';
import { ModeBar } from './ModeBar';
import { OperationsPanel } from './OperationsPanel';

type Resources = NonNullable<DomainRegistration['resources']>;
export const uiResources: Resources = [
  help({ line: HELP_LINE, idle: HELP_IDLE, selected: HELP_SELECTED }),
  shortcut(discoverShortcut),
  panel({ id: 'aws-modebar', title: 'Mode', slot: 'toolbar', component: ModeBar }),
  panel({ id: 'aws-account', title: 'Account', slot: 'side', component: AccountPanel }),
  panel({ id: 'aws-changesets', title: 'Change sets', slot: 'side', component: ChangeSetsPanel }),
  panel({ id: 'aws-operations', title: 'Operations', slot: 'side', component: OperationsPanel }),
  panel({ id: 'aws-fleet', title: 'Fleet', slot: 'side', component: FleetReadoutPanel }),
  panel({ id: 'aws-inspector', title: 'Service', slot: 'inspector', component: AwsInspectorPanel }),
];
export { AwsInspectorPanel, AccountPanel, ChangeSetsPanel, ModeBar, OperationsPanel };
