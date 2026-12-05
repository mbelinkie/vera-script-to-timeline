# Locked-design lift

The design wins; this is a generator, not a screenshot or a renderer for the
prototype's sample project. Run from the repository root with the locked
dependencies, pinned Chromium and installed bundled Inter (see
`design/fidelity/README.md`). No network fonts or production media.

```sh
npm run df:lift -- --design s03-r29 --entry default --state default --all-rows --require-logical s11 --report out/df-lift/r29.json
npm run df:lift -- --design s03-r36 --entry default --state s03.default --all-rows --require-logical s11 --report out/df-lift/r36.json
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-frame="1"]' --mode frame --name foundation-frame
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-frame="1"]' --mode frame --name foundation-frame --check
```

The frame selector is the outer window, not the similarly named card controls.
Both viewport sizes are captured from the locked design; r29's compact mode is
reached through its own size control. The audit enumerates top-level occurrence
containers (including heading-only occurrences and standalone omission summaries) and independently counts row
bands, rejecting orphans; it never selects a row by seed ID. Reports contain
logical and occurrence IDs, band and element counts, constructs, slot counts,
and explicit unresolved/unsupported categories, not source text or media. Each row's diagnostic record is also printed to stdout for durable managed-checkout evidence. `--require-logical` is an optional repeatable inventory assertion.

For later regions, use a unique selector, locked ID (or exact manifest entry
path), state-book ID (or default) and kebab-case name:

```sh
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-occ][data-logical="s11"] > [data-rowband]' --name still-row
```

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

Run pure tests with `npm run test:visual-fidelity`. Regenerate and use
`--check` for byte equality, and run the unchanged fidelity gate on the whole
pending region at both sizes. The existing gate cannot launch seeded /next/
yet; record the real-app comparison independently. Do not alter the gate,
locked references, prior regions, exceptions or dependencies.

## Seeded foundation acceptance

`npm run df:next-acceptance` uses the full synthetic, timed Harbor Lights seed
and a fresh enrolled browser at both approved viewport sizes. It checks
the saved cutaway boundary, the old application's real rows, exact saved
metadata/document on initial navigation and reload, actual Inter glyph fonts,
and that no write or external request is made by the new front end. The
full-frame unmasked structure and RGBA report is printed to stdout and written
under `out/df-lift/next-seeded/`. Run `npm run fidelity:seed` for the existing
inventory assertions plus the new browser test in sequence. The unchanged
gate must also be run at both sizes; its pending app-state diagnostic is not
a substitute for the seeded browser test.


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

```sh
setup='[{"action":"click","target":{"selector":"[data-occ][data-logical=\"nrq30\"] [data-prose]"}},{"action":"press","key":"Control+Home"},{"action":"press","key":"["},{"action":"press","key":"z"},{"action":"press","key":"]"},{"action":"press","key":"Space"},{"action":"focus","target":{"selector":"[data-r33view-btn]"}}]'
for state in default text-small thumbs-off; do
  npm run df:lift -- --design s03-r36 --state "s03.$state" \
    --selector '[data-occ][data-logical="nrq30"] [data-prose]' \
    --name "z21-prose-$state" --setup "$setup" --check
done
```

Remove `--check` only when intentionally regenerating. In all six synthetic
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
