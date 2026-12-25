# Issue 1887: project dictionary validation

**PASS** on `9a36339e3e56ae772ccd766413117640d4f2bff8`, 2026-12-24 (UTC).
The commit that adds this file changes nothing else.

## Required gate

`npm run validate:fast`, one complete run from 04:18 to 05:12 UTC, exit 0.
Linux container, ordinary user, Node 24.19.0, Python 3.12.14, separate clone
at that commit with no local changes before or after.

| Phase | Result |
| --- | --- |
| contracts, ts-lint, ts-types | PASS |
| ts-tests | PASS, all ten workspaces and the root tests |
| py-lint, py-types | PASS |
| py-tests | PASS, 3572 passed, 27 skipped |

Two earlier full runs on the same commit exited 1 because of the container:

1. As root, 19 `public-page-capture` tests failed because Chromium will not
   start its sandbox as root. Main at `b0d75bc7` failed the same 19 there.
   All pass as an ordinary user.
2. As an ordinary user, `account.browser.test.ts` could not overwrite
   `/tmp/vera-72-viewer.png`, which run 1 had left owned by root. It passes
   with that file removed.

No code, test, timeout or threshold changed between runs.

## Focused dictionary tests

Same commit and date, `npx vitest run --maxWorkers=1 <files>` in each package,
as root, against a disposable PostgreSQL 16.

| Package | Files under `test/` | Result |
| --- | --- | --- |
| contracts | `project-dictionary.test.ts` | PASS, 4 |
| project-documents | `dictionary.api.test.ts`, `migration.test.ts`, `history-persistence.test.ts`, `postgres.integration.test.ts` | PASS, 26 |
| project-service-host | `dictionary-account.test.ts`, `dictionary-routing.test.ts`, `role-write-denial.test.ts`, `backup-guards.test.ts`, `migrate.test.ts`, `shared-server.postgres.test.ts` | PASS, 42 |
| project-service-host | `postgres.integration.test.ts` | PASS, 1 |

The last file first failed because the database URL had no password, which its
configuration check requires. It passed with a synthetic one.

The PostgreSQL files used `VERA_PROJECT_DOCUMENTS_TEST_DATABASE_URL` and
`VERA_STT_QA_TEST_DATABASE_URL`; `shared-server.postgres.test.ts` starts its own
server. All data was synthetic.

## Not proven

- Nothing ran on a Mac, with real accounts, or on the real shared database.
- `validate:fast` leaves out `authoring.browser.test.ts` and other slow files.
- The candidate was not merged with later main commits before this run.
