# Locked-design lift

The design wins; this is a generator, not a screenshot or a renderer for the
prototype's sample project. Run from the repository root with the locked
dependencies, pinned Chromium and installed bundled Inter (see
`design/fidelity/README.md`). No network fonts or production media.

```sh
npm run df:lift -- --design s03-r29 --entry default --state default --all-rows --require-logical s11 --report out/df-lift/r29.json
npm run df:lift -- --design s03-r36 --entry default --state s03.default --all-rows --require-logical s11 --report out/df-lift/r36.json
node scripts/df-lift/regenerate.mjs --region foundation --check
```

The frame selector is the outer window, not the similarly named card controls.
Both viewport sizes are captured from the locked design; r29's compact mode is
reached through its own size control. The audit enumerates top-level occurrence
containers (including heading-only occurrences and standalone omission summaries) and independently counts row
bands, rejecting orphans; it never selects a row by seed ID. Reports contain
logical and occurrence IDs, band and element counts, constructs, slot counts,
and explicit unresolved/unsupported categories, not source text or media. Each row's diagnostic record is also printed to stdout for durable managed-checkout evidence. `--require-logical` is an optional repeatable inventory assertion.

The capture allowlist includes Chromium's computed `white-space-collapse`
and `text-wrap-mode` longhands. In the locked S03 r36 reference, all 56
captured Z21 element rules per template have `white-space-collapse: collapse`
(the prototype appends one sample space per word and uses paragraph markers).
For literal saved `p[data-prose]` bindings, normalization therefore translates
that captured collapse value to `preserve` on the paragraph and its inline span
descendants. This is a data-binding rule, not a claim that the locked reference
uses preserving whitespace. The capture remains unchanged, and other regions,
controls, pseudo styles and wrapping modes retain their captured values.

For later regions, use a unique selector, locked ID (or exact manifest entry
path), state-book ID (or default) and kebab-case name:

```sh
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-occ][data-logical="s11"] > [data-rowband]' --name still-row
```

For a shared shell whose descendants belong to other drafts, add `--shell`.
It captures exactly the selected element (attributes, computed and typed
layout, decorative pseudos), deliberately leaving all child nodes for the
caller to mount. Unlike frame mode it emits an ordinary instantiable template,
not global frame/body styles. The selector must still match exactly one element.
Shell mode settles the state book screen (or the page if none is named),
not a potentially very tall scrolling descendant. Shell mode is incompatible
with `--all-rows` and `--mode frame`; default
template capture remains recursive. The omitted descendants are an
implementation boundary only, not a narrower fidelity comparison.

For a structural shell, repeat `--stop-at SELECTOR` to keep matching
descendant elements (including their geometry, attributes and decorative
styles) but stop traversal before their children. Each selector must be
reached within the selected root in both viewport variants; a root match or
a missing/nested-under-another-boundary match is an error. This is template
ownership, not a fidelity comparison exclusion. The generated tree marks
each empty mount with `boundary: true`; its `path` identifies the existing
`data-df-node` element. The caller supplies data and mounts independently
owned content there. Boundary selectors are incompatible with `--all-rows`
and `--mode frame`.

The default template mode writes scoped CSS and a JS module to `browser/next/`;
it does not touch the existing app. No row templates ship in the foundation.
A module exposes separate trees for the two viewport variants and
`instantiate(document, viewport, values)`, where values are explicit slot
bindings from the actual saved project or approved static UI chrome. Text and
attribute slots are required; there is no HTML parsing or implicit sample
fallback. Review the diagnostics before wiring a template: media and pseudo
text require a semantic renderer/binding, unsupported elements refuse
instantiation, active attributes and external references are omitted. Bind
media through the normal saved-model path, never from the design. Use stable
semantic slot descriptors (and caller-specific IDs for repetitions); traversal
paths are internal template keys, not product logic. Controls have no event
handlers or submission; input controls are disabled.

To compose an arbitrary number of saved text runs, use the optional fourth
argument to `instantiate`: `{ path, shallow }`. `path` identifies a captured
**element** (default `"0"`); `shallow: true` builds that element but leaves its
children to the caller. A selected part keeps its captured `data-df-node` path
and must be placed inside the same module/viewport's scoped root. Every slot of
each instantiated element/subtree still requires an explicit string binding;
there is no fixed sample word count or content fallback. The default complete
tree instantiation is unchanged.

`--setup JSON` optionally appends validated click/press/focus steps to an
existing named state, for an ephemeral synthetic prototype interaction whose
text shape does not occur in the locked state-book fixture. It is template-only,
uses the same gate renderer/clock and checks the S03 frame dimensions, and never
changes a locked file, state-book entry, or gate behavior. For Z21 the reference
fixture has no stage direction, so the generated prose templates use the
prototype's own editable narration and a synthetic bracketed token. See the
Z21 inventory below for exact reproduction. A synthetic capture is not a new
state-book measurement or proof that the app renders that state.


