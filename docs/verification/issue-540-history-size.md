# #540 — what saved history costs

Every saved edit is kept (Producer decision, December 22, 2026). `npm run history:size`
shows what that takes; the service and the backup print it without being asked.

## Measured cost of an hour of writing

Measured December 22, 2026 on PostgreSQL 16.16 (Linux) with
`packages/project-service-host/test/history-size-simulation.ts`: the real row-edit command,
collaboration hub, document service and database. Each person types at about 40 words
a minute for part of the time and otherwise pauses. The text is this repository's
English prose.

| Session | Script | Full copies | History added |
| --- | --- | ---: | ---: |
| Two people, live editor, 1 hour | early draft, 750 words growing to 2,450 | 734 | 77 MB |
| Two people, live editor, 1 hour | 3,000 words growing to 4,700 | 734 | 183 MB |
| One person, rebuilt `/next` editor, 12 minutes | 3,000 words | 1,068 | 208 MB (**about 1 GB an hour**) |

- Almost all of it is full copies of the script. A 3,000-word script is 375 KB, or
  181 KB as stored. The log of individual keystrokes is under 1 MB an hour.
- The live editor saves a copy at most every two seconds. Two people who never paused
  would make 1,800 copies an hour, about 330–530 MB across the same script sizes.
- `/next` saves the whole script after each input, one save at a time, so it costs
  several times more than the live editor. A slow save absorbs the keys typed meanwhile,
  so 1 GB an hour is close to the most one person at this pace can add.
- The database also holds up to about 150 MB of temporary working space during live editing.
  PostgreSQL reuses it. It is in "the whole database", not in "saved history".

Long sessions sent seven keys per change to finish in minutes. That does not alter the number
or size of full copies. A separate run at one key per change (483 keys) measured the keystroke log.

## Warning limits

They are in `packages/project-service-host/src/history-size-limits.ts`.

| Warning | Limit | Why |
| --- | --- | --- |
| History is large | 10 GB | About 55 hours of two people in the live editor on a 3,000-word script, or 10 hours in `/next`: real use, not a trial |
| Disk is low | under 20 GB free | Room for at least 20 more hours at the most expensive rate, and for macOS itself |
| Disk fills soon | within 60 days at the last week's pace | Time to decide something before writing stops |

## Speed

On a 9.1 GB database (40 projects, 300,000 full copies, 6 million changes) the command took
0.9 seconds, including starting Node, with the data already in memory. With PostgreSQL
restarted and the system's file cache emptied it took 1.5 seconds.
It does not read the scripts: totals come from PostgreSQL's file sizes, and each project's
share from its first and last row numbers and at most 80 sampled rows per table. Project
figures are therefore estimates; the total is exact.

## Backups

`scripts/stt-qa-ops.mjs` used to stop `pg_dump` and `pg_restore` after 120 seconds. Here, 208 MB
of history took 13 seconds to dump, so backups would have started being refused at roughly
2 GB, with no reason given. Both now get extra time for their size, at 2 MB a second.

## Not proven

- Nothing was run on the Mac. Free space there is read with the same Node call, for the disk
  holding the home folder.
- Real writing habits. The pace and pauses above are assumptions; the weekly figure in the
  report is the real answer once people use it.
