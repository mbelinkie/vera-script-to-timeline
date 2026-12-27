# Clip Breaker at 1024×768, r2 (#1108): approved source

This is the 1024×768 reflow of the five approved Clip Breaker screens (`docs/prototypes/issue-1000`). The Producer approved it on 2026-12-09. Never edit these files. A later revision is added as a new folder.

`export/` holds the Producer's zip, unpacked without changes.

- Zip: `TL 1108 clip breaker r2.zip`, SHA-256 `488d9c05201fe78f4569f20b5199d179dc4b358056cf6856fa9a46ecd0e63a93`.
- `export/TL1108 Clip Breaker 1024 r2.dc.html`: all five screens (main, play-empty, play-short, play-long, timeline-ready) at both 1280×800 and 1024×768, chosen with `?screen=…&viewport=1280|1024`. The grey box above the frame is a review harness and is not part of the app. Only what sits below the window strip is measured.
- `export/approved-clipbreaker/`: read-only copies of the five approved screens, as they are in the claude.ai artifact. The harness's Run checks compares the 1280 renders against them. These copies use the original `./support.js` script tag. The `issue-1000/export` copies differ by exactly that tag: they load `_runtime/`.
- `support.js` has the same bytes as `issue-1000/export/_runtime/support.js`. If React isn't already loaded on the page, it fetches React from cdn.jsdelivr.net. That is the only network load; the screens use no web fonts.
- `export/README.md` and `export/DESIGN DECISIONS.md`: Claude Design's own notes and decision log, as exported.

## Producer approval (2026-12-09)

1. At 1024 the frame is 1024×768 with a minimum height of 768 (800 at 1280). Every screen fits without scrolling.
2. The Clip Breaker modal is identical at both sizes: 982 wide outside and 940 inside. At 1024 the dimmed backdrop keeps 21 px on each side instead of 24.
3. Main keeps its approved split: the Latest build panel stays 300 wide.
4. Two changes to the approved 1280 screens are approved, at both sizes. The app's 1280 Clip Breaker needs the same changes:
   - Each brick starts from its own text width (`flex: N 1 auto`), so no brick label is cut.
   - On Timeline-ready, the Score, Best and Reached columns are never narrower than their values (`repeat(3, minmax(max-content, 1fr))`), so "2,480 new" stays on one line.
5. Left for the app build: hidden ("gone") bricks still expose their text to screen readers, and the progress bars have no progress role.

Review before approval (2026-12-09): all five screens were rendered locally at both sizes. Run checks gave 95 passed and 0 failed. The modal was measured at 982×658 at 1024, and no brick label is cut. The approved copies are byte-identical to the artifact files.

SHA-256 of every file, relative to `docs/prototypes/issue-1108/clipbreaker-1024-r2/export`:

```
4bb2ae52608ec1ecfddfb5a09439115fe5e11d840823e8523cdcb11f0eba75d4  DESIGN DECISIONS.md
16fc05bf974365c0f45ef51c43751df0dddcf82de6669812cdade8ef09e83a27  README.md
43f5fc4293059c22ad567edda09a903adaab7263d620b2bd4cdfb981966648a2  SHA256SUMS
f24d6acbd03e182d19889f994df98a0fee4e81896b63756e46964ebce6ebe496  TL1108 Clip Breaker 1024 r2.dc.html
a5c61a208d553d8b9647547265dbfa2bd0e71b65b1466d23ec7924cf55e182e1  approved-clipbreaker/Main.dc.html
8a56ef88b987a0cdb1935b56d7c7acaf695def3fde4da2759de39e48d32496ef  approved-clipbreaker/Play-empty-script.dc.html
ef6008e8f8421e83930862e92c8d6f2fc1b6136b59898481b7d83ad83ba3215d  approved-clipbreaker/Play-long-script.dc.html
86dec6969a0d7a10f7da3d80f0f43cdbcea36ec2a15f1b7518cbec68dd72e03c  approved-clipbreaker/Play-short-script.dc.html
105e13996ca157b11c4cae6577350bcf00629cafd1154a5e007256da8f7ecb82  approved-clipbreaker/Timeline-ready.dc.html
a7ac02b4c1ce0b48018ad93d703ce6e406f6f8f48700e9d87cda31edbaa60e1a  approved-clipbreaker/support.js
a7ac02b4c1ce0b48018ad93d703ce6e406f6f8f48700e9d87cda31edbaa60e1a  support.js
```

Not done here:
- Wiring this file into `design/fidelity/references.json` as the 1024 reference for Clip Breaker. That is a separate gate change, like the one for the Table.
- Applying the two approved 1280 fixes in the app.