Capture preserves DOM child order, namespaces, geometry and computed values
(including typed intrinsic layout instead of used lengths where available).
Computed declarations are a constrained fallback, not the original authored
CSS cascade. Border longhands and empty decorative pseudos are preserved;
media URLs, dynamic pseudo content and unresolved custom properties are
reported. Separate variant trees avoid assuming identical DOM at both sizes;
arbitrary intermediate widths and new shapes need review by the region author.
Only frame/body governing styles are emitted in frame mode. No rows, media,
sample data or screenshot assets are emitted into the foundation. Frame
dimensions use the locked compact breakpoint. Inter's bundled fallback is
provided by the existing next font stylesheet; actual font use must be checked
in the seeded browser, not inferred from CSS.

## Reproduce checked-in templates

Every region owns its exact lift argv vectors in [regions/](regions/).
Run from the repository root:

```sh
node scripts/df-lift/regenerate.mjs
node scripts/df-lift/regenerate.mjs --check
node scripts/df-lift/regenerate.mjs --region z10 --check
```

The region keys are manifest filenames without `.lift.json`: [foundation](regions/foundation.lift.json),
[z10](regions/z10.lift.json), [z11](regions/z11.lift.json), [z12](regions/z12.lift.json),
[z20](regions/z20.lift.json), [z21](regions/z21.lift.json), and later region recipes
such as [structure](regions/structure.lift.json).
The runner discovers recipes automatically, validates ownership in both directions
for the entire generated JS/CSS inventory even with `--region`, and runs the
existing lift CLI sequentially. `--check` compares exact bytes without rewriting.
To add a region, generate with `df:lift` and add its own manifest in the same
change; do not hand-edit generated output or edit another region's recipe.
Each command is an array of CLI arguments (no shell quoting); `--setup` is one
JSON string and repeatable `--stop-at` arguments preserve their order.

### Families: one base plus a delta per state

A region with several states of the same element (z10 header, z11 row 2, z21
prose) is one **family** entry instead of one command per state:

```json
{"family": "z10-header", "args": ["--design", "s03-r36", "--selector", "[data-topline1]"],
 "states": [{"name": "default", "args": ["--state", "s03.default"]}, ...]}
```

`args` are shared; each state adds its own and gets `--name <family>-<state>`
(`base` is reserved). One `family.mjs` run captures every state and emits:

- `<family>-base.generated.css`: only the declarations that every state has with
  the same value, scoped by `[data-df-family]`.
- `<family>-<state>.generated.js`: the state's template, as before, plus `family`
  and `styleFiles` (`{ base, delta }`). Its root also carries `data-df-family`.
- `<family>-<state>.generated.css`: the delta, only the state's remaining
  declarations. A state with nothing left over has no delta file (`delta: null`).

A declaration is in the base or in a delta, never both, so base plus delta is
exactly the old full copy and their order cannot change the result;
`family.test.mjs` proves it at both sizes. The page loads each family's base with
its region, then only the delta of the state it renders: a region's `styleStates`
names the live template and the runtime inserts that delta right after the base,
ahead of the region's handwritten CSS (as the old per-state file was).
Code that renders another state itself, such as a measurement hook, calls
`loadStateStyles(document, template)` first. Delta files are optional outputs in
the inventory check; `--check` also fails if a delta that should not exist does.

Run pure tests with `npm run test:visual-fidelity`. Regenerate and use
`--check` for byte equality, and measure the whole pending region at both
sizes with the seeded command below. Do not alter the gate, locked references,
prior regions, exceptions or dependencies.

### Authoring constructs (DF-05, #1136): rule set 2, structure mode, CI drift

**Rule set 2** (`--rules 2`, template mode and families; all states of a family
use the same rule set) lifts the constructs the S03 r36 designs and the Table
mockups use that rule set 1 reports as unsupported:

- elements `mark`, `form`, `details`, `summary`, `pre` and `output`;
- the remaining ARIA roles (`radiogroup`, `alert`, `toolbar`, `slider`, and so on);
- static attributes with constrained values: input `type` (text-like, number,
  checkbox, radio, range, search), numeric `min`/`max`/`step`, the booleans
  `checked`, `open`, `selected`, `readonly` and `multiple`, and `draggable`;
- root font-stack tokens (`--font-ui`, `--type-*-family`) as declarations;
- imported components (`dc-import`, rendered as a nested `.sc-host`), whose
  design name is kept and recorded as the `imported-component` construct. A
  component whose source is missing is reported as
  `unresolved-imported-component`.

Rule set 1 stays the default, so every earlier recipe keeps its bytes. Still
reported and left to the caller by design: media (`background-image`, `src`,
`href`), `contenteditable` and other active attributes, and unsafe values.

**Structure mode** (`--mode structure`) writes `<name>.generated.js` with the
screen's element outline: one line per element with its tag, `data-*`
attribute names and role (no values, text, styles or media). It instantiates
the generated rule set 2 markup and refuses to write unless that markup's
outline equals the design's live DOM. Viewports with the same outline are
grouped. The `structure` recipe checks in the whole r36 frame
(`s03-frame-structure`, `s03.default`, both sizes) and the Table Paste mockup
(`table-paste-structure`, root `#dc-root > .sc-host > *`). Capture now follows
a design's own `viewports`, so Table is lifted at 1280×800 only.

