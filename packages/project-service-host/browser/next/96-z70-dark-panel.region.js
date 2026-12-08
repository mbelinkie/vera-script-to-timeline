import { mountZ70 } from "./z70-dark-panel.js";

export default {
  id: "z70-dark-panel",
  styleOrder: 170,
  styles: [
    "z70-floating-shell.generated.css",
    "z70-side-shell.generated.css",
    "z70-side-header.generated.css",
    "z70-dark-panel.css",
  ],
  mount: mountZ70,
};
