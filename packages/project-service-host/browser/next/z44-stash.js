import * as populated from "./z44-stash-populated.generated.js";
import * as empty from "./z44-stash-empty.generated.js";
import { row2Selected, savedStashCount } from "./z11-row2-data.js";

export function z44Template(savedProject, requested) {
  if (!savedProject?.head?.document ||
      row2Selected(savedProject.headerContext?.role, requested) !== "stash") return null;
  const count = savedStashCount(savedProject.head.document);
  if (count === null) return null;
  return count === 0 ? empty : populated;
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

// Only phase-one chrome is bound here. Each requested attribute/text slot must
// be explicitly understood; unknown slots fail instead of using design data.
function chromeBindings(node, count, shallow = false) {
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
        if (marker === "data-breakdown") value = count === 0 ? "Nothing in Stash" : count + (count === 1 ? " item" : " items");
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

export function z44ChromePart(document, template, viewport, marker, count, shallow = false) {
  const part = z44Part(template, viewport, marker);
  return template.instantiate(document, viewport, chromeBindings(part, count, shallow), { path: part.path, shallow });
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

// Phase one owns only the shell, controls and actual empty-state presentation.
// Phase two fills the populated tree from the saved projection, never sample rows.
export function renderZ44Shell(document, viewport, savedProject, template) {
  const count = savedStashCount(savedProject.head.document);
  const root = z44ChromePart(document, template, viewport, "data-cmt-stash", count, true);
  const controls = z44ChromePart(document, template, viewport, "data-stashctl", count);
  root.append(controls);
  if (count === 0) root.append(z44ChromePart(document, template, viewport, "data-empty", count));
  const tree = z44ChromePart(document, template, viewport, "data-tree", count, true);
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Stash items");
  root.append(tree);
  return z44Inert(root);
}
