import type { FindingKind, Report } from './check.js';

const TITLES: Record<FindingKind, string> = {
  stopped: 'STOPPED',
  late: 'NOT RUNNING',
  missing: 'RUNS MISSING',
  failing: 'FAILING',
  hollow: 'GREEN BUT EMPTY',
  'gave-up': 'GREEN BUT GAVE UP',
  'may-pause': 'MAY STOP SOON',
};

/** Names and log lines come from other people: never let them move the cursor or hide text in the reader's terminal. */
export const printable = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');

export function format(report: Report, colour: boolean): string {
  const paint = (code: number, s: string) => (colour ? `\u001b[${code}m${s}\u001b[0m` : s);
  const out: string[] = [];
  for (const f of [...report.findings, ...report.headsUp]) {
    out.push(
      `${paint(f.kind === 'may-pause' ? 33 : 31, TITLES[f.kind])}  ${paint(1, `${printable(f.repo)} › ${printable(f.workflow)}`)}`,
      `  ${printable(f.message)}`,
      `  ${paint(36, 'Fix:')} ${printable(f.fix)}`,
      `  ${paint(2, printable(f.url))}`,
      '',
    );
  }
  if (report.unchecked.length) {
    out.push(paint(33, 'Not fully checked'));
    const byReason = Map.groupBy(report.unchecked, (u) => u.why);
    for (const [why, all] of byReason) {
      const rest = all.length - 3;
      out.push(`  ${all.slice(0, 3).map((u) => printable(u.where)).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}: ${printable(why)}`);
    }
    out.push('');
  }
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const looked = `Looked at ${count(report.jobs, 'scheduled workflow')} in ${count(report.repos - report.missedRepos, 'repository', 'repositories')}`;
  const n = report.findings.length;
  out.push(n ? `${looked}: ${paint(31, count(n, 'problem'))}.` : report.unchecked.length ? `${looked}: no problems found in what could be checked.` : `${looked}: ${paint(32, 'no problems found')}.`);
  return out.join('\n');
}
