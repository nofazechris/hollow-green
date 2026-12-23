import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, findRepos, type Repo } from '../src/check.js';
import { createGitHub } from '../src/github.js';
import { format } from '../src/report.js';

const now = new Date('2026-12-23T12:00:00Z');
const repo = (over: Partial<Repo> = {}): Repo => ({ full_name: 'me/app', default_branch: 'main', private: false, fork: false, archived: false, pushed_at: '2026-12-20T00:00:00Z', ...over });
const run = (created_at: string, conclusion = 'success') => ({ id: 7, run_number: 500, conclusion, created_at, html_url: 'https://github.com/me/app/actions/runs/7' });
const done = [{ id: 9, name: 'sync', conclusion: 'success', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Sync', conclusion: 'success' }] }];

interface World {
  state?: string;
  updated?: string;
  cron?: string;
  yaml?: string | number;
  runs?: ReturnType<typeof run>[];
  jobs?: unknown[];
  log?: string | number;
  workflows?: number;
  issue?: string;
  /** Scheduled runs on record in the time asked about. */
  got?: number;
  /** All runs in that time, and the number of the last run before it. */
  total?: number;
  before?: number;
  edited?: string;
}
/** A pretend GitHub. A number means "answer with this error". Records every request. */
function world(w: World, token: string | null = 't') {
  const calls: { method: string; url: string }[] = [];
  const give = (v: unknown) => (typeof v === 'number' ? new Response('', { status: v }) : new Response(typeof v === 'string' ? v : JSON.stringify(v)));
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url });
    if (url.includes('/commits?')) return give([{ commit: { committer: { date: w.edited ?? '2026-01-01T00:00:00Z' } } }]);
    if (url.includes('created=%3C')) return give({ total_count: 1, workflow_runs: [{ ...run('2026-12-01T00:00:00Z'), run_number: w.before ?? 0 }] });
    if (url.includes('created=%3E')) {
      // As GitHub would: fewer runs fit in a shorter time.
      const from = Date.parse(decodeURIComponent(/created=%3E%3D([^&]+)/.exec(url)![1]!));
      const got = Math.round(((w.got ?? 9999) * (now.getTime() - from)) / (7 * 86_400_000));
      return give({ total_count: url.includes('event=schedule') ? got : (w.total ?? 500), workflow_runs: [run('2026-12-23T09:05:00Z')] });
    }
    if (url.includes('/issues?')) return give(w.issue ? [{ updated_at: w.issue }] : []);
    if (url.includes('/logs')) return give(w.log ?? 'all good');
    if (url.includes('/jobs')) return give({ jobs: w.jobs ?? done });
    if (url.includes('/contents/')) return give(w.yaml ?? `on:\n  schedule:\n    - cron: "${w.cron ?? '0 9 * * *'}"\n`);
    if (url.includes('/runs?')) return give({ workflow_runs: w.runs ?? [run('2026-12-23T09:05:00Z')] });
    if (url.includes('/actions/workflows')) return give(w.workflows ?? { workflows: [{ id: 1, name: 'Sync', path: '.github/workflows/sync.yml', state: w.state ?? 'active', updated_at: w.updated ?? '2026-01-01T00:00:00Z' }] });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  return { gh: createGitHub(token, fake, async () => {}), calls };
}
const kinds = async (w: World, r = repo()) => (await check(world(w).gh, [r], { now })).findings.map((f) => f.kind);

test('a healthy schedule raises nothing', async () => {
  const report = await check(world({}).gh, [repo()], { now });
  assert.deepEqual(report, { repos: 1, jobs: 1, findings: [], headsUp: [], unchecked: [], missedRepos: 0 });
});

test('paused by GitHub', async () => {
  const report = await check(world({ state: 'disabled_inactivity', runs: [run('2026-11-21T23:27:59Z')] }).gh, [repo()], { now });
  assert.deepEqual(report.findings.map((f) => [f.kind, f.fix]), [['stopped', 'gh workflow enable sync.yml -R me/app']]);
  assert.match(report.findings[0]!.message, /31 days ago/);
});

