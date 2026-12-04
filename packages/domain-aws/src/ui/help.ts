/** Help text of the AWSCraft board (the help overlay line and the hint bar). One place so the first-run line and the overlay agree. Kept short: the overlay must not grow over the controls. */
export const HELP_LINE =
  'Discover the account to draw its resources, search with / and filter without moving anything. Select an Auto Scaling group and press Set desired capacity to 3 (Options sets another size); press Step to move the simulator on. Deleting or terminating is a change set you preview and approve. The mode bar sets Sandbox, Planning (nothing applied) or Live (not verified).';
export const HELP_IDLE = 'Click a resource, or drag a box around several to select. / searches, P pins, Shift-click adds. Sandbox runs everything in the Local simulator; nothing here reaches AWS.';
export const HELP_SELECTED = 'Pick a command below, or read the Inspector: Configuration to change settings, Operations for what the resource supports, Relationships to jump to what it connects to.';
