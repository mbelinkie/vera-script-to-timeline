# Issue 137 build report — r4 correction pass (not Producer-accepted; open items listed below)

## Deliverables
- Export (self-contained, offline): `Shared S03 Review Foundation - issue 137 export r4.html`
  - 3,735,356 bytes · SHA-256 `000015d1f9c718ec51e126be6762697f4f1b17d20ca9ed93a1523ba63cfd18c6`
  - Supersedes r3 `Shared S03 Review Foundation - issue 137 export.html` (`e95c8880…71dd20`, kept unchanged as the prior revision).
- Working DC: `Shared S03 Review Foundation - issue 137.dc.html` · 3,606,252 bytes · SHA-256 `d80613f07c26aad0985ec7e02207ccaac89c10093763628087d251bb0a87a250`
- #140, unchanged: `S03 v3 authoring artifact - issue 140 connector lanes.dc.html` · 3,505,885 bytes · SHA-256 `08aca68edc5f1de6cbf180b2104a611d67561088fc3240972cd6e1f4108e7c0d` (re-hashed after the build).
- Registry: 35 scenarios (C01–C17, I01–I08, O01–O10). CR-I and CR-O are compositions.

## Deterministic rebuild
- `scraps/issue-137-derive.js` · SHA-256 `edf96ef4c10a84791371ff49c1e48f4ccd11ccbae06838f75ffc58f195c60579` (changed; see below)
- `scraps/issue-137-overlay.dc.txt` · SHA-256 `52cb108d98813ce7ae170081d271649005d0a66cca37721626d2ce22c5469ce7`
- Stage 1 `derive137DC` (unchanged): checks the #140 hash, splices #140's `IMG` and `V3_ROWS` verbatim → the working DC above.
- Stage 2: the project's standalone bundler, run twice (`scraps/_137-bundle-a.html`, `scraps/_137-bundle-b.html`).
- Stage 3 `normalize137` (**fixed**): the two raw bundles differed, and not only in UUIDs. The bundler's manifest order depends on fetch timing (React and ReactDOM swapped places), so the r3 first-appearance numbering didn't give stable bytes. The new normalizer sorts manifest entries by (external URL, data) and `ext_resources` by URL, then numbers UUIDs in that order. Both bundles now normalize to the export hash above.

## In-scope corrections
1. **O09 Complete source label.**
   - Authority: the spec says the Resolve token follows the scenario's actual baseline (pattern `Current Resolve · v4`, used for O02). O09's completion literal says `Timeline v4 is now current.`
   - Now, in O09 `Complete` and `Resolve-only preservation`, and in a live CR-O run after Retry succeeds, every section reads `Current Resolve · v4`. `Partial update failure` and `Retry` still read `Current Resolve · v3`, because v3 is still current then.
   - A v4 label over v3 content would be false, so the RESOLVE surface now shows v4. Members `Verified in v4` (C09, C05, C01) show their newer state. C16 (`Blocked · not submitted`) keeps its v3 state, which v4 leaves unchanged.
   - **Conflict, flagged rather than resolved by new copy:** the #128 pilot handles the same moment differently. It keeps showing v3 and labels it `Timeline v3 · unchanged, v4 now current`. I followed the spec, since the brief says the spec controls. The spec's source-state contract (`S05: RESOLVE v3 = older`) also doesn't define a v4 surface. The Producer should confirm that showing v4 content after completion is what they intend.
2. **Stale Scenario dropdown.**
   - Reproduced: after picking C12, switching adapters, picking I08, Reset and ▶, `select.value` and the legend were correct, but the rendered label stayed on `C01`.
   - Cause: the `<option selected>` attribute stayed on the first option while React set only the property. Captures and some renderers read the attribute.
   - Fix: after each update, the select value and the `selected` attribute are synced to the displayed scenario id. Checkbox `checked` attributes are synced the same way, which also fixes the r3 note that "unchecked boxes appear checked".
   - Verified in screenshots: the dropdown now shows C02, O09, CR-O and CR-I correctly.
3. **Action behavior against #137.**
   - #137 requires thin adapters that change only the controls, statuses and consequence copy. It requires that surface or adapter changes never mutate decisions or selections, and it forbids Resolve execution.
   - Built and now smoke-tested:
     - #123 decisions and Reconcile gating;
     - S05 selection, `Select all safe` and `Clear all`;
     - zero selected disables `Update timeline`;
     - the CR-O frozen run with Retry;
     - Reset.
   - Change: `startRun`/`retryRun` now reload the sections, so labels and content follow the run phase.
   - No further behavior is required by #137. Reserved for successors:
     - **S05 / #128:** a single-scenario `Update timeline` run lifecycle. Today it shows a pressed state only; the spec defines run states only for CR-O/O09.
     - **#123:** a real Reconcile write, and consequence copy for `Keep current script` (and C17a `Accept Resolve`). The spec gives none for most C scenarios, so the option label is shown. This is a spec gap for the Producer, not invented copy.

