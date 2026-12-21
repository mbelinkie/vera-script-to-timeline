# #1880 private screenshot adversarial sweep

Authority: S03 r36 integrated Authoring, carrying r29 row-frame and r30 Library-empty intent. See the approved design registry, `design/fidelity/README.md`, `states.json` (`s03.default`, `s03.library-empty`), `regions.json` (`s03.dfz-next-frame.default`, `s03.dfz-z20-row-frame.default`, `s03.dfz-z31-nrq30.default`, `s03.dfz-footer.default`) and `regions/z43.json`. The approved overview is report-only and the whole next frame and Library empty card are pending, not new locked references. Product spec §6.1–6.2 requires explicit controls and a two-column document.

Scope: private synthetic browser observation, not a product change, new region owner, composition manifest, threshold, or shared finish-lane change. #1856 owns whole-window composition/manifest; #1231 tooling; #1877 panel states; #1878 modal/popover boundaries; #1879 responsive content and geometry; #1855/#1857/#1858 own row/range/Build repairs. No edits to their worktrees. The empty CTA is still transitional and explicitly inert; this test requires its approved visible affordance, not navigation or revised copy.

| Mutation | Existing checks, source review only | Private measurement |
| --- | --- | --- |
| Footage action clipped with clip-path | Z31 hover and card region measurements; Z51 verifies menu triggers, not all clipping | Five-point reachability, whole-window changed pixels, representative locked footer crop |
| Side panel translated over row control | Z20 hover/interaction and pending row-frame; Z40 panel checks | Reachability and whole-window change; record if panel did not actually cover control |
| Row control truncated with clip-path | Z20 verifies label, hover opacity, click; not full exposed surface | Reachability and whole-window change |
| Empty Library CTA opacity zero | Z43 verifies count, exact copy, card bounds and inert keyboard interaction; layout visibility alone does not prove paint | Mandatory negative control: count, text, geometry and Playwright visibility unchanged; effective opacity detector rejects; screenshot must change |

The table is a hypothesis from source review, not a claim that the current suite passes the mutants. The browser experiment records baseline, mutant and restored snapshots, full-window and representative locked footer pixel changes at both approved sizes and 1152x784 stress. It does not imply all locked crops miss a mutation, compare the full frame to a frozen baseline, or substitute DOM/pixel checks for image inspection. Actual results belong in the exact-SHA matrix. Browser-only style changes are restored in finally; private response variants are removed; saved synthetic state must be unchanged.

Focused light checks: `node --test scripts/df-lift/1880-coverage-observation.test.mjs`, `node --check scripts/df-lift/1880-authoring-coverage.browser.mjs`.

Final phase, via the managed shared validation slot: `node --test scripts/df-lift/1880-authoring-coverage.browser.mjs` (requires locked dependencies and seeded host build as for existing next seed acceptance). Evidence under `out/df-lift/1880/<candidate SHA>/`; preserve PNGs and matrix before disposable checkout removal. Record actual image-capable independent review separately; until then NEEDS_EVIDENCE. Compare existing tests on the same pinned candidate/scratch as appropriate; distinguish already-owned failures from new reproducible gaps, and route any new product defect through normal admission. Run unchanged aggregate gate separately in final phase. No phase-1 browser or aggregate run.
