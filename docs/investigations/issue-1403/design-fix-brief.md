# #137 review design: seven fixes for the next revision

**For:** whoever produces the next revision of the #137 shared review design (after r12).
**From:** TL#1403, Dec 10.
**Scope:** fix only what's below. Everything else in r11/r12 stays as it is.

## Background

TL#1403 worked backwards from the #137 design to the rules VERA will need. 22 rules reproduce every card the design shows, so the design hangs together. Checking it that closely turned up seven places where the design contradicts itself, the scenario spec, or a Producer decision. This brief lists them.

The source for exact wording is the #128 paired scenario content spec, `docs/prototypes/issue-128/paired-123-s05-scenario-content-spec.md`. It already includes the Producer's Dec 10 decisions. Where this brief quotes copy, it is the spec's.

## Rules the design must keep following

These already hold in r11/r12. Don't break them while making the fixes.

- **Only the edited row is a change.** When a row is cut, added or changes length, the later rows slide, but they are never shown as changed, grouped or counted (Producer, Dec 10).
- **Rows are exact S03 rows** (Producer, Dec 10).
- **C14's screen stays as it is.** The Producer confirmed on Dec 9 that its two removed Footage clips are right and the spec's "Visual Undefined" is wrong.
- **Decisions already reflected in the design:**
  - C17a offers four choices: Accept Resolve, Keep current script, Combine both changes, Defer.
  - O05's new narrated row starts Selected.
  - I03 offers three outcomes: Accept Resolve, Keep current script, Defer.

## The fixes

### 1. Remove O04b from CR-O and O09

**Now:** CR-O and O09 contain a fifth update, O04b ("Narration rewritten · Graphic 2 kept on 'more than 50,000'"). O04 is retired. O04b also rewrites r13, which C05 removes in the same review, so the combination can't happen.

**Should show:**
- **CR-O:** four items, which are C09, C05, C01 and C16 (Blocked, `Audio offline`). The summary reads `3 selected · 1 blocked`.
- **O09:** follows the spec's "O09 · Partial update and Retry":
  - frozen plan C09, C05, C01;
  - count cells `1 verified`, `1 attempted — not verified`, `1 not attempted`, `1 blocked · not submitted`;
  - completion line "All 3 selected updates verified…", not "All 4".

### 2. Give O03 its own story and badge

**Now:** O03 shows the retired O04a's rewrite ("in a phrase" → "in words"), titled "Narration rewritten". It has no badge, and its warning differs from the spec.

**Should show** the spec's "O03 · Reviewed row changed again":
- **Row:** r15. Resolve v3 has `in a phrase`, the reviewed script has `in words`, and the newer script has `in plain words`.
- **Badge:** `Newer script version available`.
- **Action:** `Update row`.
- **Warning:** `This row has a newer script version. Continuing will use the version shown in this review.`
- **Result lines:** `Built from the version you reviewed. 1 newer script change was not included.`, and the "Rendered from…" variant.
- Also fix the typo "in words that is easier" to "are".

### 3. Show C12 as a merge, not as an added Graphic

**Now:** C12's title is "Graphic 5 added · …". The merge is mentioned only in the left panel, and the neighbouring rows are hidden, as for a simple edit.

**Should show** the spec's "C12 · Two rows merged beneath a Graphic":
- **Title:** `2 rows merged beneath a Graphic`.
- **Summary:** `Row break removed · bridging Graphic spans both source rows`.
- **Headers:** older `2 ROWS`, newer `MERGED ROW`. Relationship line `2 rows → 1 · one merge`.
- **Neighbours:** r7 and r10 are shown, as for any structural change (removed, moved or merged rows keep their neighbours).
- The merge is marked on the rows, the way C05, C06 and C07 mark structure, not only in the left panel.

### 4. Put C13 back on its S03 rows

**Now:** C13 uses rows r7 and r9 with a "···" gap and no neighbours. Its clips are named by description, and its summary differs.

