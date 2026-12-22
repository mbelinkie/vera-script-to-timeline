import { isAuthoringReadOnly, isAuthoringRole } from "./authoring-role.js";
import { instantiate } from "./z60-read-only-note.generated.js";

const NOTE = "Read only. You can browse, preview and comment. Placing, moving, sorting and completing items needs an Editor.";

// r36 opens the shared sidebar with this note for anyone who cannot edit,
// whichever panel is showing. An unverified role may not comment, so it is
// never promised that. Presentation only: the server refuses the writes.
export default {
  id: "z60-read-only-note",
  styleOrder: 160,
  styles: ["z60-read-only-note.generated.css"],
  mount(ctx) {
    const role = ctx.savedProject.headerContext?.role;
    if (!isAuthoringRole(role) || !isAuthoringReadOnly(role)) return;
    let note;
    const render = () => {
      note?.remove();
      note = instantiate(ctx.document, ctx.viewport(), { "0:data-r32ro-note": "1", "0.0:text": NOTE });
      ctx.requireSlot("sidePanel").prepend(note);
    };
    render();
    ctx.onResize(render);
    ctx.defer(() => note.remove());
  },
};
