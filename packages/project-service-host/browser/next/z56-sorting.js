import { markUnavailable, controlDescriptor, condition } from "./unavailable-control.js";
// DF-56 (#1163): the Sorting list on /next/, built only from parts lifted from
// S03 r36 (scripts/df-lift/regions/z56.lift.json) and bound to the saved script
// (z56-sort-model.js). Only the verified trial controller may change order.
import * as headOpen from "./z56-sort-head-open.generated.js";
import * as headCollapsed from "./z56-sort-head-collapsed.generated.js";
import * as rowSplit from "./z56-sort-row-split.generated.js";
import * as rowLater from "./z56-sort-row-later.generated.js";
import * as rowFootage from "./z56-sort-row-footage.generated.js";
import * as rowOnce from "./z56-sort-row-once.generated.js";
import * as rowVisualOnly from "./z56-sort-row-visual-only.generated.js";
import * as wordBold from "./z56-sort-word-bold.generated.js";
import * as wordPlain from "./z56-sort-word-plain.generated.js";
import * as tileCamera from "./z56-sort-tile-on-camera.generated.js";
import * as tileImage from "./z56-sort-tile-image.generated.js";
import * as tileNone from "./z56-sort-tile-none.generated.js";
import * as tileMore from "./z56-sort-tile-more.generated.js";
import { instantiate as tabpanelShell } from "./z56-sort-tabpanel.generated.js";
import { instantiate as pageShell } from "./z56-sort-page.generated.js";
import { instantiate as bodyShell } from "./z56-sort-body.generated.js";
import { createZ20Block } from "./z20-row-frame.js";
import { z20Blocks } from "./z20-model.js";
import { insertCard } from "./z20-card-order.js";
import { createNarrationRow } from "./narration-region.js";
import { capTemplates as bracketTemplates, mountAnnotations } from "./z22-annotations.js";
import { cameraTemplates, renderCamera } from "./z30-on-camera.js";
import { fullCameraCards } from "./z30-on-camera-data.js";
import { createFootageCard, footageTemplate, paintFootageFrame } from "./z31-footage.js";
import { footageOccurrences } from "./z31-footage-model.js";
import { createZ32Card, z32Template } from "./z32-card-renderer.js";
import { z32Rows } from "./z32-card-model.js";
import { createGraphicCard, graphicTemplate } from "./z33-graphics.js";
import { savedGraphics } from "./z33-graphics-data.js";
import { capTemplates as connectorTemplates, mountConnectors } from "./z34-connectors.js";
import { createReturn, z35Templates } from "./z35-visual-chrome.js";
import { compactReturns, projectReturnCards } from "./z35-data.js";
import { draftGapChoices } from "../stash-actions.js";
import { confirmSortingSources } from "./z68-research.js";
import { canAttachExtraToWords, extraCueRows, extraCueSelection, extraTransferOperations } from "./z68-extras-model.js";
import { pressedWithoutPointer } from "./sidebar-navigation.js";
import { renderSortBack, renderSortToolbar, renderSortStatus } from "./z56-sort-bar.js";
import { canSort, scriptAddress } from "./z56-sort-bar-model.js";
import { laterReserve, rowCount, rowExcerpt, rowName, sortTiles, sortingView } from "./z56-sort-model.js";

import { beginStashDrag, clearStashDrag } from "./z56-pending-stash.js";
import { toggleSelection, extendSelection, selectionRun, rowIdsForHandle, moveRowGaps,
  moveRowsCommand, moveSectionGaps, moveSectionCommand } from "./z56-sort-actions.js";

export const z56Templates = [headOpen, headCollapsed, rowSplit, rowLater, rowFootage, rowOnce, rowVisualOnly,
  wordBold, wordPlain, tileCamera, tileImage, tileNone, tileMore];

// The Sorting view is an address, like the sidebar tabs: Sort rows opens it.
export const sortingRequested = params => params.get("z56-state") === "sorting";
export function sortingAddress(href) {
  const url = new URL(href);
  // Library/default already selects Stash in Sorting. Explicitly replace
  // any other open or closed sidebar so the drop target is available.
  if (["comments", "recording", "closed"].includes(url.searchParams.get("panel"))) url.searchParams.set("panel", "stash");
  url.searchParams.set("z56-state", "sorting");
  return url.href;
}

// Row 2 is regenerated on resize and count arrival. The address is not permission.
export function decorateSortRows(root, savedProject, sorting, viewport) {
  const row = root.children[0];
  if (!row) return;
  const sort = row.querySelectorAll("[data-otosort]")[0];
  if (!canSort(savedProject)) { sort?.remove(); return; }
  if (!sorting) {
    if (!sort) return;
    sort.setAttribute("data-audit-controller", "true");
    sort.removeAttribute("data-z11-unwired");
    sort.setAttribute("data-z56-sort", "");
    return;
  }
  if (!sort) return; // already decorated
  sort.replaceWith(renderSortBack(root.ownerDocument, viewport));
  for (const marker of ["data-topundo", "data-r32hist-btn", "data-cxbtn", "data-foot-btn", "data-prompter-btn", "data-r32build-btn"]) {
    for (const element of row.querySelectorAll("[" + marker + "]")) element.remove();
  }
  // r36's normal-only dividers flank History and Build; retain the flex spacer.
  for (const element of [...row.children]) {
    if (["0.2", "0.7"].includes(element.getAttribute("data-df-node"))) element.remove();
  }
}

const focusKey = "vera.next.sort-back-focus";
export function consumeSortFocus(view, button) {
  try {
    const destination = view.sessionStorage.getItem(focusKey);
    view.sessionStorage.removeItem(focusKey);
    if (!button || destination !== view.location.href) return false;
  } catch { return false; }
  button.focus({ preventScroll: true });
  return true;
}

