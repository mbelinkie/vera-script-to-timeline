# #137 r13: check against the review rules

**Verdict (r14, December 10):** r14 makes the three fixes this check asked for and changes nothing else. Cards, change marks and wording now all match the rules and the spec. r14 is ready for the Producer's approval; it is not accepted until the Producer approves it.

**Verdict (r13):** r13 fixes everything the brief asked for in the cards and the change marks; every wording and label fix in the brief is right on screen. A few small things outside the brief were still off, so r13 needed one short r14 (below).

Checked on December 10, 2026, against `docs/investigations/issue-1403/design-fix-brief.md`, the Producer's December 10 decisions (cards keep their type colour with green or red outlines and NEW / REMOVED tags; music bars stay purple; "Footage may be too short" is amber; rows are exact S03 rows) and the #128 scenario content spec.

## r14 result (December 10)

r14 (`Shared S03 Review Foundation - issue 137 r14.dc.html`) was checked the same way as r13.

- **Only the three fixes changed.** The r14 page differs from r13 in exactly three lines: I01's row frame (`tone: "new"` → `"neutral"`), O08's Unbounded copy, and C12's S05 offline line.
- **Fix 1, I01:** r9 and r10 now sit in a grey frame. The script read every mark again: the two green frame borders are gone, and the new clip keeps its green NEW outline, both continuation labels and its boxed values. In the combined review (CR-I) the same change shows, and nothing else differs.
- **Fix 2, O08 Unbounded:** shows "VERA can't bound the conflict. Reconcile Resolve changes before updating the timeline." with "Review Resolve changes".
- **Fix 3, C12 S05 offline:** shows only the spec's Blocked line. The #123 side keeps its line.
- **Cards:** identical to r13 on every example (rules CLI: Same 36).
- **Marks:** T23 holds on every page, as for r13. Apart from I01 and CR-I, every extracted page is identical to r13.
- **C07** stays one decision in both reviews, as the Producer decided.

## What was checked, and how

- **Cards** (which rows get a card, Selected or Blocked, the choices, badges and summary counts): read from r13's rendered page by a small script, for every example and case in both reviews, and compared with `tests/data/review_scenarios/*/design.json`.
- **Change marks**: a new rule, T23 in `python/vera_timeline_agent/review_target_rules.py`, lists for each example and review which view must be marked, which must stay plain, and which kinds of mark (with their colour) the marked view must show. The same script read every mark r13 draws (outlines, boxes, strike-throughs, NEW / REMOVED tags, section tags, rings) and checked them against T23: 56 example pages (every case, both reviews), each in both views, 112 views in all.
- **Wording and labels**: each screen's text compared with its section of the #128 spec.
- **Captures**: every example, both reviews, both views, saved for the record.

The four screens with no rows or cards (I07, O01, O08, O10) have nothing to mark; they were captured in every controlled state and their wording checked.

## Card results

All 36 runnable examples still give the design's cards (`uv run python -m vera_timeline_agent.review_target_cli`: Same 36, Not run 4).

What r13 shows, example by example, matches the brief:

- **CR-O**: four updates (C09, C05, C01, C16 Blocked), "3 selected · 1 blocked". O04b is gone.
- **O09**: the frozen plan is C09, C05, C01, with C16 Blocked and not submitted; "All 3 selected updates verified…".
- **O03**: r15 with the badge "Newer script version available".
- **C12**: one card on the merged r8/r9 row, with neighbours r7 and r10.
- **C13**: one card on rows r6 and r7.
- **CR-I**: "5 to decide · 1 blocked", I08 carries "Deferred last review", C17a offers four choices.
- **C17a**: four choices in the #123 review; Blocked in S05 with "Resolve changed this row too. Review Resolve changes first."

r13 changed no card. design.json already held the brief's target values, so only three entries changed, and only in their text: C12's and C13's titles now read as r13 shows them ("2 rows merged beneath a Graphic", "2 Footage clips trade rows"), and C17a's note no longer calls its four choices an open question.

No mismatch, so nothing to judge between r13 and a rule.

## Change-mark results

**The rule holds on every page the script could read.**

