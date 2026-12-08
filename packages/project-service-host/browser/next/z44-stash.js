import * as populated from "./z44-stash-populated.generated.js";
import * as empty from "./z44-stash-empty.generated.js";
import { row2Selected } from "./z11-row2-data.js";
import { projectZ44, stashBreakdown, clipPresentation } from "./z44-stash-model.js";

export function z44Template(savedProject, requested) {
  if (!savedProject?.head?.document ||
      !["producer", "editor"].includes(savedProject.headerContext?.role) ||
      row2Selected(savedProject.headerContext?.role, requested) !== "stash") return null;
  const projection = projectZ44(savedProject.head.document);
  if (!projection) return null;
  return projection.count === 0 ? empty : populated;
}

// Lifted subtrees are scoped by their original family root and viewport. These
// helpers use captured semantic attributes rather than any prototype item IDs.
export function z44Elements(node) {
  return [node, ...(node.children ?? []).filter(child => child.tag).flatMap(z44Elements)];
}

export function z44Part(template, viewport, marker) {
  const matches = z44Elements(template.variants[viewport].tree).filter(node => Object.hasOwn(node.attrs ?? {}, marker));
  if (matches.length !== 1) throw Error("Expected one Stash template part: " + marker);
  return matches[0];
}

const staticMarkerValues = new Set(["data-cmt-stash", "data-stashctl", "data-breakdown", "data-addsplit",
  "data-addnote", "data-addnotemenu", "data-addsec", "data-hidedone", "data-strel", "data-empty", "data-tree"]);
const controlText = {
  "data-addnote": "Add note",
  "data-addnotemenu": "▾",
  "data-addsec": "Add section",
};
const sliderLabel = "Stash text size, 100 percent on top of the Authoring size";

// Static chrome is bound here. Each requested attribute/text slot must
// be explicitly understood; unknown slots fail instead of using design data.
function chromeBindings(node, breakdown, shallow = false) {
  const result = {};
  function visit(element, inherited = null, labelKind = null) {
    const marker = Object.keys(element.attrs ?? {}).find(key => staticMarkerValues.has(key)) ?? inherited;
    const markers = z44Elements(element).flatMap(child => Object.keys(child.attrs ?? {}));
    const label = element.tag === "label" ?
      (markers.includes("data-hidedone") ? "hide" : markers.includes("data-strel") ? "size" : null) : labelKind;
    for (const [key, value] of Object.entries(element.attrs ?? {})) {
      if (typeof value === "string") continue;
      let bound;
      if (staticMarkerValues.has(key)) bound = "1";
      else if (key === "aria-label" && marker === "data-addnotemenu") bound = "More ways to add";
      else if (key === "aria-haspopup" && marker === "data-addnotemenu") bound = "menu";
      else if (key === "aria-label" && marker === "data-strel") bound = sliderLabel;
      else if (key === "value" && marker === "data-strel") bound = "100";
      else if (key === "title" && label === "size") bound = "Stash text size, on top of the Authoring size.";
      else if (key === "aria-label" && marker === "data-tree") bound = "Stash items";
      else if (key === "role" && marker === "data-tree") bound = "tree";
      else throw Error("Unknown Stash chrome attribute: " + value.slot);
      result[value.slot] = bound;
    }
    if (shallow && element === node) return;
    for (const child of element.children ?? []) {
      if (child.tag) visit(child, marker, label);
      else if (child.slot) {
        let value;
        if (marker === "data-breakdown") value = breakdown;
        else if (Object.hasOwn(controlText, marker)) value = controlText[marker];
        else if (label === "hide") value = "Hide completed";
        else if (label === "size") value = "Aa";
        else if (marker === "data-empty") {
          const children = node.children.filter(item => item.tag);
          const first = children[0];
          value = element === first ? "Stash is empty" :
            "Add a note, add a logged Research clip with Add clip, or stash a script row from its ⋯.";
        } else throw Error("Unknown Stash chrome text: " + child.slot);
        result[child.slot] = value;
      }
    }
  }
  visit(node);
  return result;
}

export function z44ChromePart(document, template, viewport, marker, breakdown, shallow = false) {
  const part = z44Part(template, viewport, marker);
  return template.instantiate(document, viewport, chromeBindings(part, breakdown, shallow), { path: part.path, shallow });
}

export function z44Inert(root) {
  for (const button of root.querySelectorAll("button")) {
    button.setAttribute("type", "button");
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("tabindex", "-1");
    button.removeAttribute("aria-controls");
    button.removeAttribute("aria-haspopup");
  }
  for (const input of root.querySelectorAll("input")) {
    input.setAttribute("disabled", "");
    input.setAttribute("tabindex", "-1");
    if (input.hasAttribute("data-hidedone")) {
      input.setAttribute("type", "checkbox");
      input.checked = false;
    } else if (input.hasAttribute("data-strel")) {
      input.setAttribute("type", "range");
      input.setAttribute("min", "80");
      input.setAttribute("max", "200");
      input.setAttribute("step", "5");
      input.value = "100";
    }
  }
  return root;
}

