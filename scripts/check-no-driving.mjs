import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * T-401 / production-bar section 2: a user-task spec drives the app with real pointer and keyboard input only.
 * `window.__dc` is read-only (it has no dispatcher); this check also fails a spec that uses page.evaluate-style
 * calls to do what a user does: dispatch, select, set time, place, click, type, or seed storage. Controls are found by
 * visible text, role or label, so `data-testid` locators fail too.
 *
 * Scope: e2e/task-*.spec.ts (and the shared RTS suite task-rts-shared.ts), first-run.spec.ts, first-run-rts.spec.ts, keyboard-walk.spec.ts,
 * keyboard-walk-rts.spec.ts (keyboard only), a11y-rts.spec.ts, viewport-rts.spec.ts and rts-gates.spec.ts.
 * shortcut: a text heuristic over the argument text of evaluate-style calls, not an AST. Upgrade when a spec needs a
 * legitimate in-page call that trips a pattern (narrow the spec, never loosen a pattern).
 */
const EVAL_CALLS = ['evaluate', 'evaluateHandle', 'waitForFunction', 'addInitScript', '$eval', '$$eval', 'exposeFunction', 'exposeBinding'];

/** Probe method names that would drive (word-bounded: `selection()` is a read, `select()` is not). */
const VERBS = '(?:dispatch|select|set|seek|scrub|place|arm|issue|run|execute|command|submit|add|remove|move|delete|undo|redo|reset|click|play|pause|type|assign|reinforce|build|train|research|cast|harvest|attack|rally|resign|start|load|save|resume|advance|step|tick|fastForward|speed|spawn|kill|teleport)(?:[A-Z_]\\w*)?';

/** In-page calls and writes that stand in for user input. */
const DRIVING = [
  [new RegExp(`__dc\\s*(?:\\?\\.|\\.)\\s*${VERBS}\\s*\\(`), '__dc method that drives'],
  // a method called on what a probe returned (`__dc.rts().advance(...)`): probes return plain data, so this would be a driving hook
  [new RegExp(`__dc\\s*(?:\\?\\.|\\.)\\s*\\w+\\s*\\([^)]*\\)\\s*(?:\\?\\.|\\.)\\s*${VERBS}\\s*\\(`), '__dc result method that drives'],
  [/__dc\s*(?:\?\.|\.)?\s*(?:\[[^\]]*\]|\w+)\s*=[^=]/, 'assignment to __dc'],
  [/\.dispatchEvent\s*\(/, 'dispatchEvent'],
  [/new\s+(?:Mouse|Pointer|Keyboard|Input|Wheel|Touch|Drag|Focus)Event\b/, 'synthetic DOM event'],
  [/\.(?:click|focus|blur|select|requestSubmit|submit|scrollIntoView)\s*\(/, 'in-page click/focus/select/submit'],
  [/\.value\s*=[^=]/, 'in-page value write'],
  [/\blocalStorage\s*\.\s*(?:setItem|removeItem|clear)\s*\(|\blocalStorage\s*\[[^\]]*\]\s*=[^=]/, 'localStorage write'],
  [/\bsessionStorage\s*\.\s*(?:setItem|removeItem|clear)\s*\(/, 'sessionStorage write'],
];

/** Whole-file patterns (outside evaluate). */
const FILE_WIDE = [
  [/\bgetByTestId\s*\(/, 'getByTestId (find controls by visible text, role or label)'],
  [/\bdata-testid\b/, 'data-testid selector'],
];

/** The user-task specs and their shared RTS suite, the first-run specs, and the keyboard, axe and window-size specs of the RTS vertical. */
const USER_SPEC = /^(?:task-.*\.spec\.ts|task-rts-shared\.ts|first-run(?:-rts)?\.spec\.ts|keyboard-walk(?:-rts)?\.spec\.ts|a11y-rts\.spec\.ts|viewport-rts\.spec\.ts|rts-gates\.spec\.ts)$/;

/** keyboard-walk.spec.ts is stricter: no pointer and no locator action that is not a key press (T-424). */
const KEYBOARD_ONLY = [
  [/\bpage\.mouse\b|\bmouse\.(?:click|move|down|up|wheel)\s*\(/, 'mouse input in a keyboard-only spec'],
  [/(?<!keyboard)\.(?:click|dblclick|hover|tap|dragTo|fill|check|uncheck|selectOption|setChecked|setInputFiles|clear|press|type)\s*\(/, 'locator action in a keyboard-only spec (use page.keyboard)'],
];

/** Argument text of every `.<call>(...)` in src: [{call, text, index}] (balanced parentheses, string-aware). */
export function evalBodies(src) {
  const out = [];
  const re = new RegExp(`\\.(${EVAL_CALLS.map((c) => c.replace(/\$/g, '\\$')).join('|')})\\s*(?:<[^>(]*>)?\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    let depth = 1;
    let quote = null;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    out.push({ call: m[1], text: src.slice(re.lastIndex, i - 1), index: m.index });
  }
  return out;
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/** Violations in one spec's source: [{file, line, rule, text}]. */
export function checkSource(src, file = 'spec.ts') {
  const found = [];
  for (const b of evalBodies(src)) {
    // `read(page, fn)` helpers pass the function as a string: `f.toString()` is not scanned, the callers' arrow bodies are (see below).
    for (const [re, rule] of DRIVING) {
      const hit = re.exec(b.text);
      if (hit) found.push({ file, line: lineOf(src, b.index), rule: `${b.call}: ${rule}`, text: hit[0].slice(0, 80) });
    }
  }
  // Probe-reading helpers take an arrow `(p) => p.method()`: scan those bodies for driving probe methods too.
  const probeArrow = /\b(?:read|dc|probe)\s*\(\s*page\s*,\s*\(\s*\w+\s*\)\s*=>\s*/g;
  let pm;
  while ((pm = probeArrow.exec(src))) {
    const text = src.slice(pm.index, pm.index + 240).split('\n')[0];
    const call = new RegExp(`\\b\\w+\\.${VERBS}\\s*\\(`).exec(text.slice(pm[0].length));
    if (call) found.push({ file, line: lineOf(src, pm.index), rule: 'probe helper calls a driving method', text: call[0] });
  }
  for (const [re, rule] of FILE_WIDE) {
    const g = new RegExp(re.source, 'g');
    let hit;
    while ((hit = g.exec(src))) found.push({ file, line: lineOf(src, hit.index), rule, text: hit[0] });
  }
  if (/keyboard-walk(?:-rts)?\.spec\.ts$/.test(file)) {
    for (const [re, rule] of KEYBOARD_ONLY) {
      const g = new RegExp(re.source, 'g');
      let hit;
      while ((hit = g.exec(src))) found.push({ file, line: lineOf(src, hit.index), rule, text: hit[0] });
    }
  }
  return found;
}

export const isUserSpec = (name) => USER_SPEC.test(name);

export function check(root) {
  const dir = join(root, 'e2e');
  const found = [];
  for (const name of readdirSync(dir).filter(isUserSpec)) {
    const file = relative(root, join(dir, name));
    found.push(...checkSource(readFileSync(join(dir, name), 'utf8'), file));
  }
  return found;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2] ?? join(import.meta.dirname, '..');
  const found = check(root);
  for (const v of found) console.error(`${v.file}:${v.line}  ${v.rule}  (${v.text})`);
  console.log(found.length ? `check-no-driving: ${found.length} violation(s)` : 'check-no-driving: ok');
  process.exit(found.length ? 1 : 0);
}
