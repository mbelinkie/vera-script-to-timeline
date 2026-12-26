import { mountPrompter } from "./z77-prompter.js";

const showing = ctx => Boolean(ctx.savedProject) && ctx.params.get("float") === "prompter";
export default {
  id: "z77-prompter",
  view: "float",
  // The page stays put, with its scroll and focus, while someone else's edit redraws the script.
  persistOnScriptRemount: true,
  styleOrder: 177,
  shouldLoadStyles: showing,
  styles: ["z77-prompter.css", "z77-pickups.css"],
  mount(ctx) { if (showing(ctx)) mountPrompter(ctx); },
};