**Should show** the spec's "C13 · Two clips trade rows":
- **Rows:** adjacent r6 and r7, with neighbours r5 and r8.
- **Clips:** `Footage 1 · sensor-housing-cu_0812.mov` and `Footage 1 · channel-light-dusk_0809.mov`.
- **Title:** `2 Footage clips trade rows`.
- **Summary:** `Clip-to-row pairings change · words stay in place`.

### 5. One rule for change marks

The design walkthrough's own rulebook (#s3) and its r13 decisions (#s5) are right. Several screens don't follow them. Apply this one rule everywhere:

- **Only the newer side is marked.**
  - In the inbound review (Resolve → script), the Resolve view is marked and the Script view is plain.
  - In the outbound review (script → Resolve), the Script view is marked and the Resolve view is plain.
  - In a conflict, each view marks its own change against the last agreed version.
- **Green means new, red means gone.** Red is never used for anything else.
- **Every changed start, end or duration gets a green box.** That covers `|N`, `N|`, `⌈♪`, `♪⌋` and duration.
- **Changed words get a green box like other values,** not a wash. Cut words get red strikethrough.
- **Changed cards** keep their type colour, and get a heavy green or red outline plus a `NEW` or `REMOVED` corner tag (r13 decision).
- **Music bars** stay purple (r13 decision).
- **Section markers** follow the same red-removed, green-new and moved rules as rows.

Screens that break the rule today:

| Where | Now | Fix |
|---|---|---|
| C17a outbound | The older Resolve view is marked; the newer Script view is plain | Mark the Script view; leave Resolve plain |
| C09, C16, I01, CR-O, O09 | Changed durations aren't boxed (C02, C03a, C07 and C13 box them) | Box them |
| I03 | The new clip's range marks aren't boxed (I01, I02 and I08 box theirs) | Box them |
| O07a, O07b, O07c | Section-marker changes have no mark | Red removed, green new, moved marks |
| C02 | The new On Camera card is unmarked and has no "resumes" strip | Mark it new and add the strip |
| C03a and others | The return strip isn't marked when its return point moves | Box the moved point |
| I01 and others | A red ring means "Footage may be too short" | Move that warning off red, as the r13 decision says |
| O03 | Changed words get a green wash | Green box |

### 6. Add the labels the spec calls for

| Where | Missing | Spec copy |
|---|---|---|
| O02 | Title and summary | `2 updates since timeline v4`; `1 skipped last update · 1 new script change`; C03b badge `Skipped last update` |
| C15a, b, c | Full summary | `M1 · Harbor Tide Bed · one document-wide audio item`. C15c also: `One bed · two locations · one move` |
| C15a, b, c | Neighbour rows | C15a and C15b: r7 and r11. C15c: source r7 and r11, destination r12 and r16 |
| CR-I | I08's badge | `Deferred last review` on the r13 card |
| C04 | The added row's Footage card has no circled number or connector line | Number and connect it like every other Footage card |

### 7. Wording

| Where | Now | Should read |
|---|---|---|
| C17a outbound, Blocked reason | "Resolve changed a Graphic range that overlaps this script rewrite." | `Resolve changed this row too. Review Resolve changes first.` (Producer, Dec 10) |
| C02, inbound evidence note | "Resolve's audio no longer includes 'beneath the surface.'" | `Verified program audio omits “beneath the surface”. A picture trim alone is not deletion evidence.` |
| I01, Blocked reason | "Blocked · this Resolve clip crosses a section heading." | `One script visual cannot cross a section heading.` |
| Return strip, C03a and others | "↩ OC RESUMES" | `↩ On Camera resumes` (r13 decision) |
| C08 | Old clip named by description | `harbour-mouth-wide_0812.mov` |
| C11 | Clip named by description | `channel-light-dusk_0809.mov` |
| I03, request text | "Close view · crew cleaning the housing" | `Technician cleaning algae from the sensor housing.` |

## How to check the result

For each fix, compare the new revision's screen with the spec section named above. The rules prototype in TL#1403 (`uv run python -m vera_timeline_agent.review_target_cli`) checks which rows get cards, their states, their choices, Selected or Blocked, and the summary counts. It does not check wording or marks, so fixes 3 to 7 need checking by eye.
