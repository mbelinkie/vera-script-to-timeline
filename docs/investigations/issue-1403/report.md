# TL#1403: do VERA's three-way rules reach the #137 design's results?

**Verdict: mostly no.** The rules agree with the design on 8 of the 40 live entries. They disagree on 25. On 3 more the design needs a rule that doesn't exist yet. The other 4 are screen states the rules don't cover. Most disagreements are not bugs: the design shows script changes going out to Resolve that today's update code deliberately refuses. Three are real gaps in the rules: a Resolve ripple edit floods the review, framing edits in Resolve are invisible, and a same-length narration rewrite is refused while a longer one is allowed.

## What was run

- Each live #137 example is stored under `tests/data/review_scenarios/<ID>/` in the existing formats, unchanged:
  - `inbound.json` and `outbound.json`: the #102 three-way input, with the same keys as `tests/data/three_way_compare/example.json`.
  - `outbound.delivery.json`: the #104 delivery views.
  - `design.json`: what the hand-decided design shows.
- `tests/data/review_scenarios/generate.py` writes them all. The timeline is a synthetic 22-row harbour story shaped after the S03 row bank in the scenario spec. The Resolve read-back is made by the real read-back code from a before/after list of clips, so it is exactly what VERA would report for that edit.
- `uv run python -m vera_timeline_agent.review_scenarios_cli` runs every example through the rules unchanged and prints the table. Add `--json` for full detail, or `--resolve-21-1` to plan for a Resolve that can't move clips.
  - Inbound (#123, Resolve changes coming back): `compare_three_way_rows`.
  - Outbound (S05, script changes going out): the same comparison, then the #104 update planner (`plan_rows`, "all safe rows", `freeze_plan`).
- The outbound plan assumes Resolve Studio 21.2, which can move and trim clips in place. On 21.1 almost everything is refused; only the same-length picture swaps (C08, C13) would go out.
- Assumption: Graphics, stills and placeholders are image sources in these fixtures. If VERA delivers some Graphics as video, the "still or placeholder" refusals below don't apply to those Graphics.
- Inbound choices (Accept Resolve, Keep current script, Combine, Defer) have no rule anywhere yet. That is on purpose: #102 leaves out adopting Resolve changes. They are listed once as candidate rule R1 and are not counted against each example. "Match" on the inbound side therefore means the rules spotted the same change the design shows.

## The table

| ID | Result | #123 inbound (Resolve → script) | S05 outbound (script → Resolve) |
|---|---|---|---|
| C01 On Camera framing | Mismatch | Rules see no change: the read-back doesn't read framing (M10). | Refused: a framing change needs the clip recreated (M4). |
| C02 Words cut + Footage end | Mismatch | Rules flag r8 and all 14 later rows, because the ripple moved them (M8). | Refused: it changes the timeline's length, and later rows hold stills and placeholders that can't be moved (M3, M6). |
| C03a Footage ends earlier | Match | r6 Resolve changed. | r6 Selected (moved and trimmed in place). |
| C03b Graphic starts later | Mismatch | Match: r13 Resolve changed. | Refused: a still Graphic can't be moved in place (M3). |
| C04 Visual-only row added | Mismatch | The new clip belongs to no row, and all 18 later rows show as changed (M8, M9). | Refused: adding a row is not done in place (M1). |
| C05 Three rows removed | Mismatch | r11–r13 changed, plus 9 later rows from the ripple (M8). | Refused: removing rows is not done in place (M1). |
| C06 Three-row passage moved | Mismatch | r11–r13 plus the 3 rows they jumped over (M8). | Refused: reordering rows is not done in place (M1). |
| C07 Row moved + cut point | Mismatch | r5 plus the 2 rows it jumped over (M8). | Refused: reordering (M1). |
| C08 Footage replaced | Match | r3 Resolve changed. | r3 Selected (picture swap). |
| C09 Opaque cutaway | Mismatch | Match: r5 Resolve changed. | Refused: adds a clip inside a row (M2). |
| C10 Transparent Graphic | Mismatch | Match: r2 Resolve changed. | Refused: adds a clip inside a row (M2). |
| C11 One visual removed | Mismatch | Match: r7 Resolve changed. | Refused: removes a clip inside a row (M2). |
| C12 Two rows merged | Mismatch | The bridging Graphic spans two rows, so it belongs to none (M9). | Refused: removes a row and adds clips (M1, M2). |
| C13 Clips trade rows | Match | r6 and r7 Resolve changed. | Both Selected (two picture swaps). |
| C14 Voice Over → On Camera | Mismatch | Match: r21 Resolve changed. | Refused: removes two clips and adds one (M2). |
| C15a M1 added | Mismatch | The new bed spans three rows, so it belongs to none (M9). | Refused: adds a clip (M2). |
| C15b M1 removed | Mismatch | Match: r8 (the bed's first row) Resolve changed. | Refused: removes a clip (M2). |
| C15c M1 moves | Mismatch | Match: r8 Resolve changed. | Refused at both the old and the new place (M2). |
| C16 Music duration | Match | r19 Resolve changed. | r19 Selected (resized in place). The audio-offline Blocked state can't be encoded (R13). |
| C17a Both sides, compatible | Mismatch | Rules call it a conflict; the design says compatible and offers Combine (M11). | Blocked, as designed, but for a different reason (see M5). |
| C17b Both sides, incompatible | Match | Conflict, as designed. | Not shown in the design (inbound-only picker). |
| C18 Clip starts later | Match | r6 Resolve changed. | r6 Selected (moved in place). |
| I01 Visual across heading | No rule yet | Rules: r9 Resolve changed, and the new clip belongs to no row. Nothing is Blocked (R4). | - |
| I02 Covering visual, dormant | No rule yet | r8 Resolve changed; no rule keeps hidden visuals dormant (R5). | - |
| I03 Need to Find fulfilled? | Match | r17 Resolve changed; the three outcomes are R6. | - |
| I07 Lifecycle | Not run | Screen states, not a comparison input (R18). | - |
| I08 Deferred last review | No rule yet | r13 Resolve changed; no record of an earlier Defer exists in any format (R7). | - |
| O01a First creation | Not run | - | No baseline build, so there is no three-way input. |
| O01b Already current | Match | - | Nothing to plan. |
| O02 Update after a skip | Mismatch | - | Both refused: C03b's still Graphic (M3), C01's framing (M4). |
| O03 Row changed again | Mismatch | - | Refused: a same-length narration rewrite (M5). "Newer script version" has no rule (R15). |
| O05 Narrated row added | Mismatch | - | Refused: adding a row (M1). Generated narration on Update has no rule (R16). |
| O07a Marker removed | Mismatch | - | "Timeline markers are not updated" (M7). |
| O07b Marker renamed | Mismatch | - | Same (M7). |
| O07c Marker moved | Mismatch | - | Same (M7). |
| O08 Resolve connection | Not run | - | Capability states, not a comparison input (R18). |
| O09 Partial update, Retry | Mismatch | - | The frozen plan is all refused, as in CR-O. Partial failure and Retry happen during the write and can't be encoded (R18). |
| O10 Render | Not run | - | Render settings, not a comparison input (R18). |
| CR-I Combined inbound | Mismatch | C01 is invisible (M10). C17a is a conflict, not compatible (M11). I01 is not Blocked (R4). C03a, C08 and I08 match. | - |
| CR-O Combined outbound | Mismatch | - | Design: "3 selected · 1 blocked" (C05's three rows count as one update). Rules: all refused. C05's row removal (M1), C09's added clip (M2) and C01's framing (M4) are refused, and the length change then takes C16 down with them (M6). |
| I04, I05, O04, O06 | Retired | - | - |
| I06 | Retired | Became C18. | - |

Counts by group:

| Group | Match | Mismatch | No rule yet | Not run |
|---|---|---|---|---|
| Shared (C01–C18, 22 entries) | 6 | 16 | 0 | 0 |
| Inbound (I01–I08, 5 live) | 1 | 0 | 3 | 1 |
| Outbound (O01–O10, 11 live) | 1 | 7 | 0 | 3 |
| Combined (CR-I, CR-O) | 0 | 2 | 0 | 0 |

## The mismatches, by cause

Each cause says what it means in ordinary use, which side looks wrong, and what I recommend. Outbound causes come first, because they decide whether pressing Update does anything.

**M1. Adding, removing or moving rows doesn't go out to Resolve.** (C04, C05, C06, C07, C12, O05, CR-O, O09)
- In use: the Producer adds, cuts or reorders rows in the script, the outbound review shows them ticked and Selected, but Update refuses with "Make this change by hand, or build the timeline afresh."
- Which side: the design is ahead of the code. #104 says plainly that this "is not done in place yet".
- Recommendation: until #104 can do it, r13 should show these cards as Blocked with that reason. The alternative is to make row add/remove/move the next #104 step. This is the most common outbound case in the set.

**M2. Adding or removing a clip inside a row doesn't go out.** (C09, C10, C11, C12, C14, C15a, C15b, C15c, CR-O)
- In use: a new cutaway, lower third, removed clip, On Camera swap or music bed shows as Selected but is refused.
- Which side: the design is ahead of the code. #104 only moves, trims and swaps the clips already there.
- Recommendation: as M1, either show Blocked or build "add/remove one clip". Music beds (C15) and transparent Graphics (C10) are probably the most-wanted.

**M3. Stills, Graphics and placeholders can't be moved or resized.** (C03b, O02; also C02, C04, C05 and O05 through M6)
- In use:
  - Moving a Graphic's start (C03b) is refused.
  - Worse, any script change that makes the timeline longer or shorter has to move every later row. If any later row holds a still or a placeholder, the whole update is refused. In this story that is almost always true (rows r10–r13, r17 and r20).
- Which side: the code. #104 says moving stills in place "has not been measured" on 21.2.
- Recommendation: measure it. It is a cheap check with the #520 save/close/reopen loop. With stills treated as movable, C02 and C03b become Matches. That is the biggest single unlock in this report.

**M4. Framing changes don't go out.** (C01, O02, CR-O)
- In use: Wide → Tight on an On Camera row is Selected in the design but refused, because "that needs the clip recreated, which would lose its finishing".
- Which side: the design is ahead of the code.
- Recommendation: if framing is Resolve's zoom/position, #104 could set it in place without recreating the clip. That needs a small measurement. Until then, show Blocked.

**M5. A narration rewrite that keeps its length is refused, but one that changes length is allowed.** (O03, C17a)
- In use: re-recording a row's narration with the same duration (O03's "in plain words") is refused with the old 21.1 reason, "Only a video picture swap…". If the new take happened to be a few frames longer, 21.2 would replace it in place.
- Which side: the rules. That looks like an oversight: the narration-replace route only exists on the length-change path.
- Recommendation: file a small #104 fix so a same-length narration change uses the same replace route.
- Side effect: C17a outbound shows "Blocked" today only because of this. Once fixed, the rules would treat C17a as a conflict that the Producer can still pick by naming it, not as Blocked. The design's Blocked state needs its own rule (see M11).

**M6. When anything changes length, the whole update is all or nothing.** (CR-O, O09, C02, C04, C05, O05)
- In use: in CR-O the design shows "3 selected · 1 blocked". The rules refuse all of it, because one refused row (or C16's offline audio) blocks the single combined length change.
- A related effect: the frozen plan then records one combined change, not four cards, so a Blocked card simply isn't in it.
- Which side: both are reasonable. The code is deliberately atomic so the timeline can't be left half-moved. The design shows independent cards.
- Recommendation (product decision): show linked cards as one group ("these update together"). If one is Blocked, say the group waits, rather than showing the others as Selected.

**M7. Section markers aren't updated.** (O07a, O07b, O07c; a warning in every length change)
- In use: removing, renaming or moving a section heading shows as Selected, but the update code says "Script markers changed; timeline markers are not updated." Any row that shifts also moves its section marker, so this warning appears in C02, C04, C05 and O05 too.
- Which side: the design is ahead of the code.
- Recommendation: either build marker updates (likely small; Resolve markers are cheap to rewrite) or show the marker cards as "not updated in Resolve".

**M8. A ripple edit in Resolve makes every later row look changed.** (C02, C04, C05, C06, C07)
- In use: the editor shortens one row, or removes three, and the inbound review would show up to 18 "Resolve changed" rows instead of one change, because every later clip moved.
- Which side: the rules. They report each moved clip but don't recognise "everything after here moved by the same amount" as one consequence.
- Recommendation: add candidate rule R8 before #138 builds inbound choices, or the Producer drowns in cards.

**M9. A Resolve clip that spans rows belongs to no row.** (C04, C12, C15a, I01)
- In use: a new music bed (C15a), a bridging Graphic (C12) or an inserted row (C04) shows up only as "a clip VERA can't place", with no row card.
- Which side: the rules are incomplete. The read-back attaches an added clip to a row only if it sits entirely inside one.
- Recommendation: candidate rule R9.

**M10. Framing changed in Resolve is invisible.** (C01, CR-I)
- In use: the editor switches On Camera to Tight in Resolve. VERA reports "nothing changed", so the script keeps saying Wide.
- Which side: the rules. The read-back doesn't read clip inspector settings (it says so in its "not compared" list).
- Recommendation: read zoom and position for On Camera clips in the #101 read-back.

**M11. Every both-sides change is a conflict.** (C17a, CR-I)
- In use: the script rewrites a row's words while Resolve ends a Graphic earlier. The design calls that compatible and offers Combine; the rules call it a conflict, because the list of compatible Resolve changes is empty on purpose.
- Which side: neither. The rules were left empty until a rule is decided.
- Recommendation: candidate rule R2.

## Rules that don't exist yet (candidates for #138 and #128)

Each is one plain sentence, with the examples that test it. The fixtures for every example are already in `tests/data/review_scenarios/`.

| # | Candidate rule | Examples that test it |
|---|---|---|
| R1 | Every row that Resolve changed offers Accept Resolve, Keep current script or Defer, starts Undecided, and leaves Resolve untouched until Reconcile. | C01–C16, C18 inbound, I02, I03, I08, CR-I |
| R2 | A script change and a Resolve change on the same row are compatible when they touch different things (for example the narration words versus a Graphic's range), and then Combine is offered. | C17a, CR-I |
| R3 | An incompatible both-sides change offers Accept Resolve, Keep current script or Defer; Keep queues a correction for Resolve. | C17b (and transitions addendum T1–T8 inbound) |
| R4 | A Resolve visual that crosses a section heading is Blocked inbound, with no choices, and Resolve keeps it until the heading is reconciled. | I01, CR-I |
| R5 | A full-row opaque cover keeps the visuals it hides as dormant alternatives instead of removing them. | I02 |
| R6 | A Resolve clip placed over a Need to Find offers exactly three outcomes. | I03 |
| R7 | A deferred change comes back marked "Deferred last review" while Resolve and the script still differ. | I08, CR-I |
| R8 | When every clip after a point moved by the same amount, that is one consequence of the edit before it, not a change on each later row. | C02, C04, C05, C06, C07 |
| R9 | A Resolve clip that covers several rows is attached to the rows it covers, or to a row boundary, so it gets a card. | C04, C12, C15a, I01 |
| R10 | On Camera framing (Wide/Tight) is read back from Resolve. | C01, CR-I |
| R11 | Changes that belong together are one decision: rows removed together, a moved passage, or a move plus its cut point. | C05, C06, C07, C15c |
| R12 | Words count as cut only when verified program audio omits them; a picture trim alone is not evidence. | C02 |
| R13 | A change whose media is offline (visual, Graphic or audio) is Blocked. | C02, C12, C16, CR-O, O09 (not encodable today: the read-back doesn't read media availability) |
| R14 | Ambiguous presenter visibility blocks a Voice Over / On Camera change. | C14 (not encodable: no presenter evidence in the read-back) |
| R15 | When the script changes after a review was frozen, the review says "Newer script version available". | O03 |
| R16 | A new narrated row generates its narration on Update, so it can start Selected. | O05 |
| R17 | Change marks follow the r13 rules: only the newer side is marked, and in a conflict each side is marked against the last agreed version. | every example (display only; no code rule) |
| R18 | Review lifecycle states: checking, unavailable, read error, already match, partial, changed again, partial failure and Retry, render lifecycle. | I07, O08, O09, O10 |

Outbound rules that exist but disagree with the design (M1–M7) aren't repeated here. They are decisions for the design or for #104, not missing rules.

## What could not be encoded

- **Offline media states** (C02, C12, C16 in CR-O/O09): the read-back always lists "media availability" as unreadable.
- **Presenter-visibility evidence** (C14).
- **Lifecycle screens** (I07, O08, O09's write phase, O10).
- **First creation** (O01a): it has no baseline.
- **A record of an earlier Defer** (I08).
- **The transitions addendum (T1–T8)**: not in the live example list, so not encoded. Today #104 refuses added or changed transitions in place, and carries a transition along when both its clips move together.

## Re-running

```bash
uv run python tests/data/review_scenarios/generate.py
uv run python -m vera_timeline_agent.review_scenarios_cli
uv run pytest -q tests/test_three_way_compare.py
```
