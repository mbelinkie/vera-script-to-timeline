// A chooser lives with the page's writer, not a transient region or native
// text selection. Navigation, searching and dismissal do not edit the script.
import { capturePickerTarget, resolvePickerTarget, captureLibraryCard, captureStillCard } from "./z53-card-drag-model.js";
import { tabAddress, openAddress, rememberOpener } from "./sidebar-navigation.js";
import { quoteTargetFromSelection, resolveQuoteTarget } from "./z54-quote-placement-model.js";
import { matchesQuery } from "./z40-library-filter.js";
import { loggedDate } from "./z41-library-data.js";
import { createLibraryMediaRead } from "./z55-library-media.js";
import { verifiedDescription } from "./z55-library-trim-model.js";
import { connectResearch, researchAddress, researchMissing } from "./open-research.js";
import { normalizeResearchStillPage } from "../research-still-panel.js";

const pending = new WeakMap();
const change = (doc) => doc.dispatchEvent(new doc.defaultView.CustomEvent("vera:visual-picker"));
export function cancelVisualPicker(edits, doc) {
  if (pending.delete(edits)) change(doc);
}
export function currentVisualPicker(edits) {
  const pick = pending.get(edits);
  if (!pick) return null;
  const model = edits.state()?.document;
  // Keep a stale quote intent visible until dismissed: never silently fall
  // back to a new caret when its original words have changed.
  if (edits.writable && (pick.media === "quote"
    ? model?.projectId === pick.target.projectId && model?.id === pick.target.documentId
    : resolvePickerTarget(model, pick.destination))) return pick;
  pending.delete(edits);
  return null;
}
export function beginVisualPicker(ctx, media, rowId, snapshot, basis) {
  const { edits, document, savedProject } = ctx;
  const model = edits.state()?.document;
  if (!edits.writable || !["clip", "still", "quote"].includes(media)) return false;
  const target = media === "quote" ? quoteTargetFromSelection(model, snapshot) : null;
  const destination = media === "quote" ? null : capturePickerTarget(model, rowId, snapshot);
  if (media === "quote" ? !target || target.rowId !== rowId
    : !destination || basis && JSON.stringify(destination.target) !== JSON.stringify(basis)) return false;
  const opener = document.querySelector("[data-menu-pop]") ?? document.querySelector('[data-addvisual="' + CSS.escape(rowId) + '"]');
  const rect = opener?.getBoundingClientRect();
  pending.set(edits, Object.freeze({ media, ...(target ? { target } : { destination: structuredClone(destination) }),
    point: rect ? { x: rect.left, y: rect.top } : null }));
  const view = document.defaultView;
  const address = tabAddress(view.location.href, "library");
  if (address !== view.location.href) {
    rememberOpener("library", '#z20-script [' + (target ? "data-prose" : "data-addvisual") + '="' + CSS.escape(rowId) + '"]');
    void openAddress(savedProject, view, address);
  }
  change(document);
  return true;
}

