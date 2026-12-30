# Benchmark output (#1820)

Printed by `scripts/df-lift/library-scale-compare.mjs`, unedited, in the order the runs were made.

## 100 items, 30 opens

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","control":false,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[0.42,0.24,0.1]}
```

100 items, 30 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (30) | 202.5 | 202.1 | 242.5 | 231.3 | -19.7 to +18.0 |
| search (120) | 26.9 | 27.2 | 29.1 | 29.2 | -0.3 to +0.5 |
| search, script only (120) | 1.4 | 1.2 | 2.1 | 1.7 | -0.3 to -0.1 |
| use used (120) | 27.3 | 27.5 | 29.3 | 28.8 | -0.3 to +0.5 |
| use used, script only (120) | 1.8 | 1.5 | 2.7 | 2.2 | -0.5 to -0.2 |
| sort title (120) | 27.7 | 28.0 | 29.8 | 30.6 | -0.2 to +0.5 |
| sort title, script only (120) | 3.4 | 2.1 | 4.7 | 3.0 | -1.6 to -1.1 |
| sort old (120) | 27.1 | 27.3 | 29.3 | 28.8 | -0.2 to +0.5 |
| sort old, script only (120) | 2.5 | 1.9 | 3.8 | 2.9 | -0.9 to -0.5 |
| clear search (120) | 34.5 | 36.5 | 42.8 | 43.8 | -3.7 to +5.7 |
| clear search, script only (120) | 1.4 | 1.2 | 1.9 | 1.7 | -0.3 to -0.1 |
| use all (120) | 22.5 | 22.7 | 28.4 | 28.5 | -2.7 to +3.0 |
| use all, script only (120) | 1.1 | 0.9 | 1.5 | 1.5 | -0.3 to -0.1 |
| sort new (120) | 37.3 | 36.6 | 48.3 | 47.7 | -4.8 to +5.4 |
| sort new, script only (120) | 2.7 | 2.2 | 3.6 | 3.3 | -0.8 to -0.2 |
| scroll (240) | 25.9 | 25.9 | 28.7 | 28.5 | -1.0 to +0.7 |
| kind quotes (30) | 27.0 | 27.2 | 28.7 | 28.5 | -0.3 to +0.7 |
| kind quotes, script only (30) | 7.1 | 7.0 | 8.2 | 8.7 | -0.7 to +1.2 |
| kind footage (30) | 29.4 | 37.1 | 43.5 | 44.8 | -8.1 to +11.6 |
| kind footage, script only (30) | 24.0 | 31.4 | 36.5 | 38.2 | -6.2 to +11.3 |
| kind all (30) | 25.5 | 25.8 | 28.3 | 28.0 | -2.9 to +1.7 |
| kind all, script only (30) | 17.6 | 12.6 | 19.3 | 19.9 | -6.2 to +3.8 |
```json
{"label":"baseline","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":1.1,"longTaskMsPerOpen":69,"longestTaskMs":80}
{"label":"candidate","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":0.8,"longTaskMsPerOpen":52,"longestTaskMs":76}
```

## 1,000 items, 20 opens

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","control":false,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[0.67,0.39,0.17]}
```

