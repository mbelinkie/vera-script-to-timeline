# TL1108 · Design decisions

Extracted verbatim from `S03 design decisions.md` and `S03 spec.md` on 2026-12-09. Latest entry last.

## TL1108 Table graphic at 1024 × 768 (#1108) · 2026-12-08
Reflow of the nine approved Table screens (approved 2026-12-03 at 1280 × 800) to 1024 × 768. Source: the nine attached files, kept byte-identical in `TL1108/approved/` with their support.js.
- **Producer answers (2026-12-08):**
  1. One file with a screen picker: `TL1108/TL1108 Table 1024 r1.dc.html`. States: main, paste, saved, edit, groups, refuse, expanded, pick, unticked (`?screen=…&viewport=1280|1024`).
  2. At 1024 the Table panel overlays the script, as approved. The Library still pushes.
  3. Expand view at 1024: preview 864×486 (0.45 of the 1920 graphic; 0.51 at 1280). The 432×243 preview inside the panel is unchanged.
  4. Panel at 1024: top 76 (under the header) and the Title label beside its field, so every panel fits without scrolling.
  5. Script page at 1024: columns 60/40, following r36. 1280 keeps the approved fixed 330 px visual column.
  6. **No covered text.** At 1024, Pick's main screen is the proposal: the panel shrinks to its picking row and sits under the range. The full panel (covering part of the range) is shown beside it, labelled, for comparison only.
  7. Groups "Two Groups" clipping is fixed at both sizes (the Layout buttons no longer shrink). The 1280 change is shown before/after, to be approved separately.
  8. Header: the approved one-row header is kept at 1024 (it fits; r36's two-row wrap is not needed).
  9. Library 300 px wide at 1024 (r36 compact).
  10. Build in `TL1108/` with the approved support.js; read-only copies of the nine files stay byte-identical to the attached files.
  - The Table screens keep their own approved frame; r36 is only a guide for compact behaviour.
Change log: TL1108 answers recorded (2026-12-08).
- **r1 built (2026-12-08):** `TL1108/TL1108 Table 1024 r1.dc.html`. 1280 renders are the approved markup verbatim (Groups adds `flex: none` to the Layout buttons). Harness: viewport toggle, nine screens, Run checks (frame size, nothing outside the frame or clipped, 1280 markup and layout identical to `approved/`, accessible names, checkbox/row alignment, no covered range words on Main and Pick, no animation, no extra network). Run checks: 132 passed, 0 failed, 4 known from the approved files, 8 notes.
  - Known from the approved files (unchanged): Groups' right-hand checkboxes drift up to 10 px from their rows (rows 16–25; the second table stretches to the first table's height); Expanded's preview title box is shorter than Oswald's line box (no visible clipping).
  - Open: at 1024 the full panel covers part of the range "the jury … everyone" on Paste, Edit, Groups, Refuse and Unticked (it did not at 1280).
Change log: TL1108 r1 built and checked (2026-12-08).
- **Producer, 2026-12-09:** fix the two faults carried over from the approved files, at both sizes, for r2.
- **r2 built (2026-12-09):** `TL1108/TL1108 Table 1024 r2.dc.html` (r1 unchanged).
  - **Groups checkboxes:** the Two Groups grid gets `align-items: start`, so the right-hand table keeps its natural row height (11 px) and rows 14–25 line up with their checkboxes (were up to 10.3 px off). The right-hand table now ends one row higher than the left. Shown at 1280 beside the approved version, with the r1 Layout fix, for approval.
  - **Expanded title box:** `overflow: hidden` becomes `overflow-x: clip; overflow-y: visible`. Long titles are still cut at the sides; tall capitals (Ö, Å) can no longer be cut at the top. No visible change with the sample title (0 elements move). Shown at 1280 beside the approved version, for approval. The 432 px preview title isn't affected (its line box already holds the glyphs) and is unchanged.
  - Run checks: 135 passed, 0 failed, 0 known from the approved files, 9 notes (both 1280 changes awaiting approval; panel covering part of the range at 1024 on Paste, Edit, Groups, Refuse, Unticked; Pick comparison frame; label checkboxes not Tab-reachable).
