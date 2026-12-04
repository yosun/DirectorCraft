/**
 * Every user-visible rejection reason of the film domain, in plain words (X4). Each says what is wrong and what to do.
 * A unit test scans all of them for internal codes ("no-op", "no-target", "ineligible"...).
 * Some wordings are matched by older tests (/pinned/, /no cue/, /Unknown shot/, /already has a cue/, /outside/, /nothing to change/, /shot time/).
 */
const s = (n: number) => `${Math.round(n * 1000) / 1000}s`;

export const reasons = {
  moveDurationPositive: 'The move needs a duration longer than 0 seconds.',
  moveTooLong: (d: number, len: number) => `A ${s(d)} move does not fit in the ${s(len)} shot. Use a shorter move, or make the shot longer first.`,
  notInShot: (id: string) => `${id} is not in the shot.`,
  ownerMismatch: 'The selected performer must be the owner of that cue.',
  placeNeedsTime: 'Place at playhead needs the shot time. Open the timeline and scrub to a time first.',
  placeOutside: (t: number, len: number) => `Shot time ${s(t)} is outside the shot (after 0s, up to ${s(len)}).`,
  unknownPerformer: (id: string) => `Unknown performer ${id}.`,
  cueExists: (who: string, t: number) => `${who} already has a cue at ${s(t)}.`,
  unknownShot: (id: string) => `Unknown shot ${id}.`,
  noCue: (who: string, cue: string) => `${who} has no cue ${cue}.`,
  timeOutside: (t: number, len: number) => `Time ${s(t)} is outside the shot (0s to ${s(len)}).`,
  startPinned: 'The start cue at 0s is pinned. Its time cannot change.',
  sameTime: (t: number) => `The cue is already at ${s(t)}; nothing to change.`,
  afterPrev: (t: number, prev: number) => `Time ${s(t)} must be after the previous cue at ${s(prev)}.`,
  beforeNext: (t: number, next: number) => `Time ${s(t)} must be before the next cue at ${s(next)}.`,
  firstCueKeep: 'The start cue (0s) is where the performer begins. Delete or move a later cue instead.',
  lastCueKeep: 'The last cue is where the path ends. Delete a cue in the middle, or move this one.',
  nothingToEdit: 'Nothing to change: give a new position or a new time.',
  badPoint: 'That position is not a point on the stage.',
  lengthRange: (lo: number, hi: number) => `The shot length must be between ${s(lo)} and ${s(hi)}.`,
  lengthSame: (len: number) => `The shot is already ${s(len)} long; nothing to change.`,
  lengthCutsCue: (who: string, t: number, len: number) => `${who} has a cue at ${s(t)}, after the new length of ${s(len)}. Move or delete that cue first.`,
  stageFull: (max: number) => `The stage holds at most ${max} performers. Remove one first.`,
  nameTooLong: (max: number) => `A performer name can have at most ${max} characters.`,
  spotTaken: (who: string) => `${who} is standing there. Pick another spot.`,
  offStage: 'That spot is off the stage. Pick a spot on the floor.',
  nameEmpty: 'Type a name for the performer.',
  sameName: (n: string) => `The performer is already called ${n}; nothing to change.`,
  noFreeSpot: 'There is no free spot left on the stage. Remove a performer first.',
  groupNeedsTime: 'Place at playhead needs the shot time. Open the timeline and scrub to a time first.',
  undoNothing: 'Nothing recorded to undo.',
  undoLater: (who: string) => `${who} was edited after this command. Undo the later edit first.`,
  undoGone: (who: string) => `${who} is not on the stage any more, so this cannot be undone.`,
  undoLength: (who: string, t: number, len: number) => `${who} has a cue at ${s(t)}, after the earlier length of ${s(len)}. Move or delete that cue first.`,
  undoLengthLater: 'The shot length was changed again after this. Undo that change first.',
  undoAddedEdited: (who: string) => `${who} was edited after being added. Undo those edits first.`,
  undoNoDetails: 'The performer details were not recorded, so this cannot be undone.',
  undoRenameLater: (who: string) => `${who} was renamed again after this. Undo that rename first.`,
  lookSame: 'The selected performers already look like that; nothing to change.',
  lookLater: (who: string) => `${who}'s look was changed again after this. Undo that change first.`,
} as const;
