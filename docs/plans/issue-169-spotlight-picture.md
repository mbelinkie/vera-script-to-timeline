# Issue 169: light a page's highlights on its spoken words

Plan and limits for [#169](https://github.com/mbelinkie/vera-script-to-timeline/issues/169), December 26, 2026.
Covers highlights saved on Research Page revisions. PDFs and saved web pages draw their own masks (#1871, #2141, #1873).

## What a Build contains

| Step | What happens |
| --- | --- |
| Prepare (TypeScript) | The exact page version is read with current access. Its boxes, its hash and the project's dim and feather settings go into the page handoff. |
| Bind (Python) | The version's hash is recomputed and must match the one the script pins. It becomes a `pageSpotlights` compiler dependency. |
| Compile | `planSpotlightCues` and the measured word times give `pageSpotlight`: for each cue, its frame and every group bright after it. |
| Package | One full-size picture for each set of bright groups, and one Fusion composition, go in `Media/Spotlight`. The page's still and zoom don't change. |
| Verify | The pictures and the composition are made again from the page's own bytes and compared. |

- **Fades** last 0.3 seconds, the YouTube highlight default, rounded up: eight frames at 24 fps. The length is a taste
  choice for the Producer. Each fade starts from whatever shows at that moment.
- **Contracts** gain optional fields only: `pageSpotlights`, `pageSpotlight`, the report code `PAGE_SPOTLIGHT_UNAVAILABLE`, and
  `spotlight` on a page handoff entry. A script without page cues builds as before.

## What is refused

- No prepared highlights, a different or altered page version, or no highlight settings from the host.
- A cue whose word changed, or is spoken while the page isn't on screen. A cued highlight with nothing marked.
- A page on a colored background, a page cut into several shots, or a page with no narration of its own.
- Any reader of the package. Its status is `awaiting_resolve_check`, and the interchange file still names the plain page, so
  importing that file by hand shows no highlights.

After a refusal, prepare the pages again and rebuild. Earlier packages keep their own pictures and still verify.

## Real Resolve check

Not run yet. The [November probe](../investigations/issue-169-spotlight-fades.md) proved this kind of fade with a zoom, but
its pictures came from the Media Pool. The product loads them from files, and uses an expression instead of keyframes.

1. `uv run --frozen python docs/investigations/issue-169/probe.py prepare` makes a synthetic page and the product's own
   pictures and composition. This step doesn't use Resolve.
2. Set `RESOLVE_SCRIPT_API`, `RESOLVE_SCRIPT_LIB` and `PYTHONPATH` for Resolve scripting. Set `VERA_169_PROJECT` to an
   unused name such as `VERA-169-throwaway-1227a`. Run the same script with `run`.
3. It passes when it prints `PASS`: at 13 frames, before and after reopening, each highlight and the dimmed page are within
   4 levels of the expected brightness.
4. In the same project, turn on Dynamic Zoom for the page and play it. The light should stay on its text.
5. Delete the throwaway project. Keep `result.json` with the ticket.

## Still to do

- After that check: import the composition onto its page in the real Resolve delivery, then remove the refusal.
- No production host calls the page preparation yet, and the frozen-job route doesn't forward its inputs.
- Off-center and tall-page framing are still refused, as before (#701).
- A quote's background (#644) needs its own way to mark and cue the passage.
