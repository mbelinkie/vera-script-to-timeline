# Design fidelity gate (DF-01, #1109)

The approved designs are the specification. The rule is **design beats code**.
This folder holds the locked designs and the gate that compares the running app
against them. The plan behind it is DESIGN-FIDELITY-PLAN (sections 2, 4, 5 and 9).

| File | What it is |
| --- | --- |
| `references.json` | Every accepted design: who accepted it, the link, its role, and the SHA-256 of every file. |
| `regions.json` | The region map: each region of the app, the one design that owns it, and how to find it on both sides. |
| `exceptions.json` | Differences the Producer has accepted. Every entry links to the Producer's comment. |
| `fonts/Inter.ttc`, `fonts/OFL.txt` | Inter 4.001 (36 static faces) and its licence. Nothing loads Google Fonts. |

The gate itself is `scripts/visual-fidelity.mjs` (checks and formats) and
`scripts/visual-fidelity-capture.mjs` (browser capture). The app side starts the
real Authoring host on in-memory PGlite (`packages/project-service-host/test/fidelity-app-host.ts`).

## Scope of authority

**Each region is measured only against the design that owns it.**

- Every region names an `authority`, the accepted design that owns it, and a
  `reference`, the design file the gate renders. The reference must be the
  authority itself, or an S03 core design that carries the authority unchanged.
  S03 r36 carries r29 and r30; r30 carries r29.
- **A feature design never overrides S03 outside its own feature.** Table, Clip
  Breaker, Footage, Research and the other feature designs carry nothing. The
  gate rejects a region map that measures an S03 region against a feature
  design, or a feature's region against S03.
- An `overview` region shows a whole window for the contact sheet. It spans
  several authorities, so it can never be locked. DF-02 splits it into regions.
- A design is only measured at the sizes it was designed at. Table and Clip
  Breaker exist only at 1280×800 (plan C10, Q7), so their regions are 1280 only.

`validateRegionMap` enforces all of this, and `scripts/visual-fidelity.test.mjs`
proves it.

## Locked designs

A locked file is never edited. A revision is a new entry with a new id.
`npm run fidelity:verify` checks every file's size and SHA-256. Add
`-- --archive <zip>` to also check the designs that live only in the archive.

The sources are kept in three ways:

- **`repo-files`**: committed in this repository. Table (`docs/prototypes/issue-1041/export`),
  Clip Breaker (`docs/prototypes/issue-1000/export`), S04-S05 prompter
  (`docs/prototypes/issue-58`), inbound clips (`docs/prototypes/issue-123`) and the
  inherited S01-S03 v3 (`docs/prototypes/issue-122/source`).
- **`repo-zip`**: zips already committed (S03 r29, r30 and r36, F19, S15-S18,
  Research pages). The gate checks each zip and each member's hash.
- **`archive`**: only in the design archive *VERA design feedback.zip*,
  SHA-256 `8c297e7f678397734c225233f8a2e542499356e79a29ebe0c018da04bd20c668`,
  576,814,228 bytes. Copies are on the Producer's Google Drive and at
  `~/.local/share/vera/design-archive/claude-design-export-2026-12-03.zip`.
  Research r14 is cited this way; it belongs in the Research repository.

Some locked files are Markdown under `docs/`: the two export `README.md` files,
and `S03 spec.md` and `S03 design decisions.md` in `docs/prototypes/issue-125/r29/`.
A change to any locked path always takes the full CI route, so `fidelity:verify`
catches it (`scripts/ci-docs-only.mjs`). `S03 spec.md` still says to update it
after every notes round. That instruction no longer applies: it is the r29
snapshot. If a living S03 spec is needed, start it at `docs/s03-spec.md`, and
note there which locked version it grew from.

Two entries have no file to lock: `footage-jump-695` is covered by the S03
designs, and `research-producer-controls` has not been found.

## Formats

A region (`regions.json`):

```json
{
  "id": "s03.app-window",
  "kind": "region | overview",
  "status": "pending | locked",
  "authority": "s03-r36",
  "reference": { "design": "s03-r36", "entry": "default" },
  "viewports": ["1280x800", "1024x768"],
  "design": { "window": { "width": 1600, "height": 1000 }, "selector": "[data-frame]", "setup": [] },
  "app": { "state": "new-project", "title": "Harbor Lights Explainer", "selector": null },
  "routes": [{ "name": "focus History", "steps": [{ "action": "focus", "design": { "role": "button", "name": "History" }, "app": { "selector": "#open-history" } }] }]
}
```

`app: null` means the screen is not in the app yet; the gate still checks the
design against itself. Step actions are `click`, `hover`, `press` (with `key`)
and `focus`. Targets are `{ "selector" }` or `{ "role", "name", "nth" }`.

An exception (`exceptions.json`):

```json
{
  "id": "footage-thumbnail",
  "region": "s03.footage-row",
  "viewport": "1280x800",
  "difference": "The thumbnail picture",
  "reason": "Real media differs from the design's placeholder (plan F6)",
  "approval": { "by": "Producer", "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1109#issuecomment-…" },
  "pixels": { "rectangles": [{ "x": 12, "y": 40, "width": 96, "height": 54 }] },
  "structure": { "ignoreProperties": ["box.width"] }
}
```

There are no tolerances. An exception's rectangles are the only masks.

## The three levels

1. **Structure.** For each element: tag, role, text, `aria-*`, box, and a fixed
   list of computed styles. Any difference is reported with the element path
   and property.
2. **Pixels.** An exact RGBA comparison at device scale 1. Zero tolerance.
3. **Routes.** Each route step (click, hover, press, focus) runs on both sides.
   After each step the gate compares pixels, the focused element and the
   accessibility snapshot.

Every capture is deterministic: pinned Playwright 1.63.0 and Chromium 1243,
sRGB, no LCD text or hinting, reduced motion, a fixed clock paused at
2026-12-04 3:00 pm UTC, React from the locked copies, and no network beyond
127.0.0.1. A request to anything else fails the run.

## What blocks a merge

- A locked design file's hash drifted.
- Inter is not installed.
- The design does not render the same twice, or asked for an unlocked resource.
- A `locked` region does not match its design.

A `pending` region only reports. Today every region is pending, so the gate
reports the app's differences and blocks nothing in the app. DF-02 and later
tickets lock regions one by one.

## Running it

CI runs the `Design fidelity` job on every full validation, at 1280×800 and
1024×768. Its summary is in the run, and the `design-fidelity` artifact holds
the contact sheets, every image and `report.json`.

Locally, install Inter first (macOS: open `fonts/Inter.ttc`; Linux: copy it to
`~/.local/share/fonts` and run `fc-cache -f`). Then:

```bash
npm run fidelity:gate -- --region s03.app-window --viewport 1280x800
```

`--no-app` checks only the designs. The evidence goes to `out/fidelity`.

## Known gaps

- **Oswald** (the Table preview font) is not bundled. Its Google Fonts request
  is blocked, so the preview falls back. Bundling it needs the Producer's say.
- Table's decision threads and the Claude Design version ids were not available.
- Linux system fonts differ from the Mac. Only Inter is fixed, so text in another
  family can differ between a Mac run and CI.