**CI drift check.** The `Design lift drift` job runs
`node scripts/df-lift/regenerate.mjs --check --ci` on ubuntu with Playwright's
Chromium and the bundled Inter. It fails on any generated file that does not
regenerate byte-identical, any file without a recipe, and any structure output
whose markup no longer matches the design. `--ci` leaves out the regions
listed in [ci-skip.json](ci-skip.json): their checked-in bytes were generated
on another platform and differ on Linux (text-derived `transform-origin` and
widths, z21 prose line wrappers), while Linux output itself is deterministic.
Regenerate those on Linux in their own ticket and remove them from the list.
To reproduce CI locally, install `design/fidelity/fonts/Inter.ttc` and use
Playwright's own Chromium build (a different Chromium version changes the
captured property list).

## DFZ Z12 (footer and page shell)

The locked r36 default has a single change section, tab panel, page and
document-body wrapper inside the scroller at both sizes. The full footer
is captured recursively; each wrapper is a shallow template, in mount order.
The exact commands are in [z12.lift.json](regions/z12.lift.json).
Use `node scripts/df-lift/regenerate.mjs --region z12 --check` to verify them.

The footer has 18 slots at each size: structural markers, status and bulk
selection accessibility labels, app-owned status ID, picture/transition
count, and runtime main/subtitle/label/title. The scroller has one marker;
the section has a change marker and accessible label; the tabpanel has
ID and label-reference slots; the page and document-body have no slots.
Bind the actual saved data and coherent app-owned IDs, never the sample
values. The document body is the open mount for later row/card templates.
The footer reports the omitted source `type` attribute (the emitter assigns
`type="button"`) and unresolved font-family custom tokens, also reported
on each shell. Computed font-family declarations are retained. No media,
unsupported elements, or dynamic pseudo-content bindings occur here.
The complete scroller remains the fidelity measurement boundary.

### Body row and side panel column (DFZ #1249)

In the locked r36 `s03.default`, `[data-scroller]` is not a direct child of the
frame. Its parent is a flex row (`[data-frame="1"] > :has(> [data-scroller])`,
1278x610 at 1280x800, 1022x580 at 1024x768) that also holds, in order after
the scroller: a 5 px splitter (`[data-stdiv]`, `role=separator`) and the side
panel (`aside[data-cmt-sidebar]`, 340 px wide at 1280x800 and 300 px at
1024x768). The scroller takes the rest of the row: 933 px and 717 px. A
`div[data-odragsr]` 1x1 live region is also a child, out of flow, and is not
lifted. The three shells are `dfz-body-row`, `dfz-side-divider` and
`dfz-side-panel` (shallow, no children, in the Z12 manifest). `body-row.js`
builds them and the Z12 region mounts `row > scroller, splitter, panel`, then
the footer after the row; the existing `#next-page-scroller`, `#next-narration`
and `#next-doc-body` anchors, footer placement, scroll position on resize and
cleanup are unchanged.

