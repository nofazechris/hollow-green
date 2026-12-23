# hollow-green

**Find scheduled GitHub Actions that quietly stopped, skip runs, or pass without doing anything.**

```sh
npx github:nofazechris/hollow-green
```

```
GREEN BUT GAVE UP  nofazechris/CookieBounties › Reconcile indexer
  The last scheduled run is green, but it said: “APP_URL secret not set — skipping.”
  Fix: Set APP_URL under Settings → Secrets and variables → Actions.
  https://github.com/nofazechris/CookieBounties/actions/runs/44961923096

Looked at 1 scheduled workflow in 42 repositories: 1 problem.
```

That is a real result, and the reason this exists. The job was meant to update a website every ten minutes. It ran 289 times
on its schedule and got 288 green ticks. A setting was missing, so every run I opened had printed one line and stopped. Then
GitHub paused the job because the repository was quiet, and nothing looked wrong then either.

There was one more surprise. Every ten minutes for those 60 days is about 8,660 runs. GitHub did 289 of them, or 3%.

## What it finds

| | |
| --- | --- |
| **STOPPED** | GitHub paused the schedule because the repository was inactive. It does this in public repositories [after 60 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). |
| **NOT RUNNING** | It is switched on, but has missed at least two runs and a full day. |
| **RUNS MISSING** | GitHub ran it less than half as often as the schedule asks. It counts the last seven days, or the time since the workflow file last changed. |
| **FAILING** | The last three scheduled runs failed. |
| **GREEN BUT EMPTY** | The run passed, but every step that does any work was skipped. |
| **GREEN BUT GAVE UP** | The run passed, but its log says it skipped the work because a secret or setting was missing. |
| **MAY STOP SOON** | The repository has been quiet for 45 days or more, so GitHub may pause the schedule. A heads-up, not a problem. |

Each result comes with a link and a way to fix it.

## Use it

You need [Node.js](https://nodejs.org) 22 or newer. Sign in once with the [GitHub CLI](https://cli.github.com) (`gh auth login`), or set `GH_TOKEN`.

```sh
npx github:nofazechris/hollow-green               # all your repositories
npx github:nofazechris/hollow-green withastro     # a person or organisation
npx github:nofazechris/hollow-green owner/repo    # one repository
npx github:nofazechris/hollow-green --json        # for scripts
npx github:nofazechris/hollow-green --no-logs     # don't read job logs
```

Exit codes: `0` no problems, `1` problems found, `2` it could not check everything.

## Is it safe?

- **It only reads.** The code has no way to send GitHub anything but a `GET` request, and [a test](test/check.test.ts) checks that.
- **Your token goes to GitHub and nowhere else.** There is no server, no tracking and no dependencies.
- **It tells you what it couldn't check**, instead of saying everything is fine.

## What it can miss

- It recognises a job giving up only when the log says so in one line, in English, like `API_KEY not set, skipping`. It stays quiet when unsure, so it will miss some.
- To see whether a job did its work, it reads the latest scheduled run, not the whole history.
- It counts missed runs only after two days and six due runs, so it won't judge a new or weekly schedule. Runs that are late still count as runs.
- GitHub deletes old logs, so a job that stopped long ago may have none left to read.
- Forks and archived repositories are skipped when you check a whole account.

Found a job it should have caught, or a false alarm? [Open an issue](https://github.com/nofazechris/hollow-green/issues) with the line from the log.

## Work on it

```sh
npm install
npm test
```

[MIT](LICENSE)
