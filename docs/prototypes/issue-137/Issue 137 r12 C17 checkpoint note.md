# Issue 137 · r12 C17 checkpoint · note (2026-12-03)

File: `Shared S03 Review Foundation - issue 137 r12 C17 checkpoint.dc.html`. r11 unchanged.

Views (harness Adapter + Case; ◀ ▶ and Alt+↑/↓ cycle all three):
1. `C17 · SHARED`: #123 inbound, C17a
2. `C17 · SHARED`: #123 inbound, C17b
3. `C17 · SHARED`: S05 outbound, C17a Blocked

## (a) Departures from r11, with reasons
1. **Scope narrowed to C17.** The scenario list holds only C17. The Surface row (pilot/outline), compositions (CR-I/CR-O), `?pilot`, `?selftest` and the Run checks button are removed. Reason: the brief says to build only the C17 checkpoint. r11's checker iterates all 35 scenarios and both compositions.
2. **C17 is no longer `#123 ONLY`.** The scenario-level `only: "i123"` is removed so S05 shows C17a Blocked. C17b keeps `only: "i123"` because S05 has no C17b.
3. **C17a current script.** r11 replaced `in a phrase that` → `in words that`, which produced "in words that is easier". It now reads exactly `The keeper described the change in words that are easier to remember than the graph.` The combined result uses the same text.
4. **Script-side markup removed.** The green word emphasis is gone from C17a's and C17b's Current script, so both are neutral. The combined result was already neutral. Resolve-side marks stay: C17a's Graphic 1 end mark and duration, and C17b's Graphic 1 start mark.
5. **C17a Combine consequence** now uses the spec literal (r11 had different wording).
6. **Surface toggle is `SCRIPT / RESOLVE` only.** r11 added a third `RESULT` tab after Combine.
   - Now choosing `Combine both changes` shows `Script after reconciling` on the stage. Neither tab is selected, and the tabpanel is labelled by that line.
   - Clicking a tab views that source without changing the decision. Choosing Combine again returns to the result.
   - The result view is inbound-only. Switching to S05 never carries over the #123 Combine result.
7. **Inspection parity.** Keyboard blur from a visual card now ends inspection the way pointer leave does. In r11 it left the range highlighted.
   - Escape now closes any open inspection: hover/focus range, preview, expanded card, audio card or player. Focus stays on the element.
8. **Reset scenario** also clears revealed context rows, open previews, the player, the audio card and the All-changes list. It returns the product scroller to the top.
9. **Product viewport is exactly 1280 × 800 / 1024 × 768.** r11's 1 px border sat inside the box, leaving 1278 × 798 of content, and the corners were rounded. The edge is now an outside box-shadow ring with square corners. The gray fieldset frame and the scenario ID in its top-border gap are unchanged.
10. **Harness provenance.** Each view names its View, Common ancestor, Current script and Current Resolve, as plain harness text outside the product.

Kept from r11 unchanged: the neutral-gray harness, scenario select, legend, viewport toggle, Slim rail, read-only renderer, Graphic inspection grammar (at rest: dashed outline for transparent cards, filled for full-frame cards, no underline; on hover/focus: dashed underline for transparent, solid for full-frame; straight `│N` / `N│`), context reveal (r14/r16 behind "Show row before/after") and footer actions.

## (b) Literals or sources not placed exactly as given
- **Encoding.** The brief arrived mis-decoded (UTF-8 read as Mac Roman), e.g. `¬∑`, `‚Äî`, `‚Äú‚Äù`, `‚îÇ`, `√ó`. I placed the intended characters `·`, `—`, `“ ”`, `│` and `×`. Please confirm against spec SHA f355a8e9….
- **C17a choices.** The brief gives one #123 choice, `Combine both changes`. r12 keeps r11's four: Accept Resolve, Keep current script, Combine both changes, Defer. Accept Resolve and Keep current script have no consequence literal, so the option label is shown as the status, as in r11. **Needs a decision:** is Combine the only C17a choice?
- **C17b fixture sentence** `Verified current Resolve program audio keeps the accepted narration.` is used verbatim in the harness Current Resolve line. It is not product copy.
- **r29/r30/r36 rows.** r14, r15 and r16 are byte-identical in r29, r30, r36 and r11's bank, and r11's row builder differs from r36's only in authoring-role attributes (editable/textbox ARIA).
  - r30's quote box and background treatments apply only to Library-placed quotes (`q30b`), which r14–r16 don't contain. Nothing needed porting.
- **Not applied (needs a decision):** r36's shared two-row header (VERA app menu, project switcher, role and status text, ⚙ Project settings, View settings, account) and its 1024 truncation focus reveal.
  - The brief doesn't say which of these controls, or which role and status text, a read-only review renderer shows.
  - r12 keeps r11's static product title bar.
