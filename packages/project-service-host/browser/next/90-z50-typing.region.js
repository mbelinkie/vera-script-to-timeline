import { mountTyping, mountUndoKeys } from "./z50-typing.js";

// DF-50: typing in narration and Undo. Only a writable local session mounts it;
// everyone else keeps the read-only script.
export default {
  id: "z50-typing",
  styleOrder: 90,
  styles: ["z50-typing.css", "z50-undo-menu.generated.css", "z50-undo-heading.generated.css",
    "z50-undo-item.generated.css"],
  mount(ctx) {
    const edits = ctx.edits;
    if (!edits?.writable) return;
    const footer = () => ctx.document.querySelector('#next-footer [data-zone="2"] [role="status"]');
    ctx.defer(mountTyping(ctx.requireSlot("z20Root"), edits, footer));
    ctx.defer(mountUndoKeys(ctx.document, edits));
  },
};
