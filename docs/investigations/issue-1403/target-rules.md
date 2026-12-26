# TL#1403, part 2: the rules the #137 design needs

**Verdict: 22 rules reproduce the design's review cards for all 36 examples that can be run.** The design is consistent enough to build from. The Producer settled the five open decisions on Dec 10. Seven design fixes remain before backend tickets are written; they are listed below.

This works backwards from the design, as the Producer asked on Dec 10:
1. Write rules that produce the design.
2. Find where the design can't follow one rule, and fix the design.
3. Then write backend tickets so VERA follows those rules.

This document covers steps 1 and 2. Presenter footage is months away, so these rules are the target, not today's code. Part 1 ([report.md](report.md)) compared the design with today's code.

## How it was checked

- `python/vera_timeline_agent/review_target_rules.py` supplies the offline review cards and the design comparison.
- `uv run python -m vera_timeline_agent.review_target_cli` runs it on every example in `tests/data/review_scenarios/` and compares its cards with what the design shows.
- `tests/test_review_target_rules.py` fails if any example stops matching. When backend work starts, these become the acceptance tests.
- Four examples can't be run, because they are screen states, not changes: I07 (review lifecycle), O01a (first creation), O08 (Resolve connection) and O10 (render).
- **What the comparison covers:** the parts of the design these rules decide:
  - which rows get a card, and which changes share one card;
  - each card's state, its choices, and whether it is Selected or Blocked;
  - the Dormant and "Deferred last review" flags;
  - the summary counts.