// The host supplies the authorized, versioned inventory and rechecks identity
// and access again during insertion. No raw URLs or guessed source identities.
export function mountVisualPicker(ctx, interior, footageList) {
  const { edits, document } = ctx;
  if (!edits) return;
  let shown, strip, stillCatalog, generation = 0, disposed = false;
  let search, used, list, catalogSeen, mediaAbort;
  let queue = Promise.resolve();
  const urls = new Set();
  const thumbnails = new Map();
  const releaseMedia = () => {
    mediaAbort?.abort();
    queue = Promise.resolve();
    for (const url of urls) document.defaultView.URL.revokeObjectURL(url);
    urls.clear(); thumbnails.clear();
  };
  const clear = () => {
    generation++;
    strip?.remove();
    strip = undefined;
    releaseMedia();
    catalogSeen = undefined;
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
  function thumbnail(item, art, load) {
    const key = shown.media + ":" + (item.clipId ?? item.itemId) + ":" + (item.clipVersion ?? item.itemVersion);
    const previous = thumbnails.get(key);
    const apply = url => { if (url && art.isConnected) { art.style.backgroundImage = 'url("' + url + '")'; art.textContent = ""; } };
    if (previous) { void previous.then(apply); return; }
    const signal = mediaAbort.signal;
    const promise = queue.then(() => signal.aborted ? null : load(signal)).then(blob => {
      if (signal.aborted || !blob || !["image/png", "image/jpeg", "image/webp"].includes(blob.type)) return null;
      const url = document.defaultView.URL.createObjectURL(blob);
      urls.add(url); return url;
    }).catch(() => null);
    queue = promise;
    thumbnails.set(key, promise);
    void promise.then(apply);
  }
  function row(item, label, meta, transcript, onChoose, load) {
    const node = button("", onChoose);
    node.setAttribute("data-z51-picker-row", "");
    node.setAttribute("aria-label", "Choose " + label);
    if (shown.media === "clip") node.setAttribute("data-z51-choose-clip", "");
    else node.setAttribute("data-z51-choose-still", "");
    const art = document.createElement("span");
    art.setAttribute("data-z51-picker-thumb", "");
    art.setAttribute("aria-hidden", "true");
    art.textContent = shown.media === "clip" ? "Footage" : "Still";
    const words = document.createElement("span");
    words.setAttribute("data-z51-picker-words", "");
    for (const [name, value] of [["title", label], ["transcript", transcript], ["meta", meta]]) {
      if (!value) continue;
      const text = document.createElement("span");
      text.setAttribute("data-z51-picker-" + name, "");
      text.textContent = value;
      words.append(text);
    }
    node.append(art, words); list.append(node);
    if (load && document.defaultView.IntersectionObserver) {
      const signal = mediaAbort.signal;
      const watch = new document.defaultView.IntersectionObserver(entries => {
        if (!signal.aborted && art.isConnected && entries.some(entry => entry.isIntersecting)) { watch.disconnect(); thumbnail(item, art, load); }
      }, { root: list });
      watch.observe(art);
      mediaAbort.signal.addEventListener("abort", () => watch.disconnect(), { once: true });
    } else if (load) thumbnail(item, art, load);
  }
  function clips() {
    const catalog = ctx.savedProject.libraryFootage;
    if (catalog?.status !== "available") { releaseMedia(); list.replaceChildren(); catalogSeen = undefined; message("The authorized footage catalog is unavailable."); return; }
    if (catalogSeen === catalog) return;
    if (catalogSeen || mediaAbort.signal.aborted) { releaseMedia(); mediaAbort = new AbortController(); }
    catalogSeen = catalog;
    renderRows();
  }
  function renderRows() {
    if (!shown || !list) return;
    list.replaceChildren();
    const q = search.value;
    const saved = ctx.savedProject;
    if (shown.media === "clip") {
      const catalog = saved.libraryFootage;
      if (catalog?.status !== "available") { message("The authorized footage catalog is unavailable."); return; }
      const items = catalog.cards.filter(item => (used.checked || !item.scriptCount) && matchesQuery([item.title, item.transcript], q));
      for (const item of items) {
        const logger = item.loggerName;
        const date = item.loggedAt && loggedDate(item.loggedAt);
        const meta = [logger ? "Logged by " + logger : date ? "Logged" : null, date, item.scriptCount ? "Used " + item.scriptCount + (item.scriptCount === 1 ? " time" : " times") : null].filter(Boolean).join(" · ");
        row(item, item.title, meta, item.transcript, () => {
          const source = captureLibraryCard(edits.state()?.document, ctx.savedProject.libraryFootage, item);
          void choose(source);
        }, saved.actorId && saved.requestHeaders && !item.form ? async signal => {
          const read = createLibraryMediaRead({requestHeaders: saved.requestHeaders, actorId: saved.actorId, role: saved.headerContext?.role,
            projectId: edits.state()?.document?.projectId, card: item});
          const description = verifiedDescription(item, await read("describe", {}, signal));
          return description ? read("frame", {frame: 0}, signal) : null;
        } : null);
      }
      message(items.length ? "" : "No matching authorized footage.");
    } else if (stillCatalog) {
      const { projectId, stills: items } = stillCatalog;
      const timelineId = edits.state()?.document?.projectId;
      const matching = items.filter(item => matchesQuery([item.title, item.credit], q));
      for (const item of matching) row(item, item.title, item.credit, "", () => {
        const source = captureStillCard(edits.state()?.document, stillCatalog, {
          researchProjectId: projectId, itemId: item.itemId, itemVersion: item.itemVersion,
        });
        void choose(source, stillCatalog);
      }, async signal => {
        const response = await document.defaultView.fetch("/authoring/research/" + timelineId + "/projects/" + projectId +
          "/stills/" + item.itemId + "/thumbnail?version=" + item.itemVersion, {
          headers: saved.requestHeaders, credentials: "same-origin", cache: "no-store", redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        return response.ok ? response.blob() : null;
      });
      if (stillCatalog.nextOffset !== null) {
        const more = button("Load more stills", () => { more.disabled = true; void stills(stillCatalog.nextOffset); });
        list.append(more);
      }
      message(matching.length ? "" : "No matching saved Research stills.");
    }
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
      stillCatalog = { status: "available", projectId, stills: items, nextOffset: page.nextOffset !== null && page.nextOffset > offset ? page.nextOffset : null };
      renderRows();
    } catch {
      if (generation === turn) {
        if (stillCatalog) renderRows();
        message("Saved Research stills are unavailable. Cancel and try again.");
      }
    }
  }
  function refresh() {
    const pick = currentVisualPicker(edits);
    if (!pick) {
      if (shown) { clear(); cancelVisualPicker(edits, document); }
      return;
    }
    if (shown === pick) {
      if (pick.media === "clip") clips();
      if (pick.media === "quote") message(resolveQuoteTarget(edits.state()?.document, pick.target)
        ? "Choose Place in script… on a saved quote to attach it to the selected words."
        : "The selected words changed. Cancel and choose the words again.");
      return;
    }
    clear();
    shown = pick;
    strip = document.createElement("div");
    strip.setAttribute("data-z51-library-picker", "");
    const label = pick.media === "quote" ? "Add EV24 Quote Box" : pick.media === "clip" ? "Add footage" : "Add still image";
    strip.setAttribute("role", "dialog");
    strip.setAttribute("aria-label", label);
    const header = document.createElement("div");
    header.setAttribute("data-z51-picker-header", "");
    const title = document.createElement("strong"); title.textContent = label;
    header.append(title);
    if (pick.media === "quote") {
      strip.setAttribute("data-z51-quote-picker", "");
      header.append(button("Cancel", () => {
        cancelVisualPicker(edits, document);
        document.querySelector('[data-prose="' + CSS.escape(pick.target.rowId) + '"]')?.focus();
      }));
      const status = document.createElement("div");
      status.setAttribute("role", "status");
      strip.append(header, status);
      interior.prepend(strip);
      refresh();
      return;
    }
    if (pick.media === "clip") {
      const control = document.createElement("label");
      used = document.createElement("input"); used.type = "checkbox";
      // Match the design's initial unused footage filter.
      used.checked = false;
      used.addEventListener("change", renderRows);
      control.append(used, document.createTextNode("Show used")); header.append(control);
    }
    search = document.createElement("input");
    search.type = "search"; search.placeholder = pick.media === "clip" ? "Search title or transcript" : "Search stills";
    search.setAttribute("aria-label", search.placeholder);
    search.addEventListener("input", renderRows);
    list = document.createElement("div"); list.setAttribute("data-z51-picker-list", "");
    mediaAbort = new AbortController();
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = pick.media === "clip" ? "Choose footage" : "Loading saved stills…";
    const cancel = button("Cancel", () => {
      const rowId = pick.destination.mode === "selected" ? pick.destination.target.row.rowId : pick.destination.target.rowId;
      cancelVisualPicker(edits, document);
      document.querySelector('[data-addvisual="' + CSS.escape(rowId) + '"]')?.focus();
    });
    header.append(cancel);
    const address = researchAddress(document.defaultView.location.href, ctx.savedProject?.project.projectId);
    const research = document.createElement(address ? "a" : "div");
    research.setAttribute("data-z51-picker-research", "");
    research.textContent = "Open in VERA Research";
    if (address) connectResearch(research, { address, edits, saved: () => ctx.savedProject });
    const help = document.createElement("span");
    help.textContent = !address ? researchMissing : `if the ${pick.media === "clip" ? "clip" : "still image"} you need is not logged yet`;
    research.append(help);
    strip.append(header, search, status, list, research);
    interior.prepend(strip);
    const view = document.defaultView;
    const width = Math.min(360, view.innerWidth - 20);
    const point = pick.point ?? {x: (view.innerWidth - width) / 2, y: 100};
    strip.style.width = width + "px";
    strip.style.left = Math.max(10, Math.min(point.x, view.innerWidth - width - 10)) + "px";
    strip.style.top = Math.max(10, Math.min(point.y, view.innerHeight - 260)) + "px";
    strip.style.maxHeight = Math.min(440, view.innerHeight - parseFloat(strip.style.top) - 10) + "px";
    search.focus({ preventScroll: true });
    if (pick.media === "clip") clips();
    else void stills();
  }
  const escape = event => {
    if (event.key === "Escape" && shown) { event.preventDefault(); cancelVisualPicker(edits, document); }
  };
  document.addEventListener("vera:visual-picker", refresh);
  document.addEventListener("keydown", escape);
  const unsubscribe = edits.subscribe?.(refresh);
  ctx.defer(() => {
    disposed = true;
    unsubscribe?.();
    document.removeEventListener("vera:visual-picker", refresh);
    document.removeEventListener("keydown", escape);
    clear();
  });
  refresh();
}
