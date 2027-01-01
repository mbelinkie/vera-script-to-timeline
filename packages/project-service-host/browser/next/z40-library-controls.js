import { initialFilters, SORTS } from "./z40-library-filter.js";

export const COUNT_UNAVAILABLE = "Library count unavailable";
// Bind the Library filter chrome from the approved lift. Dynamic options are authorized catalog values.
const children = node => node.children?.filter(child => child.tag) ?? [];
const walk = node => [node, ...children(node).flatMap(walk)];
const marked = (root, marker) => walk(root).filter(node => Object.hasOwn(node.attrs ?? {}, marker));

function one(nodes, description) {
  if (nodes.length !== 1) throw new Error("Expected one lifted Library " + description);
  return nodes[0];
}

function attr(values, node, name, value) {
  const slot = node.attrs?.[name]?.slot;
  if (slot) values[slot] = value;
}

function text(values, node, value) {
  const slots = walk(node).flatMap(element => element.children ?? [])
    .filter(child => child.slot && child.slot.endsWith(":text"));
  values[one(slots, "text slot at " + node.path).slot] = value;
}

function marker(values, root, name) {
  const node = one(marked(root, name), name);
  attr(values, node, name, "1");
  return node;
}

function controlGroup(values, root, key, names, label, markerName) {
  const radios = marked(root, key);
  if (radios.length !== names.length) throw new Error("Unexpected Library radio inventory: " + key);
  const parent = one(walk(root).filter(node => children(node).includes(radios[0])), label + " group");
  attr(values, parent, "aria-label", label);
  if (markerName) attr(values, parent, markerName, "1");
  radios.forEach((node, index) => {
    attr(values, node, key, names[index][0]);
    text(values, node, names[index][1]);
  });
}

// The captured default control tree includes options from the design's sample
// catalog. Instantiate the first (static Any...) option only for those selects;
// the template's shape and styles still come from the locked design.
function buildControls(document, viewport, template, root, values, dynamic) {
  function build(node) {
    if (!node.tag) {
      if (node.slot && !Object.hasOwn(values, node.slot)) throw new Error("Missing Library text binding: " + node.slot);
      return document.createTextNode(node.slot ? values[node.slot] : node.whitespace);
    }
    const partial = dynamic.has(node) || walk(node).some(child => dynamic.has(child));
    const element = template.instantiate(document, viewport, values, { path: node.path, shallow: partial });
    if (partial) {
      const contents = dynamic.has(node) ? [children(node)[0]] : node.children;
      for (const child of contents) element.append(build(child));
    }
    return element;
  }
  return build(root);
}

// `imports` adds TL1258 r3's From filter, and its Filters button at 1024.
export function renderLibraryControls(document, viewport, template, filters = initialFilters(), { imports = false } = {}) {
  const root = template.variants[viewport].tree;
  const values = {};
  controlGroup(values, root, "data-q30kind", [["all", "All"], ["footage", "Footage"], ["quotes", "Quotes"]], "Show", "data-q30kinds");
  controlGroup(values, root, "data-fp-use", [["all", "All"], ["unused", "Unused"], ["used", "Used"]], "Usage");

  const search = marker(values, root, "data-fp-q");
  attr(values, search, "value", filters.query);
  attr(values, search, "placeholder", "Search titles, transcripts, quotes, speakers, sources");
  attr(values, search, "aria-label", "Search the library: clip titles and transcripts, quote text, speakers and source titles");

  const short = marker(values, root, "data-fp-short");
  marker(values, short, "data-fp-shortcb");
  const spans = children(short).filter(node => node.tag === "span");
  if (spans.length !== 2) throw new Error("Unexpected Library transcript label");
  text(values, spans[0], "Short transcripts");
  text(values, spans[1], "· saved in this browser");

  const dynamic = new Set();
  for (const [key, label, option] of [
    ["data-fp-logger", "Logged by", "Any logger"],
    ["data-fp-label", "Label", "Any label"],
  ]) {
    const select = marker(values, root, key);
    attr(values, select, "value", "");
    attr(values, select, "aria-label", label);
    const first = children(select)[0];
    if (first?.tag !== "option") throw new Error("Missing lifted Library option");
    attr(values, first, "value", "");
    text(values, first, option);
    dynamic.add(select);
  }
  const sort = marker(values, root, "data-fp-sort");
  attr(values, sort, "value", filters.sort);
  attr(values, sort, "aria-label", "Sort footage");
  const options = children(sort);
  if (options.length !== SORTS.length) throw new Error("Unexpected Library sort inventory");
  options.forEach((option, index) => {
    attr(values, option, "value", SORTS[index][0]);
    text(values, option, SORTS[index][1]);
  });

  const slider = marker(values, root, "data-fp-thumb");
  attr(values, slider, "value", "40");
  attr(values, slider, "aria-label", "Footage panel thumbnail size, percent");
  const sliderLabel = one(walk(root).filter(node => children(node).includes(slider)), "thumbnail label");
  attr(values, sliderLabel, "title", "Thumbnail size in this panel. 0% shows titles only.");
  text(values, one(children(sliderLabel).filter(node => node.tag === "span"), "thumbnail text"), "Thumbnails");

  text(values, marker(values, root, "data-fp-count"), COUNT_UNAVAILABLE);
  const element = buildControls(document, viewport, template, root, values, dynamic);

  // The generic lift strips input types/ranges and the radiogroup role.
  // Restore the design's semantics.
  const input = element.querySelector("[data-fp-q]");
  input.type = "search";
  input.value = filters.query;
  const checkbox = element.querySelector("[data-fp-shortcb]");
  checkbox.type = "checkbox";
  checkbox.checked = filters.short === true;
  const range = element.querySelector("[data-fp-thumb]");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.step = "5";
  range.value = String(filters.thumb ?? 40);
  element.querySelector("[data-fp-logger]").value = "";
  element.querySelector("[data-fp-label]").value = "";
  element.querySelector("[data-fp-sort]").value = filters.sort;
  element.querySelector("[data-q30kinds]").setAttribute("role", "radiogroup");
  element.querySelector("[data-fp-use]").parentElement.setAttribute("role", "radiogroup");
  // The template is the chosen Show kind's; Usage is set from the filters.
  for (const button of element.querySelectorAll("[data-fp-use]")) {
    const on = button.getAttribute("data-fp-use") === filters.use;
    button.setAttribute("aria-checked", String(on));
    button.tabIndex = on ? 0 : -1;
  }
  // The lift disables every form control; the design's are enabled.
  for (const control of element.querySelectorAll("input, select")) control.removeAttribute("disabled");
  if (imports) addImportControls(document, viewport, element, filters);
  return element;
}

