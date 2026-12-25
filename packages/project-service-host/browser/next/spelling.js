import { createSpellcheckController } from "../spellcheck-controller.js";
import { mountSpellcheckMenu } from "../spellcheck-menu.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

/** #1888: the page's one spelling checker, with its menu among the page's other overlays. */
export function mountSpelling(document, headers) {
  const spelling = createSpellcheckController({ document, async request(projectId, method, body) {
    const response = await fetch(`/authoring/projects/${encodeURIComponent(projectId)}/dictionary${method === "POST" ? "/words" : ""}`, {
      method, credentials: "same-origin", cache: "no-store",
      headers: { ...headers(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Error("Dictionary unavailable");
    return response.json();
  } });
  const unmountMenu = mountSpellcheckMenu(document, spelling, {
    claim: close => claimOverlay(document, close), release: close => releaseOverlay(document, close) });
  document.defaultView.addEventListener("pagehide", event => {
    if (!event.persisted) { unmountMenu(); spelling.dispose(); }
  });
  return spelling;
}
