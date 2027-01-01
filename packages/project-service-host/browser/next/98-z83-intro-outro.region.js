import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { mountIntroOutro } from "./z83-intro-outro.js";

// #2558: the show's Intro and Outro. Their dark panel is the shared one (z70-floating-shell).
export default {
  id: "z83-intro-outro",
  styleOrder: 183,
  styles: ["z83-intro-outro.css"],
  mount(ctx) {
    let session;
    const kept = ctx.carry?.(() => session?.carry());
    const data = ctx.savedProject.projectSettings?.introOutro;
    if (!data) return;
    session = mountIntroOutro(ctx, data, !!ctx.edits?.writable && canEditAuthoring(scriptPageRole(ctx.savedProject)), kept);
    return session.ready;
  },
};
