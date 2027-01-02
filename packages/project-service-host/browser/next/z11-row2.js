import { markUnavailable, controlDescriptor, debt, condition } from "./unavailable-control.js";
import * as editor from "./z11-row2-default.generated.js";
import * as producer from "./z11-row2-role-producer.generated.js";
import * as viewer from "./z11-row2-role-viewer.generated.js";
import * as stash from "./z11-row2-stash.generated.js";
import * as comments from "./z11-row2-comments.generated.js";
import { prompterBindings, recordingBindings, row2Bindings, row2OmittedBadges, row2State, row2Tab } from "./z11-row2-data.js";
import { scriptLockHeaderWillRedraw, scriptLockHeaderDidRedraw } from "./z59-script-lock.js";
import { createdAt, prompterChanges } from "./z77-prompter-model.js";

const templates = new Map([
  ["default", editor], ["role-producer", producer], ["role-viewer", viewer],
  ["stash", stash], ["comments", comments], ["viewer-stash", viewer], ["viewer-comments", viewer], ["closed", stash],
  ["recording", comments], ["viewer-recording", viewer], ["viewer-closed", viewer],
]);
const tabMarkers = { "data-foot-btn": "library", "data-stash-btn": "stash", "data-cmt-view-btn": "comments", "data-rec-btn": "recording" };
const viewerPanels = ["viewer-stash", "viewer-comments", "viewer-recording", "viewer-closed"];

// The live mount's template, so the region loads exactly the delta it will render.
export function row2StyleStates(state) { return [templates.get(row2State(state))]; }

export function syncPresenterTakesToolbar(frame) {
  const toolbar = frame.querySelector("#next-z11-row2");
  const opener = toolbar?.querySelector("[data-takesbtn]");
  const bar = frame.querySelector("#next-presenter-takes");
  if (opener) {
    const { takesImportBadge: badge, takesImportTitle: importing } = frame.dataset;
    const label = "Presenter takes" + (badge ? " · " + badge : "");
    let visible = label;
    if (badge && opener.closest('[data-df-variant="1024x768"]')) {
      if (!importing) visible = badge;
      else if (badge === "Importing") visible = "Importing takes";
      else visible = "Takes · " + (badge === "Less than a minute" ? "<1 min" : badge);
    }
    if (opener.textContent !== visible) opener.textContent = visible;
    if (visible !== label) opener.setAttribute("aria-label", label);
    else opener.removeAttribute("aria-label");
    if (importing) opener.title = importing;
    else opener.removeAttribute("title");
  }
  opener?.setAttribute("aria-pressed", String(!!bar));
  if (bar) opener?.setAttribute("aria-controls", bar.id);
  else opener?.removeAttribute("aria-controls");
  const history = frame.hasAttribute("data-takes-editable") ? ", [data-undo], [data-undomenu]" : "";
  if (frame.hasAttribute("data-takes-rows")) {
    for (const button of toolbar?.querySelectorAll(`button:not([data-takesbtn], [inert]${history})`) ?? []) {
      button.inert = true;
      button.dataset.takesInert = "";
    }
    if (history) for (const button of toolbar?.querySelectorAll(":is([data-undo], [data-undomenu])[data-takes-inert]") ?? []) {
      button.inert = false;
      delete button.dataset.takesInert;
    }
  } else {
    for (const button of toolbar?.querySelectorAll("[data-takes-inert]") ?? []) {
      button.inert = false;
      delete button.dataset.takesInert;
    }
  }
}

