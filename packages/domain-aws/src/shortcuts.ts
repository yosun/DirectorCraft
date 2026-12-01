import type { CommandShortcut } from '@directorcraft/surface';
import { ID } from './ids';

/** Typed phrase "reinforce barracks to N" (labeled "command shortcuts", not AI). Same dispatcher as the command card. */
export const reinforceShortcut: CommandShortcut = {
  id: 'aws-reinforce',
  examples: ['reinforce barracks to 3'],
  parse: (text) => {
    const m = /^\s*reinforce\s+(?:the\s+)?barracks\s+to\s+(\d+)\s*$/i.exec(text);
    if (!m) return null;
    return { ok: true, command: { domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], args: { size: Number(m[1]) } } };
  },
};

/** Typed phrase "scale in barracks to N" removes units down to N (N >= 1). Same dispatcher as the command card. */
export const scaleInShortcut: CommandShortcut = {
  id: 'aws-scale-in',
  examples: ['scale in barracks to 1'],
  parse: (text) => {
    const m = /^\s*scale\s+in\s+(?:the\s+)?barracks\s+to\s+(\d+)\s*$/i.exec(text);
    if (!m) return null;
    return { ok: true, command: { domain: 'aws', capability: 'scale-in', entityIds: [ID.asg], args: { size: Number(m[1]) } } };
  },
};
