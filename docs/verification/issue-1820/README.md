# Authoring Library with thousands of clips (#1820)

**Result.** The change is a small, real gain, and small Libraries do not get slower. The Library's own script takes
less time for search, usage and sort at every size. At 1,000 items that shortens most whole steps by 2 to 11 ms.
At 100 items the whole step feels the same. Opening and clearing a search still take most of their time in
the browser's layout of every card, which this change does not touch: 3,000 items still take about 1.4 s to open.

The change reuses one title comparator and counts from the matches it already found. Order, counts, selection,
focus and authorization are unchanged.

## Whole step, before → after

p50 / p95 in milliseconds, from the action until two frames later. "95% range" is the likely change in p50;
a range that spans zero means no difference was shown.

| Step | 100 items | 95% range | 1,000 items | 95% range | 3,000 items | 95% range |
|---|---:|---:|---:|---:|---:|---:|
| Open | 158.9 / 207.2 → 154.6 / 208.7 | -10.8 to +4.5 | 492.5 / 507.5 → 481.0 / 496.4 | -15.2 to -7.1 | 1485.4 / 1928.4 → 1375.1 / 1481.9 | -158.7 to +15.6 |
| Search | 28.0 / 29.5 → 27.9 / 29.4 | -0.5 to +0.2 | 30.3 / 36.7 → 28.2 / 37.8 | -3.0 to -1.5 | 104.4 / 145.6 → 99.3 / 131.7 | -14.7 to +5.1 |
| Clear search | 30.6 / 40.2 → 30.7 / 39.7 | -0.2 to +0.3 | 167.0 / 176.7 → 166.0 / 175.1 | -3.0 to +0.3 | 561.3 / 713.3 → 570.8 / 702.5 | -34.4 to +26.1 |
| Usage: used | 28.7 / 29.7 → 28.7 / 29.7 | -0.3 to +0.3 | 16.8 / 22.4 → 16.8 / 21.3 | -0.6 to +0.7 | 54.0 / 75.4 → 46.1 / 66.8 | -15.3 to -1.9 |
| Usage: all | 26.4 / 28.8 → 26.2 / 28.8 | -1.0 to +0.5 | 94.2 / 99.2 → 92.4 / 99.7 | -3.3 to -0.6 | 306.0 / 462.6 → 300.1 / 356.1 | -14.5 to +7.3 |
| Sort: title | 28.8 / 29.9 → 28.9 / 30.1 | -0.1 to +0.3 | 74.9 / 82.7 → 63.5 / 69.3 | -12.2 to -9.8 | 245.6 / 378.9 → 218.5 / 324.5 | -45.0 to -16.3 |
| Sort: oldest | 28.3 / 29.7 → 28.3 / 29.7 | -0.5 to +0.3 | 71.3 / 76.9 → 65.1 / 69.9 | -7.8 to -5.0 | 234.4 / 354.9 → 210.6 / 271.2 | -42.2 to -12.3 |
| Sort: newest | 33.1 / 43.6 → 33.1 / 43.6 | -0.2 to +0.2 | 225.0 / 258.5 → 219.9 / 236.9 | -8.6 to -2.4 | 677.3 / 768.9 → 681.7 / 830.6 | -19.8 to +12.9 |
| Show: quotes | 28.3 / 29.2 → 28.3 / 29.4 | -0.4 to +0.3 | 28.5 / 30.9 → 25.5 / 27.2 | -3.7 to -2.4 | 89.2 / 102.2 → 82.0 / 106.2 | -15.6 to +7.8 |
| Show: footage | 28.3 / 42.6 → 28.4 / 40.9 | -0.1 to +0.2 | 207.9 / 212.1 → 205.9 / 210.3 | -4.6 to +0.4 | 700.7 / 1064.2 → 675.1 / 860.4 | -41.7 to +15.7 |
| Show: all | 26.8 / 28.7 → 27.6 / 29.1 | +0.1 to +1.2 | 113.1 / 116.3 → 111.1 / 113.7 | -3.0 to -0.8 | 444.6 / 568.6 → 423.9 / 567.0 | -43.2 to +17.8 |
| Scroll | 26.8 / 29.3 → 26.9 / 29.4 | -0.4 to +0.7 | 19.6 / 29.2 → 19.6 / 27.5 | -0.9 to +1.0 | 22.4 / 32.9 → 21.5 / 31.4 | -5.5 to +2.5 |

