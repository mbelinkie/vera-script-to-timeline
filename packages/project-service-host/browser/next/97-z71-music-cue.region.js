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
      return root;
    };
  },
  mount() {},
};
