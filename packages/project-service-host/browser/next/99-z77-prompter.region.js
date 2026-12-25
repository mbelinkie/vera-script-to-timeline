import { mountPrompter } from "./z77-prompter.js";

const showing = ctx => Boolean(ctx.savedProject) && ctx.params.get("float") === "prompter";
export default {
  id: "z77-prompter",
  view: "float",
  styleOrder: 177,
  shouldLoadStyles: showing,
  styles: ["z77-prompter.css"],
  mount(ctx) { if (showing(ctx)) mountPrompter(ctx); },
};
