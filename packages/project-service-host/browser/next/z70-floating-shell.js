import { instantiate as floating } from "./z70-floating-shell.generated.js";

export function inertClose(root) {
  const button = root.querySelector("button");
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("tabindex", "-1");
  button.setAttribute("disabled", "");
}

export function createFloatingShell(document, viewport, title) {
  const heading = "z70-floating-title";
  const root = floating(document, viewport, {
    "0:data-f": "float",
    "0:aria-labelledby": heading,
    "0.0.0.0:id": heading,
    "0.0.0.0:data-f": "ftitle",
    "0.0.0.0.0.0:text": title,
    "0.0.1:data-f": "fclose",
    "0.0.1:aria-label": "Close",
    "0.0.1.0:text": "✕",
  });
  inertClose(root);
  return root;
}
