# #137 closeout: what is proved about r14, and what is left

Checked on December 21, 2026 against `main` at `b4aa25be`. r14 is unchanged, and the
Producer's December 10 approval stands. **#137 can't close yet:** four criteria
have something left, listed at the end.

## Run the checks

```sh
python3 docs/prototypes/issue-137/derive_r14.py
node docs/prototypes/issue-137/check_r14.mjs              # about a minute
node docs/prototypes/issue-137/check_r14.mjs --built-in   # adds r14's own checks, many minutes
uv run python -m vera_timeline_agent.review_target_cli
```

r14 loads React from unpkg.com. Offline, pass `--react FOLDER` with the two React
18.3.1 production files.

**Results**

- **Rebuild:** r14 comes out byte for byte from the accepted #125 r29 page. 5,385 of its
  5,967 lines are r29's and 582 are review-only. A changed source or changed steps stops
  the rebuild. The steps were recorded from r14 after approval, so they reproduce it but
  aren't how Claude Design made it.
- **Browser check:** 234 screens pass, covering both reviews, both sizes and both views in
  each example's default state. All 84 shared pairs have identical rows. A copy of r14
  with an editable row and with focusable former rows was refused.
- **r14's own checks:** 380 screens, including every controlled state, with no repeated
  IDs, clipping, collisions or connector conflicts.
- **Rules:** 36 examples Same, 4 not run because they are screens without changes.

## Criteria

| Criterion | Result | Evidence |
| --- | --- | --- |
| Accepted sources pinned and unchanged | Met | `derive_r14.py` checks #125 r29 (commit `21c3bd7b`), #135 and #140 |
| One checked transformation, with source, step and output hashes | Met | `derive_r14.py` and `r14-from-r29.json` |
| One corpus, registry, row path and harness for both reviews | Met | 31 registered examples; 84 matching pairs. The Producer retired I04, I05, O04 and O06, and I06 became C18. |
| Identities stay unique when a row appears twice | Met | 24 repeated rows, no repeated IDs |
| C12 connector lanes at both sizes | Met | No lane conflicts in r14's own checks |
| Every smoke case renders | Met | All live cases. "Preserved as-is" (I04) and timeline bounds only (I05) are retired. |
| No editor controls; former rows can't take focus | Met | 234 screens, 40 former rows |
| Footer usable through the full scroll; nothing overlaps or overflows | Met | Both checks, both sizes |
| Pointer and keyboard match, focus stays visible, nothing changes | **One gap** | 41 marks and cards match and change nothing. (Pointing at a music mark also lights the clip words around it.) Focus is lost for two Tab presses beside a clip with an approximate start (r7 in C12). |
| Filenames, hashes, checks and a Producer checklist | Met | This page and the [README](README.md) |
| Producer accepts the foundation | Met | [December 10](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7591094319) |
| Decision matrix for limits and removed controls | Met | Next section |
| Transition cases T1–T8 in both reviews | **Not met** | The [addendum](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7385479670) is accepted, but r14 doesn't draw its cases |
| Comments and parked rows never become review changes; every case has a safe refusal | **Partly** | r14 shows neither, and the backend blocks a merge that would strand a pinned comment. Transition cases have no refusal yet. |
| Every promise has evidence or an exclusion | **Not met** | See "What is left" |

## What the review keeps from authoring

| r29 authoring feature | In the review | Limit |
| --- | --- | --- |
| Editing words, rows, sections and cards | Removed. The rows stay readable. | Resolve can't split rows or edit section headings |
| Moving and trimming visuals and music | Removed. Marks show the range on hover or focus. | r14's screen-reader labels on music marks still say "Drag, or use the arrow keys" |
| Adding and editing transitions | Removed. Changes appear at row dividers, per the addendum. | Only verified effects (#292). Not drawn in r14. |
| Comments | Not shown, never imported from Resolve | A merge that would strand a pinned comment is Blocked |
| Stash and parked rows | Not shown, never a change | None |
| Framing, Wide or Tight | Shown as one value, boxed when changed | Compared only when readable at build and on read-back |
| Offline media | Shown as offline, never as removed | Some clips' availability can't be read |
| Cut words | Shown struck through | A shorter picture alone never proves words were cut (#145) |

## Producer checklist

Nothing here needs a new approval. To look at r14 yourself:

1. In this folder run `python3 -m http.server 8137 --bind 127.0.0.1`.
2. Open `Shared S03 Review Foundation - issue 137 r14.dc.html?surface=review` on that server.
3. Choose CR-I with "#123 inbound", then CR-O with "S05 outbound".
4. Switch between 1280 × 800 and 1024 × 768.

## What is left

1. **Draw T1–T8 in both reviews.** This is design work. The
   [#128 and #138 prompts](../../design-prompts/issue-128-138.md) include it.
2. **Fix two keyboard and screen-reader defects:** the lost focus, and the music-mark
   labels. The prompts ask for both in the new copies, because r14 stays as approved.
3. **Give each backend gap an owner.** The review backend doesn't yet:
   - treat C13 as one card (it makes two, and the rules check misses it);
   - make cards for transition changes;
   - queue a Resolve correction for "Keep current script";
   - take the cut words out of the script when C02 is accepted;
   - remember outbound skips (O02);
   - carry out most outbound changes, or give each its own result and retry (#593 is open);
   - detect unverified program audio, unclear presenter visibility, a conflict it can't
     bound, or Resolve changing again during a review.

If the Producer agrees that 1 and 2 belong to #128 and #138, and 3 to backend tickets,
#137 can close without another r14.