1000 items, 20 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (20) | 534.2 | 525.2 | 648.1 | 577.3 | -32.4 to +2.4 |
| search (80) | 35.9 | 30.1 | 50.3 | 44.8 | -7.3 to -3.4 |
| search, script only (80) | 6.9 | 4.2 | 12.0 | 8.1 | -3.4 to -2.1 |
| use used (80) | 18.3 | 16.9 | 26.5 | 28.0 | -3.3 to -0.3 |
| use used, script only (80) | 6.7 | 4.2 | 9.6 | 7.4 | -3.0 to -1.9 |
| sort title (80) | 81.8 | 67.6 | 121.4 | 104.2 | -16.3 to -11.9 |
| sort title, script only (80) | 20.7 | 10.9 | 30.5 | 17.0 | -10.8 to -8.4 |
| sort old (80) | 79.1 | 70.7 | 110.2 | 99.4 | -11.4 to -6.3 |
| sort old, script only (80) | 17.8 | 11.4 | 26.9 | 16.9 | -7.5 to -5.3 |
| clear search (80) | 180.7 | 176.0 | 244.9 | 271.8 | -10.1 to +2.6 |
| clear search, script only (80) | 5.3 | 3.6 | 8.1 | 5.8 | -2.3 to -1.2 |
| use all (80) | 101.4 | 99.1 | 163.3 | 150.0 | -6.5 to +0.9 |
| use all, script only (80) | 4.7 | 3.0 | 7.3 | 4.4 | -2.0 to -1.3 |
| sort new (80) | 238.0 | 229.5 | 313.3 | 286.7 | -19.2 to -2.3 |
| sort new, script only (80) | 19.4 | 15.7 | 31.1 | 19.3 | -5.0 to -2.4 |
| scroll (160) | 17.3 | 16.6 | 29.6 | 30.3 | -1.7 to +1.6 |
| kind quotes (20) | 30.8 | 28.1 | 50.2 | 45.1 | -4.5 to 0.0 |
| kind quotes, script only (20) | 24.4 | 22.0 | 40.9 | 34.2 | -4.3 to -0.8 |
| kind footage (20) | 218.9 | 217.0 | 231.3 | 303.4 | -8.6 to +6.4 |
| kind footage, script only (20) | 195.9 | 194.5 | 207.3 | 277.8 | -7.1 to +4.2 |
| kind all (20) | 118.2 | 116.5 | 129.5 | 193.3 | -3.9 to +5.4 |
| kind all, script only (20) | 94.4 | 93.2 | 108.3 | 143.9 | -3.9 to +5.4 |
```json
{"label":"baseline","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":24,"longTaskMsPerOpen":3279,"longestTaskMs":431}
{"label":"candidate","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":24.1,"longTaskMsPerOpen":3231,"longestTaskMs":497}
```

## 3,000 items, 10 opens

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","control":false,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[1,0.73,0.36]}
```

3000 items, 10 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (10) | 1485.4 | 1375.1 | 1928.4 | 1481.9 | -158.7 to +15.6 |
| search (40) | 104.4 | 99.3 | 145.6 | 131.7 | -14.7 to +5.1 |
| search, script only (40) | 19.1 | 14.4 | 30.1 | 22.2 | -7.1 to -2.9 |
| use used (40) | 54.0 | 46.1 | 75.4 | 66.8 | -15.3 to -1.9 |
| use used, script only (40) | 20.1 | 13.6 | 29.6 | 19.3 | -9.7 to -3.8 |
| sort title (40) | 245.6 | 218.5 | 378.9 | 324.5 | -45.0 to -16.3 |
| sort title, script only (40) | 72.6 | 41.2 | 112.7 | 63.2 | -38.5 to -26.9 |
| sort old (40) | 234.4 | 210.6 | 354.9 | 271.2 | -42.2 to -12.3 |
| sort old, script only (40) | 58.7 | 38.2 | 84.0 | 49.1 | -27.1 to -18.0 |
| clear search (40) | 561.3 | 570.8 | 713.3 | 702.5 | -34.4 to +26.1 |
| clear search, script only (40) | 15.1 | 11.5 | 21.5 | 15.5 | -5.4 to -2.8 |
| use all (40) | 306.0 | 300.1 | 462.6 | 356.1 | -14.5 to +7.3 |
| use all, script only (40) | 17.1 | 12.0 | 21.3 | 17.4 | -6.5 to -4.4 |
| sort new (40) | 677.3 | 681.7 | 768.9 | 830.6 | -19.8 to +12.9 |
| sort new, script only (40) | 57.4 | 48.8 | 69.9 | 75.0 | -11.1 to -6.1 |
| scroll (80) | 22.4 | 21.5 | 32.9 | 31.4 | -5.5 to +2.5 |
| kind quotes (10) | 89.2 | 82.0 | 102.2 | 106.2 | -15.6 to +7.8 |
| kind quotes, script only (10) | 72.2 | 64.9 | 79.2 | 85.2 | -13.9 to +6.3 |
| kind footage (10) | 700.7 | 675.1 | 1064.2 | 860.4 | -41.7 to +15.7 |
| kind footage, script only (10) | 623.2 | 605.3 | 915.7 | 789.2 | -34.1 to +15.0 |
| kind all (10) | 444.6 | 423.9 | 568.6 | 567.0 | -43.2 to +17.8 |
| kind all, script only (10) | 359.8 | 346.2 | 450.7 | 489.4 | -29.4 to +8.8 |
```json
{"label":"baseline","size":3000,"domNodes":77298,"requests":[73,2,0],"longTasksPerOpen":42.9,"longTaskMsPerOpen":11302,"longestTaskMs":1428}
{"label":"candidate","size":3000,"domNodes":77298,"requests":[73,2,0],"longTasksPerOpen":33.6,"longTaskMsPerOpen":10502,"longestTaskMs":1076}
```

## Control: main against itself, 100 items

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"3cfe726b0c28a6670c037dfed52f7121a216311a","control":true,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[0.97,0.92,0.56]}
```

