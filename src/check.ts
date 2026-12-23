import { countFires, parseCron, type Cron } from './cron.js';
import { GitHubError, type GitHub } from './github.js';
import { findSkipNote } from './log.js';
import { findSchedules } from './workflow.js';

export type FindingKind = 'stopped' | 'late' | 'missing' | 'failing' | 'hollow' | 'gave-up' | 'may-pause';

export interface Finding {
  kind: FindingKind;
  repo: string;
  workflow: string;
  message: string;
  /** What to do about it. */
  fix: string;
  url: string;
}

export interface Report {
  repos: number;
  /** Scheduled workflows looked at. */
  jobs: number;
  findings: Finding[];
  /** Fine today, but likely to stop soon. Not counted as problems. */
  headsUp: Finding[];
  /** Things that could not be checked, so silence is never mistaken for "all good". */
  unchecked: { where: string; why: string }[];
  /** Repositories that could not be looked at in any way. */
  missedRepos: number;
}

export interface Repo {
  full_name: string;
  default_branch: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  disabled?: boolean;
  pushed_at: string | null;
}
interface Workflow {
  id: number;
  name: string;
  path: string;
  state: string;
  updated_at: string;
}
interface Run {
  id: number;
  run_number: number;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}
interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
}

export interface Options {
  now?: Date;
  /** Read job logs (needs a token). */
  logs?: boolean;
}

const DAY = 86_400_000;
const PAUSE_AFTER_DAYS = 60;
const WARN_FROM_DAYS = 45;
/** Missed runs are counted over the last week, and only once there is enough of it to be fair. */
const COUNT_DAYS = 7;
const COUNT_FROM_DAYS = 2;
const COUNT_FROM_FIRES = 6;
/** GitHub stops counting search results here. */
const COUNT_LIMIT = 1000;
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
/** Steps GitHub adds itself, and ones that only prepare the machine. On their own they achieve nothing. */
const PREPARATION = /^(?:Set up job|Complete job|Set up runner|Initialize containers|Stop containers|Pre |Post |(?:Run )?actions\/(?:checkout|setup-|cache))/;

/** "today", "1 day ago", "31 days ago" */
const ago = (now: Date, then: string) => {
  const n = days(now.getTime() - Date.parse(then));
  return n < 1 ? 'less than a day ago' : `${plural(n, 'day')} ago`;
};
const days = (ms: number) => Math.floor(ms / DAY);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const reason = (e: unknown) => {
  if (e instanceof GitHubError) return e.message;
  throw e;
};

/** Run `work` over `items`, a few at a time. */
async function each<T>(items: T[], work: (item: T) => Promise<void>, atOnce = 12): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

