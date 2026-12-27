import { mountLibraryPlayer } from "./z55-library-player.js";
export default { id: "z55-library-player",
  // A script edit, anyone's, never closes the clip someone is watching or trimming.
  persistOnScriptRemount: true, view: "panel", styleOrder: 155, styles: ["z55-library-player.css"], mount: mountLibraryPlayer };
