import { ownedQuoteCard } from "./z42-quotes.js";
import { openLibraryImport } from "./library-import-entry.js";
import { mountVisualPicker } from "./z51-library-picker.js";
import * as shell from "./z40-library-shell.generated.js";
import * as header from "./z40-library-header.generated.js";
import * as controlsAll from "./z40-library-controls-default.generated.js";
import * as controlsFootage from "./z40-library-controls-footage.generated.js";
import * as controlsQuotes from "./z40-library-controls-quotes.generated.js";
import * as quotes from "./z40-library-quotes-list.generated.js";
import * as footage from "./z40-library-footage-list.generated.js";
import { confirmedEmptyLibrary } from "./z43-library-state-data.js";
import { closeSidebar, shouldMountLibrary } from "./sidebar-navigation.js";
export { shouldMountLibrary } from "./sidebar-navigation.js";
import { COUNT_UNAVAILABLE, renderLibraryControls, renderLibraryHeader, renderLibraryList } from "./z40-library-controls.js";
import { clearMatchFilters, initialFilters, KINDS, noMatch, noneText, planLibrary, radioKey, preferenceKey, displayPreferences, libraryFilterOptions, libraryFacets, transcriptSnippet, SORTS, USES } from "./z40-library-filter.js";

// The Show kind picks the lifted control tree: r30 styles the chosen kind.
export const controlTemplates = Object.freeze({ all: controlsAll, footage: controlsFootage, quotes: controlsQuotes });

function storage(view) {
  try { return view?.localStorage ?? null; } catch { return null; }
}

// What the Library lists, read from the cards Z41 and Z42 mounted from the
// authorized catalog. Footage fields come from the catalog read itself.
function listed(catalog, footageList, quoteList) {
  const byId = new Map((catalog?.status === "available" ? catalog.cards : []).map(card => [card.clipId, card]));
  const clips = [...footageList.querySelectorAll("[data-z41-card]")].flatMap(node => {
    const card = byId.get(node.getAttribute("data-z41-card"));
    return card ? [{ ...card, id: card.clipId, node }] : [];
  });
  const quoteCards = quoteList.getAttribute("data-z42-state") !== "available" ? null
    : [...quoteList.querySelectorAll("[data-z42-card]")].flatMap(node => {
      const card = ownedQuoteCard(node);
      return card ? [{ ...card, id: card.itemId, node }] : [];
    });
  return { clips, quoteCards };
}

function toggle(node, hidden) {
  if (hidden) node.setAttribute("data-z40-hidden", "");
  else node.removeAttribute("data-z40-hidden");
}

