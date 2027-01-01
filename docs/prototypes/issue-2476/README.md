# Add to selected words: approved draft (r2)

Approved by the Producer on 2026-12-29 for issue 2476. Open `library-add-to-words-r2.html` in a browser: it works, with sample clips, and the buttons along the top jump to each state. `check-r2.mjs` is how the draft itself was checked.

It settles the button, the player's Set in and Set out buttons, and the wording. It is a simplified page: keep the real Library's search, filters, thumbnail slider and card styling, and the real player's transcript and controls. It was checked at 1280 x 800 only.

- Library: only button text changes. Nothing is inserted, moves or changes size. Button texts: "Place in script…", "Add to selected words", "⚠ Add · 1.1s too short".
- Player: the two large boxes are the Set in and Set out buttons. The point the person set is solid gold with "◆ You set this". The other is dashed violet with "VERA works this out". The too-short warning replaces the hint beside Play.
- With no words highlighted, in and out can both be set, as today.

## Locked Library footage footer integration

[Matthew's r2 decision](https://github.com/mbelinkie/vera-script-to-timeline/issues/2476#issuecomment-8192869382) supersedes the hidden-at-rest action in r36 for this footer only. The original r36 reference remains intact. The [renderable integrated copy](s03-r36-library-placement-r2.zip) retains r36 card chrome and its existing Used indicator, with the approved 158 × 28 right-aligned action and a stable 96px usage slot (8px normal / 5px compact minimum gap). This follows the alignment and stable-layout intent of r2; the original draft was checked at 1280 × 800, not at the compact size. The compact adaptation is directed by the overseer. The other r36 regions and their thresholds remain unchanged. The existing lift continues to supply unchanged card chrome; the feature-specific footer declarations are handwritten, not generated CSS edits.

The strict comparison is limited to the two existing Z41 footer locks at both sizes. The seed check requires positive visibility and unchanged geometry during native word selection and clearing, as well as existing keyboard behavior. The original r2 state PNGs above are the approved draft, not actual application evidence. Exact-head comparison and independent full-window visual review remain required.
