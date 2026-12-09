// Bind only approved static Library chrome. A saved Script's placements do not
// establish the catalog, its count, loggers, labels, or access state.
import * as sideHeader from "./z40-library-header.generated.js";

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

function disableButton(button) {
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("disabled", "");
  button.tabIndex = -1;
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

export function renderLibraryControls(document, viewport, template) {
  const root = template.variants[viewport].tree;
  const values = {};
  controlGroup(values, root, "data-q30kind", [["all", "All"], ["footage", "Footage"], ["quotes", "Quotes"]], "Show", "data-q30kinds");
  controlGroup(values, root, "data-fp-use", [["all", "All"], ["unused", "Unused"], ["used", "Used"]], "Usage");

  const search = marker(values, root, "data-fp-q");
  attr(values, search, "value", "");
  attr(values, search, "placeholder", "Search titles, transcripts, quotes, speakers, sources");
  attr(values, search, "aria-label", "Search the library: clip titles and transcripts, quote text, speakers and source titles");

  const short = marker(values, root, "data-fp-short");
  marker(values, short, "data-fp-shortcb");
  const spans = children(short).filter(node => node.tag === "span");
  if (spans.length !== 2) throw new Error("Unexpected Library transcript label");
  text(values, spans[0], "Short transcripts");
  // There is no browser preference read/write in this draft. Do not claim
  // that this default came from a saved browser preference.
  text(values, spans[1], "· read-only draft");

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
  attr(values, sort, "value", "new");
  attr(values, sort, "aria-label", "Sort footage");
  const options = children(sort);
  const sorts = [["new", "Newest logged first"], ["old", "Oldest logged first"], ["title", "Title A–Z"]];
  if (options.length !== sorts.length) throw new Error("Unexpected Library sort inventory");
  options.forEach((option, index) => {
    attr(values, option, "value", sorts[index][0]);
    text(values, option, sorts[index][1]);
  });

  const slider = marker(values, root, "data-fp-thumb");
  attr(values, slider, "value", "40");
  attr(values, slider, "aria-label", "Footage panel thumbnail size, percent");
  const sliderLabel = one(walk(root).filter(node => children(node).includes(slider)), "thumbnail label");
  attr(values, sliderLabel, "title", "Thumbnail size in this panel. 0% shows titles only.");
  text(values, one(children(sliderLabel).filter(node => node.tag === "span"), "thumbnail text"), "Thumbnails");

  text(values, marker(values, root, "data-fp-count"), "Library count unavailable");
  const element = buildControls(document, viewport, template, root, values, dynamic);

  // The generic lift strips input types/ranges and the radiogroup role. Restore
  // their static design semantics; none of these controls performs an action.
  const input = element.querySelector("[data-fp-q]");
  input.type = "search";
  input.value = "";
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
  element.querySelector("[data-fp-sort]").value = "new";
  element.querySelector("[data-q30kinds]").setAttribute("role", "radiogroup");
  element.querySelector("[data-fp-use]").parentElement.setAttribute("role", "radiogroup");
  for (const key of ["data-q30kind", "data-fp-use"]) {
    for (const button of element.querySelectorAll("[" + key + "]")) {
      button.setAttribute("aria-checked", String(button.getAttribute(key) === "all"));
      disableButton(button);
    }
  }
  for (const control of element.querySelectorAll("input, select")) control.setAttribute("disabled", "");
  return element;
}

// The S03 sidebar has one lifted header, regardless of the selected body.
// Counts remain in each body's own saved-data controls and list.
export function renderSidePanelHeader(document, viewport, title) {
  if (!["Library", "Stash", "Comments"].includes(title)) throw new Error("Invalid sidebar title");
  const root = sideHeader.variants[viewport].tree;
  const values = {};
  const close = marker(values, root, "data-cmt-side-close");
  attr(values, close, "aria-label", "Close the sidebar. Drafts are kept.");
  text(values, close, "✕");
  text(values, one(children(root).filter(node => node.tag === "span"), "title"), title);
  const element = sideHeader.instantiate(document, viewport, values);
  const button = one([...element.querySelectorAll("button")], "header close");
  disableButton(button);
  return element;
}

export function renderLibraryList(document, viewport, template, label) {
  const root = template.variants[viewport].tree;
  const values = {};
  attr(values, root, "aria-label", label);
  attr(values, root, "data-q30list", "1");
  return template.instantiate(document, viewport, values);
}