100 items, 30 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (30) | 172.1 | 176.3 | 211.0 | 232.9 | -18.6 to +21.4 |
| search (120) | 27.6 | 27.5 | 28.9 | 29.3 | -0.4 to +0.5 |
| search, script only (120) | 1.3 | 1.4 | 2.0 | 1.9 | -0.1 to +0.1 |
| use used (120) | 28.0 | 28.1 | 29.4 | 29.3 | -0.4 to +0.6 |
| use used, script only (120) | 1.5 | 1.6 | 2.4 | 2.2 | -0.1 to +0.1 |
| sort title (120) | 28.4 | 28.4 | 30.3 | 30.3 | -0.4 to +0.3 |
| sort title, script only (120) | 3.0 | 2.9 | 4.3 | 4.1 | -0.3 to +0.3 |
| sort old (120) | 27.9 | 27.8 | 29.3 | 29.3 | -0.6 to +0.3 |
| sort old, script only (120) | 2.2 | 2.3 | 3.7 | 3.5 | -0.0 to +0.2 |
| clear search (120) | 31.7 | 31.5 | 42.0 | 42.6 | -1.1 to +0.9 |
| clear search, script only (120) | 1.3 | 1.3 | 1.6 | 1.7 | -0.1 to +0.2 |
| use all (120) | 24.2 | 24.5 | 28.3 | 28.2 | -2.0 to +1.8 |
| use all, script only (120) | 1.0 | 1.0 | 1.4 | 1.4 | -0.1 to +0.2 |
| sort new (120) | 33.6 | 33.7 | 45.1 | 47.1 | -0.9 to +1.2 |
| sort new, script only (120) | 2.2 | 2.4 | 3.2 | 3.4 | -0.1 to +0.4 |
| scroll (240) | 26.7 | 26.2 | 28.9 | 29.0 | -1.1 to +0.4 |
| kind quotes (30) | 27.3 | 27.9 | 28.9 | 28.8 | -0.2 to +1.3 |
| kind quotes, script only (30) | 6.2 | 5.8 | 8.7 | 8.4 | -1.3 to +0.8 |
| kind footage (30) | 28.4 | 28.9 | 44.9 | 40.9 | -0.5 to +3.1 |
| kind footage, script only (30) | 22.4 | 24.3 | 38.0 | 34.9 | -0.6 to +4.7 |
| kind all (30) | 25.9 | 24.7 | 28.3 | 28.3 | -3.4 to +0.8 |
| kind all, script only (30) | 12.2 | 12.7 | 20.5 | 18.4 | -0.9 to +1.6 |
```json
{"label":"baseline","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":0.5,"longTaskMsPerOpen":28,"longestTaskMs":67}
{"label":"candidate","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":0.6,"longTaskMsPerOpen":35,"longestTaskMs":78}
```