export function createSortNavigation(view, savedProject, sorting) {
  let pending;
  const reset = attempt => {
    if (!attempt || pending !== attempt) return;
    pending = undefined;
    try {
      if (view.sessionStorage.getItem(focusKey) === attempt.destination) view.sessionStorage.removeItem(focusKey);
    } catch { /* Storage is optional. */ }
  };
  const restored = event => { if (event.persisted) reset(pending); };
  view.addEventListener?.("pageshow", restored);
  const navigate = event => {
    if (!canSort(savedProject) || pending) return;
    const selector = sorting ? "[data-oback]" : "[data-otosort][data-z56-sort]";
    if (!event.target.closest?.(selector)) return;
    const href = view.location.href;
    if (sortingRequested(new URL(href).searchParams) !== sorting) return;
    const destination = sorting ? scriptAddress(href) : sortingAddress(href);
    const go = () => {
      const attempt = pending = { destination };
      // Back to script always returns to Sort rows. Opening from the keyboard
      // lands on Back to script, which takes the place of Sort rows.
      if (sorting || pressedWithoutPointer(event)) {
        try { view.sessionStorage.setItem(focusKey, destination); } catch { /* Navigation still works. */ }
      }
      if (savedProject.openView) {
        // In place. If the page has to load after all, a cancelled load must not leave this latched.
        void savedProject.openView(destination, { replace: sorting }).then(shown => {
          if (shown) reset(attempt);
          else view.setTimeout?.(() => reset(attempt), 1500);
        });
        return;
      }
      try {
        // Chromium's Navigation API reports a cancelled beforeunload instead of
        // leaving the button latched for the lifetime of this document.
        if (view.navigation?.navigate) {
          const { committed, finished } = view.navigation.navigate(destination, { history: sorting ? "replace" : "push" });
          committed.catch(() => reset(attempt));
          finished.catch(() => reset(attempt));
        } else {
          // Older browsers do not report cancellation. Release the double-click
          // guard if the source document is still live after the attempt.
          if (sorting) view.location.replace(destination);
          else view.location.assign(destination);
          view.setTimeout?.(() => { if (view.location.href === href) reset(attempt); }, 1500);
        }
      } catch { reset(attempt); }
    };
    if (sorting) requestSortExit(view, savedProject, go);
    else go();
  };
  navigate.dispose = () => view.removeEventListener?.("pageshow", restored);
  return navigate;
}

// Frame siblings, outside the scroller. Restore exactly the inline displays
// borrowed, even if the shell has already replaced those elements on resize.
export function mountSortChrome(document, viewport, delta, actions) {
  const script = document.getElementById("next-script-panel");
  const row = document.getElementById("next-body-row");
  const footer = document.getElementById("next-footer");
  if (!script || !row || !footer) throw Error("Missing Sorting shell");
  const toolbar = renderSortToolbar(document, viewport, delta);
  const status = renderSortStatus(document, viewport, delta);
  const hide = node => {
    const value = node.style.getPropertyValue("display");
    const priority = node.style.getPropertyPriority("display");
    node.style.setProperty("display", "none");
    return () => value ? node.style.setProperty("display", value, priority) : node.style.removeProperty("display");
  };
  const restoreScript = hide(script), restoreFooter = hide(footer);
  row.before(toolbar);
  footer.after(status);
  const disposeToolbar = guardSortChrome(toolbar, actions), disposeStatus = guardSortChrome(status, actions);
  return { toolbar, status, dispose() {
    disposeToolbar(); disposeStatus();
    toolbar.remove(); status.remove();
    restoreScript(); restoreFooter();
  } };
}

