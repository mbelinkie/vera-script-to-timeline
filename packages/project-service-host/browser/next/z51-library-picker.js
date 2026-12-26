// A chooser lives with the page's writer, not a transient region or native
// text selection. Navigation, searching and dismissal do not edit the script.
import { capturePickerTarget, resolvePickerTarget, captureLibraryCard, captureStillCard } from "./z53-card-drag-model.js";
import { tabAddress, openAddress } from "./sidebar-navigation.js";
import { normalizeResearchStillPage } from "../research-still-panel.js";

const pending = new WeakMap();
const change = (doc) => doc.dispatchEvent(new doc.defaultView.CustomEvent("vera:visual-picker"));
export function cancelVisualPicker(edits, doc) {
  if (pending.delete(edits)) change(doc);
}
export function currentVisualPicker(edits) {
  const pick = pending.get(edits);
  if (pick && edits.writable && resolvePickerTarget(edits.state()?.document, pick.destination)) return pick;
  pending.delete(edits);
  return null;
}
export function beginVisualPicker(ctx, media, rowId, snapshot, basis) {
  const { edits, document, savedProject } = ctx;
  const model = edits.state()?.document;
  if (!edits.writable || !["clip", "still"].includes(media)) return false;
  const destination = capturePickerTarget(model, rowId, snapshot);
  if (!destination || basis && JSON.stringify(destination.target) !== JSON.stringify(basis)) return false;
  pending.set(edits, Object.freeze({ media, destination: structuredClone(destination) }));
  const view = document.defaultView;
  const address = tabAddress(view.location.href, "library");
  if (address !== view.location.href) openAddress(savedProject, view, address);
  change(document);
  return true;
}

// The host supplies the authorized, versioned inventory and rechecks identity
// and access again during insertion. No raw URLs or guessed source identities.
export function mountVisualPicker(ctx, interior, footageList) {
  const { edits, document } = ctx;
  if (!edits) return;
  let shown, strip, stillCatalog, generation = 0, observer, disposed = false;
  const buttons = () => [...footageList.querySelectorAll("[data-z51-choose-clip]")];
  const clear = () => {
    generation++;
    strip?.remove();
    strip = undefined;
    for (const button of buttons()) button.remove();
    shown = undefined;
    stillCatalog = undefined;
  };
  const button = (label, fn) => {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.addEventListener("click", fn);
    return node;
  };
  const message = text => { const status = strip?.querySelector("[role=status]"); if (status) status.textContent = text; };
  async function choose(source, catalog) {
    const pick = currentVisualPicker(edits);
    if (!pick || pick !== shown || !source) return;
    // Consume synchronously, even if two clicks arrive before the writer runs.
    cancelVisualPicker(edits, document);
    const rowId = pick.destination.mode === "selected" ? pick.destination.target.row.rowId : pick.destination.target.rowId;
    const focus = { selector: '#z20-script [data-addvisual="' + CSS.escape(rowId) + '"]' };
    const result = await edits.drag({ kind: "library-picker", media: pick.media,
      destination: pick.destination, source, ...(catalog ? { catalog } : {}) }, { undoFocus: focus, after: focus });
    if (!result?.ok && !disposed) {
      const notice = document.createElement("div");
      notice.setAttribute("role", "status");
      notice.textContent = result?.message || "The visual could not be saved. Choose again.";
      interior.prepend(notice);
    }
  }
  function clips() {
    const catalog = ctx.savedProject.libraryFootage;
    if (catalog?.status !== "available") { message("The authorized footage catalog is unavailable."); return; }
    for (const node of footageList.querySelectorAll("[data-z41-card]")) {
      if (node.querySelector("[data-z51-choose-clip]")) continue;
      const item = catalog.cards.find(card => card.clipId === node.getAttribute("data-z41-card"));
      if (!item) continue;
      const select = button("Choose " + item.title, () => {
        const current = ctx.savedProject.libraryFootage;
        const source = captureLibraryCard(edits.state()?.document, current, item);
        void choose(source);
      });
      select.setAttribute("data-z51-choose-clip", "");
      node.append(select);
    }
    message(catalog.cards.length ? "Choose footage from the Library below." : "No authorized footage in this Library.");
  }
  async function stills(offset = 0) {
    const turn = generation;
    const timelineId = edits.state()?.document?.projectId;
    const projectId = ctx.savedProject.libraryFootage?.projectId;
    if (!projectId || !timelineId) { message("No authorized Research project is selected."); return; }
    try {
      const response = await document.defaultView.fetch("/authoring/research/" + timelineId + "/projects/" + projectId + "/stills?offset=" + offset, {
        headers: ctx.savedProject.requestHeaders, credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Error("Still catalog unavailable");
      const page = normalizeResearchStillPage(await response.json());
      if (disposed || generation !== turn || currentVisualPicker(edits) !== shown) return;
      const items = offset ? [...stillCatalog.stills, ...page.stills] : page.stills;
      stillCatalog = { status: "available", projectId, stills: items };
      const list = strip.querySelector("[data-z51-stills]");
      list.replaceChildren();
      for (const item of items) list.append(button("Choose " + item.title, () => {
        const source = captureStillCard(edits.state()?.document, stillCatalog, {
          researchProjectId: projectId, itemId: item.itemId, itemVersion: item.itemVersion,
        });
        void choose(source, stillCatalog);
      }));
      if (page.nextOffset !== null && page.nextOffset > offset) list.append(button("Load more stills", () => void stills(page.nextOffset)));
      message(items.length ? "Choose a saved Research still." : "No saved Research stills in this project.");
    } catch {
      if (generation === turn) message("Saved Research stills are unavailable. Cancel and try again.");
    }
  }
  function refresh() {
    const pick = currentVisualPicker(edits);
    if (!pick) {
      if (shown) { clear(); cancelVisualPicker(edits, document); }
      return;
    }
    if (shown === pick) { if (pick.media === "clip") clips(); return; }
    clear();
    shown = pick;
    strip = document.createElement("div");
    strip.setAttribute("data-z51-library-picker", "");
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = pick.media === "clip" ? "Choose footage" : "Loading saved stills…";
    const cancel = button("Cancel", () => {
      const rowId = pick.destination.mode === "selected" ? pick.destination.target.row.rowId : pick.destination.target.rowId;
      cancelVisualPicker(edits, document);
      document.querySelector('[data-addvisual="' + CSS.escape(rowId) + '"]')?.focus();
    });
    strip.append(status, cancel);
    if (pick.media === "still") {
      const list = document.createElement("div");
      list.setAttribute("data-z51-stills", "");
      strip.append(list);
    }
    interior.prepend(strip);
    cancel.focus({ preventScroll: true });
    if (pick.media === "clip") clips();
    else void stills();
  }
  const escape = event => {
    if (event.key === "Escape" && shown) { event.preventDefault(); cancelVisualPicker(edits, document); }
  };
  document.addEventListener("vera:visual-picker", refresh);
  document.addEventListener("keydown", escape);
  const unsubscribe = edits.subscribe?.(refresh);
  if (document.defaultView.MutationObserver) {
    observer = new document.defaultView.MutationObserver(() => { if (shown?.media === "clip") clips(); });
    observer.observe(footageList, { childList: true, subtree: true });
  }
  ctx.defer(() => {
    disposed = true;
    observer?.disconnect();
    unsubscribe?.();
    document.removeEventListener("vera:visual-picker", refresh);
    document.removeEventListener("keydown", escape);
    clear();
  });
  refresh();
}