// Opening History or another sidebar tab is wired; other controls look as designed
// and say "Not available yet" on hover or focus (z11-row2.css), doing nothing.
export function renderRow2(document, viewport, state, counts) {
  const selected = row2State(state);
  const root = templates.get(selected).instantiate(document, viewport, row2Bindings(selected, counts, viewport));
  for (const marker of row2OmittedBadges(counts)) {
    for (const badge of root.querySelectorAll("[" + marker + "]")) badge.remove();
  }
  addRecordingTab(root, document, viewport, selected, counts);
  addPrompterButton(root, document, viewport, selected, counts);
  const takes = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
  takes.setAttribute("type", "button");
  takes.setAttribute("data-takesbtn", "1");
  takes.setAttribute("aria-pressed", "false");
  takes.append(document.createTextNode("Presenter takes"));
  const controls = [...root.children];
  controls[controls.findIndex(control => control.hasAttribute("data-cxbtn")) + 1].before(takes);
  const open = row2Tab(selected);
  root.setAttribute("data-audit-current-tab", open ?? "");
  for (const button of root.querySelectorAll("button")) {
    const tab = Object.keys(tabMarkers).find((marker) => button.hasAttribute(marker));
    if (tab) button.setAttribute("data-audit-tab-permitted", String(tab === "data-rec-btn" ||
      selected !== "role-viewer" && (!viewerPanels.includes(selected) || tabMarkers[tab] === "library")));
    if (["data-undo", "data-undomenu", "data-otosort", "data-cxbtn"].some(marker => button.hasAttribute(marker)))
      button.setAttribute("data-audit-controller", "false");
    // Viewer Comments and closed reuse selected templates; reflect the actual panel.
    if (tab && (viewerPanels.includes(selected) || selected === "closed" || selected === "recording" || tab === "data-rec-btn")) button.setAttribute("aria-pressed", String(tabMarkers[tab] === open));
    // Viewer panels follow the real role only (row2Selected), so a Viewer's tabs wait.
    if (tab && tabMarkers[tab] !== open && (tab === "data-rec-btn" || selected !== "role-viewer" && (!viewerPanels.includes(selected) || tabMarkers[tab] === "library"))) button.setAttribute("data-z11-tab", tabMarkers[tab]);
    else if (!["data-r32hist-btn", "data-prompter-btn", "data-takesbtn"].some(marker => button.hasAttribute(marker))) markUnavailable(button, "data-z11-unwired", controlDescriptor(button, {
      "data-undo": condition("header.toolbar.undo.no-controller"),
      "data-undomenu": condition("header.toolbar.undo-menu.no-controller"),
      "data-otosort": condition("header.toolbar.sort.no-controller"),
      "data-foot-btn": condition("header.toolbar.library.current-or-restricted"),
      "data-stash-btn": condition("header.toolbar.stash.current-or-restricted"),
      "data-cmt-view-btn": condition("header.toolbar.comments.current-or-restricted"),
      "data-rec-btn": condition("header.toolbar.recording.current-or-restricted"),
      "data-cxbtn": condition("header.toolbar.contributions.not-ready"),
      "data-r32build-btn": debt("header.toolbar.build")
    }));
  }
  if (viewerPanels.includes(selected)) root.setAttribute("data-z11-" + selected, "");
  if (selected === "closed") root.setAttribute("data-z11-sidebar-closed", "");
  return root;
}

// Recording is drawn as the Comments tab beside it, at both sizes. The Comments
// template holds the look of an open tab, so whichever of the two is closed there rests.
function addRecordingTab(root, document, viewport, state, counts) {
  const second = templates.get(state).instantiate(document, viewport, recordingBindings(state, counts));
  const button = second.querySelectorAll("[data-cmt-view-btn]")[0];
  button.removeAttribute("data-cmt-view-btn");
  button.setAttribute("data-rec-btn", "1");
  const comments = root.querySelectorAll("[data-cmt-view-btn]")[0];
  if (state === "recording") comments.setAttribute("data-z11-rest", "");
  if (state === "comments") button.setAttribute("data-z11-rest", "");
  root.querySelectorAll("[data-r33side]")[0].append(button);
}