// Paths are the reusable settled family shapes, not saved row indexes. Every
// value below is static chrome or supplied from a saved entry.
const paths = {
  top: "0.1.0", section: "0.1.1", emptySection: "0.1.2",
  header: "0.1.1.0", footer: "0.1.1.6", emptyMessage: "0.1.2.1",
  note: "0.1.0.1", parent: "0.1.1.2", nestedLeaf: "0.1.1.3", rootClip: "0.1.1.5",
  attached: "0.1.1.1", clip: "0.1.1.4",
};
const partAt = (viewport, path) => {
  const node = z44Elements(populated.variants[viewport].tree).find(node => node.path === path);
  if (!node) throw Error("Missing captured Stash path " + path);
  return node;
};
const markerOf = node => Object.keys(node.attrs ?? {}).find(key => key.startsWith("data-"));
function part(document, viewport, path, bind, shallow = false) {
  const node = partAt(viewport, path), values = {};
  function visit(element, inherited) {
    const marker = markerOf(element) ?? inherited;
    for (const [key, value] of Object.entries(element.attrs ?? {})) {
      if (typeof value !== "string") values[value.slot] = String(bind(key, marker, element.path));
    }
    if (shallow && element === node) return;
    for (const child of element.children ?? []) {
      if (child.tag) visit(child, marker);
      else if (child.slot) values[child.slot] = String(bind("text", marker, child.slot.split(":")[0]));
    }
  }
  visit(node);
  return populated.instantiate(document, viewport, values, { path, shallow });
}

function sectionPart(document, viewport, path, section, shallow = false) {
  const id = section.id ?? "_top";
  const count = section.entries.length + section.entries.filter(entry => entry.attachment).length +
    section.research.length + section.entries.reduce((n, entry) => n + entry.research.length, 0);
  return part(document, viewport, path, (key, marker, nodePath) => {
    if (key.startsWith("data-")) return id;
    if (key === "aria-haspopup") return "menu";
    if (key === "aria-label") return marker === "data-secmorest" ? "More section actions: " + section.title : section.title;
    if (key === "text") {
      if (marker === "data-sechead") return nodePath.endsWith(".0.0.0.0") ? "▾" : nodePath.endsWith(".0.2.0.0") ? count : section.title;
      if (marker === "data-secmorest") return "⋯";
      if (marker === "data-secnote") return "+ Note";
      if (marker === "data-secclip") return "+ Clip";
      if (path === paths.emptyMessage) return "No items in this section";
    }
    throw Error("Unknown Stash section binding: " + key + " " + marker + " " + nodePath);
  }, shallow);
}

function entryPart(document, viewport, path, entry, shallow = false) {
  const clip = entry.kind === "clip" ? clipPresentation(entry.row) : entry.attachment;
  return part(document, viewport, path, (key, marker, nodePath) => {
    if (key === "data-kind") return entry.kind;
    if (key.startsWith("data-")) return entry.rowId;
    if (key === "aria-level") return entry.depth + 1;
    if (key === "aria-haspopup") return "menu";
    if (key === "title" || key === "aria-label") {
      if (marker === "data-done") return (entry.completed ? "Mark incomplete: " : "Mark complete: ") + entry.label;
      if (marker === "data-more") return "More actions: " + entry.label;
      if (marker === "data-chev") return "Collapse: " + entry.label;
      if (["data-foot", "data-footthumb", "data-foottitle"].includes(marker)) return clip?.label ?? "Saved clip";
      return entry.label;
    }
    if (key === "text") {
      if (marker === "data-more") return "⋯";
      if (marker === "data-chev") return "▾";
      if (marker === "data-open") return entry.label;
      if (marker === "data-clipopen" || marker === "data-foottitle") return nodePath.endsWith(".1.0.0") ? clip?.duration ?? "" : clip?.label ?? "";
    }
    throw Error("Unknown Stash entry binding: " + key + " " + marker + " " + nodePath);
  }, shallow);
}

