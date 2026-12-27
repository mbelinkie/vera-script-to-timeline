import { mountToast } from "./z64-toast.js";

export default {
  id: "z64-overlays",
  styleOrder: 164,
  styles: ["z64-toast-undo.generated.css", "z64-toast.css"],
  mount(ctx) {
    if (!ctx.edits?.state()) return;
    ctx.defer(mountToast(ctx));
  },
};
