# Wall of Text, approved design r2

Approved by the Producer on 2026-12-08 (mbelinkie/vera-script-to-timeline#610).
It is the source for the Wall of Text row and card in Authoring: adding a wall, the collapsed and open card, editing and saving its text, hold length, wall audio, the countdown card on the row before it, Sorting, Stash, read-only roles and save failure.

The countdown (Producer, 2026-12-08) is the Producer's own pre-rendered PNG sequence with transparency, any length, with its position drawn into the art. It is set per project in Project settings (TL#1106 r7, ticket #1323). VERA only places it: its last frame lands on the last frame of the row before the wall, it moves with the wall, and it is silent. If that row is shorter than the countdown, the start of the countdown is cut.

Deferred in the design itself (see the decision log in the ZIP): a visual added to the row above a wall goes above the countdown card, and the trim screen for wall audio.

Checks: the harness's own Run checks passed 405 of 405 at 1280×800 and 1024×768, including the keyboard-focus checks, run independently on 2026-12-08 from a fresh unzip.

[Handoff ZIP](tl610-wall-of-text-r2-approved.zip), SHA-256 `6dc311e00dbe347db7a38805a621ecaa887ead28d168a5d56c99eb4b71f483f8`.
Open `exports/TL610-r2/source/TL610 Wall of Text r2.dc.html` (SHA-256 `13ee6df6efd2b03e435398d12eb5b114169e02d5bc2e0e78a767969184be7ceb`). It loads `support.js` from the same folder. The standalone `TL610 Wall of Text r2.html` loads React from unpkg, as earlier exports do; the build uses the source file.

A locked file is never edited. A revision is a new file.