- **What it doesn't cover:** wording, consequence text and change marks. Those are listed under design fixes.
- The examples use `future.json` for framing and offline media. I08 and CR-I replay prior answers, and O03 supplies a later script. See [review memory](inbound-readback.md#review-memory-1432).

## The rules

### What counts as a change

- **T1. A row that only slid is not a change.** When an earlier row is cut, added or changes length, every later row moves. That move is never shown, in either direction. The edit that caused it is the change.
- **T2. Rows removed next to each other are one change.** For example, cutting r11–r13 is one card covering three rows (C05).
- **T3. A new row is one change.**
  - In the script, rows added next to each other are one card.
  - In Resolve, a clip placed in a gap between rows is a new row, named after the row before it (C04's "r4b").
  - Clips stacked on V1 and V2 over the same gap are one new row holding all of them (I09; the Producer, Dec 21, #1895). Clips that touch end to end in the same gap are one row too. A space between two clips makes two rows. I09 was added after the design, so it has no screen and isn't one of the 36 examples above.
- **T4. A moved passage is one change.** The moved rows are the fewest rows that explain the new order. If two passages simply swap places, the one that went later is the one that moved (C06).
- **T5. A merge is one change on the surviving row.**
  - In the script, a removed row whose words now sit in the row before it has been merged into that row (C12).
  - In Resolve, a new visual that spans several rows inside one section proposes merging them. The card goes on the first row.
- **T6. A music bed belongs to the row it starts in.** Adding, removing, moving or resizing a bed is one card on that row. A moved bed's card goes on the row it used to start in (C15a–c, C16).
- **T7. A script row changed** when its words changed, or when any clip in it changed its place inside the row, its length, its source range, its media or its framing.
- **T8. A section heading is a marker with its own card.** Adding, removing, renaming or moving a heading is one card (O07a–c).
- **T9. A Resolve row changed** when a clip in it was trimmed, slipped, replaced, removed or reframed.
  - A clip that moves differently from the rest of its row counts too (C18).
  - Changing framing needs the read-back to read framing.
- **T10. A Resolve visual can't cross a section heading.** If one does, the rows it covers get one Blocked card: "One script visual cannot cross a section heading." Music beds may cross headings (I01, C15c).
- **T11. A full-row picture added on top hides what's beneath, and keeps it.** If a new opaque picture covers a whole row above its visuals, the hidden visuals are kept as dormant alternatives (I02). Transparent Graphics and cutaways that don't cover the whole row are ordinary added clips (C09, C10).
- **T12. A picture placed over a Need to Find fulfils it.** If the only thing hidden is a Need to Find placeholder, the card offers to fulfil it rather than keep it dormant (I03).
- **T13. Changes that touch the same row are one card.** For example, I01's trimmed footage and its crossing visual are one Blocked card.
  - Two rows that each took a clip the other gave up are one card (C13), whether the media was replaced in place or the clips were dragged. An example's `cards` in `design.json` lists the rows one decision covers, so the check fails if they split.
  - A clip dragged clear of its row and over one other row belongs to that row now, as if it were added there (#2100). Both rows are one card. A row is where its words are, not where its pictures reach, so an L cut doesn't change whose clip it is.
  - It is Blocked when no single row holds the clip: it lies over several rows, or in a gap, which a script can't hold. A clip parked after the last row counts as in a gap.
  - An edited row with any clip lying in a gap between words is Blocked, because the next build closes the gap and the clip would land on other words. New rows fill a gap. A row's own picture may still finish where its words were cut short. So is a whole row laid over others, and a new visual joining rows when one of them also moved or traded a clip this way.

- **T24. A transition belongs to the divider between two rows** and has its own card, named after both ("r14|r15"). This is the accepted [#137 addendum](https://github.com/mbelinkie/vera-script-to-timeline/issues/137#issuecomment-7385479670), T1 to T8.
  - Only a built-in Cross Dissolve can be accepted. Any other effect, or one Resolve won't describe, offers Keep or Defer and says why.
  - When its two rows part, the old transition goes with the row's card and is kept for review. The new divider starts as Cut.
  - Outbound, adding or removing one is Selected. Changing one, one that doesn't fit, and any change to a row beside one are Blocked until they are proved.
  - The same holds beside a transition only Resolve has (#2100). A script change to a row it joins, a row added or moved to that cut, a merge across it, and another transition on that cut are Blocked. A transition beside a new or moved row that has to wait is Blocked too.
  - An Edge Wipe's angle can't be read from the timeline, so the review lists it under `notChecked`.

- **T27. Cut words come only from the narration clip** (C02). A word is cut when its recorded timing falls in the part of the recording that is gone, within two frames. The card lists them in `cutWords`, and accepting takes them out with the script page's own text edit, ending the sentence where it now ends. The row then needs a new recording.
- **T28. Unverified program audio is Blocked.** That covers narration that was deleted, replaced, sped up, cut partway through a word, unreadable or untimed, and new sound on the narration track that isn't a new picture's own sound.

- **T29. Unclear presenter visibility is Blocked** (C14). It applies when a narrated row's whole main picture is replaced by new clips, or the presenter's own clip gets other media or is covered. VERA knows the answer for media the build used, or once somebody says (`--presenter-visible MEDIA_ID` or `--presenter-not-visible MEDIA_ID`). It remembers that answer.
- **T32. A clip turned off in Resolve is Blocked** (#2100), with every other change in its row, because accepting would save it as playing. Turning it on or deleting it in Resolve clears it. A clip whose state Resolve won't give is Blocked too.

- **T30. A conflict VERA can't bound stops the review.** A clip or transition with no readable place could affect any row, so nothing can be reconciled or updated (`unbounded`, `cannotTell`). A clip read only in part blocks just its own row.

### The inbound review (Resolve → script)

- **T14. A row only Resolve changed:** Accept Resolve, Keep current script, Defer. It starts Undecided.
- **T15. A row both sides changed:**
  - **Compatible** when they changed different clips and neither side added, removed or moved the row. It offers Accept Resolve, Keep current script, Combine both changes, Defer (C17a).
  - **Conflict** otherwise. It offers Accept Resolve, Keep current script, Defer (C17b).
- **T16. A Blocked card has no choices** and says why.
- **T31. Resolve changed again.** A second read just before reconciling (`--latest-observation`) is compared with the one under review. Any difference refuses the reconcile and names the rows. Without that second read the review says `not checked`.
- **T17. Deferred last review.** A row that was deferred in the last review and still differs is marked "Deferred last review" (I08). This needs VERA to remember Defers between reviews.

- **T25. Keep current script queues a correction.** The next outbound review gives those rows one Selected card that puts them back to the script, sharing the card with any script change there. The correction remembers what Resolve held. If Resolve changes the row again, it lapses and the row is Blocked until it is reviewed. Correcting an unreadable transition, or a row beside a transition, stays Blocked.

### The outbound review (script → Resolve)

- **T18. Every script change starts Selected.** That includes:
  - adding, removing, moving and merging rows;
  - adding or removing a clip inside a row;
  - framing;
  - music;
  - section markers;
  - a new narrated row, whose narration is generated on Update (O05).
- **T19. Blocked if Resolve changed the row too.** The reason is "Review Resolve changes first" (C17a).
- **T20. Blocked if the change's media is offline** (C16 inside CR-O and O09).
- **T33. The parts of one script edit wait together** (#2100). A join or split, of a whole row or a few words, or a moved passage changes several rows. If any of them is Blocked, for whatever reason, all of them are, because sending part would lose or repeat words.
- **T21. Summaries count cards, not rows.** C05's three removed rows are "1 selected".
- **T26. Skipped last update.** A row skipped in the last finished update and still different is marked `skippedLastUpdate` (O02). Blocked rows were never skipped, and an unfinished update changes nothing. See `outbound-review-memory.ts`.
- **T22. Newer script version.** If the script changed after the review was opened, the review says "Newer script version available" (O03).

## Where the design needs a decision or a fix

The rules above fit every example. These points are where the design, the spec, or two screens of the design disagree, so one of them has to change.

### Decisions (the Producer, Dec 10)

1. **C17a offers four choices:** Accept Resolve, Keep current script, Combine both changes, Defer. Combine is added whenever the two sides changed different things (T15). The spec's Combine-only version is dropped.
2. **When two passages swap, the one that went later is the one that moved** (T4). Moving r11–r13 after r16 reads as "r11–r13 moved".
3. **O05: a new narrated row starts Selected,** and its narration is generated on Update, as the design shows. The spec's "Blocked until audio exists" is dropped.
4. **I03 keeps three outcomes:** Accept Resolve, Keep current script, Defer. "Use clip, keep request open" is dropped as an edge case, and the spec is updated to match.
5. **C17a outbound's Blocked reason is the general one:** "Resolve changed this row too. Review Resolve changes first." (T19). The design's "overlaps this script rewrite" wording goes, because the inbound review treats the same changes as compatible.

The #128 scenario content spec now matches all five decisions: I03, C17a (choices and S05 reason) and O05.

### Fixes the design needs

6. **CR-O and O09 still include the retired O04b.** It rewrites r13, which C05 removes in the same review, so it can't happen.
   - Fix: remove it. CR-O becomes "3 selected · 1 blocked", and O09 becomes "All 3" and "1 not attempted".
7. **O03 shows the retired O04a's story** and has no "Newer script version available" badge. It should show O03's own story (r15 changed again) with the badge.
8. **C12 doesn't show the merge as a structural change.** The spec has "2 ROWS" / "MERGED ROW" headers and the line "2 rows → 1 · one merge". The design hides the neighbouring rows the way it does for a simple edit.
   - Fix: treat a merge like a row removal (T5).
9. **C13 uses rows r7 and r9 with a gap,** where the spec has neighbours r6 and r7. Minor, but it should match the spec.
10. **Change marks don't follow one rule.** This is the biggest fix, and it is display only:
    - **Newer side:** the design says "mark only the newer side", but C17a outbound marks the older Resolve view and leaves the newer script view plain.
    - **Durations:** changed durations are boxed in C02, C03a, C07 and C13, but not in C09, C16, I01, CR-O or O09.
    - **Start and end points:** I03's new clip has no boxes; I01, I02 and I08 box theirs.
    - **Unmarked changes:** section-marker changes (O07a–c), C02's new On Camera card and a moved "OC RESUMES" strip have no mark.
    - **Colours:** red means "removed" everywhere except the red ring, which means "Footage may be too short". Changed words get a green wash (O03), but changed values get a green box.
    - Suggested rule: on the newer side only, box every changed start, end and duration. Box changed words too, like other values (`design-fix-brief.md`). Use red only for removed.
11. **Labels the spec asks for but the design doesn't show:**
    - O02's title and summary;
    - C15's full summary;
    - I08's "Deferred last review" badge inside CR-I;
    - C04's number badge.
12. **Smaller wording differences from the spec:**
    - C02's evidence note;
    - I01's Blocked reason;
    - C14's title and consequences: no change, because the Producer approved C14's screen on Dec 9 (`design-fix-brief.md`);
    - the "OC RESUMES" strip, where the spec itself gives two versions;
    - C08 and C11 name clips by description where the spec uses file names.

The design consistently never shows rows that only slid, which matches T1.

## What the backend will need (step 3, after the design fixes above)

Grouped roughly into tickets. Each one is tested by the examples named, through `tests/test_review_target_rules.py`.

- **Inbound read-back:**
  - recognise a ripple as one change (T1);
  - give rows to clips that span rows or sit between rows (T3, T5, T10);
  - recognise moved passages (T4);
  - read framing (T9);
  - read media availability (T20).
- **Inbound review:** offer the choices and states (T14–T16), and dormant visuals and Need to Find (T11, T12).
- **Review memory:** remember Defers between reviews (T17), and notice a newer script version (T22).
- **Outbound update:** carry out every Selected change in place. That means:
  - adding, removing, moving and merging rows;
  - adding or removing clips;
  - framing;
  - music beds;
  - section markers;
  - moving and resizing stills and placeholders;
  - generating narration for new rows.
  Later rows simply slide, with no card. The update must never be all-or-nothing because a later row can't move.
- **Outbound review:** Block a card when Resolve changed its row or its media is offline (T19, T20), and count cards in summaries (T21).

## Re-running

```bash
uv run python tests/data/review_scenarios/generate.py
uv run python -m vera_timeline_agent.review_target_cli
uv run pytest -q tests/test_review_target_rules.py
```
