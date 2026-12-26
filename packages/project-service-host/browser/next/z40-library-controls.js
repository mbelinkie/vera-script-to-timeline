import { debt, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { initialFilters, SORTS } from "./z40-library-filter.js";

export const COUNT_UNAVAILABLE = "Library count unavailable";
// Bind the Library's filter chrome (S03 r30, carried in r36). Show, search,
// Sort and Usage are wired by z40-library.js; Short transcripts, Logged by,
// Label, Thumbnails and Close look as designed and are marked unwired: they
// say "Not available yet" on hover or focus (z40-library.css) and do nothing.
// The catalog has no loggers or labels yet, so those selects hold only "Any".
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

// Not disabled: a disabled control renders differently from the design and
// cannot take focus. As in Z11, nothing else about it changes (the gate
// compares aria too); z40-library.js keeps its value from changing.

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

export function renderLibraryControls(document, viewport, template, filters = initialFilters()) {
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
  checkbox.checked = false;
  const range = element.querySelector("[data-fp-thumb]");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.step = "5";
  range.value = "40";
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
  for (const control of [checkbox, range, element.querySelector("[data-fp-logger]"), element.querySelector("[data-fp-label]")]) {
    markUnavailable(control, "data-z40-unwired", controlDescriptor(control, {
      "data-fp-shortcb": debt("library.filter.short-transcripts"),
      "data-fp-thumb": debt("library.filter.thumbnail-size"),
      "data-fp-logger": debt("library.filter.logged-by"),
      "data-fp-label": debt("library.filter.label")
    }));
  }
  // A select or input draws no ::after; its wrapper carries the note.
  element.querySelector("[data-fp-short]").setAttribute("data-z40-note", "");
  range.parentElement.setAttribute("data-z40-note", "");
  element.querySelector("[data-fp-logger]").parentElement.setAttribute("data-z40-note-select", "");
  return element;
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
