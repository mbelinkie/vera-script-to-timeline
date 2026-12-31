import { renderPendingStash, renderStashDrop, sortingStashWritable } from "./z56-pending-stash.js";
import { condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { wireStashSize } from "./view-preferences.js";
// DF-68 (#1171): the Extras view, Stash's "From the script" (TL1107 r4).
// Lifted shapes from the locked design, bound only to the saved project.
import * as few from "./z68-extras-few.generated.js";
import * as empty from "./z68-extras-empty.generated.js";
import { row2Selected, row2Tab, sidebarPanel, tabAddress } from "./z11-row2-data.js";
import { approximateTimesMark } from "./approximate-times.js";
import { captureExtraRestore, captureExtraSource, extraMenuItems, projectZ68, extrasBreakdown, extrasCountLine } from "./z68-extras-model.js";

// The address keeps the view: Stash tab plus `stash-view=script`.
export const z68View = params => sidebarPanel(params) === "stash" && params.get("stash-view") === "script" ? "script" : null;

export function z68Template(savedProject, params) {
  const role = savedProject?.headerContext?.role;
  if (!savedProject?.head?.document ||
      row2Tab(row2Selected(role, sidebarPanel(params))) !== "stash" || z68View(params) !== "script") return null;
  const model = projectZ68(savedProject.head.document);
  if (!model) return null;
  return model.extras.length ? few : empty;
}

// The address that shows a Stash view. Notes and All are the Stash panel as built
// today (DF-44); only From the script is this view.
export function viewAddress(href, view) {
  const url = new URL(tabAddress(href, "stash"));
  if (view === "script") url.searchParams.set("stash-view", "script");
  else url.searchParams.delete("stash-view");
  return url.href;
}

const elements = node => [node, ...(node.children ?? []).filter(child => child.tag).flatMap(elements)];
const nodeAt = (template, viewport, path) => {
  const node = elements(template.variants[viewport].tree).find(candidate => candidate.path === path);
  if (!node) throw Error("Missing captured Extras path " + path);
  return node;
};
const markerOf = node => Object.keys(node.attrs ?? {}).find(key => key.startsWith("data-") && key !== "data-trunc" && key !== "data-kind");

// Instantiate one captured shape. `bind(key, marker, path)` answers every slot it
// holds; an unknown slot throws instead of falling back to design data.
function part(document, template, viewport, path, bind, { shallow = false, skip = () => false } = {}) {
  const node = nodeAt(template, viewport, path), values = {};
  function visit(element, inherited, skipped) {
    const marker = markerOf(element) ?? inherited;
    for (const [key, value] of Object.entries(element.attrs ?? {})) {
      if (typeof value !== "string") values[value.slot] = skipped ? "" : String(bind(key, marker, element.path));
    }
    if (shallow && element === node) return;
    for (const child of element.children ?? []) {
      if (child.tag) visit(child, marker, skipped || skip(child));
      else if (child.slot) values[child.slot] = skipped ? "" : String(bind("text", marker, child.slot.split(":")[0]));
    }
  }
  visit(node, null, false);
  const built = template.instantiate(document, viewport, values, { path, shallow });
  for (const child of [...built.querySelectorAll("[data-df-node]")]) {
    const captured = elements(node).find(item => item.path === child.getAttribute("data-df-node"));
    if (captured && skip(captured)) child.remove();
  }
  return built;
}
const unknown = (what, key, marker, path) => { throw Error("Unknown Extras " + what + " binding: " + key + " " + marker + " " + path); };

// The captured TL1107 shapes (few): never a saved item, only a kind of item.
const shapes = {
  firstBlock: "0.1.0", block: "0.1.1",
  clip: "0.1.0.3", row: "0.1.0.2", visualRow: "0.1.0.1", nestedRow: "0.1.1.1", group: "0.1.2.1", goneRow: "0.1.3.1",
};
// TL1107 r4 has no adder or date in the saved Stash: its "@name date" line is left out.
const noAttribution = node => Object.hasOwn(node.attrs ?? {}, "data-by");

const viewLabels = { notes: "Notes", script: "From the script", all: "All" };
const sliderTitle = "Stash text size, on top of the Authoring size. Double-click resets.";
const sliderLabel = "Stash text size, 100% of the Authoring size";

function chrome(document, template, viewport, path, model, section, options = {}) {
  const views = ["notes", "script", "all"];
  return part(document, template, viewport, path, (key, marker, nodePath) => {
    if (key === "data-xshow-opt") return views[Number(nodePath.split(".").at(-1))];
    if (key.startsWith("data-")) return "1";
    if (key === "aria-label") {
      if (marker === "data-xshow") return "Show in Stash";
      if (marker === "data-xsec") return "Original section";
      if (marker === "data-strel") return sliderLabel;
      if (marker === "data-tree") return "Stash items from the script";
    }
    if (key === "title") return sliderTitle;
    if (key === "value" && marker === "data-strel") return "100";
    if (key === "text") {
      if (marker === "data-xshow-opt" || marker === "data-xshow") {
        const view = views[Number(nodePath.split(".")[3])];
        return viewLabels[view] + " (" + model.counts[view] + ")";
      }
      if (marker === "data-breakdown") return extrasBreakdown(model.extras);
      if (marker === "data-xcount") return extrasCountLine(model, section, true);
      if (marker === "data-empty") return nodePath.startsWith("0.1.0") ? "Nothing from the script is in Stash" :
        "Rows, visuals and quotes you stash from the script show here, grouped by the section they came from, so you can put them back.";
      if (marker === "data-stashctl" || (marker === null && nodePath === path + ".0.0")) return "Aa";
    }
    return unknown("chrome", key, marker, nodePath);
  }, options);
}

function blockPart(document, viewport, path, block, options) {
  return part(document, few, viewport, path, (key, marker, nodePath) => {
    if (key.startsWith("data-")) return block.key;
    if (key === "aria-label") return "From " + block.title;
    if (key === "text") return nodePath.endsWith(".0.0.0") ? block.title : block.sub;
    return unknown("section", key, marker, nodePath);
  }, options);
}

function itemPart(document, viewport, path, item, options) {
  return part(document, few, viewport, path, (key, marker, nodePath) => {
    if (key === "data-kind") return item.kind;
    if (key === "data-trunc") return "1";
    if (key.startsWith("data-")) return item.id;
    if (key === "aria-level") return "1";
    if (key === "aria-haspopup") return "menu";
    if (key === "aria-label") {
      if (marker === "data-sitem") return item.aria;
      if (marker === "data-xrestore") return item.restoreAria;
      if (marker === "data-more") return "Actions for " + item.sum;
    }
    const tail = nodePath.split(".").slice(path.split(".").length).join(".");
    if (key === "title") {
      if (marker === "data-where") return item.where;
      if (marker === "data-grpopen") return tail.startsWith("0") ? item.first : item.last;
      return item.text;
    }
    if (key === "text") {
      if (marker === "data-more") return "⋯";
      if (marker === "data-xrestore") return item.restore;
      if (marker === "data-restorewhy") return item.why;
      if (marker === "data-where") return item.where;
      if (marker === "data-clipopen") return item.text;
      if (marker === "data-cliprange") return item.duration;
      if (marker === "data-rowopen") return tail === "0.0.0" ? item.badge : item.text;
      if (marker === "data-grpopen") return tail === "0.0.0.0" ? item.badge : tail.startsWith("0.") ? item.first : item.last;
    }
    return unknown("item", key, marker, nodePath);
  }, options);
}

function renderItem(document, viewport, item, parentWhere, writable, restore, menu) {
  const shape = item.kind === "group" ? shapes.group : item.kind === "clip" ? shapes.clip : item.visual ? shapes.visualRow : parentWhere ? shapes.nestedRow : shapes.row;
  const node = itemPart(document, viewport, shape, item, { shallow: true });
  node.setAttribute("role", "treeitem"); // TL1107's role; the lift does not carry role attributes.
  node.append(itemPart(document, viewport, shape + ".0", item), itemPart(document, viewport, shape + ".1", item));
  const box = itemPart(document, viewport, shape + ".2", item, { shallow: true });
  box.setAttribute("data-sbox", item.id);
  const open = itemPart(document, viewport, shape + ".2.0", item);
  if (item.kind === "clip") {
    // TL1107's no-thumbnail branch, not the sample clip's image. Keep the
    // lifted spans and apply the design's alternate appearance to them.
    const parts = [...open.querySelectorAll("[data-df-node]")];
    const thumb = parts.find(part => part.getAttribute("data-df-node") === shape + ".2.0.0");
    const label = parts.find(part => part.getAttribute("data-df-node") === shape + ".2.0.0.0");
    thumb.setAttribute("data-z68-no-thumbnail", "");
    label.append(document.createTextNode("No thumbnail"));
  }
  box.append(open);
  if (item.quoteCue) {
    node.setAttribute("data-z68-quote", "");
    const detail = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    detail.setAttribute("data-z68-quote-detail", "");
    detail.append(document.createTextNode(item.detail));
    box.append(detail);
    if (item.sourceRemoved) {
      const removed = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      removed.setAttribute("data-z68-quote-removed", "");
      removed.append(document.createTextNode("Removed from Research"));
      box.append(removed);
    }
  }
  if (item.approximateTimes) box.append(approximateTimesMark(document));
  // Where it goes back (none when its section was deleted), then Restore and, when
  // Restore can only open Sorting, why.
  if (item.where) box.append(itemPart(document, viewport, (item.kind === "clip" ? shapes.clip : item.kind === "group" ? shapes.group : parentWhere ? shapes.nestedRow : shapes.row) + ".2.2", item));
  if (item.why) box.append(itemPart(document, viewport, shapes.goneRow + ".2.2", item));
  else box.append(itemPart(document, viewport, shape + ".2.3", item));
  node.append(box, itemPart(document, viewport, shape + ".3", item));
  const button = node.querySelector("[data-xrestore]");
  if (writable === false) {
    button?.remove();
    node.querySelector("[data-more]")?.remove();
  } else if (writable && restore && button && (item.restorePlan || menu)) {
    button.removeAttribute("disabled");
    button.addEventListener("click", event => {
      event.preventDefault();
      void restore(item);
    });
  } else if (button) inert(button);
  const more = node.querySelector("[data-more]");
  if (writable && menu && more) {
    more.setAttribute("data-z68-menu", "");
    more.removeAttribute("disabled");
    more.addEventListener("click", event => { event.preventDefault(); menu(more, item); });
  } else if (more) inert(more);
  return node;
}

// Controls without a writable owner keep the inert design state.
function inert(control) {
  control.removeAttribute("disabled");
  markUnavailable(control, "data-z68-unwired", controlDescriptor(control, {
    "data-xrestore": condition("extras.restore.not-editing"),
    "data-more": condition("extras.menu.not-editing"),
  }));
  control.addEventListener("click", event => event.preventDefault());
}

export function renderZ68(document, viewport, savedProject, { section = "all", pick = () => {}, filter = () => {}, writable, restore, menu, trial, preferences, putBack } = {}) {
  if (!["producer", "editor"].includes(savedProject.headerContext?.role)) writable = false;
  // One immutable display basis, not a full Draft/Stash snapshot for every row.
  // Capture the command from that basis, never from a later writer head.
  const basis = writable && (restore || menu) ? structuredClone(savedProject.head.document) : null;
  const dispatch = basis && restore ? item => {
    const intent = captureExtraRestore(basis, item.id);
    if (intent || trial || menu) return restore(intent, item, captureExtraSource(basis, item.id), basis);
  } : null;
  const actions = basis && menu ? (trigger, item) => menu(trigger, extraMenuItems(basis, item.id, trial, writable),
    item, captureExtraSource(basis, item.id), basis) : null;
  const model = projectZ68(savedProject.head.document);
  if (!model) throw Error("Invalid saved Stash projection");
  const template = model.extras.length ? few : empty;
  if (!model.blocks.some(block => block.key === section)) section = "all";
  const root = chrome(document, template, viewport, "0", model, section, { shallow: true });
  const controls = chrome(document, template, viewport, "0.0", model, section, { shallow: true });
  controls.append(chrome(document, template, viewport, "0.0.0", model, section), chrome(document, template, viewport, "0.0.1", model, section));
  const row = chrome(document, template, viewport, "0.0.2", model, section, { shallow: true });
  root.append(controls);
  if (template === few) {
    const select = chrome(document, template, viewport, "0.0.2.0", model, section, { shallow: true });
    for (const [index, option] of model.options.entries()) {
      select.append(part(document, few, viewport, index ? "0.0.2.0.1" : "0.0.2.0.0", (key, marker, nodePath) =>
        key === "value" ? option.key : key === "text" ? option.label : unknown("option", key, marker, nodePath)));
    }
    select.removeAttribute("disabled");
    select.value = section;
    select.addEventListener("change", () => filter(select.value));
    row.append(select, chrome(document, few, viewport, "0.0.2.1", model, section), chrome(document, few, viewport, "0.0.2.2", model, section));
    controls.append(row, chrome(document, few, viewport, "0.0.3", model, section));
  } else {
    row.append(chrome(document, empty, viewport, "0.0.2.0", model, section), chrome(document, empty, viewport, "0.0.2.1", model, section));
    controls.append(row);
    if (!trial?.pendingOut?.length) root.append(chrome(document, empty, viewport, "0.1", model, section));
  }
  const tree = chrome(document, template, viewport, template === few ? "0.1" : "0.2", model, section, { shallow: true });
  tree.setAttribute("role", "tree");
  const drop = renderStashDrop(document, savedProject, trial);
  if (drop) root.append(drop);
  root.append(tree);
  const pending = renderPendingStash(document, trial, sortingStashWritable(savedProject, trial), putBack);
  if (pending) tree.append(pending);
  const blocks = model.blocks.filter(block => section === "all" || block.key === section);
  for (const [index, block] of blocks.entries()) {
    const path = index ? shapes.block : shapes.firstBlock;
    const group = blockPart(document, viewport, path, block, { shallow: true });
    group.append(blockPart(document, viewport, path + ".0", block));
    for (const original of block.items) {
      const held = trial?.held?.some(source => source.id === original.id);
      const placed = trial?.placed?.includes(original.id);
      const item = trial ? { ...original, restore: placed ? "Cancel placement" : held ? (original.quoteCue ? "Attach to row…" : "Choose a place…") : "Add to Sorting",
        restoreAria: placed ? "Cancel placement" : held ? (original.quoteCue ? "Attach to row" : "Choose a place") : "Add to Sorting",
        why: placed ? "Placement pending until you accept." : held ? "Waiting for a place. Choose a destination." : original.why } : original;
      group.append(renderItem(document, viewport, item, item.where.includes("Under note"), writable, dispatch, actions));
    }
    tree.append(group);
  }
  // One tab stop in the list (TL1107: the first item), arrow keys move along it.
  const items = [...tree.querySelectorAll("[data-sitem]")];
  items.forEach((item, index) => {
    item.setAttribute("tabindex", index ? "-1" : "0");
    item.addEventListener("keydown", event => {
      if (event.target !== undefined && event.target !== item) return;
      const next = { ArrowDown: items[index + 1], ArrowUp: items[index - 1], Home: items[0], End: items.at(-1) }[event.key];
      if (!next) return;
      event.preventDefault();
      item.setAttribute("tabindex", "-1");
      next.setAttribute("tabindex", "0");
      next.focus?.();
    });
  });
  // The view picker is wired: TL1107's radio group, arrow keys included.
  const views = ["notes", "script", "all"];
  for (const option of root.querySelectorAll("[data-xshow-opt]")) {
    option.addEventListener("click", () => pick(option.getAttribute("data-xshow-opt")));
  }
  const radios = root.querySelectorAll("[data-xshow]")[0];
  radios.setAttribute("role", "radiogroup"); // TL1107's role; the lift does not carry it.
  radios.addEventListener("keydown", event => {
    const step = /^Arrow(Right|Down)$/u.test(event.key) ? 1 : /^Arrow(Left|Up)$/u.test(event.key) ? 2 : 0;
    if (!step) return;
    event.preventDefault();
    pick(views[(views.indexOf("script") + step) % 3]);
  });
  root.setAttribute("data-z68-extras", "");
  root.setAttribute("data-audit-stash-writable", String(!!writable));
  wireStashSize(root, preferences);
  return root;
}

/** TL1107 r4 has its own compact two-line menu, not the Stash card menu. */
export function renderExtraMenu(document, trigger, actions) {
  const make = (tag, attrs, text) => {
    const node = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text) node.append(document.createTextNode(text));
    return node;
  };
  const menu = make("div", { role: "menu", "data-smenu": trigger.getAttribute("data-more"),
    "data-z68-action-menu": "", "aria-label": trigger.getAttribute("aria-label") || "Saved item actions" });
  for (const action of actions) {
    const button = make("button", { type: "button", role: "menuitem", "data-sact": action.key,
      "aria-disabled": String(!action.wired) });
    button.append(make("span", {}, action.label));
    if (action.sub) button.append(make("span", { "data-z68-action-sub": "" }, action.sub));
    menu.append(button);
  }
  return menu;
}
