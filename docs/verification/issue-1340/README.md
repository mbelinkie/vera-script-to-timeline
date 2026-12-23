# Issue #1340: load a region's CSS only when it shows

Evidence for PR #2006. **Before** is `main` at `3cfe726b`. **After** is this branch with that `main` merged in, `ba254ffc`. Measured on Linux on December 23, 2026, side by side on one machine, with Chromium revision 1243 and CI's font setup.

## CSS bytes

Decoded CSS a fresh `/next/` page downloads for the seeded script. The totals are the same at 1280×800 and 1024×768. `panel=` is today's name for the ticket's `z11-state=` switch.

| Page | Before | After | Saved | Z60 before | Z60 after |
|---|---:|---:|---:|---:|---:|
| no switch | 13,328,840 | 10,017,374 | 24.8% | 13,545 | 0 |
| `panel=stash` | 13,289,229 | 10,199,128 | 23.3% | 13,545 | 0 |
| `panel=comments` | 13,315,247 | 9,637,074 | 27.6% | 13,545 | 0 |
| `float=music` | 13,328,840 | 10,131,436 | 24.0% | 13,545 | 0 |
| `float=lower-third` | 13,328,840 | 10,648,307 | 20.1% | 13,545 | 0 |
| `float=history` | 13,328,840 | 10,490,721 | 21.3% | 13,545 | 0 |
| no switch, as a Viewer | 13,305,339 | 9,741,562 | 26.8% | 13,545 | 13,545 |

Z60 is the read-only note. It now loads only for people who cannot edit; the last row uses a real signed-in Viewer.

## Region measurements

**Every app-side result is the same before and after, in all 118 comparisons:** 59 regions at two sizes. These are all the regions whose loading this ticket changes. A cell gives differing pixels, then structure differences, against the locked design. `identical` means a full match, with the exceptions the gate already allows. If the sizes differ, the cell gives design size, then app size.

