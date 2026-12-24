# What Resolve on this computer can do (#1317)

**Status: not yet run against Resolve.** The code was written in a cloud session
with no Resolve. Its tests use hand-written example answers
(`tests/data/resolve_inventory/answers.json`) and a hand-written fake
(`tests/test_resolve_inventory_native.py`). Both show that VERA handles such
answers correctly. Neither shows that Resolve gives them.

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

## Assumed, never seen by this code

1. The app's process is named exactly `Resolve`.
2. `GetRenderPresetList` returns plain names, including Resolve's own presets.
3. `ExportRenderPreset` works for Resolve's own presets, and an unchanged
   preset exports identical bytes each time. If it doesn't, a tested preset
   always asks for a new test.
4. The bundled `Templates.drfx` is under
   `DaVinci Resolve.app/Contents/Resources/Fusion/Templates`, and the all-users
   folder is `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates`.
   If the first is wrong, template lists stay partial and nothing is reported gone.
5. The name `AddTransition` expects for a Fusion transition is its file name.
   This held for the three tried in RK-40.
6. After `LoadRenderPreset`, `SetRenderSettings` still controls the output folder,
   and the render job reports that folder as `TargetDir`.
7. No preset uploads when rendered this way. VERA refuses to test presets
   named after a sharing service, but a renamed one would not be recognised.
8. Closing the throwaway project leaves Resolve usable. The person has to
   reopen their own project afterwards.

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
