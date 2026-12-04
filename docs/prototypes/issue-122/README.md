# Issue 122 — visual-fidelity protocol and bounded pilot

## Result

The locked Claude package is reproducibly implementable for the selected
S01–S03 state. The disposable pilot reproduces v3 row 6: a 60/40 narration and
visual layout with a Wide On Camera segment, a word-linked Logged Clip
cutaway, and a Tight On Camera return. At both `1280 × 800` and `1024 × 768`,
all seven named source/candidate regions have exact width and height in the
pinned renderer. The Wide control is pixel-identical at both viewports; the
Tight control is also pixel-identical at `1024 × 768`. Every other non-zero
pixel result remains visible in the retained overlays/diffs for Producer
judgment—there is no automatic “close enough” threshold.

This proves the small design slice can be recreated. It does not implement the
rest of S01–S03 or claim production readiness.

## Authoritative source hierarchy

When inputs disagree, resolve them in this order and fail closed if the conflict
cannot be resolved:

1. Producer-accepted, versioned design decisions and accepted exceptions,
   identified by issue and evidence commit.
2. The exact exported source bundle, accepted shared-system tokens/assets, and
   their SHA-256 lock.
3. The captured reference at a named viewport, semantic state, and interaction
   route. For a purely visible conflict, the reference capture controls the
   rendered result; the exported semantics control behavior unless the Producer
   records an exception.
4. Product code, which is the implementation under test and never overrides a
   design input by existing.

Live Claude output is non-authoritative until it is exported, versioned,
accepted, and locked. Never infer “latest” from a live page or package folder.

## Required handoff packet

Every future design state must provide:

| Required item | Minimum retained value |
| --- | --- |
| Exact source version | Accepted issue/evidence commit, export filename, byte size, SHA-256 |
| Viewport | CSS width and height, device scale, renderer/browser revision |
| Reference | Full state screenshot plus the named comparison regions |
| Tokens and assets | Version/hash of the shared system and every asset used by the state |
| Semantic state | Screen/state name, selected values, content values, and non-color labels |
| Interaction/focus route | Starting focus, ordered actions/keys, resulting focus and state |
| Responsive rule | What changes at each required viewport, including overflow/reflow behavior |
| Accepted exceptions | Region, exact difference, reason, approving Producer, and acceptance date |

A receiving task must not substitute an untracked color, spacing value, asset,
or remembered screenshot for a missing packet item.

## Reproducible workflow

Prerequisites: the repository dependencies installed from `package-lock.json`
and Playwright's pinned Chromium installed with `npx playwright install
chromium`.

Keep the Producer's ZIP intact in any local path, then run:

```sh
rtk node scripts/visual-fidelity.mjs ingest \
  --package "/absolute/path/to/VERA design feedback 9-11a.zip" \
  --lock docs/prototypes/issue-122/source-lock.json \
  --output out/issue-122/source

