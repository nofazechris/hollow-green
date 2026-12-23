import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countFires, parseCron } from '../src/cron.js';
import { findSkipNote } from '../src/log.js';
import { printable } from '../src/report.js';
import { findSchedules } from '../src/workflow.js';

const fires = (cron: string, from: string, to: string) => countFires([parseCron(cron)!], new Date(from), new Date(to));

test('cron: counts when a schedule should have fired', () => {
  assert.equal(fires('*/10 * * * *', '2026-12-01T00:00:00Z', '2026-12-01T01:00:00Z'), 6);
  assert.equal(fires('0 9 * * *', '2026-12-01T09:00:00Z', '2026-12-04T09:00:00Z'), 3);
  assert.equal(fires('15 4,5 * * MON-FRI', '2026-12-05T00:00:00Z', '2026-12-08T00:00:00Z'), 2); // Sat, Sun, Mon
  assert.equal(fires('0 0 1 JAN *', '2026-01-02T00:00:00Z', '2026-12-31T00:00:00Z'), 0);
  assert.equal(fires('0 0 * * 7', '2026-12-05T12:00:00Z', '2026-12-06T12:00:00Z'), 1); // 7 is Sunday too
});

test('cron: either day field is enough when both are restricted', () => {
  assert.equal(fires('0 0 13 * FRI', '2026-12-10T12:00:00Z', '2026-12-13T12:00:00Z'), 2); // Fri 11th, Sun 13th
});

test('cron: refuses what it does not understand', () => {
  for (const bad of ['', '* * * *', '60 * * * *', '*/0 * * * *', '5-1 * * * *', '@daily', '1/2/3 * * * *', '* * * FOO *']) assert.equal(parseCron(bad), null, bad);
});

test('workflow: finds only the crons under schedule', () => {
  assert.deepEqual(findSchedules('on:\n  schedule:\n    - cron: "*/10 * * * *" # often\n    # - cron: "1 1 1 1 1"\n    - cron: \'0 9 * * 1\'\n      timezone: Africa/Lagos\n  push:\njobs: {}'), ['*/10 * * * *', '0 9 * * 1']);
  assert.deepEqual(findSchedules('on:\n  schedule:\n  - cron: 0 0 * * *\n  workflow_dispatch: {}'), ['0 0 * * *']);
  assert.deepEqual(findSchedules('on:\n  schedule: [{cron: "0 1 * * *"}]\n'), ['0 1 * * *']);
  assert.deepEqual(findSchedules('on: push\njobs:\n  schedule:\n    steps:\n      - run: echo hi\n'), []);
  assert.deepEqual(findSchedules('on: push\njobs:\n  a:\n    steps:\n      - with:\n          cron: "0 0 * * *"\n'), []);
});

const log = (...lines: string[]) => lines.map((l) => `2026-12-23T07:43:14.5422597Z ${l}`).join('\n');
const step = (env: string[], ...output: string[]) => log('##[group]Run x', '\u001b[36;1mecho "APP_URL not set, skipping"\u001b[0m', 'shell: bash', 'env:', ...env, '##[endgroup]', ...output);

test('log: hears a job say it gave up, and names the empty setting', () => {
  assert.deepEqual(findSkipNote(step(['  APP_URL: ', '  OTHER: '], 'APP_URL secret not set — skipping.')), { line: 'APP_URL secret not set — skipping.', empty: ['APP_URL'] });
  assert.equal(findSkipNote(step([], '##[warning]No API key, exiting'))?.line, 'No API key, exiting');
});

test('log: a script that only contains the message has not said it', () => {
  assert.equal(findSkipNote(step(['  APP_URL: ***'], 'synced 12 rows')), null);
});

test('log: ordinary output is not a confession', () => {
  for (const line of ['Skipping cache, not found', 'No new tokens, skipping', 'CODECOV_TOKEN is not set', 'nothing to do', 'Token not found: skipping', '3 passed, 1 skipped', 'warning: MISSING_DOCS lint']) assert.equal(findSkipNote(step([], line)), null, line);
});

test('report: other people’s text cannot drive the terminal', () => {
  assert.equal(printable('a\u001b[2Jb\rc\u202ed'), 'a[2Jbcd');
  assert.equal(findSkipNote(step([], 'APP_URL not set, \u001b]0; \u0007skipping'))?.line, 'APP_URL not set, ]0; skipping');
});
