# Script History with hundreds of revisions (#1821)

**Result.** Opening History asks for its first 20 revisions, then for the other 80 in one request instead of four.
The same applies to checkpoints. Opening takes 4 requests instead of 7. With network latency it is clearly faster.
On a local machine with no latency the difference is too small to notice.

## Before and after

Opening is timed from the click until the newest revision is visible. Times are p50 / p95 in milliseconds, main → this change.
"Pairs faster" compares neighbouring runs, alternating which goes first.

| Revisions | Added latency | Open | Median change | Pairs faster | First to last History request | Load more | Select checkpoint | Compare |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 0 | 2439 / 2668 → 2387 / 2760 | -66 | 12 of 20 | 832 / 899 → 761 / 957 | 165 / 222 → 159 / 206 | 95 / 106 → 95 / 130 | 181 / 221 → 176 / 221 |
| 100 | 50 | 2728 / 2978 → 2517 / 2720 | -211 | 20 of 20 | 1172 / 1223 → 940 / 1009 | 211 / 260 → 219 / 254 | 146 / 155 → 149 / 154 | 279 / 316 → 280 / 316 |
| 100 | 150 | 3380 / 3773 → 2884 / 3091 | -521 | 19 of 20 | 1836 / 2008 → 1338 / 1450 | 311 / 358 → 312 / 381 | 245 / 255 → 248 / 257 | 480 / 520 → 477 / 494 |
| 500 | 0 | 2720 / 2927 → 2591 / 2788 | -50 | 15 of 20 | 881 / 1060 → 798 / 964 | 351 / 408 → 319 / 406 | 109 / 146 → 114 / 163 | 208 / 283 → 208 / 269 |
| 500 | 50 | 2956 / 3104 → 2556 / 2826 | -262 | 19 of 20 | 1233 / 1395 → 982 / 1096 | 366 / 405 → 351 / 402 | 156 / 189 → 155 / 174 | 295 / 337 → 298 / 344 |
| 500 | 150 | 3740 / 3989 → 3115 / 3441 | -617 | 19 of 20 | 2027 / 2105 → 1423 / 1588 | 492 / 543 → 498 / 577 | 256 / 291 → 262 / 300 | 508 / 561 → 524 / 553 |

| Revisions | Opening: requests / bytes | Load more | Select | Compare (includes select) |
|---:|---:|---:|---:|---:|
| 100 | 7 / 49,268 → 4 / 48,998 | 1 / 414 | 1 / 66,054 | 4 / 199,088 |
| 500 | 7 / 49,601 → 4 / 49,328 | 1 / 7,771 | 1 / 66,054 | 4 / 199,090 |

Load more, selecting and comparing run the same code in both arms; their differences are noise.
Every sample checked the saved revision numbers and digests, checkpoint IDs and digests, row order and unchanged saved head.
All 240 samples are in [samples.csv](samples.csv).

**Setup.** The real host and its own connection pool on PostgreSQL 16, headless Chromium, 20 samples per arm and condition,
one machine (4 virtual CPUs at 2.1 GHz, Node 24.19.0). Generated script of 600 words, 30 checkpoints, signed-in Viewer.
Latency is added to each History request in the browser. The main arm is the reader at `7110b7fa`, unchanged on `main` since.

```sh
VERA_BENCH_DATABASE_URL=postgresql://user@127.0.0.1:5432/postgres \
  npx tsx packages/project-service-host/test/history-performance.benchmark.ts
```

## Where the rest of the time goes

About 1.5 to 1.7 seconds passes before the first History request, because the toolbar button loads the whole page again at a new address.
That is now the largest part of opening History, and this change does not touch it.
Drawing 100 rows takes about 45 ms.

## What was tried and taken out

- **Overlapping the checkpoint read with older revision pages (PR #1981).** Saves about one round trip, and carries the risk below.
- **Reading all older pages together.** Faster than the version kept (5 samples: 3.6 s → 2.7 s at 150 ms), but unsafe.
  Each read locks the member's own row in a serializable transaction. On PostgreSQL one person's simultaneous reads
  refused each other. History did not open in 1 of its 11 openings: the database log shows those refusals at that moment,
  and the host gives up after three tries. The overlap in PR #1981 has the same hazard, with two reads instead of five.
  The test database (PGlite) uses one connection, so it cannot show this.
- **One first page of 100.** Also about 2.7 s at 150 ms, but a very long script would then put all its work into one request
  with a 12-second limit, before anything is known about its speed.

A very long script is slow for the server, not the network: a page of 20 takes about 0.6 s at 3,000 words and 2 s at 10,000.
So when the first page takes 500 ms or more, History keeps reading 20 at a time as before, well inside its 12-second limit per request.

## Limits

- One machine, one signed-in person, generated text. No deployed host or real network was measured.
- With 20 samples, p95 is the second-slowest run.
