import { FANTASY, rtsTaskSuite } from './task-rts-shared';

/**
 * RTS user tasks for RealmCraft (rts-fantasy): real pointer and keyboard input only, controls found by visible text, role or label,
 * `window.__dc` read-only (production-bar section 2). The suite is shared with the other ruleset in `task-rts-shared.ts`
 * (scripts/check-no-driving.mjs scans that file too). Task list, from plan.md section 2 and the F1 / H3 checks:
 *   1 start a skirmish from the setup dialog             7 research an upgrade, cast a spell
 *   2 select: click, Shift-click, box, double-click      8 pause, resume, speed
 *   3 control groups, Shift+N adds, double-tap centres   9 minimap click-to-jump, camera hotkeys, alerts feed
 *   4 right-click move/harvest/queue, attack-move key    10 fast-forward at 4x to the game-over overlay
 *   5 build from the palette, ghost reasons, repair      11 Play again / New skirmish, journal export offer, undo explained
 *   6 train by card and hotkey, cancel + refund, rally   12 save to file, load from file, reload mid-game, storage failure
 */
rtsTaskSuite(FANTASY);