## Checks on the final r4 export (Run checks)
- 392 combinations: both adapters × 1280×800 and 1024×768 × every scenario and composition × case × controlled state × SCRIPT/RESOLVE.
- Results:
  - Duplicate IDs: 0
  - Clipping: 0
  - Element collisions: 0
  - Connector-lane conflicts: 0
  - C12 merged row: 6 lanes in all 8 C12 combinations
  - Control problems: 0
  - Rail structure: 0
- **New: harness agreement, 0 failures.** In every combination, the select value, the `selected` option and its text, and the border-gap legend all name the same id.
- **New: O09 source labels, 0 failures.** RESOLVE labels read v3 or v4 by state, and every member uses the correct content basis.
- **New: lifecycle smoke, 0 failures.**
  - A CR-I decision survives surface and adapter switches, and Reset clears it without changing the scenario.
  - A CR-O selection survives an adapter round-trip.
  - Submit freezes C09, C05, C01 as a partial failure with v3 labels.
  - Retry verifies all three, keeps C16 blocked, and switches the labels to v4.
  - Reset clears the run and restores `Update timeline`.
- End of scroll: reachable in all 392 (a DOM measurement).
- Evidence: `scraps/r4-checks-final.jpg`.

## Visual comparison (the r4 export itself)
- **#137 views inspected:**
  - C12 i123 RESOLVE at 1280 and 1024, and s05 SCRIPT at 1280 and 1024 (offline state);
  - C12 i123 Default at 1024, zoomed on the merged row;
  - O09 Complete at 1280 and 1024, and Partial update failure at 1280;
  - CR-O preflight at 1024;
  - CR-I at 1280.
  - Files: `scraps/0{1,2}-r4-o09.jpg`, `scraps/0{1..4}-r4-views.jpg`.
- **C12 merged row (1024, zoomed):**
  - 1 runs direct; 2 and 3 on stacked elbows; 4 below; 5 and 6 on the outermost nested lanes to the bridging Graphic and r9 Footage.
  - All six routes are distinct, with no visible touching.
  - Word marks `[1 … 1]`, `|2 … 2|` and `[4 … 4]` sit clear of the card column and the M1 rail.
  - The bed label `Harbor Tide Bed ~78.3s` stays on one line at 100%. It wraps only in my reduced-zoom captures.
- **Against #140 row 8 at 1024:** retained accepted evidence `scraps/ref-140-row8-1024.jpg`. The lane grammar matches.
  - Intended differences: the Slim rail narrows the text column, so narration wraps earlier; `Quiet sound` replaces `No sound`; there are no editor handles, ✕ or ▶.
- **Keyboard focus:** ArrowRight on a CR-I rail tab moves the selection and focus to SCRIPT, and the focus ring is visible. The Tight/Wide focus ring was also seen.
- **O09 Complete:** the rail reads `Current Resolve · v4` / `Verified in v4`, and the RESOLVE surface shows the cutaway and Footage 1 resuming.

## Not verified (named precisely)
- **#123 r2 Slim rail:** the r2 export source froze in both my preview and your tab. No retained #123 screenshots exist (the #123 HANDOFF records none), so there is no visual comparison with #123 at either size this pass.
- **#128 outbound pilot:** it froze in my preview at load this pass (it opened at 1280 in r3, but no screenshot was retained). There is no visual comparison with #128 at either size this pass.
- **#140 at 1280:** the page opened, but it froze whenever I tried to bring row 8 into view. Only the retained 1024 evidence was compared.
- **Full-scroll navigation (sticky rail/footer while scrolling):** the capture tool ignores scroll offsets, so I couldn't see it visually. It rests on DOM measurement only (end of scroll reachable in 392/392, no collisions).
- **C12 at 1280, zoomed:** seen only at reduced zoom. Lane distinctness at 1280 rests on the lane check.

## Classified against #137 scope (successor work, not built)
- The #123 `All changes` list and #128 `All updates` list: navigation within a complete successor. #137 requires Previous/Next section navigation only, which is built.
- The #123 `Show earlier/later context` buttons: successor. #137 renders spec-defined neighbours only.
- The #123 green-rule diff tint: successor visual treatment. #137 keeps the #140 language plus red/green group borders.

## Other remaining mismatches
- Tab text is `SCRIPT`/`RESOLVE` (the spec literal), while #123 r2 and #128 use `Resolve`/`Script`. The pills are slightly wider than the references.
- The checker doesn't cover inline word marks or text runs against cards (these were seen visually on C12 only). The lane check measures rendered segment boxes, not a geometric path model.
- Rebuild Stage 2 needs the project bundler.
