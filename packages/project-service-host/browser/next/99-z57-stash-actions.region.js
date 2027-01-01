import { mountAudioActions } from "./z71-audio-actions.js";
import { openRowAudioPicker } from "./row-audio-picker.js";
import { mountStashPlacement } from "./z57-stash-placement.js";
import { mountRowMenu } from "./z57-stash-actions.js";

// DF-57 (#1164): actions from a row's ⋯. Only a writable session wires the
// menu; everyone else keeps DF-20's inert ⋯ ("Not available yet").
export default {
  id: "z57-stash-actions",
  styleOrder: 157,
  styles: ["z57-row-menu.generated.css", "z57-row-item.generated.css", "z57-stash-menu.generated.css", "z57-stash-item.generated.css",
    "z57-place-scrim.generated.css", "z57-place-dialog.generated.css", "z57-place-gap.generated.css",
    "z57-place-heading.generated.css", "z57-stash-actions.css", "row-audio-picker.css"],
  mount(ctx) {
    mountAudioActions(ctx);
    if (!ctx.edits?.writable) return;
    const root = ctx.requireSlot("z20Root");
    const scroller = () => ctx.document.getElementById("next-page-scroller");
    const abort = new AbortController();
    ctx.defer(() => abort.abort());
    const readAudio = async (suffix, timeout) => {
      const saved = ctx.savedProject;
      const response = await fetch("/authoring/research/" + saved.project.projectId + "/projects" + suffix, {
        credentials: "same-origin", cache: "no-store", redirect: "error", headers: saved.requestHeaders,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Research audio is unavailable.");
      }
      return response.json();
    };
    ctx.defer(mountRowMenu({ root, scroller, edits: ctx.edits, viewport: ctx.viewport, onResize: ctx.onResize,
      openAudio: ({ row, focus, place }) => openRowAudioPicker({ root, row, focus, place,
        newId: () => crypto.randomUUID(),
        audioProjects: () => readAudio("", 12_000),
        audioChoices: (id, offset) => readAudio("/" + encodeURIComponent(id) + "/audio?offset=" + offset, 1_200_000),
      }).dispose,
    }));
    ctx.defer(mountStashPlacement({ host: ctx.frame, frame: ctx.frame, edits: ctx.edits,
      viewport: ctx.viewport, onResize: ctx.onResize }));
  },
};