// Buttons stay focusable, including aria-disabled ones. Block native and
// delegated activation, without changing the captured enabled appearance.
export function guardSortChrome(root, actions) {
  // The description belongs to the hover/focus hint. Keep it while either
  // interaction is active, including when a pointer leaves a focused button.
  const hints = new AbortController();
  for (const control of root.querySelectorAll("button")) {
    const action = actions && Object.keys(actions).find(marker => control.hasAttribute(marker));
    control.setAttribute("data-audit-controller", String(!!action));
    if (action) continue;
    markUnavailable(control, "data-z56-unwired", controlDescriptor(control, {
      "data-omoveto": condition("sorting.toolbar.move-to.no-trial"),
      "data-oundo": condition("sorting.toolbar.undo.no-trial"),
      "data-odiscard": condition("sorting.toolbar.discard.no-trial"),
      "data-ostatusundo": condition("sorting.toolbar.status-undo.no-trial"),
      "data-oback": condition("sorting.toolbar.back.no-trial"),
      "data-oaccept": condition("sorting.toolbar.accept.no-trial"),
      "data-ostashsel": condition("sorting.toolbar.stash-selected.no-trial")
    }));
    let hovered = false, focused = false;
    const describe = ({ type }) => {
      if (type === "focus" || type === "blur") focused = type === "focus";
      else hovered = type === "pointerenter";
      if (hovered || focused) control.setAttribute("aria-description", "Not available yet");
      else control.removeAttribute("aria-description");
    };
    for (const type of ["pointerenter", "pointerleave", "focus", "blur"]) {
      control.addEventListener(type, describe, { signal: hints.signal });
    }
  }
  const stop = event => {
    const marker = actions && Object.keys(actions).find(key => event.target.closest?.("[" + key + "]"));
    if (marker) {
      if (event.type !== "click") return;
      event.preventDefault();
      event.stopPropagation();
      const target = event.target.closest("[" + marker + "]");
      if (target.getAttribute("aria-disabled") !== "true") actions[marker]();
      return;
    }
    if (!event.target.closest?.("[data-z56-unwired]")) return;
    if (event.type !== "click" && !["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  for (const name of ["click", "keydown", "keyup"]) root.addEventListener(name, stop);
  return () => {
    hints.abort();
    for (const name of ["click", "keydown", "keyup"]) root.removeEventListener(name, stop);
  };
}

const markers = ["data-orow", "data-ogutter", "data-oselmark", "data-ohandle", "data-oslot", "data-obody", "data-otext",
  "data-oclip", "data-open", "data-close", "data-oonce", "data-odist", "data-ovis", "data-othumb", "data-omusic",
  "data-ohead", "data-osechandle", "data-ocollapse", "data-b"];
const markerOf = node => markers.find(name => Object.hasOwn(node.attrs ?? {}, name)) ??
  (Object.hasOwn(node.attrs ?? {}, "data-omit") ? "data-omit" : null);
const elements = node => [node, ...(node.children ?? []).filter(child => child.tag).flatMap(elements)];

// Every slot of the instantiated part is bound from `values(marker, key, textIndex)`.
// An unknown slot fails rather than falling back to anything captured.
function bindings(node, values, shallow = false) {
  const result = {};
  const visit = (element, inherited, texts) => {
    const marker = markerOf(element) ?? inherited;
    const own = marker === inherited ? texts : { count: 0 };
    for (const value of Object.values(element.attrs ?? {})) {
      if (typeof value === "string") continue;
      const attribute = value.slot.slice(value.slot.indexOf(":") + 1);
      result[value.slot] = values(marker, attribute);
    }
    if (shallow && element === node) return;
    for (const child of element.children ?? []) {
      if (child.tag) visit(child, marker, own);
      else if (child.slot) result[child.slot] = values(marker, "text", own.count++);
    }
  };
  visit(node, null, { count: 0 });
  for (const [key, value] of Object.entries(result)) {
    if (typeof value !== "string") throw Error("Unbound Sorting slot: " + key);
  }
  return result;
}

function part(document, template, viewport, find, values, shallow = false) {
  const node = elements(template.variants[viewport].tree).find(find);
  if (!node) throw Error("Missing Sorting template part in " + template.name);
  return template.instantiate(document, viewport, bindings(node, values, shallow), { path: node.path, shallow });
}
const root = node => node.path === "0";
const has = name => node => Object.hasOwn(node.attrs ?? {}, name);

function headElement(document, viewport, section, collapsed) {
  const template = collapsed ? headCollapsed : headOpen;
  const title = section.title;
  const values = (marker, key, index) => {
    if (marker === "data-ohead" && key === "data-ohead") return section.key;
    if (marker === "data-osechandle") return { "data-osechandle": section.key, "aria-label": "Move section " + title +
      ". Drag, or press Enter for Move to…", title: "Drag to move this section, or click for Move to…", text: "⠿" }[key];
    if (marker === "data-ocollapse") return { "data-ocollapse": section.key, "aria-label": (collapsed ? "Expand " : "Collapse ") +
      "section " + title, text: collapsed ? "▸" : "▾" }[key];
    if (marker === "data-ohead" && key === "text") return [title, collapsed ? rowCount(section.rows.length) + " hidden" :
      section.countLabel][index];
    return undefined;
  };
  return part(document, template, viewport, root, values);
}

function rowTemplate(row, excerpt) {
  if (excerpt.vo) return rowVisualOnly;
  if (row.kind === "clip") return rowFootage;
  if (row.later) return rowLater;
  return excerpt.once ? rowOnce : rowSplit;
}

const omitted = row => "Middle of this row’s " + (row.kind === "clip" ? "clip transcript" : "narration") +
  " is not shown in the summary.";

function tileAria(tile) {
  if (tile.more) return tile.more + " more planned visual" + (tile.more === 1 ? "" : "s") +
    " between the first and last, not shown in the summary";
  const beat = tile.beat;
  return tile.which + " visual: " + (beat.kind === "on-camera" ? "presenter on camera" :
    [beat.name, beat.plain?.range, beat.plain?.words].filter(Boolean).join(" · ") + (tile.picture ? "" : ". Thumbnail unavailable"));
}

function tileElement(document, viewport, tile) {
  const plain = tile.beat?.plain;
  const label = plain ? [tile.beat.name, plain.range, plain.words].filter(Boolean).join(" · ") :
    tile.beat?.undefinedVisual ? "No visual yet" : "No thumbnail";
  const template = tile.more ? tileMore : tile.beat.kind === "on-camera" ? tileCamera :
    tile.picture && !plain ? tileImage : tileNone;
  const values = (marker, key) => {
    if (key === "aria-label") return tileAria(tile);
    if (marker === "data-omit") return { "data-omit": "visual", title: tileAria(tile), text: "+" + tile.more }[key];
    return { "data-othumb": tile.which === "Last" ? "L" : "F", "data-otile": template === tileCamera ? "OC" :
      template === tileNone ? "none" : "picture", title: label, text: template === tileCamera ? "On camera" : label }[key];
  };
  const element = part(document, template, viewport, root, values);
  if (plain) element.dataset.z56ClipDetails = "";
  else if (tile.picture) element.style.backgroundImage = `url("${tile.picture}")`;
  return element;
}

function wordElements(document, viewport, words) {
  return words.map(word => part(document, word.b ? wordBold : wordPlain, viewport, root,
    (marker, key) => key === "data-b" ? (word.b ? "1" : "0") : key === "text" ? word.t : undefined));
}

function rowElement(document, viewport, row, excerpt, pictures, selected = false, waiting = [], expanded = false, supported = false) {
  const template = rowTemplate(row, excerpt);
  const name = rowName(row);
  const tiles = sortTiles(row.beats).map(tile => ({ ...tile, picture: tile.beat ? pictures(tile.beat) : null }));
  const values = (marker, key, index) => {
    const id = row.id;
    switch (marker) {
      case "data-orow": return { "data-orow": id, "aria-label": name }[key];
      case "data-ogutter": return { "data-ogutter": id, "aria-label": "Select row: " + name }[key];
      case "data-oselmark": return String(selected);
      case "data-ohandle": return { "data-ohandle": id, "aria-label": "Move this row",
        title: "Drag to move this row, or click for Move to…", text: "⠿" }[key];
      case "data-oslot": case "data-ovis": case "data-omusic": return id;
      case "data-obody": return { "data-obody": id, title: supported ? (expanded ? "Click to collapse" : "Click to expand") : "Row summary" }[key];
      case "data-otext": case "data-open": case "data-close": return "1";
      case "data-oonce": return key === "text" ? (row.beats[0]?.plain ? name : "Visual only · no narration") : "1";
      case "data-oclip": return key === "text" ? "Footage" : "1";
      case "data-omit": return { "data-omit": "text", "aria-label": omitted(row), title: omitted(row), text: "…" }[key];
      case "data-odist": return key === "data-odist" ? id : key === "title" ?
        "Phrase from later in this row. Another row has the same opening and ending." : ["later", "“", row.later, "”"][index];
      default: return undefined;
    }
  };
  const element = part(document, template, viewport, root, values);
  if (supported) {
    element.setAttribute("aria-expanded", String(expanded));
    element.setAttribute("aria-label", (selected ? "Selected. " : "") + name + ". Enter to " + (expanded ? "collapse" : "expand") + ".");
    const summary = element.querySelector("[data-obody]");
    summary.setAttribute("role", "button");
    summary.setAttribute("tabindex", "-1");
    summary.setAttribute("aria-label", (expanded ? "Collapse " : "Expand ") + name);
    summary.setAttribute("aria-expanded", String(expanded));
  } else element.removeAttribute("aria-expanded");
  element.querySelector("[data-ogutter]").setAttribute("aria-pressed", String(selected));
  if (selected) element.setAttribute("data-z56-selected", "");
  const slot = selector => element.querySelector(selector);
  if (excerpt.once && template !== rowOnce && template !== rowVisualOnly) {
    // The whole row fits: r36 shows it once, without the omission and ending.
    slot("[data-open]").append(...wordElements(document, viewport, excerpt.once));
    slot("[data-omit]")?.remove();
    slot("[data-close]")?.remove();
  } else if (excerpt.once) slot("[data-oonce]").append(...wordElements(document, viewport, excerpt.once));
  else if (excerpt.open) {
    slot("[data-open]").append(...wordElements(document, viewport, excerpt.open));
    slot("[data-close]").append(...wordElements(document, viewport, excerpt.close));
  }
  // r36 places each visual's cell by its column: one alone sits in the last.
  const cells = [...element.querySelectorAll("[data-ovis] > div")];
  const cell = cells[0];
  for (const extra of cells) extra.remove();
  const vis = slot("[data-ovis]");
  for (const tile of tiles) {
    const holder = cell.cloneNode(false);
    holder.style.gridColumn = String(tile.column);
    holder.append(tileElement(document, viewport, tile));
    if (tile.beat && !tile.picture) waiting.push({ holder, tile });
    vis.append(holder);
  }
  return element;
}

// Use the script page's actual Viewer templates, including state deltas,
// without changing the signed-in person's role or mounting authoring actions.
const inspectionRole = "viewer";
const inspectionReceipt = { headerContext: { role: inspectionRole } };
export function sortingDetailTemplates(source) {
  return [...new Set([
    ...bracketTemplates(inspectionRole), ...cameraTemplates(true),
    ...footageOccurrences(source).map(card => footageTemplate(card, inspectionRole)),
    ...z32Rows(source).flatMap(row => row.cards.map(card => z32Template(card, inspectionRole))),
    graphicTemplate(inspectionReceipt), ...connectorTemplates(inspectionRole),
    z35Templates(inspectionReceipt).returned,
  // A Wall of Text draws itself from z32-cards.css and has no lifted template.
  ])].filter(template => template?.styleFiles);
}

// r36 opens the ordinary row under its summary. Reuse the read-only
// renderers and card insertion authority, using the current trial document
// (including neighbouring rows for names, ordinals and timing).
function detailElement(document, viewport, row, source, pictures) {
  const block = source.activeDraft.blocks.find(item => item.id === row.id);
  const frame = z20Blocks(source).find(item => item.id === row.id && item.kind === "row");
  if (!block || !frame) return null;
  const root = document.createElement("div");
  root.setAttribute("data-z56-detail", row.id);
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Full row: " + rowName(row));
  const band = createZ20Block(document, frame, viewport, inspectionRole);
  root.append(band);
  const [left, right] = band.children;
  if (block.type === "narration" || block.type === "direction") {
    left.append(createNarrationRow(document, block, viewport, undefined, { name: frame.name, viewer: true }));
  }
  const footage = [];
  const add = (owner, id, card, start) => insertCard(right, source, owner, id, card, start);
  if (block.type === "narration") {
    for (const card of fullCameraCards(block))
      add("z30", card.slotId, renderCamera(document, viewport, card, true, row.id, frame.name));
  }
  for (const card of footageOccurrences(source).filter(card => card.rowId === row.id)) {
    const element = createFootageCard(document, card, viewport, inspectionRole);
    add("z31", card.placementId, element);
    footage.push({ card, element });
  }
  for (const card of z32Rows(source).find(item => item.id === row.id)?.cards ?? [])
    add("z32", card.occurrenceId, createZ32Card(document, card, viewport, inspectionRole));
  for (const card of savedGraphics(source).filter(card => card.rowId === row.id))
    add("z33", card.id, createGraphicCard(document, card, viewport, graphicTemplate(inspectionReceipt)));
  const templates = z35Templates(inspectionReceipt);
  for (const item of compactReturns(block, projectReturnCards(block, source.activeDraft.blocks)))
    add("z35", item.slotId, createReturn(document, viewport, item, templates, frame.name), item.start);
  for (const card of [...right.children].filter(node => node.hasAttribute("data-next-card-slot") &&
      node.getAttribute("data-next-card-owner") !== "z35")) {
    const gap = document.createElement("div");
    gap.setAttribute("data-z35-card-gap", card.getAttribute("data-next-card-slot"));
    card.before(gap);
  }
  const annotations = mountAnnotations(root, { ...inspectionReceipt, head: { document: source } }, viewport, { inspectionRowId: row.id });
  const fillPictures = () => {
    for (const { card, element } of footage) {
      const url = pictures(card);
      if (url && element.getAttribute("data-z31-media") !== "frame") paintFootageFrame(element, card, url);
    }
  };
  fillPictures();
  // The Viewer can open details on the script page, but this inspection has
  // no such actions. Retain readable labels; do not expose controls or share
  // DOM ids with the mounted (hidden) script page.
  const makeReadOnly = () => {
    // Nothing in here takes a click or focus, so show a Wall of Text's words at once.
    for (const copy of root.querySelectorAll("details")) copy.open = true;
    for (const node of root.querySelectorAll("[id]")) node.removeAttribute("id");
    for (const node of root.querySelectorAll("[tabindex], [role=button], [contenteditable], button, input, select")) {
      node.removeAttribute("tabindex");
      if (node.getAttribute("role") === "button") {
        node.setAttribute("role", "group");
        const label = node.getAttribute("aria-label");
        if (label) node.setAttribute("aria-label", label.replace(/ — activate for details$/u, ""));
      }
      node.removeAttribute("aria-expanded");
      node.removeAttribute("contenteditable");
      if (["BUTTON", "INPUT", "SELECT"].includes(node.tagName)) node.disabled = true;
    }
    for (const node of root.querySelectorAll("summary, textarea")) node.setAttribute("tabindex", "-1");
  };
  makeReadOnly();
  let connectors;
  return { root, fillPictures, connect() {
    connectors = mountConnectors(root, source, viewport, inspectionRole, { inspectionRowId: row.id });
    makeReadOnly();
  }, dispose() { connectors?.dispose(); annotations.dispose(); root.remove(); } };
}

// Text is measured the way r36 measures it (srtMw): canvas text in Inter.
function canvasMeasure(document) {
  const context = document.createElement("canvas").getContext("2d");
  const cache = new Map();
  return (text, font) => {
    const key = font + "|" + text;
    if (!cache.has(key)) {
      context.font = font + " Inter, system-ui, sans-serif";
      cache.set(key, context.measureText(text).width);
    }
    return cache.get(key);
  };
}

// The Sorting stage: r36's tabpanel, page and body in their Sorting look. The
// collapsed sections are view state only, as in r36; nothing is saved.
export function mountSorting(change, savedProject, viewport, pictures, collapsed = new Set(), interaction, previousWidth = null) {
  const document = change.ownerDocument;
  const source = interaction?.document() ?? savedProject.head.document;
  const view = sortingView(source);
  view.sections.forEach((section, index) => { section.key = section.id ?? "unsectioned-" + index; });
  const panel = tabpanelShell(document, viewport, { "0:id": "next-sort-panel", "0:aria-labelledby": "next-script-change" });
  const page = pageShell(document, viewport, {});
  const body = bodyShell(document, viewport, {});
  body.id = "next-sort-body";
  body.dataset.z56State = "sorting";
  page.append(body);
  panel.append(page);
  change.append(panel);
  const measure = canvasMeasure(document);
  let width = previousWidth, fittedAt = null;
  // Tiles drawn before their picture arrived, for this drawing of the list only.
  let waiting = [], inspection;
  const render = () => {
    inspection?.dispose();
    inspection = undefined;
    body.replaceChildren();
    waiting = [];
    const canAct = interaction?.enabled();
    body.setAttribute("data-audit-trial-supported", String(!!interaction?.supported));
    const selected = new Set(interaction?.selected());
    const expanded = interaction?.expanded();
    view.sections.forEach((section, index) => {
      const shut = collapsed.has(section.key);
      if (section.title !== null) {
        const head = headElement(document, viewport, section, shut);
        head.dataset.z56SectionIndex = String(index);
        body.append(head);
      }
      if (shut) return;
      for (const row of section.rows) {
        const excerpt = width === null ? (row.words.length ? { open: [], close: [] } : { vo: true }) :
          rowExcerpt(row, { width, measure, reserve: laterReserve(row.later, measure) });
        const element = rowElement(document, viewport, row, excerpt, pictures, selected.has(row.id), waiting, expanded === row.id, interaction?.supported);
        element.dataset.z56RowIndex = String(section.rows.indexOf(row));
        element.dataset.z56SectionIndex = String(index);
        body.append(element);
        if (expanded === row.id) {
          inspection = detailElement(document, viewport, row, source, pictures);
          if (inspection) {
            body.append(inspection.root);
            inspection.connect();
          }
        }
      }
    });
    for (const control of body.querySelectorAll("[data-ogutter], [data-ohandle], [data-osechandle], [data-obody]")) {
      if (!interaction?.supported) {
        markUnavailable(control, "data-z56-unwired", controlDescriptor(control, {
          "data-ogutter": condition("sorting.row.select.no-trial"),
          "data-ohandle": condition("sorting.row.move.no-trial"),
          "data-osechandle": condition("sorting.section.move.no-trial"),
          "data-obody": condition("sorting.row.summary.no-trial"),
        }));
      }
      // Enabled native buttons already expose their enabled state. Keep the
      // lifted rest markup, and explicitly mark unavailable controls only.
      if (control.tagName === "BUTTON" || control.hasAttribute("data-obody")) {
        if (canAct) control.removeAttribute("aria-disabled");
        else control.setAttribute("aria-disabled", "true");
      }
      if (canAct && !control.hasAttribute("data-ogutter") && !control.hasAttribute("data-obody")) control.draggable = true;
    }
  };
  // r36 measures its text column, then fits every row's words into it.
  // The page stretches between the approved sizes, so a new list width needs a new measurement.
  const stale = () => fittedAt !== null && body.clientWidth !== fittedAt;
  const fit = () => {
    if (stale()) width = null;
    render();
    // A trial notification usually changes only controls or row order. Use
    // the last column width for the first pass, then verify it on the new DOM
    // before paint. Always measure fresh text with this mount's fonts.
    const measured = body.querySelector("[data-otext]")?.clientWidth;
    fittedAt = body.clientWidth;
    if (measured > 0 && measured !== width) {
      width = measured;
      render();
    }
  };
  fit();
  const toggle = event => {
    const key = event.target.closest?.("[data-ocollapse]")?.getAttribute("data-ocollapse");
    if (!key) {
      if (!interaction?.enabled()) return;
      const select = event.target.closest?.("[data-ogutter]");
      const row = event.target.closest?.("[data-ohandle]");
      const section = event.target.closest?.("[data-osechandle]");
      const summary = event.target.closest?.("[data-obody]");
      if (select) {
        const id = select.getAttribute("data-ogutter");
        interaction.toggle(id);
        // The approved design puts the row in focus, so its keys (S, M, arrows) work after a mouse selection.
        [...document.querySelectorAll("#next-sort-body [data-orow]")]
          .find(node => node.getAttribute("data-orow") === id)?.focus({ preventScroll: true });
      }
      else if (row) interaction.openRows(row.getAttribute("data-ohandle"));
      else if (section) interaction.openSection(section.getAttribute("data-osechandle"));
      else if (summary) {
        const target = summary.closest("[data-orow]");
        target.focus({ preventScroll: true });
        expandSummary(body, target, interaction);
      }
      return;
    }
    if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
    fit();
    body.querySelector(`[data-ocollapse="${CSS.escape(key)}"]`)?.focus();
  };
  body.addEventListener("click", toggle);
  const disposeActions = interaction ? bindSortList(body, view.sections, interaction) : () => {};
  // A late picture fills its own tile, so it never rebuilds the list under a drag or a focus.
  const fillPictures = () => {
    inspection?.fillPictures();
    waiting = waiting.filter(({ holder, tile }) => {
      const picture = pictures(tile.beat);
      if (picture) holder.replaceChildren(tileElement(document, viewport, { ...tile, picture }));
      return !picture;
    });
  };
  return { panel, collapsed, columnWidth: () => width, stale, fillPictures, dispose() { inspection?.dispose(); disposeActions(); body.removeEventListener("click", toggle); panel.remove(); } };
}

// A native modal keeps keyboard focus within a choice until dismissed. The
// preview list remains visible underneath; no saved state lives in the dialog.
function sortDialog(document, title) {
  if (document.querySelector("[data-z56-dialog][open]")) return null;
  // One that has closed leaves the page a moment later: it must not swallow the next question, nor stand in for it.
  document.querySelector("[data-z56-dialog]")?.remove();
  const origin = document.activeElement;
  const marker = ["data-omoveto", "data-ohandle", "data-osechandle", "data-orow", "data-oback",
    "data-stash-btn", "data-cmt-view-btn", "data-lib-btn", "data-xrestore", "data-more"].find(key => origin?.hasAttribute(key));
  const identity = marker && origin.getAttribute(marker);
  const dialog = document.createElement("dialog");
  dialog.setAttribute("data-z56-dialog", "");
  dialog.setAttribute("aria-label", title);
  const heading = document.createElement("h2");
  heading.textContent = title;
  dialog.append(heading);
  const button = (marker, label, action) => {
    const node = document.createElement("button");
    node.type = "button";
    node.setAttribute(marker, "");
    node.textContent = label;
    node.addEventListener("click", action);
    dialog.append(node);
    return node;
  };
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (marker && document.activeElement === document.body) {
      [...document.querySelectorAll("[" + marker + "]")].find(node =>
        node.getAttribute(marker) === identity)?.focus({ preventScroll: true });
    }
  }, { once: true });
  document.body.append(dialog);
  return { dialog, button, show: () => dialog.showModal(), close: () => dialog.close() };
}

// Use the same exit decision for Back and address-changing sidebar tabs.
// Never silently discard on navigation, and never abandon an uncertain PUT.
export function requestSortExit(view, saved, go) {
  const trial = saved.sortTrial;
  const state = trial?.read();
  if (state?.busy) return;
  if (!state?.pending && !state?.stale) { go(); return; }
  const modal = sortDialog(view.document, "Sorting changes");
  if (!modal) return;
  const { dialog, button, close } = modal;
  const message = view.document.createElement("p");
  message.setAttribute("role", "status");
  message.textContent = state.message || "Review the trial order. Accept to save it, or discard to restore the previous order.";
  dialog.append(message);
  let running = false, generation = 0;
  const currentDialog = () => view.document.querySelector("[data-z56-dialog]") === dialog;
  const run = async action => {
    if (running || trial.read().busy || !currentDialog()) return;
    running = true;
    for (const control of dialog.querySelectorAll("button")) control.disabled = true;
    let result;
    try {
      result = await action();
    } catch (error) {
      result = { ok: false, message: error?.message };
    } finally { running = false; }
    if (result?.ok) { close(); go(); return; }
    if (!currentDialog()) return;
    message.textContent = result?.message || trial.read().message || "Sorting could not be completed.";
    choices().focus({ preventScroll: true });
  };
  // Keep the original modal and refusal visible. An ambiguous save may have
  // committed: only the controller's pinned acceptance can be retried.
  const choices = () => {
    const latest = trial.read();
    const version = ++generation;
    for (const control of dialog.querySelectorAll("button")) control.remove();
    const available = () => currentDialog() && version === generation && !running && !trial.read().busy;
    const guard = action => () => {
      if (!available()) return;
      const now = trial.read();
      if (!!now.stale !== !!latest.stale || !!now.uncertain !== !!latest.uncertain) {
        if (now.message) message.textContent = now.message;
        choices().focus({ preventScroll: true });
        return; // A changed label requires a new explicit choice.
      }
      action(now);
    };
    if (!latest.stale || latest.uncertain) button("data-oaccept", latest.uncertain ? "Retry acceptance" : "Accept",
      guard(now => {
        if (now.held?.length && !view.confirm(now.held.length + " waiting item(s) have no destination. Accept the other changes and leave these in Stash?")) return;
        void run(async () => {
          if (!now.uncertain && now.placedSources?.length &&
              !await confirmSortingSources(view, saved, now.placedSources, trial.useRanges)) return { ok: false, message: "Sorting was not accepted." };
          return trial.accept();
        });
      }));
    if (!latest.uncertain) button("data-odiscardall", latest.stale ? "Abandon and reload" : "Discard", guard(now => {
      if (!view.confirm(now.stale ? "Abandon this trial and reload the saved script?" : "Discard all Sorting changes?")) return;
      void run(() => now.stale ? { ok: trial.abandon() } : trial.discard());
    }));
    const back = button("data-oreturn", "Return to sorting", () => { if (available()) close(); });
    back.autofocus = true;
    return back;
  };
  dialog.addEventListener("cancel", event => { if (running || trial.read().busy) event.preventDefault(); });
  choices();
  modal.show();
}

export function createSortInteraction(saved, document, changed) {
  const trial = saved.sortTrial;
  let selection = { ids: [], anchorId: null };
  let navigationAnchor = null;
  let expanded = null;
  const current = () => trial?.read();
  const doc = () => current()?.document ?? saved.head.document;
  const sections = () => sortingView(doc()).sections;
  const enabled = () => { const state = current(); return state?.writable === true && !state.busy; };
  const set = next => {
    if (!next) return;
    selection = next;
    changed();
  };
  const clear = () => {
    clearStashDrag(trial);
    navigationAnchor = null;
    if (selection.ids.length) set({ ids: [], anchorId: null });
  };
  const source = rowId => rowIdsForHandle(sections(), selection.ids, rowId);
  const stash = async ids => {
    if (!enabled() || !selectionRun(sections(), ids)) return;
    const result = await trial.stageStash(ids);
    if (result.ok) {
      clear();
      document.getElementById?.("next-sort-toolbar")?.querySelector("[data-ostashsel]")?.focus();
    } else if (result.message && current()?.message !== result.message) document.defaultView?.alert?.(result.message);
    return result;
  };
  const dispatch = (kind, value, gap) => {
    if (!enabled()) return;
    const currentSections = sections();
    const command = kind === "row" ? moveRowsCommand(currentSections, value, gap) :
      moveSectionCommand(currentSections, value, gap);
    if (command) void trial.move(command);
  };
  const picker = (kind, value) => {
    if (!enabled()) return;
    const list = sections();
    const gaps = kind === "row" ? moveRowGaps(list, value) : moveSectionGaps(list, value);
    const modal = sortDialog(document, "Move to…");
    if (!modal) return;
    const { button, close, dialog } = modal;
    const title = id => list.find(section => section.id === id)?.title ?? "Unsectioned";
    for (const gap of gaps) {
      const section = list.find(section => section.id === gap.sectionId);
      const row = section?.rows.find(item => item.id === (gap.beforeRowId ?? gap.afterRowId));
      const label = kind === "section" ?
        gap.beforeSectionId ? "Before " + title(gap.beforeSectionId) : "After " + title(gap.afterSectionId) :
        title(gap.sectionId) + " · " + (gap.beforeRowId ? "Before " + rowName(row) :
          gap.afterRowId ? "After " + rowName(row) : "Empty section");
      const choice = button("data-z56-destination", label, () => { close(); dispatch(kind, value, gap); });
      // Identity, not text, identifies the exact proposed gap for accessibility/tests.
      for (const [key, id] of Object.entries(gap)) choice.dataset[key] = id ?? "";
    }
    if (!gaps.length) {
      const empty = document.createElement("p");
      empty.textContent = "No available destinations.";
      dialog.append(empty);
    }
    button("data-z56-cancel", "Cancel", close);
    modal.show();
  };
  const undo = () => { if (enabled() && current().undoDepth) void trial.undo(); };
  return {
    document: doc, enabled, supported: Boolean(trial), selected: () => [...selection.ids], source, dispatch,
    stashRows(id) { return stash(id ? source(id) : selection.ids); },
    beginDrag(ids) {
      if (!enabled() || !selectionRun(sections(), ids)) return;
      beginStashDrag(trial, ids, () => enabled() && Boolean(selectionRun(sections(), ids)), () => stash(ids));
    },
    endDrag() { clearStashDrag(trial); },
    expanded: () => expanded,
    toggleSummary(id) {
      if (!enabled() || !selectionRun(sections(), [id])) return false;
      expanded = expanded === id ? null : id;
      changed();
      return true;
    },
    collapseSummary() {
      if (!enabled() || !expanded) return null;
      const id = expanded;
      expanded = null;
      changed();
      return id;
    },
    reconcile() {
      if (!selection.ids.length && !navigationAnchor && !expanded) return;
      const list = sections();
      if (selection.ids.length && !selectionRun(list, selection.ids)) selection = { ids: [], anchorId: null };
      if (navigationAnchor && !selectionRun(list, [navigationAnchor])) navigationAnchor = null;
      if (expanded && !selectionRun(list, [expanded])) expanded = null;
    },
    // Plain arrows move focus and the next range origin, not the selected run.
    navigate(to) {
      if (enabled() && selectionRun(sections(), [to])) navigationAnchor = to;
    },
    toggle(id) {
      if (!enabled()) return;
      const next = toggleSelection(sections(), selection, id);
      if (next) { navigationAnchor = null; set(next); }
    },
    extend(from, to) {
      if (!enabled()) return null;
      // Plain navigation starts a fresh range at the actual focused row.
      // Focus may have moved again by click or tab since the last arrow.
      const anchor = navigationAnchor === null ? selection.anchorId ?? from : from;
      const next = extendSelection(sections(), anchor, to);
      if (next) { navigationAnchor = null; set(next); }
      return next;
    },
    clear, undo,
    openRows(id) { picker("row", id ? source(id) : selection.ids); },
    openSection(id) { picker("section", id); },
    discard() {
      if (enabled() && current().pending && document.defaultView.confirm("Discard all Sorting changes?")) void trial.discard();
    },
  };
}

// Switching between expanded rows must not jump the clicked summary when
// the previously expanded row above it shrinks. Keep its visual anchor.
function expandSummary(body, row, interaction) {
  const document = body.ownerDocument;
  const id = row.getAttribute("data-orow");
  const top = row.getBoundingClientRect().top;
  if (!interaction.toggleSummary(id)) return;
  const next = [...document.querySelectorAll("#next-sort-body [data-orow]")]
    .find(node => node.getAttribute("data-orow") === id);
  const scroller = document.getElementById("next-page-scroller");
  if (!next || !scroller) return;
  scroller.scrollTop += next.getBoundingClientRect().top - top;
  next.focus({ preventScroll: true });
}

export function bindSortList(body, sections, interaction) {
  const controller = new AbortController();
  const on = (name, handler) => body.addEventListener(name, handler, { signal: controller.signal });
  const rows = () => [...body.querySelectorAll("[data-orow]")];
  on("keydown", event => {
    if (!interaction.enabled() || event.altKey || event.metaKey || event.ctrlKey) return;
    const row = event.target.closest?.("[data-orow]");
    if (!row) return;
    const id = row.getAttribute("data-orow");
    if ((event.key === "Enter" && event.target === row) ||
      (["Enter", " "].includes(event.key) && event.target === row.querySelector("[data-obody]"))) {
      event.preventDefault(); expandSummary(body, row, interaction);
    } else if (event.key === " " && event.target === row) {
      event.preventDefault(); interaction.toggle(id);
    } else if (event.key.toLowerCase() === "m") {
      event.preventDefault(); interaction.openRows(id);
    } else if (event.key.toLowerCase() === "s" && !event.shiftKey && event.target === row) {
      event.preventDefault(); void interaction.stashRows(id);
    } else if (event.key === "Escape") {
      event.preventDefault(); if (!interaction.collapseSummary()) interaction.clear();
    } else if (["ArrowUp", "ArrowDown"].includes(event.key)) {
      const all = rows();
      const target = all[all.indexOf(row) + (event.key === "ArrowUp" ? -1 : 1)];
      if (!target) return;
      event.preventDefault();
      const to = target.getAttribute("data-orow");
      if (!event.shiftKey) interaction.navigate(to);
      const extended = event.shiftKey ? interaction.extend(id, to) : null;
      // Selection changes rebuild the list; find the row in the new panel.
      // A range never crosses the section boundary.
      const focus = extended?.boundaryReached ? id : to;
      const next = body.ownerDocument.getElementById("next-sort-body");
      [...(next?.querySelectorAll("[data-orow]") ?? [])].find(node => node.getAttribute("data-orow") === focus)?.focus();
    }
  });
  let drag, highlight;
  const reset = () => { highlight?.removeAttribute("data-z56-drop"); highlight = null; };
  on("dragstart", event => {
    if (!interaction.enabled()) { event.preventDefault(); return; }
    const row = event.target.closest?.("[data-ohandle]");
    const section = event.target.closest?.("[data-osechandle]");
    if (!row && !section) return;
    drag = row ? { kind: "row", value: interaction.source(row.getAttribute("data-ohandle")) } :
      { kind: "section", value: section.getAttribute("data-osechandle") };
    if (drag.kind === "row") interaction.beginDrag(drag.value);
    else interaction.endDrag();
    event.dataTransfer.setData("text/plain", "Sorting");
    event.dataTransfer.effectAllowed = "move";
  });
  const destination = event => {
    if (!drag || !interaction.enabled()) return null;
    const target = event.target.closest?.("[data-orow], [data-ohead]");
    if (!target) return null;
    const section = sections[Number(target.dataset.z56SectionIndex)];
    if (!section) return null;
    const rect = target.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    let gap;
    if (drag.kind === "section") {
      if (!target.hasAttribute("data-ohead")) return null;
      const headings = sections.filter(item => item.id !== null);
      const index = headings.indexOf(section) + Number(after);
      gap = { afterSectionId: headings[index - 1]?.id ?? null, beforeSectionId: headings[index]?.id ?? null };
      if (!moveSectionCommand(sections, drag.value, gap)) return null;
    } else {
      const index = target.hasAttribute("data-ohead") ? 0 : Number(target.dataset.z56RowIndex) + Number(after);
      gap = { sectionId: section.id, afterRowId: section.rows[index - 1]?.id ?? null, beforeRowId: section.rows[index]?.id ?? null };
      if (!moveRowsCommand(sections, drag.value, gap)) return null;
    }
    return { target, gap, edge: target.hasAttribute("data-ohead") && drag.kind === "row" || after ? "after" : "before" };
  };
  on("dragover", event => {
    reset();
    const found = destination(event);
    if (!found) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    highlight = found.target;
    highlight.setAttribute("data-z56-drop", found.edge);
  });
  on("dragleave", event => { if (!body.contains(event.relatedTarget)) reset(); });
  on("drop", event => {
    const found = destination(event);
    reset();
    if (found) { event.preventDefault(); interaction.dispatch(drag.kind, drag.value, found.gap); }
    drag = null; interaction.endDrag();
  });
  on("dragend", () => { drag = null; interaction.endDrag(); reset(); });
  return () => { interaction.endDrag(); reset(); controller.abort(); };
}

// An explicit destination picker in the private trial. A held item is still
// in Stash until the replay verifies both the transfer and the chosen words.
export function chooseExtraDestination(document, trial, source) {
  if (!trial?.read().writable || !trial.read().held.some(item => item.id === source.id)) return;
  const basis = trial.read().document;
  const modal = sortDialog(document, (source.kind === "clip" || source.visualCue || source.quoteCue) ? "Attach to row…" : "Choose a place…");
  if (!modal) return;
  const { dialog, button, close } = modal;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Nothing is saved until you accept Sorting.";
  dialog.append(status);
  let running = false;
  async function stage(choice) {
    if (running) return;
    running = true;
    try {
      const result = await trial.stageExtra(source.id, choice);
      if (result.ok) close();
      else status.textContent = result.message || "Choose the destination again.";
    } finally { running = false; }
  }
  const row = basis.stash?.flatMap(bundle => bundle.rows).find(row => row.id === source.id);
  if (canAttachExtraToWords(row, source)) {
    for (const target of extraCueRows(basis)) {
      button("data-extra-attach-row", target.text, () => {
        for (const element of dialog.querySelectorAll("[data-extra-attach-row], [data-extra-gap], [data-extra-word-picker]")) element.remove();
        const field = document.createElement("div");
        field.setAttribute("data-extra-word-picker", "");
        const tokens = target.tokens.filter(token => token.spoken !== false && token.id);
        const select = label => {
          const wrapper = document.createElement("label");
          wrapper.textContent = label;
          const input = document.createElement("select");
          for (const token of tokens) {
            const option = document.createElement("option");
            option.value = token.id;
            option.textContent = target.text.slice(token.startOffset, token.endOffset);
            input.append(option);
          }
          wrapper.append(input); field.append(wrapper);
          return input;
        };
        const start = select("First word"), end = select("Last word");
        const attach = document.createElement("button");
        attach.type = "button"; attach.textContent = "Attach to these words";
        attach.addEventListener("click", () => {
          const cue = extraCueSelection(basis, target.id, start.value, end.value);
          if (!cue) { status.textContent = "Choose a valid spoken word range."; return; }
          void stage({ cue });
        });
        field.append(attach); dialog.append(field); start.focus();
      });
    }
  }
  for (const { gap, label } of draftGapChoices(basis)) {
    if (!extraTransferOperations(basis, source, { gap }, () => "")) continue;
    button("data-extra-gap", ((source.kind === "clip" || source.visualCue) ? "Create visual-only row · " : "") + label,
      () => void stage({ gap, draftSnapshot: JSON.stringify(basis.activeDraft) }));
  }
  button("data-z56-cancel", "Cancel", () => { if (!running) close(); });
  dialog.addEventListener("cancel", event => { if (running) event.preventDefault(); });
  modal.show();
}
