import { savedMusicBody } from "./z71-music-model.js";
import { createMusicBody } from "./z71-music-body.js";

// Prepare runs once, but composition reads the current mount's saved receipt.
// Z70 alone owns the floating root, resize and disposal.
export default {
  id: "z71-music-cue",
  styleOrder: 171,
  styles: ["z71-music-body.generated.css"],
  prepare(ctx) {
    ctx.composeZ71Music = (root, cue) => {
      const model = savedMusicBody(ctx.savedProject?.head?.document, cue.id);
      if (!model) return root;
      const body = createMusicBody(ctx.document, ctx.viewport(), model);
      root.children[1].replaceWith(body);
      if (ctx.edits?.writable && !ctx.isolated && ctx.edits.audioCueId === cue.id) {
        const saved = ctx.savedProject.head.document.rowAudioSpans.find(item => item.id === cue.id);
        const controls = ["full", "low"].map(level => [level, body.querySelector('[data-f="lvl-' + level + '"]')]);
        let pending = false;
        for (const [level, button] of controls) {
          button.disabled = false;
          for (const attr of ["disabled", "aria-disabled", "tabindex"]) button.removeAttribute(attr);
          button.addEventListener("click", async () => {
            if (pending || model.level === level) return;
            pending = true;
            for (const [, control] of controls) control.disabled = true;
            try { await ctx.edits.setAudioLevel(saved, level); }
            finally {
              pending = false;
              for (const [, control] of controls) control.disabled = false;
            }
          });
        }
        const note = body.querySelector('[id="z71-fade-note"]');
        if (note) note.textContent = "Full/Low editable · Other controls await verified timing.";
      }
      return root;
    };
  },
  mount() {},
};