## Control: main against itself, 1,000 items

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"3cfe726b0c28a6670c037dfed52f7121a216311a","control":true,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[1.67,1.14,0.67]}
```

1000 items, 20 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (20) | 549.2 | 570.9 | 709.6 | 716.8 | -11.0 to +60.9 |
| search (80) | 38.1 | 38.3 | 53.8 | 54.1 | -4.7 to +2.4 |
| search, script only (80) | 7.8 | 7.2 | 12.4 | 12.9 | -1.4 to +0.2 |
| use used (80) | 20.1 | 19.5 | 30.5 | 28.5 | -3.5 to +1.0 |
| use used, script only (80) | 7.2 | 6.9 | 10.4 | 10.9 | -1.0 to +0.4 |
| sort title (80) | 87.2 | 83.6 | 135.8 | 134.5 | -8.9 to +0.4 |
| sort title, script only (80) | 22.4 | 22.2 | 32.8 | 29.2 | -2.8 to +1.6 |
| sort old (80) | 82.2 | 79.9 | 126.6 | 124.1 | -9.0 to +4.7 |
| sort old, script only (80) | 19.2 | 18.4 | 27.9 | 27.7 | -2.8 to +1.2 |
| clear search (80) | 181.3 | 178.9 | 284.3 | 262.7 | -15.1 to +7.0 |
| clear search, script only (80) | 5.8 | 5.4 | 8.5 | 8.2 | -1.1 to +0.1 |
| use all (80) | 106.6 | 104.0 | 166.1 | 157.3 | -11.3 to +7.4 |
| use all, script only (80) | 4.8 | 4.6 | 6.9 | 6.8 | -0.9 to +0.5 |
| sort new (80) | 257.9 | 240.4 | 402.9 | 364.5 | -39.9 to +4.1 |
| sort new, script only (80) | 20.6 | 19.7 | 31.8 | 27.3 | -3.5 to +1.1 |
| scroll (160) | 14.8 | 15.7 | 29.5 | 28.5 | -0.3 to +2.9 |
| kind quotes (20) | 31.8 | 34.1 | 46.9 | 48.1 | -4.3 to +5.6 |
| kind quotes, script only (20) | 25.7 | 27.1 | 37.4 | 38.5 | -3.4 to +4.6 |
| kind footage (20) | 231.2 | 220.1 | 375.7 | 274.5 | -41.0 to +8.5 |
| kind footage, script only (20) | 204.2 | 197.5 | 339.7 | 252.8 | -35.6 to +6.0 |
| kind all (20) | 133.7 | 123.0 | 203.4 | 174.2 | -40.5 to +0.6 |
| kind all, script only (20) | 105.8 | 96.6 | 164.4 | 148.6 | -25.4 to -0.4 |
```json
{"label":"baseline","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":24,"longTaskMsPerOpen":3629,"longestTaskMs":501}
{"label":"candidate","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":24,"longTaskMsPerOpen":3416,"longestTaskMs":522}
```

## 100 items, 100 opens

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","control":false,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[1.25,1.32,0.87]}
```

100 items, 100 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (100) | 158.9 | 154.6 | 207.2 | 208.7 | -10.8 to +4.5 |
| search (400) | 28.0 | 27.9 | 29.5 | 29.4 | -0.5 to +0.2 |
| search, script only (400) | 1.2 | 1.0 | 1.9 | 1.5 | -0.3 to -0.1 |
| use used (400) | 28.7 | 28.7 | 29.7 | 29.7 | -0.3 to +0.3 |
| use used, script only (400) | 1.4 | 1.2 | 2.2 | 1.9 | -0.3 to -0.1 |
| sort title (400) | 28.8 | 28.9 | 29.9 | 30.1 | -0.1 to +0.3 |
| sort title, script only (400) | 2.7 | 1.7 | 4.0 | 2.6 | -1.1 to -0.9 |
| sort old (400) | 28.3 | 28.3 | 29.7 | 29.7 | -0.5 to +0.3 |
| sort old, script only (400) | 2.1 | 1.5 | 3.8 | 2.5 | -0.7 to -0.5 |
| clear search (400) | 30.6 | 30.7 | 40.2 | 39.7 | -0.2 to +0.3 |
| clear search, script only (400) | 1.1 | 1.0 | 1.7 | 1.4 | -0.1 to -0.1 |
| use all (400) | 26.4 | 26.2 | 28.8 | 28.8 | -1.0 to +0.5 |
| use all, script only (400) | 0.9 | 0.7 | 1.4 | 1.1 | -0.2 to -0.1 |
| sort new (400) | 33.1 | 33.1 | 43.6 | 43.6 | -0.2 to +0.2 |
| sort new, script only (400) | 2.0 | 1.7 | 3.2 | 2.6 | -0.4 to -0.2 |
| scroll (800) | 26.8 | 26.9 | 29.3 | 29.4 | -0.4 to +0.7 |
| kind quotes (100) | 28.3 | 28.3 | 29.2 | 29.4 | -0.4 to +0.3 |
| kind quotes, script only (100) | 5.5 | 5.3 | 7.8 | 7.5 | -0.5 to +0.1 |
| kind footage (100) | 28.3 | 28.4 | 42.6 | 40.9 | -0.1 to +0.2 |
| kind footage, script only (100) | 21.7 | 21.6 | 35.7 | 35.1 | -1.0 to +0.6 |
| kind all (100) | 26.8 | 27.6 | 28.7 | 29.1 | +0.1 to +1.2 |
| kind all, script only (100) | 11.5 | 11.6 | 19.3 | 18.6 | -0.3 to +0.3 |
```json
{"label":"baseline","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":0.3,"longTaskMsPerOpen":15,"longestTaskMs":89}
{"label":"candidate","size":100,"domNodes":2623,"requests":[73,2,0],"longTasksPerOpen":0.2,"longTaskMsPerOpen":14,"longestTaskMs":99}
```