test('switched off by hand is left alone', async () => {
  assert.deepEqual(await kinds({ state: 'disabled_manually', runs: [] }), []);
});

test('late only after two missed runs and a full day', async () => {
  assert.deepEqual(await kinds({ runs: [run('2026-12-18T09:00:00Z')] }), ['late']);
  assert.deepEqual(await kinds({ runs: [run('2026-12-21T09:30:00Z')] }), []);
  assert.deepEqual(await kinds({ cron: '*/10 * * * *', runs: [run('2026-12-22T20:00:00Z')] }), []);
  assert.deepEqual(await kinds({ runs: [] }), ['late']);
});

test('a workflow that was just changed or re-enabled gets time to run', async () => {
  assert.deepEqual(await kinds({ runs: [run('2026-11-01T09:00:00Z')], updated: '2026-12-23T07:00:00Z' }), []);
});

test('failing three times in a row', async () => {
  const bad = run('2026-12-23T09:05:00Z', 'failure');
  assert.deepEqual(await kinds({ runs: [bad, bad, bad] }), ['failing']);
  assert.deepEqual(await kinds({ runs: [bad, bad] }), []);
});

test('green, but every working step was skipped', async () => {
  const steps = (work: string) => [{ id: 9, name: 'sync', conclusion: 'success', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run actions/checkout@v5', conclusion: 'success' }, { name: 'Sync', conclusion: work }] }];
  assert.deepEqual(await kinds({ jobs: steps('skipped') }), ['hollow']);
  assert.deepEqual(await kinds({ jobs: steps('success') }), []);
});

test('green, but the log says it gave up', async () => {
  assert.deepEqual(await kinds({ log: 'APP_URL not set, skipping' }), ['gave-up']);
});

test('gives a heads-up before GitHub may pause a quiet public repository', async () => {
  const headsUp = async (over: Partial<Repo>, w: World = {}) => {
    const report = await check(world(w).gh, [repo(over)], { now });
    assert.deepEqual(report.findings, []); // a warning is not a problem
    return report.headsUp.length;
  };
  const quiet = { pushed_at: '2026-11-01T00:00:00Z' };
  assert.equal(await headsUp(quiet), 1);
  assert.equal(await headsUp({ ...quiet, private: true }), 0);
  assert.equal(await headsUp(quiet, { issue: '2026-12-20T00:00:00Z' }), 0);
  assert.equal(await headsUp({ pushed_at: '2026-08-01T00:00:00Z' }), 0); // past the limit and still running: we can't predict it
});

test('what could not be checked is said out loud', async () => {
  for (const w of [{ workflows: 403 }, { log: 410 }, { yaml: 500 }] as World[]) {
    const report = await check(world(w).gh, [repo()], { now });
    assert.equal(report.unchecked.length, 1, JSON.stringify(w));
    assert.doesNotMatch(format(report, false), /: no problems found\./);
  }
  assert.equal((await check(world({}, null).gh, [repo()], { now })).unchecked.length, 1);
});

test('a workflow whose file is gone, or has no schedule, is not a scheduled job', async () => {
  for (const yaml of [404, 'on: push\n']) assert.equal((await check(world({ yaml }).gh, [repo()], { now })).jobs, 0);
});

test('only ever reads, and only from GitHub', async () => {
  const w = world({ log: 'APP_URL not set, skipping' });
  await check(w.gh, [repo()], { now });
  assert.ok(w.calls.length >= 5);
  assert.ok(w.calls.every((c) => c.method === 'GET' && c.url.startsWith('https://api.github.com/')));
});

test('skips forks and archived repositories, and follows pages', async () => {
  const list = [...Array.from({ length: 99 }, (_, i) => repo({ full_name: `me/r${i}` })), repo({ fork: true })];
  const fake = (async (url: string) => {
    if (url.endsWith('/user')) return new Response('{"login":"me"}');
    return new Response(JSON.stringify(url.endsWith('&page=1') ? list : [repo({ archived: true }), repo({ full_name: 'me/last' })]));
  }) as unknown as typeof fetch;
  const repos = await findRepos(createGitHub('t', fake), null);
  assert.equal(repos.length, 100);
  assert.equal(repos.at(-1)!.full_name, 'me/last');
});

test('a dropped connection is tried again', async () => {
  let n = 0;
  const shaky = (async () => {
    if (++n < 3) throw new TypeError('fetch failed');
    return new Response('{"ok":true}');
  }) as unknown as typeof fetch;
  assert.deepEqual(await createGitHub('t', shaky, async () => {}).json('/x'), { ok: true });
});

test('with no connection it stops quickly and never says all is well', async () => {
  let calls = 0;
  const dead = (async () => {
    calls++;
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  const repos = Array.from({ length: 50 }, (_, i) => repo({ full_name: `me/r${i}` }));
  const report = await check(createGitHub('t', dead, async () => {}), repos, { now });
  assert.equal(report.missedRepos, 50);
  assert.ok(calls < 40, `${calls} calls`);
  assert.match(format(report, false), /and 47 more: could not reach GitHub\n\nLooked at 0 scheduled workflows in 0 repositories: no problems found in what could be checked/);
});

test('a clear “no” from GitHub is not repeated', async () => {
  let calls = 0;
  const no = (async () => (calls++, new Response('', { status: 404 }))) as unknown as typeof fetch;
  await assert.rejects(createGitHub('t', no, async () => {}).json('/x'), /not found/);
  assert.equal(calls, 1);
});

test('counts the runs GitHub skipped', async () => {
  const report = await check(world({ cron: '*/10 * * * *', got: 34 }).gh, [repo()], { now });
  assert.deepEqual(report.findings.map((f) => f.kind), ['missing']);
  assert.match(report.findings[0]!.message, /^In the last 7 days it was due to run 1,008 times\. GitHub ran it 34 times \(3%\)\.$/);
});

test('a few skipped runs are normal, and rare schedules are not judged', async () => {
  assert.deepEqual(await kinds({ cron: '0 * * * *', got: 100 }), []); // 168 due
  assert.deepEqual(await kinds({ got: 5 }), []); // daily, 7 due
  assert.deepEqual(await kinds({ cron: '0 9 * * 1', got: 0 }), []);
  assert.deepEqual(await kinds({ cron: '*/5 * * * *', got: 1000 }), []); // GitHub stops counting at 1,000
});

test('does not blame GitHub for runs due before the schedule was changed', async () => {
  assert.deepEqual(await kinds({ cron: '*/10 * * * *', got: 34, edited: '2026-12-22T12:00:00Z' }), []);
  assert.deepEqual(await kinds({ cron: '*/10 * * * *', got: 34, updated: '2026-12-22T12:00:00Z' }), []);
  assert.deepEqual(await kinds({ runs: [run('2026-12-18T09:00:00Z')], edited: '2026-12-23T07:00:00Z' }), []);
  const report = await check(world({ cron: '*/10 * * * *', got: 34, edited: '2026-12-20T12:00:00Z' }).gh, [repo()], { now });
  assert.match(report.findings[0]!.message, /last 3 days it was due to run 432 times\. GitHub ran it 15 times/);
});

test('says so when deleted runs make counting impossible', async () => {
  const report = await check(world({ cron: '*/10 * * * *', got: 34, total: 40, before: 100 }).gh, [repo()], { now });
  assert.deepEqual(report.findings, []);
  assert.match(report.unchecked[0]!.why, /deleted/);
});

test('looks at every workflow, however many there are', async () => {
  const { gh } = world({});
  const all = Array.from({ length: 130 }, (_, id) => ({ id, name: `w${id}`, path: `.github/workflows/w${id}.yml`, state: 'active', updated_at: '2026-01-01T00:00:00Z' }));
  const many = { ...gh, json: (async (path: string) => (path.includes('/actions/workflows?') ? { workflows: path.endsWith('&page=1') ? all.slice(0, 100) : all.slice(100) } : gh.json(path))) as typeof gh.json };
  assert.equal((await check(many, [repo()], { now })).jobs, 130);
});