// #2010: Prompter is drawn as the Build button beside it, at both sizes.
function addPrompterButton(root, document, viewport, state, counts) {
  const button = templates.get(state).instantiate(document, viewport, prompterBindings(state, counts)).querySelectorAll("[data-r32build-btn]")[0];
  button.removeAttribute("data-r32build-btn");
  button.removeAttribute("aria-controls");
  button.setAttribute("data-prompter-btn", "1");
  button.setAttribute("aria-label", "Prompter");
  showPrompterCount(button, counts.lastPrompter);
  root.querySelectorAll("[data-r32build-btn]")[0].before(button);
}

function showPrompterCount(button, last) {
  const document = button.ownerDocument;
  button.querySelectorAll("[data-prompter-count]")[0]?.remove();
  button.querySelectorAll("[role=tooltip]")[0]?.remove();
  button.removeAttribute("aria-describedby");
  if (!last?.count) return;
  const badge = document.createElement("span"), tip = document.createElement("span"), heading = document.createElement("strong");
  badge.dataset.prompterCount = "";
  badge.setAttribute("aria-hidden", "true");
  badge.textContent = last.count;
  tip.id = "prompter-changes";
  tip.setAttribute("role", "tooltip");
  heading.textContent = prompterChanges(last.count) + " since the last script";
  tip.append(heading, (last.scope === "pickups" ? "Pickup script" : "Full script") +
    " made " + createdAt(new Date(last.createdAt)) + ". Make a new one before you record.");
  button.setAttribute("aria-describedby", tip.id);
  button.append(badge, tip);
}

// One row per breakpoint; counts may arrive later. A tab click asks the caller
// to open that tab; History has its own action. No writes, no network.
export function mountRow2(host, state, counts, media, openTab, openHistory, decorate = () => {}, openPrompter = () => {}) {
  let renderedViewport, current = counts;
  const render = () => {
    const viewport = media.matches ? "1024x768" : "1280x800";
    scriptLockHeaderWillRedraw(host);
    host.replaceChildren(renderRow2(host.ownerDocument, viewport, state, current));
    decorate(host);
    scriptLockHeaderDidRedraw(host);
    renderedViewport = viewport;
  };
  const resize = () => {
    if ((media.matches ? "1024x768" : "1280x800") !== renderedViewport) render();
  };
  const click = (event) => {
    const tab = event.target.closest?.("button[data-z11-tab]");
    if (tab && host.contains(tab)) { openTab(tab.getAttribute("data-z11-tab"), event); return; }
    const history = event.target.closest?.("button[data-r32hist-btn]");
    if (history && host.contains(history)) { openHistory(event); return; }
    const prompter = event.target.closest?.("button[data-prompter-btn]");
    if (prompter && host.contains(prompter)) openPrompter(event);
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
    /** Only the pending count changes, so the button keeps its focus. */
    updateContributions(contributions) {
      current = { ...current, contributions };
      const button = host.querySelectorAll("[data-cxbtn]")[0];
      if (!button) return;
      const next = renderRow2(host.ownerDocument, renderedViewport, state, current).querySelectorAll("[data-cxbtn]")[0];
      button.setAttribute("aria-label", next.getAttribute("aria-label"));
      button.replaceChildren(...next.childNodes);
    },
    /** Update both counts in place so the buttons keep their focus. */
    updateRecording(recording, lastPrompter) {
      current = { ...current, recording, lastPrompter };
      const prompter = host.querySelectorAll("[data-prompter-btn]")[0];
      if (prompter) showPrompterCount(prompter, lastPrompter);
      const button = host.querySelectorAll("[data-rec-btn]")[0];
      if (!button) return;
      const next = renderRow2(host.ownerDocument, renderedViewport, state, current).querySelectorAll("[data-rec-btn]")[0];
      button.setAttribute("aria-label", next.getAttribute("aria-label"));
      button.replaceChildren(...next.childNodes);
    },
    decorate() { decorate(host); },
    stop() {
      media.removeEventListener("change", resize);
      host.removeEventListener("click", click);
      scriptLockHeaderWillRedraw(host);
      host.replaceChildren();
    },
  };
}
