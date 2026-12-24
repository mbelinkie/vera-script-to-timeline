import * as editor from "./z11-row2-default.generated.js";
import * as producer from "./z11-row2-role-producer.generated.js";
import * as viewer from "./z11-row2-role-viewer.generated.js";
import * as stash from "./z11-row2-stash.generated.js";
import * as comments from "./z11-row2-comments.generated.js";
import { row2Bindings, row2OmittedBadges, row2State, row2Tab } from "./z11-row2-data.js";

const templates = new Map([
  ["default", editor], ["role-producer", producer], ["role-viewer", viewer],
  ["stash", stash], ["comments", comments], ["viewer-comments", viewer], ["closed", stash],
]);
const tabMarkers = { "data-foot-btn": "library", "data-stash-btn": "stash", "data-cmt-view-btn": "comments" };

// The live mount's template, so the region loads exactly the delta it will render.
export function row2StyleStates(state) { return [templates.get(row2State(state))]; }

// Opening History or another sidebar tab is wired; other controls look as designed
// and say "Not available yet" on hover or focus (z11-row2.css), doing nothing.
export function renderRow2(document, viewport, state, counts) {
  const selected = row2State(state);
  const root = templates.get(selected).instantiate(document, viewport, row2Bindings(selected, counts));
  for (const marker of row2OmittedBadges(counts)) {
    for (const badge of root.querySelectorAll("[" + marker + "]")) badge.remove();
  }
  const open = row2Tab(selected);
  for (const button of root.querySelectorAll("button")) {
    const tab = Object.keys(tabMarkers).find((marker) => button.hasAttribute(marker));
    // Viewer Comments and closed reuse selected templates; reflect the actual panel.
    if (tab && (selected === "viewer-comments" || selected === "closed")) button.setAttribute("aria-pressed", String(tabMarkers[tab] === open));
    // Viewer panels follow the real role only (row2Selected), so a Viewer's tabs wait.
    if (tab && tabMarkers[tab] !== open && selected !== "role-viewer" && (selected !== "viewer-comments" || tabMarkers[tab] === "library")) button.setAttribute("data-z11-tab", tabMarkers[tab]);
    else if (!button.hasAttribute("data-r32hist-btn")) button.setAttribute("data-z11-unwired", "");
  }
  if (selected === "viewer-comments") root.setAttribute("data-z11-viewer-comments", "");
  if (selected === "closed") root.setAttribute("data-z11-sidebar-closed", "");
  return root;
}

// One row per breakpoint; counts may arrive later. A tab click asks the caller
// to open that tab; History has its own action. No writes, no network.
export function mountRow2(host, state, counts, media, openTab, openHistory, decorate = () => {}) {
  let renderedViewport, current = counts;
  const render = () => {
    const viewport = media.matches ? "1024x768" : "1280x800";
    host.replaceChildren(renderRow2(host.ownerDocument, viewport, state, current));
    decorate(host);
    renderedViewport = viewport;
  };
  const resize = () => {
    if ((media.matches ? "1024x768" : "1280x800") !== renderedViewport) render();
  };
  const click = (event) => {
    const tab = event.target.closest?.("button[data-z11-tab]");
    if (tab && host.contains(tab)) { openTab(tab.getAttribute("data-z11-tab"), event); return; }
    const history = event.target.closest?.("button[data-r32hist-btn]");
    if (history && host.contains(history)) openHistory(event);
  };
  render();
  media.addEventListener("change", resize);
  host.addEventListener("click", click);
  return {
    update(next) { current = next; render(); },
    updateLibrary(library) {
      current = { ...current, library };
      // Reuse the exact template and label bindings, but only transplant the
      // badge. Keep the live button, Undo menu and all other controls intact.
      const button = host.children[0].querySelectorAll("[data-foot-btn]")[0];
      // Sorting deliberately has no Library tab, even when the sidebar is closed.
      if (!button) return;
      const fresh = renderRow2(host.ownerDocument, renderedViewport, state, current);
      const next = fresh.querySelectorAll("[data-foot-btn]")[0];
      button.setAttribute("aria-label", next.getAttribute("aria-label"));
      for (const badge of button.querySelectorAll("[data-fpcount]")) badge.remove();
      for (const badge of next.querySelectorAll("[data-fpcount]")) button.append(badge);
    },
    decorate() { decorate(host); },
    stop() {
      media.removeEventListener("change", resize);
      host.removeEventListener("click", click);
      host.replaceChildren();
    },
  };
}