| Region | Status | 1280×800, before | after | 1024×768, before | after |
|---|---|---|---|---|---|
| `s03.dfz-z40-filters.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-filters.library-footage` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-filters.library-quotes` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-filters.library-unavailable` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-filters.quote-caret` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-filters.quote-select` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.library-empty` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.library-footage` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.library-quotes` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.library-unavailable` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.quote-caret` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.quote-select` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-header.research-none` | locked | identical | identical | identical | identical |
| `s03.dfz-z40-library.default` | pending | 27,095 px, 6101 | 27,095 px, 6101 | 24,663 px, 6103 | 24,663 px, 6103 |
| `s03.dfz-z40-library.library-empty` | pending | 1,379 px, 14 | 1,379 px, 14 | 1,277 px, 14 | 1,277 px, 14 |
| `s03.dfz-z40-library.library-footage` | pending | 47,176 px, 5861 | 47,176 px, 5861 | 31,266 px, 5857 | 31,266 px, 5857 |
| `s03.dfz-z40-library.library-quotes` | pending | 27,279 px, 2063 | 27,279 px, 2063 | 23,432 px, 2071 | 23,432 px, 2071 |
| `s03.dfz-z40-library.library-unavailable` | pending | 16,521 px, 6095 | 16,521 px, 6095 | 9,527 px, 6096 | 9,527 px, 6096 |
| `s03.dfz-z40-library.research-none` | pending | 93,222 px, 1532 | 93,222 px, 1532 | 82,826 px, 1533 | 82,826 px, 1533 |
| `s03.dfz-z41-footage-multiple-labels.default` | pending | 23,032 px, 37 | 23,032 px, 37 | 22,884 px, 37 | 22,884 px, 37 |
| `s03.dfz-z41-footage-unlabeled-plain.default` | pending | 24,763 px, 11 | 24,763 px, 11 | 23,825 px, 11 | 23,825 px, 11 |
| `s03.dfz-z41-footage-unlabeled.default` | pending | 21,430 px, 13 | 21,430 px, 13 | 20,450 px, 13 | 20,450 px, 13 |
| `s03.dfz-z41-footage-unused.default` | pending | 25,809 px, 26 | 25,809 px, 26 | size 271×207 vs 271×195 | size 271×207 vs 271×195 |
| `s03.dfz-z41-footage-unused.library-footage` | pending | 25,814 px, 26 | 25,814 px, 26 | size 271×207 vs 271×195 | size 271×207 vs 271×195 |
| `s03.dfz-z41-footage-used-multiple.default` | pending | 13,346 px, 2 | 13,346 px, 2 | 25,524 px, 22 | 25,524 px, 22 |
| `s03.dfz-z41-footage-used-multiple.library-footage` | pending | 14,860 px, 2 | 14,860 px, 2 | 25,920 px, 22 | 25,920 px, 22 |
| `s03.dfz-z41-footage-used-single-plain.default` | pending | 24,057 px, 21 | 24,057 px, 21 | 23,329 px, 21 | 23,329 px, 21 |
| `s03.dfz-z41-footage-used-single.default` | pending | 24,825 px, 28 | 24,825 px, 28 | 24,423 px, 28 | 24,423 px, 28 |
| `s03.dfz-z41-footer-used-multiple.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z41-footer-used-single.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z41-transcript-unlabeled-plain.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z41-transcript-used-single-plain.default` | locked | identical | identical | identical | identical |
| `s03.dfz-z42-quote-article-shared-used.quote-gazette` | pending | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] |
| `s03.dfz-z42-quote-article-shared.default` | pending | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] |
| `s03.dfz-z42-quote-article-unavailable.library-unavailable` | pending | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] |
| `s03.dfz-z42-quote-article-used.quote-gazette` | pending | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] |
| `s03.dfz-z42-quote-article.default` | pending | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] |
| `s03.dfz-z42-quote-article.library-quotes` | pending | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] | not captured (empty area) [1] |
| `s03.dfz-z42-quote-article.quote-caret` | pending | not reachable [2] | not reachable [2] | not reachable [2] | not reachable [2] |
| `s03.dfz-z42-quote-article.quote-select` | pending | not reachable [2] | not reachable [2] | not reachable [2] | not reachable [2] |
| `s03.dfz-z42-quote-book-unavailable.library-unavailable` | pending | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] | not captured (30 s timeout) [1] |
| `s03.dfz-z42-quote-book.default` | pending | size 311×182 vs 311×175 | size 311×182 vs 311×175 | size 271×230 vs 271×108 | size 271×230 vs 271×108 |
| `s03.dfz-z42-quote-interview.default` | pending | size 311×196 vs 311×182 | size 311×196 vs 311×182 | size 271×211 vs 271×197 | size 271×211 vs 271×197 |
| `s03.dfz-z43-library.empty` | pending | 1,379 px, 0 | 1,379 px, 0 | 1,277 px, 0 | 1,277 px, 0 |
| `s03.dfz-z43-library.media` | pending | 397 px, 0 | 397 px, 0 | 613 px, 0 | 613 px, 0 |
| `s03.dfz-z44-stash.controls` | locked | identical | identical | identical | identical |
| `s03.dfz-z44-stash.empty` | pending | not reachable [3] | not reachable [3] | not reachable [3] | not reachable [3] |
| `s03.dfz-z44-stash.ending` | locked | identical | identical | identical | identical |
| `s03.dfz-z44-stash.openings` | pending | size 311×430 vs 311×320 | size 311×430 vs 311×320 | size 271×463 vs 271×338 | size 271×463 vs 271×338 |
| `s03.dfz-z44-stash.unsectioned` | pending | size 311×76 vs 311×63 | size 311×76 vs 311×63 | size 271×111 vs 271×96 | size 271×111 vs 271×96 |
| `s03.dfz-z45-comments.comments` | locked | identical | identical | identical | identical |
| `s03.dfz-z45-comments.header` | locked | identical | identical | identical | identical |
| `s03.dfz-z60-read-only-note.role-viewer` | pending | 534 px, 0 | 534 px, 0 | 1,043 px, 0 | 1,043 px, 0 |
| `s03.dfz-z62-history.history` | pending | 8,174 px, 62 | 8,174 px, 62 | 8,229 px, 62 | 8,229 px, 62 |
| `s17.dfz-z70-floating-base.fields` | pending | 12,533 px, 625 | 12,533 px, 625 | 18,434 px, 625 | 18,434 px, 625 |
| `s17.dfz-z72-fields` | pending | 12,533 px, 625 | 12,533 px, 625 | 18,434 px, 625 | 18,434 px, 625 |
| `s17.dfz-z72-lookup-unavailable` | pending | not reachable [4] | not reachable [4] | not reachable [4] | not reachable [4] |
| `s17.dfz-z72-template-missing` | pending | not reachable [4] | not reachable [4] | not reachable [4] | not reachable [4] |

1. The gate could not photograph this card in the seeded app. It says the same on `main`, and CI's log shows the same for both.
2. The page the gate opens is a read-only draft, with no script caret or sentence selection (owned by #1161).
3. The measuring script always has saved Stash items. The Z44 seeded check covers the empty Stash.
4. The gate has no way to open this state in the seeded app yet.

[`first-ten-differences.txt`](first-ten-differences.txt) lists the first ten structure differences for each region after the change. The recorded differences are the same as on `main` in every region.

### Every other region

CI had already run the full gate on both sides, before the latest `main` was merged in: `main` at `98d569ac` (run 51233951312) and this branch at `10ebc64c` merged into it (run 51237185702). Of 714 comparisons, 712 gave the same result. The other two are History, at both sizes:

| `s03.dfz-z62-history.history` | 1280×800 | 1024×768 |
|---|---|---|
| CI, before | 8,145 px, 62 | 8,213 px, 62 |
| CI, after | 8,191 px, 62 | 8,332 px, 62 |
| Two later `main` runs, without this change | 8,159 and 8,290 px, 62 | 8,245 and 8,247 px, 62 |

History's pixel count changes from run to run on `main` too, and its structure count does not. In the side-by-side run above it was identical.

### Design side

The gate also draws each design twice. In the side-by-side run, three footage cards' **designs** did not draw the same twice while the machine was busy: two on each side, by about 4,200 px, so both local gate runs reported FAIL. Run again alone, the branch passed; `main` showed it once more on one card. The app-side numbers were the same every time.

## Files outside the ticket's list

| File | Why |
|---|---|
| `browser/next/z40-library-controls.js` | Library's close button took its hover and focus styles from the Comments CSS, which no longer loads with Library. It now has its own marker. Allowed by the [Dec 18 scope comment](https://github.com/mbelinkie/vera-script-to-timeline/issues/1340#issuecomment-7832544201) |
| `browser/next/z40-library.css` | Those hover and focus rules now live here. Same scope comment |
| `browser/next/99-z60-read-only-note.region.js` | `main` added this region after the ticket was written. Without the new field its CSS loads for everyone |
| `scripts/test-timezones-plan.mjs` | Every test file must be listed as run or skipped in the time-zone run; the new browser test is skipped |
| `scripts/test-timezones-plan.test.mjs` | Expects that new entry |
| `scripts/test-timezones-inventory.json` | Lists the two new test files |
| `docs/verification/issue-1340/` | This evidence |

The first three are in `packages/project-service-host/`. No generated CSS, design file, gate file, workflow or dependency differs from `main`.

## The browser test is not in CI

`scripts/df-lift/region-style-loading.browser.test.mjs` has to be run by hand:

`node --test scripts/df-lift/region-style-loading.browser.test.mjs`

By the repo's naming, dropping `.browser` would add it to the fast gate's pure tests. That job has a 15-minute limit and most other jobs wait for it, and this test seeds a full project and takes five to eight minutes. The other two `.browser.test.mjs` files in that folder are not in CI either.