## The Library's own script, before → after

The same steps without the browser's layout and paint. Frames arrive every 16.7 ms, so the table above cannot
show a 1 ms change at 100 items; this one can.

| Step | 100 items | 95% range | 1,000 items | 95% range | 3,000 items | 95% range |
|---|---:|---:|---:|---:|---:|---:|
| Search | 1.2 / 1.9 → 1.0 / 1.5 | -0.3 to -0.1 | 5.9 / 8.3 → 3.4 / 6.1 | -2.7 to -2.2 | 19.1 / 30.1 → 14.4 / 22.2 | -7.1 to -2.9 |
| Clear search | 1.1 / 1.7 → 1.0 / 1.4 | -0.1 to -0.1 | 4.3 / 6.1 → 2.9 / 4.6 | -1.6 to -1.2 | 15.1 / 21.5 → 11.5 / 15.5 | -5.4 to -2.8 |
| Usage: used | 1.4 / 2.2 → 1.2 / 1.9 | -0.3 to -0.1 | 5.6 / 7.1 → 3.5 / 5.6 | -2.4 to -1.9 | 20.1 / 29.6 → 13.6 / 19.3 | -9.7 to -3.8 |
| Usage: all | 0.9 / 1.4 → 0.7 / 1.1 | -0.2 to -0.1 | 3.9 / 4.9 → 2.5 / 3.4 | -1.5 to -1.3 | 17.1 / 21.3 → 12.0 / 17.4 | -6.5 to -4.4 |
| Sort: title | 2.7 / 4.0 → 1.7 / 2.6 | -1.1 to -0.9 | 18.2 / 21.8 → 9.6 / 11.0 | -9.2 to -8.2 | 72.6 / 112.7 → 41.2 / 63.2 | -38.5 to -26.9 |
| Sort: oldest | 2.1 / 3.8 → 1.5 / 2.5 | -0.7 to -0.5 | 15.3 / 17.8 → 9.8 / 11.5 | -5.8 to -5.0 | 58.7 / 84.0 → 38.2 / 49.1 | -27.1 to -18.0 |
| Sort: newest | 2.0 / 3.2 → 1.7 / 2.6 | -0.4 to -0.2 | 16.8 / 19.6 → 13.9 / 16.0 | -3.4 to -2.5 | 57.4 / 69.9 → 48.8 / 75.0 | -11.1 to -6.1 |
| Show: quotes | 5.5 / 7.8 → 5.3 / 7.5 | -0.5 to +0.1 | 22.5 / 24.9 → 19.9 / 21.2 | -3.4 to -2.2 | 72.2 / 79.2 → 64.9 / 85.2 | -13.9 to +6.3 |
| Show: footage | 21.7 / 35.7 → 21.6 / 35.1 | -1.0 to +0.6 | 188.0 / 191.6 → 185.8 / 189.9 | -4.6 to -0.4 | 623.2 / 915.7 → 605.3 / 789.2 | -34.1 to +15.0 |
| Show: all | 11.5 / 19.3 → 11.6 / 18.6 | -0.3 to +0.3 | 91.3 / 93.7 → 89.7 / 91.5 | -2.2 to -1.0 | 359.8 / 450.7 → 346.2 / 489.4 | -29.4 to +8.8 |

