# DF-04 (#1135): does the Research lift method hold for authoring?

**Result: not as-is. Stopped before building, as the ticket says to.** No region
was lifted, wired or locked, and nothing in the gate, `regions.json` or `/next/`
changed. All measurements were taken on 2026-12-07 against `origin/main` c010080
and Research `origin/main` 5c01ce9 (PR #311).

Region: S03 r36 script row 1 (`[data-occ][data-logical="s01"] > [data-rowband]`)
with its Still Image card (`data-slot="PILOT-newer-0-s01-s01v1"`). Its state list,
measured against the state book, is `s03.default`, `s03.role-viewer` and
`s03.made-viewer` (see the issue comment for the table of all 45 states).

## What was measured

1. **The template lift works on S03 with one fix.** `lift-probe.mjs` runs the
   Research `scripts/design-lift/core.mjs` against the locked S03 r36 file. The
   only change needed was one tokenizer rule: S03 writes `<input …></input>`,
   which the Research tokenizer rejects. After that, the card (174 elements) and
   the row band (331 elements) lift into JSX.
2. **The look of S03 is computed, not written in the template.** The card has 28
   computed `style="{{ … }}"` fills next to 76 static styles. The row band has 86
   computed fills next to 106 static styles, plus 192 handlers. Those values are
   built in the prototype's view-model: `buildItem` (lines 3578–3987, 410 lines,
   31 helper methods, 14 prototype state fields), `baseBuildRow`, and 67 later
   render-time patches (`it.x = …`). The Research `code` option copies
   self-contained top-level code verbatim (`const ACC = …`). Here, copying would
   mean carrying over the prototype's view-model and its state machine, or
   retyping the style objects by hand. Either one is well over this ticket's
   ~600-line budget, and retyping is exactly what lifting is meant to avoid.
3. **Research emits React; `/next/` has no React.** `/next/` is plain ES modules
   served without a bundler, built from df-lift templates (`instantiate(document,
   viewport, values)`). Adopting the Research output would add React and a build
   step to `/next/`. That is an architecture change, and it would compete with
   the Zodex drafts.
4. **The gate cannot measure `/next/`.** `npm run fidelity:gate -- --region
   s03.dfz-z32-still.default,s03.dfz-z32-still.role-viewer` passes on the design
   side (0 px, identical at both sizes). On the app side it reports `unknown app
   state next-project`, and the z10, z20 and z21 gate tests assert that same
   gap. So no `/next/` region can be `locked` until the gate gets a `next-project`
   app state. Today only `scripts/df-lift/measure.mjs` measures `/next/`, and it
   blocks nothing.
5. **Where the existing Zodex draft stands.** `node scripts/df-lift/measure.mjs
   --region s03.dfz-z32-still.default` gives 6,488 px (1280×800) and 6,747 px
   (1024×768), plus 3 structure differences:
   - the card's `aria-label`;
   - `aria-disabled="true"`;
   - the thumbnail label ("Preview unavailable: …"). `/next/` has no verified
     media resolver, so the thumbnail itself also differs.

   `s03.dfz-z20-row-frame.default` (row nrq30): the geometry differs (907×348
   against 907×344 at 1280×800, and 699×382 against 699×345 at 1024×768), with
   1,891 and 1,885 structure differences.

## What DF-05 should reuse

- **Lift method:** Timeline's own `scripts/df-lift`. It captures each locked
  state's computed DOM, is config-driven through `regions/*.lift.json`, and
  `regenerate.mjs --check` fails on any stale or hand-edited output. It already
  holds the S03 computed styles that the Research source lift cannot reach.
- **From Research:**
  - its zero-tolerance discipline;
  - the three-render self-check, and the region painted on its own
    `will-change` layer (RS-DF-03);
  - the core's tokenizer, kept only as a template-structure check (the same idea
    as Research `structure.mjs`), with the void-close fix.
- **Prerequisites before any authoring region can be `locked`:**
  - a `next-project` app state in the gate (a seeded host, as `measure.mjs`
    already starts), so the gate itself measures `/next/`;
  - a Producer decision on card thumbnails: a real resolver, or a named
    exception;
  - a test row that fits inside the scroller at both sizes, or a region clipped
    to the scroller.

## Reproduce

```sh
unzip -q docs/prototypes/issue-59/r36/issue-59-r36-handoff.zip -d /tmp/s03
node docs/plans/issue-1135/lift-probe.mjs \
  ../vera-research-video-clips/scripts/design-lift/core.mjs \
  "/tmp/s03/issue-59-r36-handoff/source/S03 Integrated Authoring r36.dc.html"
node scripts/df-lift/measure.mjs --region s03.dfz-z20-row-frame.default,s03.dfz-z32-still.default
npm run fidelity:gate -- --region s03.dfz-z32-still.default,s03.dfz-z32-still.role-viewer
```