rtk npm run test:visual-fidelity
rtk npm run compare:visual-fidelity
```

The ingest command verifies the archive size/SHA-256, rejects traversal,
absolute paths, backslashes, duplicate members, and links, extracts only the
five locked members, verifies each size/SHA-256, and refuses to overwrite a
different staged file. `out/` is ignored; the source ZIP is never committed.

The compare command uses Playwright `1.63.0`, Chromium revision `1243`, device
scale 1, sRGB, LCD text disabled, `en-US`, light mode, and reduced motion. The
exact Node, Chromium, OS, and architecture values for a run are retained in
[`evidence/report.json`](evidence/report.json). It captures source, candidate,
50/50 overlay, and raw RGB difference mask for these regions:

- whole row;
- spoken narration;
- visual column;
- Wide framing control;
- logged cutaway;
- Tight return;
- Tight framing control.

No pixels are masked and no numeric tolerance is permitted. Fractional CSS
placement is normalized only by the tracked viewport-specific capture offset,
which aligns both screenshots to the same device-pixel grid; widths and heights
must still match exactly. A difference mask marks every non-zero RGB delta.

## Evidence and review list

Open the retained contact sheets:

- [`1280 × 800`](evidence/1280x800/contact-sheet.html) ([PNG](evidence/1280x800/contact-sheet.png))
- [`1024 × 768`](evidence/1024x768/contact-sheet.html) ([PNG](evidence/1024x768/contact-sheet.png))

Summary from the pinned run:

| Viewport | Exact geometry | Pixel-identical regions | Non-zero whole-row pixels | Automated interaction evidence |
| --- | --- | --- | --- | --- |
| 1280 × 800 | 7/7 regions | Wide control | 7,619 / 384,028 (1.983970%) | Pass |
| 1024 × 768 | 7/7 regions | Wide and Tight controls | 7,857 / 318,720 (2.465173%) | Pass |

Intentional differences:

- none are excluded, masked, or declared acceptable by the implementation;
- the source page warnings and missing off-slice assets come from deliberately
  staging only the selected row's required package members; the selected sensor
  thumbnail is hash-locked and loaded, and the source/candidate reference
  regions render successfully;
- the tracked `localized-accent` revision deliberately changes only
  `--pilot-accent`, `--pilot-accent-ink`, and `--pilot-accent-wash` in
  [`pilot-tokens.css`](pilot/pilot-tokens.css). It changes expected accent
  consumers, changes no region geometry, and leaves both framing controls
  pixel-identical to the base pilot at both viewports.

Unexplained differences requiring Producer review:

- raw text/antialiasing deltas in the spoken region;
- small line, icon, return-chip, and fractional rasterization deltas in the
  visual region;
- thumbnail raster deltas despite the same hash-locked source asset;
- at `1280 × 800`, 21 low-amplitude pixels in the Tight control (maximum channel
  delta 4); the same control is pixel-identical at `1024 × 768`.

The metrics and every region file are retained under [`evidence/`](evidence/).
There is no similarity score that can turn these review items into acceptance.

## Interaction and accessibility result

At both viewports the harness verifies:

- exactly two named Wide/Tight radio groups, each with one selected option;
- visible `Wide`/`Tight` text and `aria-checked`, so state is not color-only;
- arrow-key selection moves focus and changes state; `End` selects Tight;
- exact 60/40 column allocation within subpixel rounding;
- no horizontal overflow in the document, row, spoken column, or visual column;
- Inter reports ready before capture.

Screenshot comparison supplements these checks; it does not replace them.

## Claim boundary and fail-closed gate

“Controlled-reference pixel-identical” means one named region has exact
geometry and zero changed RGB pixels in the environment recorded by that run.
It says nothing about another browser, OS, font file/rasterizer, device scale,
color pipeline, dynamic data, or media frame. Those require a separately named
environment or bounded Producer review rule.

A future screen may claim fidelity only when all four are present:

1. a named, versioned, hash-locked reference and complete handoff packet;
2. a passing automated report for every required viewport and named region;
3. a passing keyboard/focus and readable non-color accessibility route;
4. a Producer-accepted list of every non-zero or otherwise unautomated
   exception.

Missing evidence, source drift, geometry drift, failed interaction checks, an
unlisted mask/tolerance, or an unreviewed non-zero difference blocks the claim.

## Producer acceptance checklist

1. Open both contact sheets and compare source, pilot, overlay, and difference
   mask for each named region.
2. Confirm this small row is close enough to establish that the accepted design
   can be implemented, or name the first unacceptable discrepancy.
3. Review the keyboard/focus, non-color, 60/40, overflow, and localized-revision
   evidence in this document and `evidence/report.json`.
4. Confirm the source hierarchy, required handoff packet, fail-closed gate,
   zero-tolerance/no-mask policy, review list, and claim boundary.
5. Reply exactly `Accept issue #122 fidelity protocol and S01–S03 pilot.` or
   `Issue #122 acceptance failed at checklist step <number>: <discrepancy>.`

Issue #122 remains **In review** until this Producer decision is recorded.
