#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, findRepos } from './check.js';
import { createGitHub, GitHubError } from './github.js';
import { format, printable } from './report.js';

const HELP = `hollow-green: find scheduled GitHub Actions that quietly stopped, skip runs, or pass without doing anything.

Usage
  hollow-green                 check all your repositories
  hollow-green <owner>         check a person's or organisation's repositories
  hollow-green <owner>/<repo>  check one repository

Options
  --json      print the result as JSON
  --no-logs   don't read job logs
  --version   print the version
  --help      print this

It signs in with GH_TOKEN, GITHUB_TOKEN or the GitHub CLI (gh auth login), and only ever reads.
Exit code: 0 no problems, 1 problems found, 2 could not check everything.`;

function findToken(): string | null {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, 'no-logs': { type: 'boolean' }, version: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    console.log((JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version);
    return 0;
  }
  const target = positionals[0] ?? null;
  if (positionals.length > 1 || (target !== null && !/^[\w.-]+(?:\/[\w.-]+)?$/.test(target))) throw new Error('Give one owner, or one owner/repo. See --help.');
  const token = findToken();
  if (!token && !target) throw new Error('Sign in first with "gh auth login" or set GH_TOKEN, or name a public owner or repository.');

  const gh = createGitHub(token);
  const waiting = process.stderr.isTTY && !values.json;
  if (waiting) process.stderr.write('Checking…');
  try {
    const report = await check(gh, await findRepos(gh, target), { logs: !values['no-logs'] });
    if (waiting) process.stderr.write('\r\u001b[K');
    console.log(values.json ? JSON.stringify(report, null, 2) : format(report, Boolean(process.stdout.isTTY) && !process.env.NO_COLOR));
    // Not having looked is not the same as finding nothing.
    return report.findings.length ? 1 : report.missedRepos ? 2 : 0;
  } catch (e) {
    if (waiting) process.stderr.write('\r\u001b[K');
    throw e instanceof GitHubError && target ? new Error(`${target}: ${e.message}`) : e;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(`hollow-green: ${printable(e instanceof Error ? e.message : String(e))}`);
    process.exitCode = 2;
  },
);
