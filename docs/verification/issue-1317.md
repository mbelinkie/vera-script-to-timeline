# What Resolve on this computer can do (#1317)

**Status: run against Resolve on 2026-12-27**, Studio 21.2.1 build 7, on the Mac.
Results are under [What the Mac run showed](#what-the-mac-run-showed). The code
was written without Resolve; the run found three faults, now fixed.

`tests/data/resolve_inventory/answers.json` is what Resolve answered.
`scenario.json` beside it, and the fake in
`tests/test_resolve_inventory_native.py`, are hand-written cases.

Every call to Resolve is in `resolve_inventory_native.py`. The decisions are in
`resolve_inventory.py`, and the server's rules are in
`packages/project-builds/src/resolve-inventory.ts`.

## Seen working in Resolve before this issue

| Call | Where it was measured |
| --- | --- |
| Connecting, `GetProductName`, `GetVersion` as five fields | RK-02; Studio 21.0.4 to 21.2.0 build 6 |
| `AddTransition` with this exact request, read back with `GetName`, `GetStart`, `GetEnd` and `GetFusionCompCount` | RK-40 on 21.1.1 build 10; Cross Dissolve and Edge Wipe also on 21.2.0 build 6 |
| Loading a preset can report success and change nothing | [#329](issue-329-studio-render.md), 21.2.0 build 6 |
| Throwaway project, quote-template check | [#647](issue-647.md), 21.2.0 build 6 |
| Lower third with these exact values | #9 in RK-04, 21.2.0 build 6 |

## What the Mac run showed

| Assumption made before the run | Result on 21.2.1 build 7 |
| --- | --- |
| 1. The app's process is named exactly `Resolve` | Held. |
| 2. `GetRenderPresetList` returns plain names, including Resolve's own presets | Held: 42 names, 37 of them Resolve's own. |
| 3. `ExportRenderPreset` works for Resolve's own presets, and an unchanged preset exports identical bytes | **Wrong in part.** All 37 of Resolve's own presets are refused (`False`). Saved presets export, identically twice in a row. Identity after a restart was not checked. |
| 4. The bundled `Templates.drfx` and the all-users folder are where the code looks | Held for `Templates.drfx`. The all-users folder exists and held no templates. |
| 5. `AddTransition` takes a Fusion transition's file name | Held for Cross Dissolve and Slide Left from the bundled pack and one loose `.setting` file. |
| 6. After `LoadRenderPreset`, `SetRenderSettings` still controls the output folder | Held for one saved preset, as QuickTime and as MP4. |
| 7. No preset uploads when rendered this way | **Not proven.** Only a preset saved for this run was rendered, and its export names no sharing service. `Replay - …` presets were not refused by name; they are now. |
| 8. Closing the throwaway project leaves Resolve usable | **Wrong in part.** A render test left Resolve on the Deliver page, and the next test refused to start. The page is now restored. Resolve shows an empty "Untitled Project" afterwards. |

Also seen: the export path is a folder, and Resolve writes `<name>.xml` inside
it. The code read it as a file, so every preset was "unreadable". Fixed.

**Still true after the fixes: none of Resolve's own presets can be tested or
selected.** They can't be exported, so VERA has nothing to notice a change by.
Only presets saved on that computer can be. Changing this is a product decision.

The test projects are saved in the library, except the empty ones used only to
save a preset, which Resolve discarded on close.

## Steps for a session on the Mac

Use Studio with External scripting set to Local. Save and note the open project
first. Run from a synced checkout of this branch.

1. **Resolve closed.** Run the check below. Expect `"outcome": "not_running"`,
   and Resolve must not start.

   ```sh
   uv run --frozen python -m vera_timeline_agent.resolve_inventory_cli check
   ```

2. **Resolve open, any project.** Run `… record out/resolve-answers.json`, then
   `… check`. Compare with the app: the version, the preset names on the Deliver
   page, and a few titles and transitions in the Effects Library. In the recorded
   file, check that `running` is true, that all of `templateFoldersFound` match
   the folders on disk, and that each preset's two export hashes are equal.
   *(Assumptions 1 to 4.)*

3. **One test of each kind.** Copy ids from step 2 and run:

   ```sh
   … test --my-project-is-saved resolve/native/simple/cross-dissolve \
     resolve/native/simple/push FUSION_TRANSITION_ID LOWER_THIRD_ID MP4_PRESET_ID MOV_PRESET_ID
   ```

   Reopen a project between items if VERA asks for one. Expect all to pass except
   the MOV preset, which should say `not_mp4`. Before choosing a preset, check on
   the Deliver page that it has no upload option switched on. *(5 to 8.)*

4. **Something gone.** Send a check to a development VERA project with
   `--send http://127.0.0.1:PORT --project ID` and the agent's token in
   `VERA_AGENT_TOKEN`. Delete a render preset made for this test, send again, and
   read `/v1/projects/ID/resolve-inventory`. The preset should show both
   times. Then quit Resolve and send once more: nothing else should change.

5. Replace `answers.json` with the recorded answers (rename anything private),
   correct any wrong assumption here and in the code, and add the result to the
   Resolve guide.

The throwaway projects stay in the Resolve library, named `VERA … Test …`.

## Limits

- A passing transition test means Resolve applied it at the right place and
  length. It does not save and reopen the project or check a rendered picture,
  which RK-40 asks for before Build relies on a new effect.
- Passing does not widen Build. It places only Cross Dissolve and Edge Wipe,
  on the Resolve builds in `transitionMenuAvailabilityV2`.
- Two templates are "the same item" when their path inside the Templates
  folder matches. Moving a template makes it a new item. For a template inside a
  `.drfx` or `.zip` bundle, the path is the bundle's own path plus the path inside
  it, so renaming a bundle makes its templates new items. Bundles with the same
  name in the user and the all-users folders count as the same bundle.
- Bundles named `.zip` are read like `.drfx`, as Resolve's Fusion Templates README
  describes. Nobody has yet compared this with what Resolve shows.
- The checks are stored and shown only. They do not change which transitions the
  menu offers, what can be saved or what Build does. VERA may still offer a
  transition that was never tested on the computer that will build. That rule has
  its own issue, #2083.