Change log: TL1108 r2 built and checked (2026-12-09).
- **Producer, 2026-12-09:** "Graphic" in the Add visual menu sits too high in its row.
- **r3 built (2026-12-09):** `TL1108/TL1108 Table 1024 r3.dc.html` (r1, r2 unchanged). Cause: the Graphic item is a flex button (label + ›) without `align-items: center`, so its text sat at the top of the 30 px row; the other items are plain buttons, which centre by default. Fix at both sizes: `align-items: center` on that button. Present in the approved Main file, so the 1280 change is shown before/after for approval. New check: every menu item's label is vertically centred in its row (±1.5 px). Run checks: 138 passed, 0 failed, 0 known, 10 notes.
Change log: TL1108 r3 built and checked (2026-12-09).

---

# Spec entries (current state, unscoped NEW, test checklist)

## TL1108 Table at 1024 × 768 r1 (#1108) · 2026-12-08
File: `TL1108/TL1108 Table 1024 r1.dc.html` (approved originals in `TL1108/approved/`, unchanged). Decisions: the TL1108 entry in the decision log.
**Current state:** nine Table screens at 1280 × 800 (approved markup, unchanged except the proposed Groups Layout fix) and 1024 × 768 (reflowed: frame 1024 × 768, content 622 tall; script page 992 wide, or 672 with the 300 px Library; columns 60/40; panel 20 px from the right at top 76 with Title beside its field; Expand preview 864×486; Pick shows the picking row under the range). Run checks: 132 passed, 0 failed, 4 known, 8 notes.
**Unscoped NEW:** the shrunk picking panel at 1024 (anchored under the table's range); Groups Layout buttons that never shrink.
**Test checklist (r1):**
- ☑ Run checks, 2026-12-08: 132 passed, 0 failed.
- ☐ Producer: approve the Groups 1280 change (before/after beside groups @ 1280).
- ☐ Producer: Pick at 1024, proposal vs. covered comparison.
- ☐ Producer: range covered by the panel at 1024 on Paste, Edit, Groups, Refuse, Unticked.
- ☐ Producer: the two approved-file issues (Groups checkbox drift, Expanded title box).
- ☐ Pixel check in the real build at both sizes.

## TL1108 Table at 1024 × 768 r2 (#1108) · 2026-12-09
File: `TL1108/TL1108 Table 1024 r2.dc.html` (r1 unchanged). Decisions: the TL1108 entries in the decision log.
**Current state:** r1 plus, at both sizes: Groups' right-hand table no longer stretches, so every highlight checkbox lines up with its row; Expanded's title box clips only at the sides. Both 1280 changes (and r1's Layout fix) are shown before/after, awaiting approval. Run checks: 135 passed, 0 failed, 0 known, 9 notes.
**Unscoped NEW:** Two Groups tables keep their own height (shorter right-hand table when the row count is odd); preview title clips horizontally only.
**Test checklist (r2):**
- ☑ Run checks, 2026-12-09: 135 passed, 0 failed.
- ☐ Producer: approve Groups @ 1280 (Layout + checkbox fixes) and Expanded @ 1280 (title box), before/after.
- ☐ Producer: Pick at 1024, proposal vs. covered comparison.
- ☐ Producer: range covered by the panel at 1024 on Paste, Edit, Groups, Refuse, Unticked.
- ☐ Pixel check in the real build at both sizes.

## TL1108 Table at 1024 × 768 r3 (#1108) · 2026-12-09
File: `TL1108/TL1108 Table 1024 r3.dc.html` (r1, r2 unchanged).
**Current state:** r2 plus "Graphic ›" centred in its Add visual menu row at both sizes (1280 change shown before/after). Run checks: 138 passed, 0 failed, 0 known, 10 notes.
**Unscoped NEW:** none.
**Test checklist (r3):**
- ☑ Run checks, 2026-12-09: 138 passed, 0 failed (includes menu label centring).
- ☐ Producer: approve 1280 changes on Main (Graphic item), Groups (Layout + checkboxes), Expanded (title box).
- ☐ Producer: Pick at 1024; range covered by the panel at 1024 on Paste, Edit, Groups, Refuse, Unticked.
- ☐ Pixel check in the real build at both sizes.
