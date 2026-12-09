# Table graphic at 1024×768, r3 (#1108): approved source

This is the 1024×768 reflow of the nine Table screens approved on 2026-12-03 (`docs/prototypes/issue-1041`). The Producer approved it on 2026-12-09. Never edit these files. A later revision is added as a new folder.

`export/` holds the Producer's zip, unpacked without changes.

- Zip: `TL 1108 r3 approved.zip`, SHA-256 `9f84527f6b2c82e210f02d83da99e8140d83b294c9c2a9c63d1b1ea0383a2829`.
- `export/TL1108 Table 1024 r3.dc.html`: all nine screens (main, paste, saved, edit, groups, refuse, expanded, pick, unticked) at both 1280×800 and 1024×768, chosen with `?screen=…&viewport=1280|1024`. The grey box above the frame is a review harness and is not part of the app. Only what sits below the window strip is measured.
- `export/approved/`: read-only copies of the nine screens approved on 2026-12-03, as they are in the claude.ai artifact. The harness's Run checks compares the 1280 renders against them. These copies use the original `./support.js` script tag. The `issue-1041/export` copies differ by exactly that tag: they load `_runtime/`.
- `support.js` has the same bytes as `issue-1041/export/_runtime/support.js`. If React isn't already loaded on the page, it fetches React from cdn.jsdelivr.net. The 1280 export got around this with `_runtime/react*.js`.
- The only other network load is Google Fonts (Inter and Oswald), as in the approved files.
- `design decisions r3.md`: the TL1108 decision log and spec entries, copied exactly from the r3 review package (`TL 1108 r3.zip`). That log was written before approval, so the approval is recorded below.

## Producer approval (2026-12-09)

1. All three changes to the approved 1280 screens are approved:
   - Main: "Graphic ›" is centred in its Add visual menu row.
   - Groups: the Layout buttons no longer shrink, so "Two Groups" isn't clipped. The right-hand checkboxes line up with their rows.
   - Expanded: the preview title clips only at the sides.

   The app's 1280 versions of these screens need the same changes.
2. At 1024, the full panel covers part of the range "the jury … everyone" on Paste, Edit, Groups, Refuse and Unticked. This is accepted, because the panel's header shows the full range. On Pick, the panel shrinks to its picking row and sits under the range.
3. The highlight checkboxes can't be reached with the Tab key. That is left to the app build, with no design change.

Review before approval (2026-12-09): all nine screens were rendered locally at both sizes. Run checks gave 138 passed and 0 failed. The approved copies are byte-identical to the artifact files.

SHA-256 of every file, relative to `docs/prototypes/issue-1108/table-1024-r3/export`:

```
90ba40aa9a1116862efd60f059de8bf741462e62035e6dbe4282bf6f31bd1d74  SHA256SUMS
1c7ef51fd57605f18a775e29d072c82acf1ec8e9829c57ab8bd3656ec4db7f89  TL1108 Table 1024 r3.dc.html
f9366c58ebb0f42257d2687d8410d792b187107e67acdb4fe57380253cfb36a3  approved/Edit.dc.html
0eab72970ee9d265df0adf00ff9628f8aecc948b1d46e0395c5e113bacf15874  approved/Expanded.dc.html
99c2ae47b1d6d53ff16e25f8c0871a94623ee01deb55bb1a88fe1d3ff2c94eb1  approved/Groups.dc.html
c4e32e116d6fd52aab85b27987cf8b7cad778b191da68cfb6065bb997f049ca9  approved/Main.dc.html
6ca640ca19621b7575e9d8af5bd3a63e75530fa6e6294b4b414b68693d14088d  approved/Paste.dc.html
f9b1a1f0a768827a7ee3b99cfad21b8b4a469bc61b60704b8c7e49fa077af085  approved/Pick.dc.html
bc89048aff3149d6c33741a128bfdcbd62ac4f5755b1652eff2260ed617d4950  approved/Refuse.dc.html
02be88b620a15c2816d1486496cecab0d3833ec703be90292ccd65ae5c281e7c  approved/Saved.dc.html
18fda604705a4c88ca3ff5d00d0d70d4503da961facc51a26dd2d7a5f2301894  approved/Unticked.dc.html
a7ac02b4c1ce0b48018ad93d703ce6e406f6f8f48700e9d87cda31edbaa60e1a  approved/support.js
a7ac02b4c1ce0b48018ad93d703ce6e406f6f8f48700e9d87cda31edbaa60e1a  support.js
```

Not done here: wiring this file into `design/fidelity/references.json` as the 1024 reference for `table-card`. That is a separate gate change. The Clip Breaker part of #1108 is still to do.
