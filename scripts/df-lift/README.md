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

## DFZ Z12 (footer and page shell)

The locked r36 default has a single change section, tab panel, page and
document-body wrapper inside the scroller at both sizes. The full footer
is captured recursively; each wrapper is a shallow template, in mount order.
To reproduce the six templates (append `--check` to each command to verify
the committed bytes):

```sh
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-product-footer]' --name dfz-footer
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-scroller]' --name dfz-page-scroller --shell
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-scroller] > :nth-child(1)' --name dfz-change-shell --shell
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-scroller] > :nth-child(1) > :nth-child(1)' --name dfz-tabpanel-shell --shell
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-scroller] > :nth-child(1) > :nth-child(1) > :nth-child(1)' --name dfz-page-shell --shell
npm run df:lift -- --design s03-r36 --state s03.default --selector '[data-scroller] > :nth-child(1) > :nth-child(1) > :nth-child(1) > :nth-child(1)' --name dfz-doc-body-shell --shell
```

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
