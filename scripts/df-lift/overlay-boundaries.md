# Authoring overlay boundary sweep (#1878)

Run on a disposable synthetic Linux checkout, with the normal locked browser
and seed dependencies. This independent sweep does not replace the locked
region comparisons or existing Z51/Z55 acceptance checks.

- `node --test scripts/df-lift/overlay-boundaries.test.mjs` tests the independent geometry oracle.
- `node --test scripts/df-lift/overlay-boundaries.browser.test.mjs` opens real `/next/` menus and the Library clip player. Run through the shared validation slot; do not run concurrently with another aggregate/focused browser job.

The browser test captures full-window images and JSON observations at 1280×800,
1024×768 and an intermediate 1152×784. It checks actual scrolled + Visual and
card action anchors, pointer hit-testing, escape/outside/scroll dismissal and
focus restoration, then drags the actual clip player toward opposite corners.
It temporarily displaces a rendered menu offscreen, requires the same oracle
to reject it, and restores the exact inline value in `finally`.

Authority: `design/fidelity/regions/z51.json` (+ Visual r36, card actions r29
carried by r36) and `design/fidelity/regions/z55.json` (Library clip player r30
carried by r36). The locked r36 `menuPlace`/`openMenu` specify edge placement
and closing/restoring focus. Do not alter approved references or treat these
structural tests as image acceptance. Quote placement (#1747), settings
(#1170), accessibility (#1173), whole-screen composition (#1856), and
Stash/Extras/Comments (#1877) remain with their owners. Native OS select menus
and unwired controls are outside this browser overlay sweep.

Artifacts default to `out/df-lift/overlay-boundaries/<SHA>/`. In a managed
Conductor run (`VERA_GATE_EXECUTION` set), the default instead uses a private
unique Linux-local temporary directory outside the disposable checkout. The
focused log prints its exact path; preserve those files in the ticket's
evidence folder before scratch cleanup and independent visual review. Set
`DF_OVERLAY_EVIDENCE_DIR` to a writable, durable evidence parent in the
managed test environment (or preserve the directory before the disposable
checkout is removed). Each observation retains exact SHA, viewport, synthetic
role, renderer, authority, state, artifact and structural result. An actual
independent image-capable reviewer must inspect the PNGs and record observed
versus expected findings; the JSON deliberately says `NEEDS_EVIDENCE` until
that happens. This standalone focused test is explicitly invoked, not an
additional automatic CI shard.
