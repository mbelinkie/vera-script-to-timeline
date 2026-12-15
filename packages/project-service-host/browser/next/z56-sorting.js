// DF-56 (#1163): the Sorting list on /next/, built only from parts lifted from
// S03 r36 (scripts/df-lift/regions/z56.lift.json) and bound to the saved script
// (z56-sort-model.js). Collapsing a section works; the other controls keep r36's
// look and say "Not available yet" on hover or keyboard focus (z56-sorting.css).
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
import { renderSortBack, renderSortToolbar, renderSortStatus } from "./z56-sort-bar.js";
import { canSort, scriptAddress } from "./z56-sort-bar-model.js";
import { laterReserve, rowCount, rowExcerpt, rowName, sortTiles, sortingView } from "./z56-sort-model.js";

export const z56Templates = [headOpen, headCollapsed, rowSplit, rowLater, rowFootage, rowOnce, rowVisualOnly,
  wordBold, wordPlain, tileCamera, tileImage, tileNone, tileMore];

// The Sorting view is an address, like the sidebar tabs: Sort rows opens it.
export const sortingRequested = params => params.get("z56-state") === "sorting";
export function sortingAddress(href) {
  const url = new URL(href);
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
    sort.removeAttribute("data-z11-unwired");
    sort.setAttribute("data-z56-sort", "");
    return;
  }
  if (!sort) return; // already decorated
  sort.replaceWith(renderSortBack(root.ownerDocument, viewport));
  for (const marker of ["data-topundo", "data-r32hist-btn", "data-cxbtn", "data-foot-btn", "data-r32build-btn"]) {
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
    if (sorting) try {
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
    const attempt = pending = { destination };
    if (sorting) {
      try { view.sessionStorage.setItem(focusKey, destination); } catch { /* Navigation still works. */ }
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
  navigate.dispose = () => view.removeEventListener?.("pageshow", restored);
  return navigate;
}

// Frame siblings, outside the scroller. Restore exactly the inline displays
// borrowed, even if the shell has already replaced those elements on resize.
export function mountSortChrome(document, viewport, delta) {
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
  const disposeToolbar = guardSortChrome(toolbar), disposeStatus = guardSortChrome(status);
  return { toolbar, status, dispose() {
    disposeToolbar(); disposeStatus();
    toolbar.remove(); status.remove();
    restoreScript(); restoreFooter();
  } };
}

// Buttons stay focusable, including aria-disabled ones. Block native and
// delegated activation, without changing the captured enabled appearance.
export function guardSortChrome(root) {
  // The description belongs to the hover/focus hint. Keep it while either
  // interaction is active, including when a pointer leaves a focused button.
  const hints = new AbortController();
  for (const control of root.querySelectorAll("button")) {
    control.setAttribute("data-z56-unwired", "");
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
  " is not shown in the summary. Expand the row to read it.";

function tileAria(tile) {
  if (tile.more) return tile.more + " more planned visual" + (tile.more === 1 ? "" : "s") +
    " between the first and last, not shown in the summary";
  const beat = tile.beat;
  return tile.which + " visual: " + (beat.kind === "on-camera" ? "presenter on camera" :
    beat.name + (tile.picture ? "" : ". Thumbnail unavailable"));
}

function tileElement(document, viewport, tile) {
  const label = tile.beat?.undefinedVisual ? "No visual yet" : "No thumbnail";
  const template = tile.more ? tileMore : tile.beat.kind === "on-camera" ? tileCamera : tile.picture ? tileImage : tileNone;
  const values = (marker, key) => {
    if (key === "aria-label") return tileAria(tile);
    if (marker === "data-omit") return { "data-omit": "visual", title: tileAria(tile), text: "+" + tile.more }[key];
    return { "data-othumb": tile.which === "Last" ? "L" : "F", "data-otile": template === tileCamera ? "OC" :
      template === tileNone ? "none" : "picture", title: label, text: template === tileCamera ? "On camera" : label }[key];
  };
  const element = part(document, template, viewport, root, values);
  if (tile.picture) element.style.backgroundImage = `url("${tile.picture}")`;
  return element;
}

function wordElements(document, viewport, words) {
  return words.map(word => part(document, word.b ? wordBold : wordPlain, viewport, root,
    (marker, key) => key === "data-b" ? (word.b ? "1" : "0") : key === "text" ? word.t : undefined));
}

function rowElement(document, viewport, row, excerpt, pictures) {
  const template = rowTemplate(row, excerpt);
  const name = rowName(row);
  const tiles = sortTiles(row.beats).map(tile => ({ ...tile, picture: tile.beat ? pictures(tile.beat) : null }));
  const hasImage = tiles.some(tile => tile.picture);
  const values = (marker, key, index) => {
    const id = row.id;
    switch (marker) {
      case "data-orow": return { "data-orow": id, "aria-label": name + ". Enter to expand." +
        (hasImage ? " P to enlarge photo thumbnails." : "") }[key];
      case "data-ogutter": return { "data-ogutter": id, "aria-label": "Select row: " + name }[key];
      case "data-oselmark": return "false";
      case "data-ohandle": return { "data-ohandle": id, "aria-label": "Move this row",
        title: "Drag to move this row, or click for Move to…", text: "⠿" }[key];
      case "data-oslot": case "data-ovis": case "data-omusic": return id;
      case "data-obody": return { "data-obody": id, title: "Click to expand" }[key];
      case "data-otext": case "data-open": case "data-close": return "1";
      case "data-oonce": return key === "text" ? "Visual only · no narration" : "1";
      case "data-oclip": return key === "text" ? "Footage" : "1";
      case "data-omit": return { "data-omit": "text", "aria-label": omitted(row), title: omitted(row), text: "…" }[key];
      case "data-odist": return key === "data-odist" ? id : key === "title" ?
        "Phrase from later in this row. Another row has the same opening and ending." : ["later", "“", row.later, "”"][index];
      default: return undefined;
    }
  };
  const element = part(document, template, viewport, root, values);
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
    vis.append(holder);
  }
  return element;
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
export function mountSorting(change, savedProject, viewport, pictures, collapsed = new Set()) {
  const document = change.ownerDocument;
  const view = sortingView(savedProject.head.document);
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
  let width = null;
  const render = () => {
    body.replaceChildren();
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
        const element = rowElement(document, viewport, row, excerpt, pictures);
        element.dataset.z56RowIndex = String(section.rows.indexOf(row));
        element.dataset.z56SectionIndex = String(index);
        body.append(element);
      }
    });
    inert(body);
  };
  // r36 measures its text column, then fits every row's words into it.
  const fit = () => {
    render();
    if (width !== null) return;
    const measured = body.querySelector("[data-otext]")?.clientWidth;
    if (measured > 0) {
      width = measured;
      render();
    }
  };
  fit();
  const toggle = event => {
    const key = event.target.closest?.("[data-ocollapse]")?.getAttribute("data-ocollapse");
    if (!key) return;
    if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
    fit();
    body.querySelector(`[data-ocollapse="${CSS.escape(key)}"]`)?.focus();
  };
  body.addEventListener("click", toggle);
  return { panel, collapsed, dispose() { body.removeEventListener("click", toggle); panel.remove(); } };
}

// Not wired yet (moving, selecting and expanding rows are later slices of #1163).
const stop = event => event.preventDefault();
function inert(body) {
  for (const control of body.querySelectorAll("[data-ogutter], [data-ohandle], [data-osechandle], [data-obody]")) {
    control.setAttribute("data-z56-unwired", "");
    control.addEventListener("click", stop);
  }
}
