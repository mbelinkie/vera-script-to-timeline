import { ownedQuoteCard } from "./z42-quotes.js";
import { openLibraryImport } from "./library-import-entry.js";
import { audioMarks } from "./library-import-mark.js";
import { currentVisualPicker, mountVisualPicker } from "./z51-library-picker.js";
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
import { COUNT_UNAVAILABLE, renderLibraryControls, renderLibraryHeader, renderLibraryList, updateLibraryOptions } from "./z40-library-controls.js";
import { clearMatchFilters, initialFilters, KINDS, noMatch, noneText, planLibrary, radioKey, preferenceKey, displayPreferences, libraryFilterOptions, importOrigins, originAllows, matchesQuery, transcriptSnippet, SORTS, USES } from "./z40-library-filter.js";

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
  let interior, title, filterBlock, quoteList, footageList, none, observer, entryRow, entry, entryStatus, carry, closeImport, showAll;
  let filtersOpen = false, disposed = false, imports = false;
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
  const expanded = new Set(), origins = new Map();
  let options = { logger: [], label: [], from: [] };
  const importPort = () => { const port = ctx.slots.get("libraryImportDialog"); return typeof port?.open === "function" ? port : null; };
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
    const cards = [...clips, ...(quoteCards ?? [])];
    const audio = [...interior.querySelectorAll("[data-z71-audio-item]")].map(node => ({ node, importMark: audioMarks.get(node) }));
    options = { ...libraryFilterOptions(cards), from: importOrigins([...cards, ...audio], origins) };
    // TL1258 r3's extra controls have a use only with the import dialog or an
    // imported item; any other Library keeps the approved r36 controls. A
    // script redraw empties the lists for a moment, so `origins` remembers what
    // was imported: a box someone is typing in is not replaced.
    const wanted = importPort() !== null || options.from.length > 0;
    if (wanted ? !imports : imports && !ctx.scriptRemountToken) {
      imports = wanted;
      redrawControls();
    }
    // Once both catalogs settle, an obsolete option cannot silently keep
    // filtering the cards while its native select displays "Any".
    if (catalog?.status === "available" && clips.length === catalog.cards.length && quoteCards !== null) {
      for (const name of ["logger", "label", "from"]) {
        if (name === "from" && filters.from === "this" && imports) continue;
        if (filters[name] && !options[name].some(([value]) => value === filters[name])) filters[name] = "";
      }
    }
    updateLibraryOptions(filterBlock, options, filters, ctx.document);
    if (imports) syncImportControls();
    const plan = planLibrary(filters, clips, quoteCards, { imports });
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
    // r3's filters cover sounds too. A sound has no logger, label or known use here.
    const heard = !imports ? audio : audio.filter(item => originAllows(item.importMark, filters) && filters.kind === "all" &&
      filters.use === "all" && !filters.logger && !filters.label && matchesQuery([item.node.getAttribute("data-z71-audio-item")], filters.query));
    for (const item of audio) toggle(item.node, !heard.includes(item));
    const audioSection = audio[0]?.node.parentElement;
    if (audioSection) toggle(audioSection, !heard.length);
    // Z43 supplies positive evidence of a wholly empty authorized catalog.
    // Retain the real list slots and hide only their chrome; a search with
    // zero matches or an unread catalog is not a Library-wide empty state.
    // An imported sound is something to filter; the approved r36 empty card covers clips and quotes only.
    const empty = !(imports && audio.length) && confirmedEmptyLibrary(ctx.savedProject?.libraryStatus, quoteList, footageList);
    const nothingYet = interior.querySelector('[data-z43-status="empty"]');
    if (nothingYet) toggle(nothingYet, !empty);
    toggle(filterBlock, empty);
    const narrow = ctx.viewport() === "1024x768";
    const thumbRow = filterBlock.querySelector("[data-fp-thumb]").parentElement.parentElement;
    const entryParent = empty || narrow ? (title ?? entryRow) : thumbRow;
    if (!importPort()) entry.remove();
    else if (entry.parentNode !== entryParent) {
      if (entryParent === title) title.insertBefore(entry, title.querySelector("[data-cmt-side-close]"));
      else entryParent.append(entry);
    }
    toggle(entryRow, (!importPort() || entryParent !== entryRow) && !entryStatus.textContent);
    toggle(carry, !importPort() || !filters.query.trim());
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
    const line = ctx.savedProject?.libraryPending ? "Loading Library…" :
      catalog?.status !== "available" || (quotesUnavailable && filters.kind === "all") ? COUNT_UNAVAILABLE : plan.count;
    // The line goes in the lifted text span, which the design's structure has.
    const target = count.firstElementChild ?? count;
    if (target.textContent !== line) target.textContent = line;
    // Wait for Z41's mounted inventory as well as the authorized read.
    const knownClips = catalog?.status === "available" && clips.length === catalog.cards.length ? clips : null;
    const showNone = !empty && !(imports && heard.length) && noMatch(filters, plan, knownClips, quoteCards);
    toggle(none, !showNone);
    if (showNone) {
      const message = none.firstElementChild ?? none.children[0];
      const text = noneText(filters);
      if (message.textContent !== text) message.textContent = text;
    }
  }

  function openImport(opener, query) {
    const port = importPort();
    if (!port) return;
    entryStatus.textContent = "";
    closeImport?.();
    const cleanup = openLibraryImport(ctx, port, { opener, query, current: () => !disposed && ctx.slots.get("libraryFootage") === footageList });
    closeImport = typeof cleanup === "function" ? cleanup : undefined;
    if (!closeImport) {
      entryStatus.textContent = "The import window didn’t open. Try again.";
      toggle(entryRow, false);
    }
  }

  ctx.onScriptRedraw?.(apply);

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
    if (focus) focusIn(focus);
  }

  function wire(block) {
    block.addEventListener("click", event => {
      const target = event.target.closest?.("button, input");
      if (!target) return;
      if (target.hasAttribute("data-fp-filters-btn")) {
        filtersOpen = !filtersOpen;
        syncImportControls();
      } else if (target.hasAttribute("data-fp-showall")) {
        setFilters({ kind: "all", query: "", use: "all", logger: "", label: "", from: "" }, "[data-fp-q]");
      } else if (target.hasAttribute("data-q30kind")) setFilters({ kind: target.getAttribute("data-q30kind") }, '[data-q30kind="' + target.getAttribute("data-q30kind") + '"]');
      else if (target.hasAttribute("data-fp-use")) setFilters({ use: target.getAttribute("data-fp-use") });
    });
    block.addEventListener("keydown", event => {
      const group = event.target.hasAttribute?.("data-q30kind") ? ["kind", KINDS, "data-q30kind"]
        : event.target.hasAttribute?.("data-fp-use") ? ["use", USES, "data-fp-use"] : null;
      if (event.key === "Escape" && filtersOpen && ctx.viewport() === "1024x768") {
        filtersOpen = false; syncImportControls(); focusIn("[data-fp-filters-btn]");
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

  function syncImportControls() {
    const button = filterBlock.querySelector("[data-fp-filters-btn]");
    const count = ["logger", "label", "from"].filter(key => filters[key]).length + (filters.use === "all" ? 0 : 1);
    if (button) {
      button.setAttribute("aria-expanded", String(filtersOpen));
      const label = count ? "Filters (" + count + ")" : "Filters";
      if (button.textContent !== label) button.textContent = label;
      toggle(filterBlock.querySelector("[data-fp-filters]"), !filtersOpen);
    }
    toggle(showAll, !count && filters.kind === "all" && !filters.query.trim());
  }

  function renderControls() {
    const next = renderLibraryControls(ctx.document, ctx.viewport(), controlTemplates[filters.kind], filters, { imports });
    if (next.addEventListener) wire(next);
    if (filterBlock) filterBlock.replaceWith(next);
    else interior.append(next, none, quoteList, footageList);
    filterBlock = next;
    if (!imports) return;
    showAll = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "button");
    showAll.setAttribute("type", "button");
    showAll.setAttribute("data-fp-showall", "1");
    showAll.append(ctx.document.createTextNode("Show all"));
    filterBlock.insertBefore(showAll, filterBlock.querySelector("[data-fp-count]"));
    syncImportControls();
  }

  // Replace the controls and leave keyboard focus on the same one.
  function redrawControls() {
    const focused = filterBlock?.contains?.(ctx.document.activeElement) ? ctx.document.activeElement : null;
    const marker = focused && ["data-q30kind", "data-fp-use", "data-fp-q", "data-fp-sort", "data-fp-shortcb", "data-fp-thumb", "data-fp-logger", "data-fp-label", "data-fp-from", "data-fp-filters-btn"].find(key => focused.hasAttribute(key));
    renderControls();
    if (marker) focusIn("[" + marker + (focused.getAttribute(marker) === "1" ? "]" : '="' + focused.getAttribute(marker) + '"]'));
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
    redrawControls();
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
  // A menu-started quote choice opens the actual saved quote list, even if
  // the user's previous Library filter hid all quotes.
  let lastQuotePick;
  const revealQuotePicker = () => {
    const pick = ctx.edits && currentVisualPicker(ctx.edits);
    if (pick?.media === "quote" && pick !== lastQuotePick) {
      lastQuotePick = pick;
      setFilters({ kind: "quotes", query: "", use: "all", logger: "", label: "", from: "" });
    } else if (pick?.media !== "quote") lastQuotePick = undefined;
  };
  // Like the picker itself, this subscription belongs only to a mount with
  // a script writer. Read-only/catalog-only mounts have no picker intent.
  if (ctx.edits) {
    ctx.document.addEventListener("vera:visual-picker", revealQuotePicker);
    ctx.defer(() => ctx.document.removeEventListener("vera:visual-picker", revealQuotePicker));
    revealQuotePicker();
  }
  mountVisualPicker(ctx, interior, footageList);
  ctx.onResize(render);
  // Z41 and Z42 mount their cards after this (Z42 once its read settles) and
  // re-render them on resize; filter whatever they put in the lists.
  if (view?.MutationObserver) {
    observer = new view.MutationObserver(apply);
    interior.addEventListener("vera:library-audio", apply);
    observer.observe(footageList, { childList: true });
    observer.observe(quoteList, { childList: true, attributes: true, attributeFilter: ["data-z42-state"] });
  }
}
