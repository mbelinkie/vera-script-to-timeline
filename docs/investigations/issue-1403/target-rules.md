# TL#1403, part 2: the rules the #137 design needs

**Verdict: 22 rules reproduce the design's review cards for all 36 examples that can be run.** The design is consistent enough to build from. A handful of places need a design decision or a design fix before backend tickets are written; they are listed below.

This works backwards from the design, as the Producer asked on Dec 10:
1. Write rules that produce the design.
2. Find where the design can't follow one rule, and fix the design.
3. Then write backend tickets so VERA follows those rules.

This document covers steps 1 and 2. Presenter footage is months away, so these rules are the target, not today's code. Part 1 ([report.md](report.md)) compared the design with today's code.

## How it was checked

- `python/vera_timeline_agent/review_target_rules.py` is a working prototype of the rules below. VERA doesn't use it.
- `uv run python -m vera_timeline_agent.review_target_cli` runs it on every example in `tests/data/review_scenarios/` and compares its cards with what the design shows.
- `tests/test_review_target_rules.py` fails if any example stops matching. When backend work starts, these become the acceptance tests.
- Four examples can't be run, because they are screen states, not changes: I07 (review lifecycle), O01a (first creation), O08 (Resolve connection) and O10 (render).
- **What the comparison covers:** the parts of the design these rules decide:
  - which rows get a card, and which changes share one card;
  - each card's state, its choices, and whether it is Selected or Blocked;
  - the Dormant and "Deferred last review" flags;
  - the summary counts.
- **What it doesn't cover:** wording, consequence text and change marks. Those are listed under design fixes.
- **Facts Resolve doesn't report to VERA today:** framing, offline media, an earlier Defer and a newer script version. These are given to the rules in a small `future.json` per example. Each one is a backend ticket.

## The rules

### What counts as a change

- **T1. A row that only slid is not a change.** When an earlier row is cut, added or changes length, every later row moves. That move is never shown, in either direction. The edit that caused it is the change.
- **T2. Rows removed next to each other are one change.** For example, cutting r11–r13 is one card covering three rows (C05).
- **T3. A new row is one change.**
  - In the script, rows added next to each other are one card.
  - In Resolve, a clip placed in a gap between rows is a new row, named after the row before it (C04's "r4b").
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

### The inbound review (Resolve → script)

- **T14. A row only Resolve changed:** Accept Resolve, Keep current script, Defer. It starts Undecided.
- **T15. A row both sides changed:**
  - **Compatible** when they changed different clips and neither side added, removed or moved the row. It offers Accept Resolve, Keep current script, Combine both changes, Defer (C17a).
  - **Conflict** otherwise. It offers Accept Resolve, Keep current script, Defer (C17b).
- **T16. A Blocked card has no choices** and says why.
- **T17. Deferred last review.** A row that was deferred in the last review and still differs is marked "Deferred last review" (I08). This needs VERA to remember Defers between reviews.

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
- **T21. Summaries count cards, not rows.** C05's three removed rows are "1 selected".
- **T22. Newer script version.** If the script changed after the review was opened, the review says "Newer script version available" (O03).

## Where the design needs a decision or a fix

The rules above fit every example. These points are where the design, the spec, or two screens of the design disagree, so one of them has to change.

### Decisions to make

1. **C17a: four choices, or Combine only?** The design shows four. The spec shows only "Combine both changes".
   - Recommendation: four. Every other card offers Accept, Keep and Defer, and T15 just adds Combine when the changes don't collide.
2. **C06: when two passages swap, which one moved?** T4 says the one that went later, so moving r11–r13 after r16 reads as "r11–r13 moved", not "r14–r16 moved". Please confirm that is how you think about it.
3. **O05: a new narrated row, Selected or Blocked?** The design shows Selected ("narration audio is generated on update"). The spec says Blocked until a recording or placeholder audio exists.
   - Recommendation: Selected, as the design shows, since generating narration is backend work we can plan for.
4. **I03: three choices or four?** The design offers Accept Resolve, Keep current script, Defer. The spec has a fourth outcome, and its request text differs. Which outcome is missing?
5. **C17a outbound: what does the Blocked card say?** The design's reason is "Resolve changed a Graphic range that overlaps this script rewrite". Under T19 the general reason is "Review Resolve changes first".
   - Recommendation: the general reason, since the inbound review treats the same two changes as compatible, not overlapping.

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
    - Suggested rule: on the newer side only, box every changed start, end and duration. Wash changed words. Use red only for removed.
11. **Labels the spec asks for but the design doesn't show:**
    - O02's title and summary;
    - C15's full summary;
    - I08's "Deferred last review" badge inside CR-I;
    - C04's number badge.
12. **Smaller wording differences from the spec:**
    - C02's evidence note;
    - I01's Blocked reason;
    - C14's title and consequences, though the Producer approved C14's screen on Dec 9;
    - the "OC RESUMES" strip, where the spec itself gives two versions;
    - C08 and C11 name clips by description where the spec uses file names.

The design consistently never shows rows that only slid, which matches T1.

## What the backend will need (step 3, after the decisions above)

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
