export interface SkipNote {
  /** The line the job printed. */
  line: string;
  /** Settings named in that line which were empty when the step ran. */
  empty: string[];
}

const SETTING = /\b(?:secrets?|tokens?|api[ _-]?keys?|passwords?|credentials?|webhooks?|env(?:ironment)? var(?:iable)?s?)\b/i;
const SETTING_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const MISSING = /\b(?:not (?:been )?(?:set|configured|provided|defined)|(?:is|are) (?:empty|undefined)|(?:isn|aren)['’]t (?:set|configured|defined)|missing|unset|no (?:secrets?|api[ _-]?keys?|credentials?|webhooks?))\b/i;
const GAVE_UP = /\b(?:skip(?:s|ped|ping)?|nothing to do|exiting|not running|won['’]t run|no-?op|bailing|aborting)\b/i;

const clean = (line: string) =>
  line
    .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, '')
    // Colours first, then anything else that could drive the reader's terminal.
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/**
 * Look for a job saying that it gave up because a setting was missing ("APP_URL not set, skipping").
 *
 * GitHub prints each step's script and environment inside a `##[group]` before running it. Those lines are not output: a
 * script that merely contains such a message has not said it.
 */
export function findSkipNote(log: string): SkipNote | null {
  let inGroup = false;
  let inEnv = false;
  let empty: string[] = [];
  for (const raw of log.split('\n')) {
    const line = clean(raw);
    if (line.startsWith('##[group]')) {
      inGroup = true;
      inEnv = false;
      empty = [];
    } else if (line.startsWith('##[endgroup]')) {
      inGroup = false;
    } else if (inGroup) {
      if (line === 'env:') inEnv = true;
      const name = inEnv ? /^ {2}([A-Za-z_]\w*):\s*$/.exec(line)?.[1] : undefined;
      if (name) empty.push(name);
    } else if (GAVE_UP.test(line) && MISSING.test(line) && (SETTING.test(line) || SETTING_NAME.test(line))) {
      const text = line.replace(/^##\[(?:warning|notice|debug)\]/, '').trim();
      return { line: text.length > 160 ? `${text.slice(0, 159)}…` : text, empty: empty.filter((n) => new RegExp(`\\b${n}\\b`).test(line)) };
    }
  }
  return null;
}
