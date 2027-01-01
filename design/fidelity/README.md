# Design fidelity gate (DF-01, #1109)

The approved designs are the specification. The rule is **design beats code**.
This folder holds the locked designs and the gate that compares the running app
against them. The plan behind it is DESIGN-FIDELITY-PLAN (sections 2, 4, 5 and 9).

| File | What it is |
| --- | --- |
| `references.json` | Every accepted design: exact revision, approval link, scope and, for committed sources, file SHA-256 locks. |
| `regions/*.json` | More regions, same shape, one file per draft ticket; read together with `regions.json`. |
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
- A design is only measured at the sizes it was designed at. The original Table
  (#1041) and Clip Breaker (#1000) references and their 1280×800 overviews remain
  historical, unchanged. The Producer approved Table r3 and Clip Breaker r2
  at **1280×800 and 1024×768** on 2026-12-09 (#1108); the revised references
  govern their respective features at both sizes, including the approved
  changes to the 1280 screens. Neither revision carries S03 authority.
  Their state IDs are `table-card.r3.*` (nine) and `clip-breaker.r2.*` (five).
  The review harness and before/compare frames are excluded: capture the
  primary app frame, using the harness's own viewport control.
  Table r3 stays design-only until #1177; its overviews are pending with
  no app side. Clip Breaker overviews also stay pending; measurable live
  feature regions are separate (#1830).

`validateRegionMap` enforces all of this, and `scripts/visual-fidelity.test.mjs`
proves it.

## Locked designs

A locked file is never edited. A revision is a new entry with a new id.
`npm run fidelity:verify` checks every file's size and SHA-256. Add
`-- --archive <zip>` to also check the designs that live only in the archive.

The file-backed sources are kept in three ways:

- **`repo-files`**: committed in this repository. Table (`docs/prototypes/issue-1041/export`),
  Clip Breaker (`docs/prototypes/issue-1000/export`), their #1108 revisions
  (`docs/prototypes/issue-1108/table-1024-r3/export` and
  `docs/prototypes/issue-1108/clipbreaker-1024-r2/export`; every exported
  file is locked against its package's `SOURCE.md`), S04-S05 prompter
  (`docs/prototypes/issue-58`), inbound clips (`docs/prototypes/issue-123`) and the
  inherited S01-S03 v3 (`docs/prototypes/issue-122/source`).
- **`repo-zip`**: zips already committed (S03 r29, r30 and r36, F19, S15-S18,
  Research pages). The gate checks each zip and each member's hash.
- **`archive`**: only in the design archive *VERA design feedback.zip*,
  SHA-256 `8c297e7f678397734c225233f8a2e542499356e79a29ebe0c018da04bd20c668`,
  576,814,228 bytes. Copies are on the Producer's Google Drive and at
  `~/.local/share/vera/design-archive/claude-design-export-2026-12-03.zip`.
  Research r14 is cited this way; it belongs in the Research repository.

A design can also carry **supplements**: committed files it loads at run
time that its own files leave out. They are hash-locked like members and staged
beside the design at `stageAs`, so the design's own import finds them; they can
never replace a locked member. S04-S05 has the shared stylesheet it links, from the locked #122
files, so it draws as approved (#1181). r36 has one: `S03 Comment Discussion r32`, the
comment discussion view (`docs/prototypes/issue-59/r36/supplement`, #1165).

Some locked files are Markdown under `docs/`: the two export `README.md` files,
and `S03 spec.md` and `S03 design decisions.md` in `docs/prototypes/issue-125/r29/`.
A change to any locked path always takes the full CI route, so `fidelity:verify`
catches it (`scripts/ci-docs-only.mjs`). `S03 spec.md` still says to update it
after every notes round. That instruction no longer applies: it is the r29
snapshot. If a living S03 spec is needed, start it at `docs/s03-spec.md`, and
note there which locked version it grew from.

The register also has **`metadata-only`** entries for approved revisions with
no renderable Timeline reference. Record the exact revision, acceptance issue,
scope and reason only; do not add private paths, private files, fake hashes,
entries, supplements or viewport claims. These entries cannot govern a region
or state, carry other designs or be staged. Verification reports them as
skipped, not checked. Ask to build r1 is guidance for wording, layout and
behavior, not pixel authority; the approved mockup is private. Released
projects and YouTube comments r7 and Research PDF sources r3 have no renderable
source in this Timeline checkout. Existing public files remain unchanged.

On each new Producer approval, reconcile section 2.1/2.2 of Conductor's
`docs/DESIGN-FIDELITY-PLAN.md` and the approval issue against the register.
Append the revision, update the explicit approved-row regression in
`scripts/visual-fidelity.test.mjs`, and verify the committed export against its
published checksums when available. Do not replace earlier references or move
their region locks just to register a successor. A registered design is not a
state-book capture, a functional result or a visual PASS.

Two older entries have no file to lock: `footage-jump-695` is covered by the S03
designs, and `research-producer-controls` has not been found.

## Making an approved improvement the locked look

For a deliberate improvement from the fresh-eyes passes (#1933), when the app
should now look better than the locked design (#1934). Ordinary work still
matches the design. Use one entry per PR, not one per tweak.

1. **Copy, then edit the copy.** Copy the design file that the region renders
   (`reference`) under a new name and change only the improved part. Commit it
   in `docs/prototypes/issue-<n>/` with every file it loads. Zip large ones.
2. **Add it to `references.json`** as a new `feature` entry with a new id.
   `authority` names only the improved part. `accepted.link` is the decision on
   #1933. Anything on its "Ask Matthew first" list needs his own comment
   instead. Never describe an improvement as seen by him if it wasn't.
3. **Point the region at it:** set `authority` and `reference.design` to the new
   id. Keep it `locked`, or lock it. If the region names a `state`, or its styles
   are lifted, add a copy of that state for the new entry in `states.json`.
   Do the same for every other region that shows the improved part.
4. **Change the app.** For generated styles, point the recipe in
   `scripts/df-lift/regions/` at the new entry and regenerate. Don't edit
   generated files, because the next run overwrites them. Use the pinned
   Chromium: a newer one adds properties that CI's drift check rejects.
5. **Prove it both ways.** `fidelity:verify` and the region's gate pass at both
   sizes. Put the old look back in the app, and the same gate must fail.
6. **Record it** in `docs/prototypes/issue-<n>/README.md`: before and after
   pictures, the rule it follows or the exception it adds
   (`docs/design-rules.md`, #1952), and the decision link. The PR's independent
   reviewer checks the record.

Don't add or widen a mask, size or ignored property to make an improvement pass,
and don't set a locked region back to `pending`. The old entry stays, because
other regions still use it. A later improvement to the same part starts from the
newest entry. Example: [the row menu](../../docs/prototypes/issue-1934/README.md).

Research has its own version of these steps, written but not merged yet: branch
`claude/1934-improved-look` of `vera-research-video-clips`, commit
[`0cc77b87`](https://github.com/mbelinkie/vera-research-video-clips/blob/0cc77b87bf1a622a9654369648af03fc448beaec/design/fidelity/README.md#making-an-approved-improvement-the-locked-look).
It has no reference entry or committed trial.

## Formats

A state (`states.json`, DF-02): one named state of one locked design, and how to
reach it with the design's own controls. The design file is never edited.

```json
{
  "id": "s03.history",
  "design": "s03-r36",
  "entry": "default",
  "query": "?music=open",
  "window": { "width": 1600, "height": 1000 },
  "frame": "[data-frame]",
  "viewports": ["1280x800", "1024x768"],
  "viewportSetup": { "1024x768": [{ "action": "click", "target": { "role": "button", "name": "1024 × 768", "nth": 0 } }] },
  "screen": "S03 authoring",
  "name": "History open",
  "governing": "s03-r36",
  "setup": [{ "action": "click", "target": { "role": "button", "name": "History" } }]
}
```

`query` is the design's own URL options. `frame` is the selector of the
design's screen inside its review page, or `null` for the whole window.
`viewportSetup` holds the design's own size controls for each viewport, run
before `setup`. `governing` is the design that decides how the state looks; it
must be the design itself or one it carries. `screen` and `name` are the plain
words on the C0 sheet.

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
  "app": { "state": "next-project", "entryPath": "/", "title": "Harbor Lights Explainer", "selector": "#next-frame" },
  "routes": [{ "name": "focus History", "steps": [{ "action": "focus", "design": { "role": "button", "name": "History" }, "app": { "selector": "button[data-r32hist-btn]" } }] }]
}
```

A region may name a `state` instead of its own `design.window` and
`design.setup`; it is then cropped from that state's render, and the state must
render the region's reference design and entry at each of its viewports. S03
region ids are `s03.<part>.<state>`.

`app: null` means the screen is not in the app yet; the gate still checks the
design against itself. A seeded `next-project` capture normally uses the compatibility
`/next/` entry; `entryPath: "/"` explicitly exercises the production project root
with the same saved receipt. The legacy `new-project` recipe uses `/classic` only. Step actions are `click`, `hover`, `press` (with `key`),
`focus` and `select` (with `value`: picks a `<select>` option by value, for
harnesses that choose states from a list). Targets are `{ "selector" }` or `{ "role", "name", "nth" }`.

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

An approved size difference (#1449) adds, with a `viewport`,
`"size": { "design": { "width": 300, "height": 120 }, "app": { "width": 300, "height": 135 } }`.
The equivalent compact form is `"size": { "design": [300, 120], "app": [300, 135] }`.
Each pair is exactly two positive integers in width, height order. The region
and viewport must both match. A size grants no pixel mask on its own.
Only when the design and app captures measure exactly these sizes are they
compared: top-left aligned over the larger box, the overlap exactly, and every
pixel only one side has counts as changed unless the exception's rectangles
cover it. Any other size, or no such exception, still fails as a size difference.
A corner outside both captures contributes no changes to the verdict.
A pixel `limit` on the same region is still measured over the overlap, and a
pixel only one side has counts as changed by 255.

For a single measured glyph width (#1463), `structure.exactWidth` requires a
viewport, a `path` common to both elements and exact numeric `design` and `app`
widths. Only that ordered pair of `box.width` values may differ. Text, other
properties and pixels are checked separately. `appPath` names the app's element
when its tag differs. With `whenSizeMatches`, the whole exception applies only
to the exact `size` pair it records.

For a single approved style value (#1675), `structure.exactStyle` requires a
viewport, the element's `path` in the design and `appPath` in the app, one
computed-style `property`, and the exact `design` and `app` values. Any other
value, element or property still fails, and it masks no pixels.

An `ignoreProperties` entry is region-wide (`"text"`) or names one element by
its path in the design's structure (`"div>div:3>button:1 aria.aria-label"`);
prefer the scoped form, so the same property on other elements is still
compared.

For the DF-40 Any-only dropdown approval (#1568), the opt-in
`structure.omitDesignOptions` is a nonempty list of unique, measured design
paths to direct sample option children (indices greater than zero) and to
each listed option's text span (`>span:0`). It is
limited to the six DF-40 filter regions, with an explicit viewport. Each path
must exist only on the design side, under a select with the same exact
`aria-label` on both sides ("Logged by" or "Label"), with the first option
retained as "Any logger" or "Any label" respectively and no extra app options.
The remaining paths must match in order and their properties are still
compared; no ignored properties may apply to that region and viewport.
Omissions never mask pixels or relax size, stability, routes or self-render
checks. New real logger/label options require fresh review. Record measured
paths and any separately approved bounded pixel masks, not guessed values.

## The three levels

1. **Structure.** For each element: tag, role, text, `aria-*`, box, and a fixed
   list of computed styles. Any difference is reported with the element path
   and property.
2. **Pixels.** An exact RGBA comparison at device scale 1. Zero tolerance.
3. **Routes.** Each route step (click, hover, press, focus) runs on both sides.
   After each step the gate compares pixels, the focused element and the
   accessibility snapshot.

Every capture is deterministic: pinned Playwright 1.63.0 and Chromium 1243,
software rendering with whole-tile redraws (`--disable-gpu
--disable-partial-raster`; without them rounded corners came out a colour
level or two different from one render to the next, on the Mac and on
Linux), sRGB, no LCD text or hinting, reduced motion, a fixed clock paused at
2026-12-04 3:00 pm UTC, React from the locked copies, and no network beyond
127.0.0.1. A request to anything else fails the run.

The step clock: a design's clock is paused before the page loads, so none of
its start-up timers run on the real clock. Before the first setup step the
clock advances 20 s so start-up fixtures finish, and after every step it
advances a fixed 2 s. A final step can specify `freezeAfterMs` to stop earlier
for a transient state. For example, `s03.presence-live` stops 100 ms into the
1.2 s edit. Identical-paint and independent-render checks still run with the
clock paused. A step therefore always lands at the same moment of the
design's own timeline. Each state is rendered twice per viewport; the two
renders must be identical to the pixel, and every region is cropped from the
same render.

## What blocks a merge

- A locked design file's hash drifted.
- Inter is not installed.
- The design does not render the same twice, or asked for an unlocked resource.
- A state in the state book cannot be reached, or does not render the same twice.
- A `locked` region does not match its design.

A `pending` region only reports. Today every region is pending, so the gate
reports the app's differences and blocks nothing in the app. DF-02 and later
tickets lock regions one by one.

## Polish list

Rule (Producer, 2026-12-15): when CI is green, visual differences in a
`pending` region do not block a merge. They go on the polish list, and Zodex
picks them up a few at a time. A `locked` region still blocks.

The [#1706 results for header row 2 and panel tabs](https://github.com/mbelinkie/vera-script-to-timeline/issues/1591#issuecomment-7802634800)
are on #1591. The [CI run at `2e097828`](https://github.com/mbelinkie/vera-script-to-timeline/actions/runs/50006394399)
found differences or capture gaps for all eight regions at both viewports, so they remain pending.

Each area has one open issue labelled `polish`. Find a region's issue by its id:

| Issue | Regions |
| --- | --- |
| #1590 Header | `s03.header-row*`, `s03.dfz-z10*`, `s03.project-settings`, `s03.view-settings`, `s03.history`, `s03.build`, `s03.undo-menu`, `s03.dfz-z50-undo*` |
| #1591 Script page | `s03.dfz-z11*`, every other `s03.*` region (script, rows, visual cards, menus, footer, `s03.app-window`) |
| #1592 Library | `s03.library`, `s03.dfz-z40*` to `s03.dfz-z43*` |
| #1593 Stash and Extras | `s03.stash`, `s03.dfz-z44*`, `tl1107.*` |
| #1594 Comments | `s03.comments`, `s03.dfz-z45*`, `s03.dfz-z58*` |
| #1595 Sort rows | `s03.dfz-z56*` |
| #1596 Table card and Clip Breaker | `table-card.*`, `clip-breaker.*` |
| #1597 Prompter, outbound and inbound review | `s04.*`, `s05.*`, `inbound-123.*`, `f19.*` |
| #1598 Research, page capture and Spotlight | `research-r5*`, `s15.*`, `s16*` |
| #1599 Graphics, audio and transitions | `s17.*`, `s18.*` |

To add an item, append one line to the issue's checklist (edit the issue body):
`- [ ] <region id> @ <viewport>: <difference> (PR #, artifact link)`, linking
the `design-fidelity-<viewport>-<shard>` artifact that shows it. A new area
gets a new `Polish: <area>` issue and a row here.

Whoever locks a region ticks its polish items in the same PR.

## Running it

CI's **Validate** workflow produces different downloads depending on the event:

- **Pull request:** when the PR takes the full route and selects the design
  area (see `scripts/ci-areas.mjs`), the six `Design fidelity` jobs run only
  if it changes a design, a recipe, a generated page file, the comparison
  itself, shared config or an unknown path. Ordinary app changes are compared
  by `main`'s next run. To compare one sooner, dispatch `remote-check.yml`
  with task `fidelity-gate`.
  Each viewport (1280x800 and 1024x768) is split three ways by render group.
  Open the PR's Validate run and its Artifacts list for
  `design-fidelity-<viewport>-<shard>` (shards 1–3, retained for 30 days).
  Each contains the contact sheets, images and `report.json` for that shard,
  with a summary in the run. Docs-only PRs and PRs that do not select design
  do not produce these artifacts. The `Design fidelity (r30 versus r36)` and
  `Design fidelity (C0 sheet)` jobs are skipped on all PR runs, even when
  the six fidelity shards run.
- **After merge:** pushes to `main` run the full suite with all areas selected.
  In the repository's [Actions / Validate](https://github.com/mbelinkie/vera-script-to-timeline/actions/workflows/validate.yml)
  runs, open the completed push run for the relevant `main` commit.
  In its Artifacts list, download `design-fidelity-r30-r36` (30 days) for
  the revision comparison and `c0-sheet` (90 days) for the combined C0
  sheet. Extract the entire C0 download and open its `index.html`.
  If the exact merge's pending run was superseded, use a later completed
  main run with the artifacts if that later snapshot is acceptable; check
  its commit. Failed or expired runs may not have the needed evidence.
- **Before merge, if needed:** a contributor with permission to dispatch
  workflows can open Actions → Validate → Run workflow, select the PR's
  branch (with this workflow version), and run it manually.
  The manual event (`workflow_dispatch`) has no inputs and runs the full
  suite with every area selected, not just these reports. Both report jobs
  are eligible and the same artifact names appear on that manual run when
  produced. Manual runs also enforce DF-80 timing budgets that PR and main
  push runs only report. Prefer the main push run unless pre-merge reports
  are needed.

Locally, install Inter first (macOS: open `fonts/Inter.ttc`; Linux: copy it to
`~/.local/share/fonts`, copy `fonts/no-hinting.conf` to
`~/.config/fontconfig/conf.d/99-fidelity-no-hinting.conf` as CI does, and run
`fc-cache -f`). Then:

```bash
npm run fidelity:gate -- --region s03.app-window --viewport 1280x800
```

`--no-app` checks only the designs. The evidence goes to `out/fidelity`.
`--state ids` renders only those states, `--workers n` renders n states at a
time (default 2), and `--shard k/n` takes every n-th render group from the k-th.

```bash
npm run fidelity:compare-r30-r36 -- --viewport 1280x800
node scripts/visual-fidelity.mjs c0 --reports out/fidelity --comparison out/fidelity-r30-r36 --output out/c0
```

`compare-revisions` renders r30 and r36 in the same states (every r36 state
that r29 or r30 governs, plus the default) and compares each r29 and r30 region,
and in the default state each section heading, row, visual card and Library
item, by pixels and structure. Elements on one side only are listed. It reports
and blocks nothing. `c0` builds the C0 check-in sheet from one or more gate
reports. It lists every state in the state book, and fails if a state render
the book asks for is missing from the reports (for example, a lost shard).

## Known gaps

- **Oswald** (the Table preview font) is not bundled. Its Google Fonts request
  is blocked, so the preview falls back. Bundling it needs the Producer's say.
- Table's decision threads and the Claude Design version ids were not available.
- Linux system fonts differ from the Mac. Only Inter is fixed, so text in another
  family can differ between a Mac run and CI.

## Whole-window composition and review (#1856)

Crop fidelity alone is not whole-window acceptance. The first-batch
[composition inventory](composition.json) maps the actual Authoring areas and
workflows to individual governing regions, their existing lock status and an
outstanding issue. Pending references may later be locked through the normal
approval path; the inventory grants no approvals, masks or new pixel locks.
CI compares coverage to the commit the PR branched from, refuses disappearing entries and
lock downgrades, and checks the merged region map in the ordinary root tests.

The existing required Design seed jobs exercise the enrolled synthetic
Harbor Lights project on the shipped /next/ renderer, including the default
Script and Sorting screens at both design sizes. Composition checks cover
header controls, row containment, overlap, body/footer and the adjacent
Script panes. A temporary displaced Settings control is a negative control;
it must fail and must be restored before further checks. Seed artifacts
include actual full-window PNGs and matching JSON (tested SHA, PR head if
applicable, viewport, role, geometry and visible unwired markers). Geometry
PASS does not mean image inspection or functional PASS.

For affected UI PRs, the existing PR finish lane must require a separate
full-window inspection and coverage result on the exact candidate (or an
explicitly identified tested merge candidate). A source-only reviewer cannot
provide visual PASS. This requirement applies even when independent code
review is temporarily waived; do not waive the required CI or mark an
uninspected image accepted. In the PR comment, link actual PNGs and geometry
receipts, identify the image-capable reviewer, governing design, renderer,
role, viewport and result. Include both design sizes and applicable wide and
narrow/large-text cases. For each affected control/workflow record actual
action, expected and observed result, saved/reopened/downstream verification
where relevant, evidence link and PASS, FAIL, BLOCKED or explicitly deferred.
A missing image, unavailable reviewer, unsupported scenario or missing
workflow evidence is not PASS; give the exact prerequisite and owning issue.
A reproducible FAIL needs a deduplicated remediation owner and regression.
Do not use unrelated UI gaps to hold non-UI PRs.

`findings` in the same file lists each whole-screen defect the audit found: what
the design asks for, what the app did, its status and the issue that owns it.
Close one by changing its status. CI refuses a finding without an owner, and
refuses one that disappears.

The inventory is the starting queue, not a completed audit. In particular,
#1857 owns Harbor Lights ranges and #1858 owns Build; do not duplicate their
changes. Settings, other menu/dialog entries, Library/Viewer, card/clip
workflows, responsive/role/classic cases and remaining destination families
still require independent inspection and a per-control result. Split follow-up
issues through the ordinary protected workflow and update the inventory with
their actual issue links; no fabricated follow-up numbers or inferred PASS.

## Screen closure: no unowned dead controls (#2225)

A screen ticket closes only when its controls work, **or every genuinely
unfinished control has a specific open implementation/bug issue**. A pixel
match, an approved design, or a disabled-looking control is not functional
acceptance. Temporary role, save, lock or capability restrictions are not
feature debt; account for the exact condition without relaxing access guards.

Maintain `unavailableControls` and the narrowly scoped conditional exceptions
in [composition.json](composition.json), with stable control identities and
exact source sites. File or verify the actual feature owner before adding a
debt entry. The required root source tests reject unlisted markers, missing
owners and stale sites. When a control is wired, remove its marker and its
debt row together; do not relabel it as a condition to escape the check.
The `unavailable-owners` job in `main-validate.yml` checks current GitHub issue
state independently on schedule/manual dispatch, even if the main SHA has
not changed. A closed, missing or unverifiable owner fails the check; reconcile
the actual feature and owner via the protected issue workflow, not an umbrella
ticket or a cached green. When GitHub does not answer, the job asks again for up
to three minutes and then fails saying so, which is not a closed ticket. Owners
are issues in this repository, so the job's own token can read them. Pull
requests never ask GitHub. CI never changes an issue.

The required seeded runtime walk records route/role witnesses, observed
unavailable identities, a negative unknown-marker control and unobserved IDs
at both design sizes. Its evidence is an inventory of exercised states, not
proof that every control works well or that an unvisited route passed. Keep
actual action and saved/reopened evidence and independent image review as
required by #1856/#1183; registration and source checks grant neither.