## 1,000 items, 40 opens

```json
{"baseline":"3cfe726b0c28a6670c037dfed52f7121a216311a","candidate":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","control":false,"harnessSha":"d250485b41d5bef8c2c56f2b0fb6cac6976c22ae","node":"v24.19.0","machine":"linux 6.18.44-fc-v5705, 4 x Intel(R) Xeon(R) Processor @ 2.30GHz, 16 GB","loadBefore":[0.78,1.1,0.94]}
```

1000 items, 40 opens each, Chromium 159.0.8154.112

| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |
|---|---:|---:|---:|---:|---:|
| open (40) | 492.5 | 481.0 | 507.5 | 496.4 | -15.2 to -7.1 |
| search (160) | 30.3 | 28.2 | 36.7 | 37.8 | -3.0 to -1.5 |
| search, script only (160) | 5.9 | 3.4 | 8.3 | 6.1 | -2.7 to -2.2 |
| use used (160) | 16.8 | 16.8 | 22.4 | 21.3 | -0.6 to +0.7 |
| use used, script only (160) | 5.6 | 3.5 | 7.1 | 5.6 | -2.4 to -1.9 |
| sort title (160) | 74.9 | 63.5 | 82.7 | 69.3 | -12.2 to -9.8 |
| sort title, script only (160) | 18.2 | 9.6 | 21.8 | 11.0 | -9.2 to -8.2 |
| sort old (160) | 71.3 | 65.1 | 76.9 | 69.9 | -7.8 to -5.0 |
| sort old, script only (160) | 15.3 | 9.8 | 17.8 | 11.5 | -5.8 to -5.0 |
| clear search (160) | 167.0 | 166.0 | 176.7 | 175.1 | -3.0 to +0.3 |
| clear search, script only (160) | 4.3 | 2.9 | 6.1 | 4.6 | -1.6 to -1.2 |
| use all (160) | 94.2 | 92.4 | 99.2 | 99.7 | -3.3 to -0.6 |
| use all, script only (160) | 3.9 | 2.5 | 4.9 | 3.4 | -1.5 to -1.3 |
| sort new (160) | 225.0 | 219.9 | 258.5 | 236.9 | -8.6 to -2.4 |
| sort new, script only (160) | 16.8 | 13.9 | 19.6 | 16.0 | -3.4 to -2.5 |
| scroll (320) | 19.6 | 19.6 | 29.2 | 27.5 | -0.9 to +1.0 |
| kind quotes (40) | 28.5 | 25.5 | 30.9 | 27.2 | -3.7 to -2.4 |
| kind quotes, script only (40) | 22.5 | 19.9 | 24.9 | 21.2 | -3.4 to -2.2 |
| kind footage (40) | 207.9 | 205.9 | 212.1 | 210.3 | -4.6 to +0.4 |
| kind footage, script only (40) | 188.0 | 185.8 | 191.6 | 189.9 | -4.6 to -0.4 |
| kind all (40) | 113.1 | 111.1 | 116.3 | 113.7 | -3.0 to -0.8 |
| kind all, script only (40) | 91.3 | 89.7 | 93.7 | 91.5 | -2.2 to -1.0 |
```json
{"label":"baseline","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":23.8,"longTaskMsPerOpen":2958,"longestTaskMs":319}
{"label":"candidate","size":1000,"domNodes":25798,"requests":[73,2,0],"longTasksPerOpen":23.9,"longTaskMsPerOpen":2931,"longestTaskMs":320}
```