The empty panel is the `sidePanel` region slot (`#next-side-panel`). The side
panel's contents and its dark panel base belong to DFZ Z70 (#1217) and the
Library, Stash and Comments drafts (#1218-#1225), which must mount into
`ctx.requireSlot("sidePanel")` rather than create their own container. The
shell carries only the panel's own captured styles.

## Seeded foundation acceptance

`npm run df:next-acceptance` uses the full synthetic, timed Harbor Lights seed
and a fresh enrolled browser at both approved viewport sizes. It checks
the saved cutaway boundary, the old application's real rows, exact saved
metadata/document on initial navigation and reload, actual Inter glyph fonts,
and that no write or external request is made by the new front end. The
full-frame unmasked structure and RGBA report is printed to stdout and written
under `out/df-lift/next-seeded/`. Run `npm run fidelity:seed` for the existing
inventory assertions plus the new browser test in sequence.

### Measure any pending /next/ region

Run from the repository root in the managed validation checkout:

```sh
# All pending s03.dfz-* next-project regions, at both locked sizes
node scripts/df-lift/measure.mjs
# Or select one or more manifest IDs and viewports
node scripts/df-lift/measure.mjs --region s03.dfz-z10.header-row1.default,s03.dfz-z11-header-row2.stash,s03.dfz-z21-prose.text-small --viewport 1280x800,1024x768
```

The command seeds the same synthetic project once, transfers only its test
browser enrollment, and measures fresh app and locked reference pages using
the exact manifest selectors and unchanged structure/RGBA comparators shared
with `df:next-acceptance`. Region-owned `*.measure-state.mjs` hooks select or
verify synthetic presentations; Z10 default is the synthetic editor fixture,
not the live producer. Unknown non-default states report `state not reachable`
without a default capture. Each measured pair prints the differing pixel count
(or both image dimensions if geometry differs), full structure-difference
count and first ten differences. Visual differences and unreachable states do
not fail the command; invalid arguments or actual capture/seed failures exit
nonzero. Capture failures carry the region and viewport, not fabricated scores.
The unchanged fidelity gate remains separate; its pending diagnostic is not
seeded measurement evidence. Keep each actual final-SHA report for the PR and
apply the draft two-round stop rule when working on visual improvements.

**Below-the-fold regions.** `measure.mjs` measures them with no region code.
A region with no `state` opens its own `design.window` and replays its
`design.setup` (the gate's own `designSideOf` and `openDesign`). Then, on both
the locked design and the app, the shared `revealWhole` scrolls the element to
the centre if it is not already whole on screen, and requires the whole
element inside every scroller and the viewport before and after the capture.
A region hook sets only `query`, `label` and `verify` (Z10's synthetic header
also uses `setup`/`restore`); it never opens a browser or scrolls a page.

**Viewer states.** Every region measures a `role-viewer` or `made-viewer`
state the same way: only from a real viewer session, read from the seeded
page's `headerContext.role`. The seed enrolls one producer, so today every
viewer pair prints `state not reachable`. No query switch makes `browser/next/`
show viewer chrome to a producer.

`*-test-fixtures.mjs` files hold fixture data for tests, never measurement
runners.

## Z20 section and row shells (DF-20 draft)

The five commands in [z20.lift.json](regions/z20.lift.json) use the locked
r36 state book (r29-owned frame carried forward by r36; r36-owned viewer
chrome). Use `node scripts/df-lift/regenerate.mjs --region z20 --check`
to verify both sizes.

Settled DOM inventory, at 1280×800 and 1024×768:

- r29 default: five script headings and 27 bands; representative occurrence
  `[data-scroller] [data-occ][data-logical="s01"]`. r36 default: five
  script headings and 28 bands; first occurrence `nrq30` as above. Scope to
  the script scroller: a sidebar also has `data-sechead`.
- All default bands have two direct cell roots, `[data-leftcell]` and
  `[data-rowid]`; each right cell has a `[data-rowstrip]` with a row
  menu. Narrated, wordless (`k1`), and music-bearing (`s16`, `s17`)
  rows differ in their children, not the observed shell geometry at each
  size. The row template keeps the two empty cells; mount the separate
  strip inside the right cell. Do not use the design logical IDs as saved
  block identities.
- `s03.role-viewer`: same frame and cell layout, five headings and 28
  bands, but section and row menu buttons are absent; use the distinct
  lifted viewer chrome only when the actual authorized role warrants it.
- `s03.text-small`, `s03.thumbs-off`, `s03.audio-visual-only`: both sizes
  independently settled and all three representative default templates
  (section, band and strip) emitted byte-identically. Reuse them.
- `s03.sorting`: both sizes omit headings; band/cell layout is the same.
  Sorting and pending sorting are not authoring states this draft
  implements. The other script-page states were reviewed in the state
  book and locked source: contribution tags/omission summaries,
  music, Add/visual/card menus, missing media, and quote interactions
  belong to their respective regions. No extra shell variants for these
  states are claimed; full settled comparisons for them remain deferred.
- No `[data-emptysec]` was present in the settled default or scoped role/
  view states. The locked source has a separate empty-section branch;
  do not invent or copy its sample data. A saved empty section must still
  retain its heading; its additional empty-section chrome is a follow-up
  for Opus if not observed in a named state.

The two cell mount paths are `0.0` and `0.1`. Both take caller-owned
attribute bindings. The heading title and menu chrome are required slots;
the menu labels and ellipsis must be supplied explicitly, not inferred from
captured samples. Row-strip and section-menu default hover appearance
(including source opacity) is preserved; these are read-only drafts, not
working editing controls. Generated CSS for a shell uses direct captured
ancestry to prevent its node-specific styles from matching paths inside
another template mounted in a cell. Gate comparisons must still measure
the whole heading or band, not just the empty mounts.

Z20 measurement sequence (in the managed validation checkout):

```sh
node scripts/df-lift/measure.mjs --region s03.dfz-z20-section.default,s03.dfz-z20-row-frame.default
npm run df:next-acceptance
```

Both commands measure the two full default regions at both sizes using
the exact manifest selectors. The seeded acceptance also checks saved data
and behavior and writes its existing JSON evidence. Unequal geometry has no
comparable pixel count; both image sizes are reported instead. The report is
draft evidence, not a claim of pixel fidelity.


## Z21 narration lift inventory (phase 1)

The actual unedited S03 r36 default DOM, captured at 1280×800 and 1024×768,
contains regular 400-weight and bold 700-weight word runs; no italic stage
word occurs in that sample. `nrq30` contains an initial On Camera run, a
regular cutaway run, and a return to On Camera. The unique full-prose selector
at both sizes is `[data-occ][data-logical="nrq30"] [data-prose]`.
Other representative unedited rows include `s02` (regular then bold then
regular), `s03` (all bold), and `s11` (bold, regular, bold). Word runs are
`[data-w]` inside `[data-prose]`, not the coverage buttons `[data-cap]`.

Three relevant state-book captures (`s03.default`, `s03.text-small`,
`s03.thumbs-off`, r36 carrying r29) use the following reproducible synthetic
UI setup to expose the missing italic shape. The bracketed token is typed into
an ephemeral prototype page, not a change to the checked-in design or seeded
app. This uses the full prose region, not a word-only fidelity region.

The exact setup and three capture commands are in [z21.lift.json](regions/z21.lift.json).
Use `node scripts/df-lift/regenerate.mjs --region z21 --check`.

In all six synthetic
captures, the repeatable element paths are the same:

| Part | Path | Captured style |
| --- | --- | --- |
| Prose shell | `0` | `p[data-prose]`, text bindings for label and row ID |
| Direction chunk / wrapper / word | `0.0` / `0.0.0` / `0.0.0.0` | italic, 400 |
| On Camera chunk / wrapper / word | `0.0` / `0.0.1` / `0.0.1.0` | normal, 700 |
| Voiceover chunk / wrapper / word | `0.1` / `0.1.1` / `0.1.1.0` | normal, 400 |

The word subtree's slots are `<word path>:data-w` and `<word path>.0.0:text`.
Instantiate the shell and chunk/wrapper shallowly, then repeat the full word
subtree with saved IDs and exact saved text; no coverage buttons need be bound
in this text-only draft. Use separate chunks as needed in actual saved order.
The same captured font size (14.5px) and normalized emitted CSS were observed
after the synthetic UI setup in all three named states; do not invent a smaller
font or a coverage-cue design from the state names. This observation is not
proof that the unedited alternate states look identical. Role/menu, sorting,
comments, contributions, quote selection, and card/coverage interactions are
outside Z21; paragraph/empty-row presentation not present in this representative
capture remains for subsequent integration and honest comparison. The generated
root includes no active editing attribute. State-book comparisons in phase 3
must use the unedited named state and report any differences, not treat the
synthetic setup as a gate result.

### Composed narration (DFZ #1238, left cell per #1248)

The Z12 paper carries the single `next-narration` anchor. Z20 publishes the
stable `z20Root` slot, and Z21 mounts saved narration/direction by block ID as
a direct child of the matching row's left cell (`[data-leftcell]`), which is
where the locked S03 r36 default puts it at both sizes. The right cell
(`[data-rowid]`) keeps only its row strip, so the phase 2 cards mount there.
The locked left cell holds, in order, a comment row-marks element
(`[data-cmt-rowmarks]`, 18 px high, one "+ Comment on row" button) and then
`p[data-prose]` as a direct child with no wrapper. The row-marks element
belongs to Comments (#1218-#1225) and is not lifted here; the prose is
appended, so the Comments mount must insert its row marks before the prose.
Until then each row is 18 px shorter than the design's row. This composition
does not alter the lifted row styles or registered selectors. No separate paper
or narration scroller remains. The whitespace bridge is retained until the
generated longhand preserves saved spacing. The captured prose trees are
identical between viewports, so resizing changes only the variant and keeps the
actual prose nodes, word IDs and left slots intact.

## Region-owned pure tests

Add a flat, lowercase kebab-case `<region>.test.mjs` file in this directory
with its own fixtures and ordinary `node:test` registrations. The stable
`lift.test.mjs` harness discovers and imports regular matching files in
filename order; there is no central import list to edit. Do not import other
test modules from an owner. Generic generator tests remain in the harness;
Z12 shell, Z20 row-frame and Z21 prose checks live with their respective
region tests, as do the existing Z10, Z11 and narration checks.

Run the pure suite with `npm run test:visual-fidelity`, or a single owner
with e.g. `node --test scripts/df-lift/z12-shell.test.mjs`. The harness itself
and `seed-anchor.test.mjs` (already run by the npm script) are excluded from
discovery. `next-seed.test.mjs` is the separate real-browser seeded runner
(`npm run df:next-acceptance`); all `*-gate.test.mjs` files are standalone
diagnostics, not pure tests. Do not name new browser/expensive diagnostics
as ordinary pure tests. The existing fast synthetic Z10 reader guard test
and the region index/runtime tests are included automatically.

## Region-owned seeded checks

The seeded runner discovers regular flat `NN-<region-id>.seed-check.mjs`
files in lexical order. The two-digit prefix controls **test** order,
independently of browser mount or CSS order. The ID must match a browser
region entry (the discovery guard detects missing or extra owners).
Export a default object with `id`, required `afterLoad(context, state)`,
and any of the optional hooks below. No central import list needs editing.

- `setup(context)` runs once before the browser and returns private owner state.
- `afterLoad` runs for each default navigation and reload at each locked size.
- `beforeResize` returns an optional owner handle; `resized` runs at both
  sizes on the same page and `afterResize` disposes acquired handles even
  on failure. Pair acquisition and cleanup hooks.
- `measureDefault` receives a shared `capture(region, fixture?)` callback
  using the exact manifest selectors and a fresh settled reference per region.
  `perViewportStates` owns additional state fixtures and uses
  `measureReference` from `measure-seed.mjs` for the same capture pipeline.
  Restore the default live page/receipt when leaving a state loop.
- `afterAllViewports` and `afterStates` run in order once both sizes finish.
- `empty` checks the shared genuinely empty saved project; `denied` checks
  missing region content. `deniedVariants` can visit presentation variants
  and must call the shared `assertDenied` to run every owner's absence check.

The harness owns fixture creation, enrollment, receipt/read-only checks,
request recording, whole-frame/font evidence, and browser cleanup. Hooks
run serially on the same page; they must not seed again, run concurrently,
or change shared fixture data. Keep exact manifest selectors and existing
evidence shapes; write results under the supplied evidence directory and
log them for managed-checkout receipts. Run `npm run df:next-acceptance`
for the real seeded browser checks, or `node --test scripts/df-lift/seed-dispatch.test.mjs`
for the lightweight discovery and dispatcher checks.

## Adding a browser region

If the seeded project cannot reach a region's state (for example an empty or denied state in the
populated seed), declare it in the region's own manifest entry instead of writing a state hook:
`"app": { "unreachable": "<specific reason, 20+ characters>", ... }`. `measure.mjs` then reports the
pair as not reachable and never measures it. A state hook that does reach a declared region is an
error, and so is a vague reason. Say in the PR which regions you declared and why.

Before handing off, run what CI runs (the second command needs the bundled
Inter installed, and takes your new region ids, comma-separated):

```sh
node --test scripts/df-lift/lift.test.mjs scripts/visual-fidelity.test.mjs
node scripts/visual-fidelity.mjs gate --region <ids> --viewport 1280x800,1024x768 --no-app
```

"Clipped area is either empty" means the region is below the fold. A region
with a `state` cannot have its own setup, so give it **no** `state`: copy the
state's window and setup into `design`, then add a `focus` step on the element
to scroll it into view (see `s03.dfz-z33-graphic.default`).

1. Add a flat `NN-<region-id>.region.js` in
   `packages/project-service-host/browser/next/`, alongside its renderer and
   lifted assets. The two-digit prefix determines mount order; choose it
   after any region supplying a required slot. Export a default descriptor
   with a unique `id`, unique integer `styleOrder`, ordered local CSS
   filenames in `styles`, and `mount(ctx)`. Use optional `prepare(ctx)`
   for empty anchors, `ctx.requireSlot` for dependencies, and
   `ctx.defer` / `ctx.onResize` for cleanup and responsive rendering.
   CSS order is independent of mount order. The generic bootstrap waits
   for all styles and successful mounts before publishing the saved receipt.
2. Add the region-owned pure tests and matching seeded hook file described
   above. The seed prefix can differ from the mount prefix.
3. There is no index to regenerate: the host builds `/next/regions-index.js`
   from the `*.region.js` files, and tests use `loadRegions()` from
   `region-index.mjs`. Put the region's own assertions in its
   `zNN-*.test.mjs`, never in `family-styles.test.mjs` or another shared test.
4. Add new pending entries in your ticket's own file,
   `design/fidelity/regions/zNN.json`
   (`{ "schemaVersion": 1, "regions": [...] }`). Do not edit `regions.json`
   or another ticket's file; a follow-up PR adds `zNN-<word>.json`. Every
   region id in the file must contain your `zNN` (the draft guard checks).
   Prefix your browser file names with it too, and use the `styleOrder` your ticket gives. No edits to app.js, index.html,
   lift.test.mjs or next-seed.test.mjs are needed for a normal new region.
5. Run the pure and real seeded checks above and the unchanged draft guard
   and local gate. Both locked viewports and the actual saved script remain
   required; a draft comparison with differences is evidence, not a fidelity
   pass or permission to change the gate.


### Composed product nav (Z10/Z11)

`[data-frame="1"] > [data-product-nav="1"]` is the shared shallow
parent of the two toplines in the settled r36 default state at both approved
sizes. Lift only that parent; the existing two row templates remain owned
by their respective regions. The anchor divs preserve existing selectors
without adding layout boxes; the generated nav owns the padding, background
and row gaps.

```sh
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-product-nav="1"]' --shell --name z10-header-shell
node scripts/df-lift/regenerate.mjs --region z10 --check
```

## DFZ Z33 (Graphic and overlay card)

The inventory was settled using the existing locked renderer at
`f9cc19f7e095f87eae60fca51e7b5bd422c8195c`, Node 24.19.0,
Playwright 1.63.0, and bundled Inter. S03 r36 carries the r29 graphic
authority. The whole card, not its anchor wrapper or any insertion gap,
is uniquely selected at both sizes by:

```css
[data-scroller] [data-occ][data-logical="c3"] [data-rowid] > [data-anchor] > [data-slot$="-c3ov"]
```

The complete card is the `data-slot` div: two children (header and
body), including number, type pill, action menu when present, thumbnail
role/label and title. The wrapper `data-anchor` also contains a preceding
empty insertion zone; the strip, lanes, still card, insertion zones and
add zone are owned by other regions. The actual order in the right cell
is strip, two lanes, still anchor, graphic anchor, add zone. Z20 already
provides the right cell and its strip; Z21 prose mounts in the left cell.
Do not duplicate either, or move them to reproduce the graphic.

All following rects are settled, document viewport-relative CSS pixels
(x, y, width, height), rounded to 0.01; the very large y coordinates
are because the card is initially deep inside the script scroller.

| State | 1280×800 | 1024×768 | Whole-card elements |
| --- | --- | --- | --- |
| s03.default | 768.19, 10293.70, 296.81, 105.31 | 759.39, 11544.81, 225.61, 91.86 | 15 |
| s03.role-viewer | 768.19, 10280.89, 296.81, 105.31 | 759.39, 11560.00, 225.61, 91.86 | 14 |
| s03.audio-visual-only | 768.19, 10323.70, 296.81, 105.31 | 759.39, 11574.81, 225.61, 91.86 | 15 |

At both sizes, `s03.role-producer`, `s03.thumbs-off`,
`s03.text-small`, `s03.card-menu`, `s03.add-menu`,
`s03.add-visual`, `s03.file-needed` and `s03.image-needed`
had the same root rect, descendant sizes, tags, non-style attributes,
display and text as default. The audio-visual-only example moves the
row 30px without changing that card subtree inventory. The viewer
removes its menu; it is the distinct card shape. These observations are
DOM/geometry inventory, not a pixel comparison of all those states.
The Footage menu and other examples are not graphic-specific variants.
No other graphic occurrence was found in the inspected right-cell
data attributes. Both default and viewer have identical respective
tree/slot paths across the two sizes, but their computed styles differ
at each size.

The family in [z33.lift.json](regions/z33.lift.json) uses the existing
recursive emitter with a common base and two state deltas, not two
full CSS copies. A direct card clip fails because its settled y
coordinate is outside the page screenshot. The recipe uses the existing
`--setup` focus of the unrelated View button to settle the outer frame
instead; no card interaction, sample data mutation, synthetic graphic
state or gate change is made. The card selector still has to be unique
and the complete subtree is captured. This is a lift-only setup, not a
substitute for the whole-card comparison. Phase 3 must establish
legitimate scrolling of the actual reference and app card before
measurement; the current measure helper does not itself scroll either
card into view. Do not treat a clipped-area error as a measured result
or narrow the region to evade it.

Bindings at both sizes (the viewer omits the four menu slots):

| Slot key | Caller-supplied meaning |
| --- | --- |
| `0:data-slot` | Actual saved occurrence ID |
| `0:aria-label` | Saved card/row accessible description |
| `0.0.0.0.0:text` | Occurrence display number, derived from saved order |
| `0.0.1.0.0:text` | Graphic type label |
| `0.0.3:data-vmore` | Actual saved occurrence ID (default only) |
| `0.0.3:aria-haspopup` | Inert menu chrome (default only) |
| `0.0.3:aria-label` | Inert action label (default only) |
| `0.0.3.0:text` | Inert action glyph (default only) |
| `0.1.0:aria-label` | Honest graphic label |
| `0.1.0:media` | Semantic preview diagnostic; not an embedded source or an instantiated attribute |
| `0.1.0.0.0.0:text` | Preview label from saved graphic |
| `0.1.1.0.0.0:text` | Saved graphic title/type label |

The preview in the reference is a role=img span with a text label, not
an actual image source. Keep it as truthful saved graphic/type text;
do not manufacture or import a design thumbnail. The generator reports
16 unresolved font-family custom properties on each variant and an
unsupported button `type` attribute on default; no unsupported
elements. Those are lift diagnostics, not acceptance proof.

The actual seed path is `writeGraphicLayer` in
`scripts/seed-design-script.mjs`: c3 has a primary still and an
independent graphic overlay with word start/end anchors, pinned EV24
revision, values and source graphic revision. The deterministic seed
row ID is `5f3effa5-d8d8-5842-9810-252582cf134b`, event ID
`4262333a-16ba-5b1e-a1cd-7eb3ce99677a` and payload ID
`56b702cd-b1c8-58ec-9ce3-3b4b53f8d30f` (the real saved receipt must
be checked in seeded acceptance). These are fixture identities, not
runtime selectors for which rows to render. Use the saved event identity
and actual payload independently; no sample project is embedded.
Phase 2 registers `83-z33-graphics.region.js` after Z20 and mounts the
full lifted subtree directly in the saved row's right cell after
existing content. The model counts all stored content slots and
overlays, orders resolved word starts with primary before overlay at
equal starts, then unresolved/unattached occurrences without inventing
coverage or dropping graphics. Visual-only base uses row identity;
additional uses payload identity, consistent with the old renderer.
The source revision and template revision stay distinct from occurrence
and payload IDs; raw timing and values remain in the read-only model.
Only the available title/type slots are filled. Only actual viewer
access selects viewer chrome.
Resize switches the lifted variant in place; cleanup removes only
owned cards. Exact interleaving with other independently mounted card
families and shared anchor/connector layout is not implemented here.
The full seeded browser check and pending measurements are phase 3;
the phase-2 pure tests use the production template instantiator with an
independent synthetic saved document and DOM fixture.

```sh
node scripts/df-lift/family.mjs --family "$(node -p 'JSON.stringify(require("./scripts/df-lift/regions/z33.lift.json").commands[0])')"
node scripts/df-lift/regenerate.mjs --region z33 --check
```

Phase 3 appends two whole-card pending regions, `s03.dfz-z33-graphic.default`
and `s03.dfz-z33-graphic.role-viewer`. The locked card is initially far
below the scroller viewport; named-state regions cannot add a design
setup step. These standalone region registrations repeat the named
state's actual compact-viewport and Viewer controls, then focus the
preceding Still Image card to scroll without editing or focusing the
graphic itself. The owner-only app hook scrolls the complete saved card
into view and verifies its exact template and viewport. Both registrations
retain the exact full-card selector; no crop, reference, gate or existing
region is changed. The seeded check compares the real saved row/event,
payload, graphic/revision and pinned template IDs independently of the
renderer, verifies right-cell ownership and strip preservation, and
exercises reload, both resize directions, inert clicks, empty and denied
reads (including the viewer preview). The actual browser results and
four measurement pairs are mandatory detached checks, not inferred from
the manifest or the earlier reference inventory.

```sh
npm run df:next-acceptance
node scripts/df-lift/measure.mjs --region s03.dfz-z33-graphic.default,s03.dfz-z33-graphic.role-viewer --viewport 1280x800,1024x768
```

## Seeded `/next/` acceptance: phase vs final

`npm run df:next-acceptance` runs every region's seed check (about 15 minutes) and
stays unchanged. For a phase check, run only your own region(s):

```sh
npm run df:next-acceptance:only -- z35            # short form: the part before the first dash
npm run df:next-acceptance:only -- z35-visual-chrome z20-rows   # full seed-check ids, several allowed
```

The filter still composes the full `/next/` page, still runs `assertSeedOwners` on
the full set and loads and asserts the seed; it only skips the hooks of seed checks
you did not name. An unknown, ambiguous or missing name exits non-zero. The log
lists the loaded checks.

**Rule: phase handoffs declare `npm run df:next-acceptance:only -- <own region ids>`;
the final handoff declares the full `npm run df:next-acceptance`.**

## Before asking for a Mac check

On the clean, committed Linux candidate, with the locked dependencies and
pinned Chromium installed, run:

    npm run premac
    npm run premac -- z50
    npm run premac -- z35-visual-chrome z35-viewer

Without arguments, the command prints the region-to-seed mapping from
the committed changes in `git diff --name-only origin/main...HEAD`. Fetch
main first. Explicit full seed IDs (or unambiguous short IDs) override
automatic browser selection; use the full Z35 IDs because the primary and
Viewer supplement share a prefix. Shared changes without a region-specific
filename may require explicitly naming the affected seeds. A no-ID result
skips Chromium, rather than claiming that any browser test ran.

The check runs in this order, stopping on the first failure:

1. Load and validate **all** seed owners against `browser/next/`, even
   when only one region is selected.
2. Map committed region files, region-owned browser files, lift recipes,
   seed checks and focused tests to their owner IDs.
3. Run `df:next-acceptance:only` once per selected ID, sequentially.
   The existing runner covers 1280x800 and 1024x768, including reload and
   cross-size resize. It must exit zero and emit the successful receipts
   for both sizes. A failure preserves the subprocess log and any available
   per-size evidence; an unobserved size is not marked passed.
4. Scan every seed-check file for `page.route` or `next.route`
   registrations without matching later cleanup in the same step/function
   or an explicit `{ times: 1 }`. Existing warnings are informational;
   warnings in changed seed-check files fail the command. This is a static
   heuristic, not proof that an asynchronous handler was released correctly.

The preflight uses the final gate's `FONTCONFIG_FILE` when supplied,
otherwise an existing `out/z35-fonts.conf`. On a fresh Linux checkout it
generates `out/premac/fonts.conf` using the checked-in Inter font and
`design/fidelity/fonts/no-hinting.conf` plus the Linux system fonts,
without installing or modifying user fonts.

The JSON report at `out/premac/report.json` records the exact HEAD SHA,
selected IDs, mapping, step status and elapsed time, route warnings, and
per-ID/per-size browser results. Per-ID runner logs stay in the same
directory. Paste `out/premac/summary.md` into the MAC_CAPTURE_READY handoff;
on failure fix the reported step first. This is a Linux seeded preflight,
not a replacement for Mac capture or independent visual acceptance.

The one-off TL#1579 historical regression evidence is reproducible with
`npm run premac:regression` in a managed, unprivileged Linux validation
checkout containing the two retained Git objects and locked dependencies.
It leaves the historical commits untouched and prints the reports, runner
diagnostics and timing into the focused-check log. It is not part of normal
CI or the builder command.