export function mountLibrary(ctx) {
  if (!shouldMountLibrary(ctx)) return;
  let interior, title, filterBlock, quoteList, footageList, none, observer, entryRow, entry, entryStatus, carry, closeImport, chips;
  let filtersOpen = false, disposed = false;
  const slots = [["libraryQuotes", () => quoteList], ["libraryFootage", () => footageList]];
  for (const [name] of slots) {
    if (ctx.slots.has(name)) throw new Error("Duplicate Library slot: " + name);
  }
  const view = ctx.document.defaultView;
  const store = storage(view);
  const actor = ctx.savedProject?.actorId, key = preferenceKey(actor);
  let stored = {};
  try { if (key) stored = JSON.parse(store?.getItem(key) ?? "{}"); } catch { /* No saved preferences. */ }
  const filters = initialFilters(stored);
  const expanded = new Set();
  let options = { logger: [], label: [] };
  const kept = ctx.carry?.(() => ({ actor, filters: { ...filters }, expanded: [...expanded] }));
  if (kept && kept.actor === actor && !ctx.opensView?.("panel")) {
    Object.assign(filters, kept.filters);
    for (const id of kept.expanded) expanded.add(id);
  }
  ctx.defer(() => {
    disposed = true;
    observer?.disconnect();
    closeImport?.();
    for (const [name, element] of slots) {
      if (ctx.slots.get(name) === element()) ctx.slots.delete(name);
    }
    entry?.remove();
    title?.remove();
    interior?.remove();
  });

  // Hide, order and count the cards. Idempotent, so the observer it triggers
  // settles: it only moves a node that is out of place.
  function apply() {
    if (!filterBlock) return;
    const catalog = ctx.savedProject?.libraryFootage;
    const { clips, quoteCards } = listed(catalog, footageList, quoteList);
    options = libraryFilterOptions([...clips, ...(quoteCards ?? [])]);
    // Once both catalogs settle, an obsolete option cannot silently keep
    // filtering the cards while its native select displays "Any".
    if (catalog?.status === "available" && clips.length === catalog.cards.length && quoteCards !== null) {
      const facets = libraryFacets(clips, quoteCards);
      for (const name of ["logger", "label", "from"]) {
        if (filters[name] && !facets[name].some(([value]) => value === filters[name])) filters[name] = "";
      }
    }
    const plan = planLibrary(filters, clips, quoteCards);
    syncFacets(libraryFacets(clips, quoteCards));
    interior.setAttribute("data-z40-thumb", String(filters.thumb));
    if (filters.thumb >= 60) interior.setAttribute("data-z40-stack", "");
    else interior.removeAttribute("data-z40-stack");
    interior.style?.setProperty("--z40-footage-width", Math.round(48 + filters.thumb * 1.12) + "px");
    interior.style?.setProperty("--z40-footage-height", Math.round(Math.round(48 + filters.thumb * 1.12) * 9 / 16) + "px");
    interior.style?.setProperty("--z40-quote-width", Math.round(40 + filters.thumb * 0.8) + "px");
    interior.style?.setProperty("--z40-quote-height", Math.round(Math.round(40 + filters.thumb * 0.8) * 0.6) + "px");
    for (const card of clips) {
      const transcript = card.node.querySelector("[data-ftr]");
      const run = transcript?.querySelector('[data-df-node="0.1.0"]');
      if (!run) continue;
      const snippet = filters.short ? transcriptSnippet(card.transcript, filters.query, filters.thumb) : card.transcript;
      const collapsible = filters.short && snippet !== card.transcript;
      const open = expanded.has(card.id);
      const shown = collapsible && !open ? snippet : card.transcript;
      if (run.textContent !== shown) run.textContent = shown;
      let button = transcript.parentElement.querySelector("[data-fexp]");
      if (collapsible) {
        if (!button) {
          button = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "button");
          button.setAttribute("type", "button");
          button.setAttribute("data-fexp", card.id);
          transcript.after(button);
        }
        const label = open ? "Show less" : "Show full transcript";
        if (button.textContent !== label) button.textContent = label;
        button.setAttribute("aria-expanded", String(open));
      } else button?.remove();
    }
    for (const card of clips) toggle(card.node, !plan.footageShown.has(card.id));
    for (const card of quoteCards ?? []) toggle(card.node, !plan.quotesShown.has(card.id));
    // Z43 supplies positive evidence of a wholly empty authorized catalog.
    // Retain the real list slots and hide only their chrome; a search with
    // zero matches or an unread catalog is not a Library-wide empty state.
    const empty = confirmedEmptyLibrary(ctx.savedProject?.libraryStatus, quoteList, footageList);
    toggle(filterBlock, empty);
    const narrow = ctx.viewport() === "1024x768";
    const thumbRow = filterBlock.querySelector("[data-fp-thumb]").parentElement.parentElement;
    const entryParent = empty || narrow ? (title ?? entryRow) : thumbRow;
    if (entry.parentNode !== entryParent) {
      if (entryParent === title) title.insertBefore(entry, title.querySelector("[data-cmt-side-close]"));
      else entryParent.append(entry);
    }
    toggle(entryRow, entryParent !== entryRow && !entryStatus.textContent);
    syncChips();
    toggle(carry, !filters.query.trim());
    if (filters.query.trim()) carry.textContent = "Search other projects for “" + filters.query.trim() + "”";
    toggle(footageList, empty);
    toggle(quoteList, empty || !plan.quotesListOn);
    const nodes = new Map(clips.map(card => [card.id, card.node]));
    const order = plan.footageOrder.map(id => nodes.get(id));
    const present = [...footageList.children].filter(node => node.hasAttribute("data-z41-card"));
    if (order.some((node, index) => present[index] !== node)) footageList.append(...order);
    const count = filterBlock.querySelector("[data-fp-count]");
    // A pending quote read can temporarily show clips alone, but a settled
    // failure cannot claim to be the complete All count.
    const quotesUnavailable = quoteList.getAttribute("data-z42-state") === "unavailable";
    const line = catalog?.status !== "available" || (quotesUnavailable && filters.kind === "all")
      ? COUNT_UNAVAILABLE : plan.count;
    // The line goes in the lifted text span, which the design's structure has.
    const target = count.firstElementChild ?? count;
    if (target.textContent !== line) target.textContent = line;
    // Wait for Z41's mounted inventory as well as the authorized read.
    const knownClips = catalog?.status === "available" && clips.length === catalog.cards.length ? clips : null;
    const showNone = !empty && noMatch(filters, plan, knownClips, quoteCards);
    toggle(none, !showNone);
    if (showNone) {
      const message = none.firstElementChild ?? none.children[0];
      const text = noneText(filters);
      if (message.textContent !== text) message.textContent = text;
    }
  }

  function syncFacets(facets) {
    for (const [key, options] of Object.entries(facets)) {
      const select = filterBlock.querySelector("[data-fp-" + key + "]");
      // Preserve a selected facet during a pending/unavailable inventory read.
      if (filters[key] && !options.some(([value]) => value === filters[key])) {
        options.push([filters[key], "Previous selection"]);
      }
      const signature = JSON.stringify(options);
      if (select._facetSignature !== signature) {
        for (const option of [...select.children]) option.remove();
        for (const [value, name] of options) {
          const option = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "option");
          option.setAttribute("value", value);
          option.append(ctx.document.createTextNode(name));
          select.append(option);
        }
        select._facetSignature = signature;
      }
      select.value = filters[key];
    }
  }

  function syncChips() {
    const active = [];
    for (const key of ["logger", "label", "from"]) {
      if (!filters[key]) continue;
      const select = filterBlock.querySelector("[data-fp-" + key + "]");
      const option = [...select.children].find(node => node.getAttribute("value") === filters[key]);
      active.push([key, option?.textContent || "Selected " + key, ""]);
    }
    if (filters.use !== "all") active.push(["use", filters.use === "used" ? "Used" : "Unused", "all"]);
    if (filters.kind !== "all") active.push(["kind", filters.kind === "quotes" ? "Quotes" : "Footage", "all"]);
    if (filters.query.trim()) active.push(["query", filters.query.trim(), ""]);
    const signature = JSON.stringify(active);
    if (chips._signature === signature) return;
    chips._signature = signature;
    for (const child of [...chips.children]) child.remove();
    const button = (text, key, handler) => {
      const node = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "button");
      node.setAttribute("type", "button");
      node.setAttribute(key, "1");
      node.append(ctx.document.createTextNode(text));
      node.addEventListener("click", handler);
      chips.append(node);
      return node;
    };
    for (const [key, name, reset] of active) {
      const node = button(name + " ×", "data-fp-chip", () => setFilters({ [key]: reset }, "[data-fp-q]"));
      node.setAttribute("aria-label", "Clear " + key + " filter");
    }
    if (active.length) button("Show all", "data-fp-showall", () =>
      setFilters({ kind: "all", query: "", use: "all", logger: "", label: "", from: "" }, "[data-fp-q]"));
    toggle(chips, !active.length);
  }

  function openImport(opener, query) {
    const port = ctx.slots.get("libraryImportDialog");
    if (typeof port?.open !== "function") {
      entryStatus.textContent = "Import from other projects is not available here yet.";
      toggle(entryRow, false);
      return;
    }
    entryStatus.textContent = "";
    closeImport?.();
    const cleanup = openLibraryImport(ctx, port, { opener, query, current: () => !disposed && ctx.slots.get("libraryFootage") === footageList });
    closeImport = typeof cleanup === "function" ? cleanup : undefined;
    if (!closeImport) {
      entryStatus.textContent = "Import from other projects is not available here yet.";
      toggle(entryRow, false);
    }
  }

  function focusIn(selector) {
    filterBlock.querySelector(selector)?.focus();
  }

  function setFilters(patch, focus) {
    const kindChanged = patch.kind !== undefined && patch.kind !== filters.kind;
    Object.assign(filters, patch);
    if (patch.short === false) expanded.clear();
    if (key && ["sort", "short", "thumb"].some(name => Object.hasOwn(patch, name))) {
      try { store?.setItem(key, JSON.stringify(displayPreferences(filters))); } catch { /* Still applies now. */ }
    }
    if (kindChanged) renderControls();
    else if (patch.use !== undefined) {
      for (const button of filterBlock.querySelectorAll("[data-fp-use]")) {
        const on = button.getAttribute("data-fp-use") === filters.use;
        button.setAttribute("aria-checked", String(on));
        button.tabIndex = on ? 0 : -1;
      }
    }
    if (patch.query !== undefined) {
      const search = filterBlock.querySelector("[data-fp-q]");
      if (search.value !== filters.query) search.value = filters.query;
    }
    apply();
    syncDisclosure();
    if (focus) focusIn(focus);
  }

  function wire(block) {
    block.addEventListener("click", event => {
      const target = event.target.closest?.("button, input");
      if (!target) return;
      if (target.hasAttribute("data-fp-filters-btn")) {
        filtersOpen = !filtersOpen;
        syncDisclosure();
      } else if (target.hasAttribute("data-q30kind")) setFilters({ kind: target.getAttribute("data-q30kind") }, '[data-q30kind="' + target.getAttribute("data-q30kind") + '"]');
      else if (target.hasAttribute("data-fp-use")) setFilters({ use: target.getAttribute("data-fp-use") });
    });
    block.addEventListener("keydown", event => {
      const group = event.target.hasAttribute?.("data-q30kind") ? ["kind", KINDS, "data-q30kind"]
        : event.target.hasAttribute?.("data-fp-use") ? ["use", USES, "data-fp-use"] : null;
      if (event.key === "Escape" && filtersOpen && ctx.viewport() === "1024x768") {
        filtersOpen = false; syncDisclosure(); focusIn("[data-fp-filters-btn]");
        event.preventDefault(); return;
      }
      if (!group) return;
      const next = radioKey(group[1], filters[group[0]], event.key);
      if (next === null) return;
      event.preventDefault();
      setFilters({ [group[0]]: next }, "[" + group[2] + '="' + next + '"]');
    });
    block.addEventListener("input", event => {
      const target = event.target;
      if (target.hasAttribute("data-fp-q")) setFilters({ query: target.value });
      else if (target.hasAttribute("data-fp-thumb")) setFilters({ thumb: Number(target.value) });
    });
    block.addEventListener("change", event => {
      const target = event.target;
      if (target.hasAttribute("data-fp-shortcb")) setFilters({ short: target.checked });
      else if (target.hasAttribute("data-fp-thumb")) setFilters({ thumb: Number(target.value) });
      else if (target.hasAttribute("data-fp-sort") && SORTS.some(([key]) => key === target.value)) setFilters({ sort: target.value });
      else for (const name of ["logger", "label", "from"]) {
        if (target.hasAttribute("data-fp-" + name) && (!target.value || [...target.children].some(option => option.getAttribute("value") === target.value))) {
          setFilters({ [name]: target.value });
        }
      }
    });
  }

  function syncDisclosure() {
    const button = filterBlock.querySelector("[data-fp-filters-btn]");
    const group = filterBlock.querySelector("[data-fp-filters]");
    const count = ["logger", "label", "from"].filter(key => filters[key]).length + (filters.use === "all" ? 0 : 1);
    button.setAttribute("aria-expanded", String(filtersOpen));
    const label = count ? "Filters (" + count + ")" : "Filters";
    if (button.textContent !== label) button.textContent = label;
    toggle(group, ctx.viewport() !== "1024x768" || !filtersOpen);
  }

  function renderControls() {
    const next = renderLibraryControls(ctx.document, ctx.viewport(), controlTemplates[filters.kind], filters);
    if (next.addEventListener) wire(next);
    if (filterBlock) filterBlock.replaceWith(next);
    else interior.append(next, none, quoteList, footageList);
    filterBlock = next;
    chips = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    chips.setAttribute("data-fp-chips", "1");
    filterBlock.insertBefore(chips, filterBlock.querySelector("[data-fp-count]"));
    syncDisclosure();
  }

  function render() {
    const panel = ctx.requireSlot("sidePanel");
    const viewport = ctx.viewport();
    if (!interior) {
      interior = shell.instantiate(ctx.document, viewport, { "0:data-fpanel": "1" });
      quoteList = renderLibraryList(ctx.document, viewport, quotes, "Quotes");
      footageList = renderLibraryList(ctx.document, viewport, footage, "Project footage");
      // S03 r30/r36 fpNone: a sibling of the filter block, not a Library-wide
      // empty card. Keep the real card slots mounted and use native button activation.
      const element = tag => ctx.document.createElementNS("http://www.w3.org/1999/xhtml", tag);
      entryRow = element("div");
      entryRow.setAttribute("data-imp-entry-row", "1");
      entry = element("button");
      entry.setAttribute("type", "button");
      entry.setAttribute("data-imp-entry", "1");
      entry.setAttribute("aria-haspopup", "dialog");
      entry.append(ctx.document.createTextNode("Import from other projects…"));
      entryStatus = element("span");
      entryStatus.setAttribute("role", "status");
      entryStatus.setAttribute("data-imp-entry-status", "1");
      entryRow.append(entry, entryStatus);
      interior.append(entryRow);
      entry.addEventListener("click", () => openImport(entry, ""));
      none = element("div");
      none.setAttribute("data-fp-none", "1");
      const message = element("span");
      message.setAttribute("role", "status");
      const clear = element("button");
      clear.setAttribute("type", "button");
      clear.setAttribute("data-fp-clear", "1");
      clear.append(ctx.document.createTextNode("Clear search and filters"));
      clear.addEventListener("click", () => {
        const { clips, quoteCards } = listed(ctx.savedProject?.libraryFootage, footageList, quoteList);
        setFilters(clearMatchFilters(filters, clips, quoteCards), "[data-fp-q]");
      });
      carry = element("button");
      carry.setAttribute("type", "button");
      carry.setAttribute("data-imp-entry-carry", "1");
      carry.setAttribute("aria-haspopup", "dialog");
      carry.addEventListener("click", () => openImport(carry, filters.query.trim()));
      toggle(carry, true);
      none.append(message, clear, carry);
      footageList.addEventListener("click", event => {
        const button = event.target.closest?.("[data-fexp], [data-flabfilter]");
        if (!button) return;
        if (button.hasAttribute("data-fexp")) {
          const id = button.getAttribute("data-fexp");
          if (expanded.has(id)) expanded.delete(id);
          else expanded.add(id);
          apply();
        } else {
          const label = button.getAttribute("data-flabfilter");
          if (options.label.some(([value]) => value === label)) setFilters({ label });
        }
      });
      toggle(none, true);
      for (const [name, element] of slots) ctx.slots.set(name, element());
    }
    // Z12 transfers children to a new panel when the breakpoint changes.
    // Preserve the owned Library root and the list nodes for later card owners.
    for (const node of [interior, quoteList, footageList]) node.setAttribute("data-df-variant", viewport);
    const entryFocused = ctx.document.activeElement === entry;
    const focused = filterBlock?.contains?.(ctx.document.activeElement) ? ctx.document.activeElement : null;
    const marker = focused && ["data-q30kind", "data-fp-use", "data-fp-q", "data-fp-sort", "data-fp-shortcb", "data-fp-thumb", "data-fp-logger", "data-fp-label", "data-fp-from", "data-fp-filters-btn"].find(key => focused.hasAttribute(key));
    renderControls();
    if (marker) focusIn("[" + marker + (focused.getAttribute(marker) === "1" ? "]" : '="' + focused.getAttribute(marker) + '"]'));
    // A shared panel owner may already supply the header; never duplicate it.
    const sharedClose = [...panel.children].some(child =>
      child !== title && child !== interior &&
      (child.hasAttribute("data-cmt-side-close") || child.querySelector("[data-cmt-side-close]")));
    if (sharedClose) {
      title?.remove();
      title = undefined;
    } else {
      const nextTitle = renderLibraryHeader(ctx.document, viewport, header);
      nextTitle.querySelector("button").addEventListener("click", () => closeSidebar(ctx, "library"));
      if (title) title.replaceWith(nextTitle);
      else panel.insertBefore(nextTitle, interior.parentNode === panel ? interior : null);
      title = nextTitle;
    }
    if (interior.parentNode !== panel) panel.append(interior);
    apply();
    if (entryFocused) entry.focus();
  }
  render();
  mountVisualPicker(ctx, interior, footageList);
  ctx.onResize(render);
  // Z41 and Z42 mount their cards after this (Z42 once its read settles) and
  // re-render them on resize; filter whatever they put in the lists.
  if (view?.MutationObserver) {
    observer = new view.MutationObserver(apply);
    observer.observe(footageList, { childList: true });
    observer.observe(quoteList, { childList: true, attributes: true, attributeFilter: ["data-z42-state"] });
  }
}