- **Only the newer side is marked.** In every #123 example the Script view is plain; in every S05 example the Resolve view is plain. In C17a and C17b (#123) each view marks its own change, and the S05 C17a marks only the Script view.
- **Red only means gone.** No red mark anywhere except on removed cards, cut words, removed rows, removed music, removed section markers and "Moved from here".
- **Every example shows the marks T23 asks for**, for example: C02 has struck-out words, a boxed Footage end, the new On Camera card and its "↩ On Camera resumes" strip; C09, C16, I01, CR-O and O09 box their changed durations; I03 boxes its new clip's range; O07a/b/c mark the section marker removed, renamed and moved; O03 boxes the new words.
- **"Footage may be too short" is amber**, with its label, on both views (it describes the footage, not a change, so it isn't a change mark).

**What the script covers, and what was checked by eye.** The script checks which view is marked, the colour of every mark, and that each kind of mark T23 asks for is present. It does not check that each box sits on exactly the right start, end or duration. That part was checked by eye on the captures. The captures checked by eye (C02, C09, C13, C15b, I01 and the combined reviews among them) put each box on the changed value, and the NEW / REMOVED tags on the right cards.

One mark is off. **I01** draws a green frame around its two rows (r9 and r10), but those rows aren't new; only the clip that crosses the heading is. Every other multi-row change uses a neutral frame (C12's `2 ROWS`, C13's two rows) or the moved and removed colours. It is in the follow-up prompt below.

## Wording results

Every wording and label fix in the brief is on screen as asked: the CR-O and O09 counts and lines, O03's badge, C12's and C13's titles and choices, CR-I's counts and "Deferred last review", C17a's four choices and its S05 Blocked line, and C14 without "Visual Undefined" (the spec's C14 entry now matches the screen).

Two screens still differ from the spec, both outside the brief: O08's "Unbounded" copy and the extra offline line in C12 (S05). Three smaller differences were judged not worth an r14. All are listed below.

## What still needs fixing

Only small things are left. None of them changes a card or a rule.

### Follow-up prompt for Claude Design (r14)

> **#137 r14: three small fixes to r13.** Fix only what's below. Everything else in r13 stays as it is, including the mark rule, all r13 wording and the S03 rows.
>
> 1. **I01: no green frame around the rows.** r13 draws a green frame around r9 and r10. Green means new, and these rows aren't new. Use the neutral frame C12 uses for `2 ROWS`, or no frame. The new clip keeps its green NEW outline, the "Continues after heading ↓" / "↑ Continued from before heading" labels, and its boxed values.
> 2. **O08 "Unbounded" panel: use the spec's copy.** Replace "Resolve changed after this review opened, or VERA can't bound the conflict." and "No outbound update proceeds with unreviewed Resolve changes. Review them inbound first." with `VERA can't bound the conflict. Reconcile Resolve changes before updating the timeline.` Keep the action `Review Resolve changes`.
> 3. **C12, S05, "New bridging Graphic offline": drop the extra line.** Remove "Media offline locally — not evidence of removal." above the Blocked text. Keep the spec's line `SENSOR RESPONSE · ONE EVENT is offline locally — this atomic merge is blocked. …`. The #123 side keeps its line; the spec gives no #123 copy here.
>
> How to check: compare each screen with its section of `docs/prototypes/issue-128/paired-123-s05-scenario-content-spec.md`.

### Noted, not worth an r14 on their own

- **O02**: the spec's consequence line is shown in two parts that follow the selection ("Creates v5 · v4 is not changed", then "Includes the previously skipped Graphic range." or "The skipped Graphic range remains outstanding unless selected."). That reads better than the spec's single line, so the spec should follow the screen.
- **O10**: the steps show as short labels ("Prepare", "Duplicate v3" …) rather than the spec's "Preparing timeline…" lines. The spec has no state that shows the steps in progress, so this can wait for the build.
- **O01, I07, O08**: their titles appear only in the harness scenario list, not on the page. That's a harness label, not product copy.
- **Deliberate, per the build note:** bank rows follow S03 ("No sound", "FUTURE LOGGED CLIP", r17's "Close view · crew cleaning the housing") where the spec's row bank differs; C13's neighbours r5 and r8 open on demand (a swap isn't a structural change, so this matches fix 3's reasoning); C14's title and summary mention the removed Footage (Producer, Dec 9).

## Questions for the Producer (r13; question 1 decided, and r14 answers question 3)

1. **C07 in the #123 review: one decision or two?** **Decided (Producer, December 10): one decision**, the same as S05 and the rules. r13 already shows it, and the spec's C07 section now says so. The spec had followed accepted #123 change 10, which gave the row move and the cut-point move separate decisions.
2. **Should the Blocked status in the left panel stay red?** The new rule says red means gone. r13 keeps the Blocked badge and its reason box red, which is a status, not a change mark. **Recommendation: keep it red.** Red is the expected colour for "can't go ahead", and the rule is about marks on the rows.
3. **r14 or accept r13 now?** The fixes left are small, but the app has to match the approved design exactly, so a wrong colour or line would carry into the build. **Recommendation: a short r14 with the prompt above, then approve.**

## Files

- `Shared S03 Review Foundation - issue 137 r13.dc.html` and `Issue 137 r13 build note.md`: r13 as received (sizes and checksums in `README.md`).
- Captures (not in the repo): `~/.local/share/vera/issue-137/r13/captures/` (120 example views; the panel-only screens in `panels/`; `INDEX.md` lists them).
- The check scripts and their output (not in the repo): `~/.local/share/vera/issue-137/r13/tools/` and `extract/`.