function researchNode(document, saved) {
  // No quote/still/audio sample shape exists in the locked Stash states.
  // Preserve the real saved content in a plain, explicitly typed read-only item.
  const node = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
  node.setAttribute("data-z44-research-id", saved.id);
  node.setAttribute("data-z44-research-kind", saved.kind);
  node.append(document.createTextNode([saved.type, saved.label, saved.detail].filter(Boolean).join(" · ")));
  return node;
}
function renderEntry(document, viewport, entry) {
  // Root indentation and content/checklist appearance are independent.
  // The locked states capture levels 1–3. Preserve deeper semantic levels,
  // using the deepest captured spacing instead of inventing design values.
  const rootShape = entry.depth >= 2 ? paths.nestedLeaf :
    entry.depth === 1 ? paths.parent : entry.kind === "clip" ? paths.rootClip :
    entry.attachment ? paths.attached : paths.note;
  const contentShape = entry.kind === "clip" ? paths.clip :
    entry.attachment ? paths.attached : entry.completed ? paths.parent : paths.note;
  const node = entryPart(document, viewport, rootShape, entry, true);
  node.setAttribute("role", "treeitem");
  node.setAttribute("aria-level", String(entry.depth + 1));
  node.setAttribute("aria-label", entry.label);
  node.setAttribute("data-z44-parent", entry.parentRowId ?? "");
  if (entry.hasChildren) node.setAttribute("aria-expanded", "true");
  else node.removeAttribute("aria-expanded");
  if (entry.groupId) {
    node.setAttribute("data-z44-group-id", entry.groupId);
    node.setAttribute("data-z44-group-size", String(entry.groupSize));
  }
  const shapeNode = partAt(viewport, contentShape);
  const [, , box, more] = shapeNode.children.filter(child => child.tag);
  const check = partAt(viewport, entry.kind !== "note" ? paths.clip : entry.completed ? paths.parent : paths.note)
    .children.filter(child => child.tag)[1];
  const actualChev = entry.hasChildren ? partAt(viewport, paths.parent).children.find(child => child.tag) :
    partAt(viewport, paths.note).children.find(child => child.tag);
  node.append(entryPart(document, viewport, actualChev.path, entry));
  const checkbox = entryPart(document, viewport, check.path, entry);
  checkbox.setAttribute("type", "checkbox");
  checkbox.checked = entry.completed;
  if (entry.kind !== "note") checkbox.setAttribute("aria-hidden", "true");
  node.append(checkbox);
  const content = entryPart(document, viewport, box.path, entry, true);
  for (const child of box.children.filter(child => child.tag)) {
    const marker = markerOf(child);
    if (marker === "data-by") continue; // No proven display-name/date pair for the note in the receipt.
    const path = marker === "data-open" && entry.completed
      ? paths.parent + ".2.0" : child.path;
    content.append(entryPart(document, viewport, path, entry));
  }
  if (entry.kind === "row") {
    content.setAttribute("data-z44-saved-row", "1");
    content.append(document.createTextNode(entry.groupId ? "Saved group row" : "Saved row"));
  }
  for (const saved of entry.research) content.append(researchNode(document, saved));
  node.append(content, entryPart(document, viewport, more.path, entry));
  return node;
}

export function renderZ44Shell(document, viewport, savedProject, template) {
  const projection = projectZ44(savedProject.head.document);
  if (!projection) throw Error("Invalid saved Stash projection");
  const breakdown = stashBreakdown(projection);
  const root = z44ChromePart(document, template, viewport, "data-cmt-stash", breakdown, true);
  root.append(z44ChromePart(document, template, viewport, "data-stashctl", breakdown));
  if (!projection.count) root.append(z44ChromePart(document, template, viewport, "data-empty", breakdown));
  const tree = z44ChromePart(document, template, viewport, "data-tree", breakdown, true);
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Stash items");
  root.append(tree);
  for (const [index, section] of projection.sections.entries()) {
    if (section.id === null && !section.entries.length && !section.research.length) continue;
    const noItems = !section.entries.length && !section.research.length;
    const group = sectionPart(document, viewport, section.id === null ? paths.top :
      noItems ? paths.emptySection : paths.section, section, true);
    group.setAttribute("data-z44-section-index", String(index));
    group.setAttribute("role", "group");
    if (section.id !== null) group.append(sectionPart(document, viewport, paths.header, section));
    let groupNode, previousGroup;
    for (const entry of section.entries) {
      if (!entry.groupId) {
        group.append(renderEntry(document, viewport, entry));
        previousGroup = null;
        continue;
      }
      if (entry.groupId !== previousGroup) {
        groupNode = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
        groupNode.setAttribute("role", "group");
        groupNode.setAttribute("data-z44-group", entry.groupId);
        groupNode.setAttribute("aria-label", "Saved group · " + entry.groupSize + " rows");
        groupNode.append(document.createTextNode("Saved group · " + entry.groupSize + " rows"));
        group.append(groupNode);
      }
      groupNode.append(renderEntry(document, viewport, entry));
      previousGroup = entry.groupId;
    }
    for (const saved of section.research) group.append(researchNode(document, saved));
    if (section.id !== null) {
      if (noItems) group.append(sectionPart(document, viewport, paths.emptyMessage, section));
      group.append(sectionPart(document, viewport, paths.footer, section));
    }
    tree.append(group);
  }
  return z44Inert(root);
}