async function pages<T>(gh: GitHub, path: string, key?: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const body = await gh.json<T[] | Record<string, T[]>>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const batch = Array.isArray(body) ? body : body[key!]!;
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** The repositories a target means: nothing (yours), an owner, or one `owner/repo`. */
export async function findRepos(gh: GitHub, target: string | null): Promise<Repo[]> {
  if (target?.includes('/')) return [await gh.json<Repo>(`/repos/${target}`)];
  const me = gh.signedIn ? (await gh.json<{ login: string }>('/user').catch(() => null))?.login : undefined;
  let repos: Repo[];
  if (!target || target.toLowerCase() === me?.toLowerCase()) {
    repos = await pages<Repo>(gh, '/user/repos?affiliation=owner');
  } else {
    const { type } = await gh.json<{ type: string }>(`/users/${target}`);
    repos = await pages<Repo>(gh, `/${type === 'Organization' ? 'orgs' : 'users'}/${target}/repos`);
  }
  // Schedules don't run in archived repositories, and are off by default in forks.
  return repos.filter((r) => !r.archived && !r.disabled && !r.fork);
}

function isHollow(jobs: Job[]): boolean {
  const steps = jobs.filter((j) => j.conclusion !== 'skipped').flatMap((j) => j.steps ?? []);
  const own = steps.filter((s) => !PREPARATION.test(s.name));
  const skipped = own.some((s) => s.conclusion === 'skipped') || jobs.some((j) => j.conclusion === 'skipped');
  return skipped && own.every((s) => s.conclusion === 'skipped');
}

export async function check(gh: GitHub, repos: Repo[], options: Options = {}): Promise<Report> {
  const now = options.now ?? new Date();
  const readLogs = (options.logs ?? true) && gh.signedIn;
  const report: Report = { repos: repos.length, jobs: 0, findings: [], headsUp: [], unchecked: [], missedRepos: 0 };

  const found: { repo: Repo; w: Workflow }[] = [];
  await each(repos, async (repo) => {
    let workflows: Workflow[];
    try {
      workflows = await pages<Workflow>(gh, `/repos/${repo.full_name}/actions/workflows`, 'workflows');
    } catch (e) {
      report.unchecked.push({ where: repo.full_name, why: reason(e) });
      report.missedRepos++;
      return;
    }
    // Switched off by hand is a decision, not a problem. "dynamic/…" ones belong to GitHub.
    for (const w of workflows) {
      if (w.path.startsWith('.github/workflows/') && (w.state === 'active' || w.state === 'disabled_inactivity')) found.push({ repo, w });
    }
  });
  await each(found, async ({ repo, w }) => {
    try {
      await checkWorkflow(repo, w);
    } catch (e) {
      report.unchecked.push({ where: `${repo.full_name} › ${w.name}`, why: reason(e) });
    }
  });

  const order: FindingKind[] = ['stopped', 'failing', 'late', 'missing', 'hollow', 'gave-up', 'may-pause'];
  report.findings.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.repo.localeCompare(b.repo) || a.workflow.localeCompare(b.workflow));
  return report;

  async function checkWorkflow(repo: Repo, w: Workflow): Promise<void> {
    const base = `/repos/${repo.full_name}`;
    const file = w.path.split('/').pop()!;
    const page = `https://github.com/${repo.full_name}/actions/workflows/${encodeURIComponent(file)}`;
    const add = (kind: FindingKind, message: string, fix: string, url = page) => report.findings.push({ kind, repo: repo.full_name, workflow: w.name, message, fix, url });

    let yaml: string;
    try {
      yaml = await gh.text(`${base}/contents/${w.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(repo.default_branch)}`);
    } catch (e) {
      // GitHub keeps listing workflows whose file was deleted, or only ever lived on another branch.
      if (e instanceof GitHubError && e.status === 404) return;
      throw e;
    }
    const schedules = findSchedules(yaml);
    if (schedules.length === 0) return;
    report.jobs++;

    const { workflow_runs: runs } = await gh.json<{ workflow_runs: Run[] }>(`${base}/actions/workflows/${w.id}/runs?event=schedule&status=completed&per_page=5`);
    const last = runs[0];

    if (w.state === 'disabled_inactivity') {
      const since = last ? `It last ran ${ago(now, last.created_at)}.` : 'GitHub no longer has any scheduled runs of it on record.';
      add('stopped', `GitHub paused this schedule because the repository was inactive for ${PAUSE_AFTER_DAYS} days. ${since}`, `gh workflow enable ${file} -R ${repo.full_name}`);
    } else {
      const crons = schedules.map(parseCron);
      if (crons.some((c) => c === null)) report.unchecked.push({ where: `${repo.full_name} › ${w.name}`, why: 'could not read its cron line, so lateness was not checked' });
      // Changing or re-enabling a workflow restarts the clock. GitHub often delays runs and schedules may name a time zone, so
      // it takes two missed runs, and a full day, before this counts as late.
      const known = crons.filter((c): c is Cron => c !== null);
      const isLate = (since: number) => countFires(known, new Date(Math.max(last ? Date.parse(last.created_at) : 0, since)), new Date(now.getTime() - DAY), 2) >= 2;
      const touched = Date.parse(w.updated_at);
      if (isLate(touched) && isLate(Math.max(touched, await lastEdit(repo, w)))) {
        const seen = last ? `The last scheduled run was ${ago(now, last.created_at)}` : 'It has never run on its schedule';
        add('late', `${seen}, but it is set to “${schedules.join('”, “')}”.`, 'Open the workflow and check that Actions is allowed and the cron line is what you meant.');
      } else if (last && known.length === crons.length) {
        await countMissing(repo, w, known, touched, add);
      }
      // GitHub doesn't say exactly what counts as activity. Quiet for longer than the limit and still running means that
      // something we can't see counted, so there is nothing useful to predict.
      const idle = days(now.getTime() - (await lastActivity(repo, w)));
      if (!repo.private && idle >= WARN_FROM_DAYS && idle < PAUSE_AFTER_DAYS) {
        report.headsUp.push({
          kind: 'may-pause',
          repo: repo.full_name,
          workflow: w.name,
          message: `This repository has been quiet for ${plural(idle, 'day')}. GitHub pauses schedules in public repositories after ${PAUSE_AFTER_DAYS} days without activity, so this one may stop in about ${plural(PAUSE_AFTER_DAYS - idle, 'day')}.`,
          fix: 'Push a commit before then.',
          url: page,
        });
      }
    }

    if (runs.length >= 3 && runs.slice(0, 3).every((r) => FAILED.has(r.conclusion ?? ''))) {
      add('failing', 'The last 3 scheduled runs all failed.', 'Open the latest run to see why.', last!.html_url);
    }
    if (last?.conclusion === 'success') await lookInside(repo, w, runs, add);
  }

  /** When the workflow file last changed. GitHub's own `updated_at` does not move when only the cron line is edited. */
  async function lastEdit(repo: Repo, w: Workflow): Promise<number> {
    const [commit] = await gh.json<{ commit: { committer: { date: string } } }[]>(`/repos/${repo.full_name}/commits?path=${encodeURIComponent(w.path)}&sha=${encodeURIComponent(repo.default_branch)}&per_page=1`);
    return commit ? Date.parse(commit.commit.committer.date) : 0;
  }

  /** GitHub drops scheduled runs when it is busy and says nothing. Compare what the schedule asked for with what it got. */
  async function countMissing(repo: Repo, w: Workflow, crons: Cron[], touched: number, add: (kind: FindingKind, message: string, fix: string) => void): Promise<void> {
    const list = (filter: string) => gh.json<{ total_count: number; workflow_runs: Run[] }>(`/repos/${repo.full_name}/actions/workflows/${w.id}/runs?${filter}&per_page=1`);
    const at = (ms: number) => encodeURIComponent(new Date(ms).toISOString().slice(0, 19) + 'Z');
    const compare = async (from: number) => {
      const asked = countFires(crons, new Date(from), now);
      if (now.getTime() - from < COUNT_FROM_DAYS * DAY || asked < COUNT_FROM_FIRES) return null;
      const got = (await list(`event=schedule&created=%3E%3D${at(from)}`)).total_count;
      return got < COUNT_LIMIT && got < asked / 2 ? { asked, got } : null;
    };
    const week = Math.max(now.getTime() - COUNT_DAYS * DAY, touched);
    if (!(await compare(week))) return;
    const from = Math.max(week, await lastEdit(repo, w));
    const result = await compare(from);
    if (!result) return;

    // Some projects delete old runs. Runs are numbered one by one, so a gap in the numbers gives that away.
    const [inside, before] = await Promise.all([list(`created=%3E%3D${at(from)}`), list(`created=%3C${at(from)}`)]);
    const numbered = (inside.workflow_runs[0]?.run_number ?? 0) - (before.workflow_runs[0]?.run_number ?? 0);
    if (numbered > inside.total_count) {
      report.unchecked.push({ where: `${repo.full_name} › ${w.name}`, why: 'some of its runs were deleted, so missed runs could not be counted' });
      return;
    }
    const { asked, got } = result;
    const share = Math.round((100 * got) / asked);
    add(
      'missing',
      `In the last ${plural(Math.round((now.getTime() - from) / DAY), 'day')} it was due to run ${asked.toLocaleString('en')} times. GitHub ran it ${got === 1 ? 'once' : `${got.toLocaleString('en')} times`} (${share < 1 ? 'under 1' : share}%).`,
      'GitHub delays and drops scheduled runs when it is busy. If the timing matters, add `workflow_dispatch` and start it from an outside scheduler.',
    );
  }

  /** The latest sign of life: a push, an issue or pull request, or a change to the workflow itself. */
  async function lastActivity(repo: Repo, w: Workflow): Promise<number> {
    const known = Math.max(Date.parse(w.updated_at), repo.pushed_at ? Date.parse(repo.pushed_at) : 0);
    if (repo.private || days(now.getTime() - known) < WARN_FROM_DAYS) return known;
    const issues = await gh.json<{ updated_at: string }[]>(`/repos/${repo.full_name}/issues?state=all&sort=updated&per_page=1`).catch(() => []);
    return Math.max(known, issues[0] ? Date.parse(issues[0].updated_at) : 0);
  }

  async function lookInside(repo: Repo, w: Workflow, runs: Run[], add: (kind: FindingKind, message: string, fix: string, url?: string) => void): Promise<void> {
    const run = runs[0]!;
    const { jobs } = await gh.json<{ jobs: Job[] }>(`/repos/${repo.full_name}/actions/runs/${run.id}/jobs?per_page=100`);
    if (isHollow(jobs)) {
      add('hollow', 'The last scheduled run is green, but every step that does any work was skipped.', 'Check the `if:` conditions in this workflow.', run.html_url);
      return;
    }
    if (!readLogs) {
      report.unchecked.push({ where: `${repo.full_name} › ${w.name}`, why: 'its log was not read' });
      return;
    }
    for (const job of jobs.filter((j) => j.conclusion === 'success')) {
      let log: string;
      try {
        log = await gh.text(`/repos/${repo.full_name}/actions/jobs/${job.id}/logs`);
      } catch (e) {
        report.unchecked.push({ where: `${repo.full_name} › ${w.name}`, why: `could not read the log of “${job.name}”: ${reason(e)}` });
        continue;
      }
      const note = findSkipNote(log);
      if (note) {
        const fix = note.empty.length ? `Set ${note.empty.join(', ')} under Settings → Secrets and variables → Actions.` : 'Add the missing setting, or make the step fail when it is missing.';
        add('gave-up', `The last scheduled run is green, but it said: “${note.line}”`, fix, run.html_url);
        return;
      }
    }
  }
}
