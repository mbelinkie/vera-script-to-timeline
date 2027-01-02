import { scriptPageRole } from "./authoring-role.js";
import { capTemplates, holdSelection, mountAnnotations, showsSavedWords } from "./z22-annotations.js";

export default {
  id: "z22-annotations",
  styleOrder: 60,
  styles: [
    "z22-cap-open-base.generated.css",
    "z22-cap-close-base.generated.css",
    "z22-clip-cap-open-base.generated.css",
    "z22-clip-cap-close-base.generated.css",
    "z22-highlight-head.generated.css",
    "z22-highlight-continuation.generated.css",
    "z22-annotations.css",
  ],
  async read(ctx, get, scope) {
    const { readCommentEvidence } = await import("./z22-data.js");
    const saved = ctx.savedProject;
    saved.commentView = await readCommentEvidence(get, saved.head, saved.headerContext?.mode, scope);
  },
  styleStates: ctx => capTemplates(scriptPageRole(ctx.savedProject)),
  mount(ctx) {
    const annotate = root => mountAnnotations(root, ctx.savedProject, ctx.viewport(), { writable: ctx.edits?.writable });
    let mounted = annotate(ctx.requireSlot("z20Root"));
    const changed = () => {
      const root = ctx.requireSlot("z20Root");
      // Words being typed are on the page before they are saved. Keep the marks that are there:
      // the redraw after the save places them again.
      if (!showsSavedWords(root, ctx.savedProject)) return;
      const putBack = holdSelection(ctx.document);
      mounted.dispose();
      mounted = annotate(root);
      putBack();
    };
    // Opening a thread, or choosing a type for a new one, only repaints its words.
    for (const type of ["vera-comments-changed", "vera-comment-opened"]) ctx.frame.addEventListener(type, changed);
    const openAt = (event, options) => {
      const opens = event.target.closest?.("[data-z22-opens]")?.getAttribute("data-z22-opens");
      if (!opens || opens === "new" || ctx.document.getSelection()?.isCollapsed === false) return false;
      return ctx.savedProject.openCommentThread(opens, options);
    };
    // In words that can be edited a click is also where the caret goes, and typing follows it.
    const click = event => openAt(event, { keepCaret: event.target.isContentEditable });
    const keydown = event => {
      if ((event.key === "Enter" || event.key === " ") && event.target.matches?.('[data-z22-opens][role="button"]') && openAt(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    // Chromium drops a drag selection that starts on a focusable word, so marked words are only a
    // keyboard stop while no pointer is down. Selecting them starts another comment on them.
    const pointerdown = event => {
      const mark = event.target.closest?.('[data-z22-opens][tabindex="0"]');
      if (!mark) return;
      mark.removeAttribute("tabindex");
      const restore = () => {
        for (const type of ["pointerup", "pointercancel"]) ctx.document.removeEventListener(type, restore, true);
        mark.setAttribute("tabindex", "0");
      };
      for (const type of ["pointerup", "pointercancel"]) ctx.document.addEventListener(type, restore, true);
    };
    ctx.frame.addEventListener("pointerdown", pointerdown);
    ctx.frame.addEventListener("click", click);
    ctx.frame.addEventListener("keydown", keydown);
    ctx.defer(() => {
      ctx.frame.removeEventListener("pointerdown", pointerdown);
      ctx.frame.removeEventListener("click", click);
      ctx.frame.removeEventListener("keydown", keydown);
      for (const type of ["vera-comments-changed", "vera-comment-opened"]) ctx.frame.removeEventListener(type, changed);
      mounted.dispose();
    });
    ctx.onResize(() => mounted.resize(ctx.viewport()));
    // Text size rewraps the words, as a resize does.
    if (ctx.viewPreferences) ctx.defer(ctx.viewPreferences.subscribe(() => mounted.resize(ctx.viewport())));
  },
};