function addImportControls(document, viewport, element, filters) {
  const logger = element.querySelector("[data-fp-logger]");
  const label = element.querySelector("[data-fp-label]");
  const sorter = element.querySelector("[data-fp-sort]");
  const usage = element.querySelector("[data-fp-use]").parentElement;
  const row = logger.parentElement;
  logger.children[0].textContent = "Logged by: anyone";
  const create = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
  const from = create("select");
  from.setAttribute("data-fp-from", "1");
  from.setAttribute("aria-label", "From");
  for (const [value, name] of [["", "From: any project"], ["this", "From: this project"]]) {
    const option = create("option");
    option.setAttribute("value", value);
    option.append(document.createTextNode(name));
    from.append(option);
  }
  from.value = filters.from ?? "";
  row.insertBefore(from, sorter);
  if (viewport !== "1024x768") return;
  const disclosure = create("button");
  disclosure.setAttribute("type", "button");
  disclosure.setAttribute("data-fp-filters-btn", "1");
  disclosure.setAttribute("aria-controls", "fp-filters");
  disclosure.setAttribute("aria-expanded", "false");
  disclosure.append(document.createTextNode("Filters"));
  row.append(disclosure);
  const group = create("div");
  group.setAttribute("id", "fp-filters");
  group.setAttribute("data-fp-filters", "1");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Filters");
  row.parentElement.insertBefore(group, row.nextElementSibling ?? null);
  const thumbnails = usage.parentElement;
  group.append(logger, label, from, usage);
  thumbnails.setAttribute("data-fp-thumbs", "1");
  row.parentElement.insertBefore(thumbnails, row);
  group.setAttribute("data-z40-hidden", "");
}

// Keep the same select node while the catalog settles. Rebuild only when
// the authorized option inventory changes (including roster name changes).
export function updateLibraryOptions(element, options, filters, document) {
  for (const [key, marker, fixed] of [["logger", "data-fp-logger", 1], ["label", "data-fp-label", 1], ["from", "data-fp-from", 2]]) {
    const select = element.querySelector("[" + marker + "]");
    if (!select) continue;
    const entries = options[key];
    const signature = JSON.stringify(entries);
    if (select.getAttribute("data-z40-options") !== signature) {
      for (const option of [...select.children].slice(fixed)) option.remove();
      for (const [value, name] of entries) {
        const option = document.createElementNS("http://www.w3.org/1999/xhtml", "option");
        option.setAttribute("value", value);
        option.append(document.createTextNode(name));
        select.append(option);
      }
      select.setAttribute("data-z40-options", signature);
    }
    select.value = entries.some(([value]) => value === filters[key]) || (key === "from" && filters.from === "this") ? filters[key] : "";
  }
}

export function renderSidePanelHeader(document, viewport, template, title) {
  const root = template.variants[viewport].tree;
  const values = {};
  const close = marker(values, root, "data-cmt-side-close");
  attr(values, close, "aria-label", "Close the sidebar. Drafts are kept.");
  text(values, close, "✕");
  text(values, one(children(root).filter(node => node.tag === "span"), "title"), title);
  const element = template.instantiate(document, viewport, values);
  // Library and Stash share the Z40 header lift; Comments retains its own paint.
  if (title === "Library" || title === "Stash") {
    element.querySelectorAll("button")[0].setAttribute("data-z40-side-close", "1");
  }
  return element;
}

export function renderLibraryHeader(document, viewport, template) {
  return renderSidePanelHeader(document, viewport, template, "Library");
}

export function renderLibraryList(document, viewport, template, label) {
  const root = template.variants[viewport].tree;
  const values = {};
  attr(values, root, "aria-label", label);
  attr(values, root, "data-q30list", "1");
  return template.instantiate(document, viewport, values);
}
