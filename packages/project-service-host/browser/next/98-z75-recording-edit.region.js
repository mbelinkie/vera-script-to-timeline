import { recordingRead } from "./recording-read.js";
import { mountRecordingEditView } from "./recording-edit-view.js";

export default {
  id: "z75-recording-edit",
  styleOrder: 176,
  styles: ["recording-edit.css"],
  mount(ctx) {
    const saved = ctx.savedProject, read = recordingRead(saved);
    if (!read) return;
    ctx.defer(mountRecordingEditView({ document: ctx.document, root: ctx.requireSlot("z20Root"),
      edits: ctx.edits, read, saved, preference: saved.recordingWarnings,
      carry: save => ctx.carry?.(save), onResize: fn => ctx.onResize(fn),
      onRedrawSettled: fn => ctx.onRedrawSettled?.(fn) }));
  },
};