| Items | DOM nodes | Requests: mount / select / filter | Long tasks per open | Long-task ms per open | Longest task ms |
|---:|---:|---:|---:|---:|---:|
| 100 | 2,623 (same) | 73 / 2 / 0 (same) | 0.3 → 0.2 | 15 → 14 | 89 → 99 |
| 1,000 | 25,798 (same) | 73 / 2 / 0 (same) | 23.8 → 23.9 | 2,958 → 2,931 | 319 → 320 |
| 3,000 | 77,298 (same) | 73 / 2 / 0 (same) | 42.9 → 33.6 | 11,302 → 10,502 | 1,428 → 1,076 |

## Figures that got worse

- **100 items, Show: all.** p50 26.8 → 27.6 ms, range +0.1 to +1.2 ms. This is the only step whose range excludes zero on the
  slow side. Its script time did not move (11.5 → 11.6 ms), so it is likely frame timing or chance among this many comparisons.
  Comparing `main` with itself also gave one range that excluded zero.
- **3,000 items, whole step.** p50 of Clear search (561.3 → 570.8) and Sort: newest (677.3 → 681.7); p95 of Sort: newest
  (768.9 → 830.6) and Show: quotes (102.2 → 106.2). The p50 ranges span zero, and ten opens cannot settle a p95.
- **3,000 items, script only.** p95 of Sort: newest (69.9 → 75.0), Show: quotes (79.2 → 85.2) and Show: all (450.7 → 489.4).
- **Smaller rises, all with a p50 range that spans or beats zero.** At 100 items, p50 of Sort: title, Clear search, Scroll and Show: footage
  by 0.1 ms, and p95 of Open, Sort: title, Scroll and Show: quotes by 0.1 to 1.5 ms. At 1,000 items, p95 of Search by 1.1 ms and
  Usage: all by 0.5 ms.
- **Longest single task** at 100 items (89 → 99 ms) and 1,000 items (319 → 320 ms), each one task out of thousands of steps.

## Why the first figures looked worse

The [first comparison](https://github.com/mbelinkie/vera-script-to-timeline/pull/1980#issuecomment-7972870986) showed
100-item opening going from 341 to 629 ms and several 1,000-item p95 figures rising. That did not repeat. It used five opens,
ran every baseline size before any candidate size on a shared machine, and pooled steps with very different costs, such as
searching and clearing the search. Its large 3,000-item gains did not repeat either: search p50 was 1104 → 154 ms there
and 104 → 99 ms here. Use the tables on this page instead.

## How it was measured

- Before: `main` at `3cfe726b0c28a6670c037dfed52f7121a216311a`. After: `d250485b41d5bef8c2c56f2b0fb6cac6976c22ae`, which is also the benchmark's version.
- December 23, 2026. Linux 6.18.44 cloud machine, 4 virtual Intel Xeon CPUs at 2.30 GHz, 16 GB. Node 24.19.0, headless Chromium 159.0.8154.112
  at 1280x800. One size at a time, with nothing else started beside it.
- Both versions share one browser. Opens alternate: before, after, then after, before. One uncounted open each comes first.
- Each open searches, filters, sorts and scrolls four times, and changes Show once. After every step the exact visible items, order, counts,
  keyboard focus, selected clip and player are checked, and no filter step may send a request.

```sh
node scripts/df-lift/library-scale-compare.mjs --size=100 --opens=100
node scripts/df-lift/library-scale-compare.mjs --size=1000 --opens=40
node scripts/df-lift/library-scale-compare.mjs --size=3000 --opens=10
```

Shorter runs came first: 30 opens at 100 items and 20 at 1,000. The 100-item run put Show: footage at 29.4 → 37.1 ms with a range
spanning zero, and the 1,000-item run had higher p95 for Show, so both sizes were repeated with more opens. Neither rise
repeated. The same two sizes with `--control`, which measures `main` against itself, gave script-time ranges that span zero for every search,
usage and sort step. All seven outputs are in [runs.md](runs.md).

## Not proven

The catalog is generated and the media is unavailable, so this is the real Library in an isolated page, not a signed-in project.
Two frames after the action is a stand-in for what the eye sees, not a measurement of the display.
