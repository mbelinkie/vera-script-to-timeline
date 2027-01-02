import { renderPendingStash, renderStashDrop, sortingStashWritable } from "./z56-pending-stash.js";
import { debt, condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { wireStashSize } from "./view-preferences.js";
import { sourceSection, stashPreviewEntryRow, stashPreviewIdentity } from "./z57-placement-model.js";
import * as populated from "./z44-stash-populated.generated.js";
import * as empty from "./z44-stash-empty.generated.js";
import { row2Selected, row2Tab } from "./z11-row2-data.js";
import { approximateTimesMark, rowHasApproximateTimes } from "./approximate-times.js";
import { projectZ44, stashBreakdown, stashName, clipPresentation, visibleZ44Entries, missingStashOriginal } from "./z44-stash-model.js";

export function z44Template(savedProject, requested) {
  if (!savedProject?.head?.document ||
      row2Tab(row2Selected(savedProject.headerContext?.role, requested)) !== "stash") return null;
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
const sizeTitle = "Stash text size, on top of the Authoring size. Double-click resets.";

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
      else if (key === "title" && label === "size") bound = sizeTitle;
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

// Unwired controls keep r36's look,
// semantics and focus order, says "Not available yet" on hover or keyboard focus
// (z44-stash.css) and changes nothing: no toggle or menu.
const keep = event => { if (event.key !== "Tab") event.preventDefault(); };
const stop = event => event.preventDefault();
export function z44Inert(root, writable = false, checklist = null) {
  const canComplete = Boolean(writable && checklist?.complete);
  const canFilter = Boolean(checklist?.setHideCompleted);
  root.setAttribute("data-audit-stash-completion", String(canComplete));
  root.setAttribute("data-audit-stash-filter", String(canFilter));
  root.setAttribute("data-audit-stash-writable", String(!!writable));
  for (const control of [...root.querySelectorAll("button"), ...root.querySelectorAll("input")]) {
    if (control.hasAttribute("data-strel")) continue;
    if ((canComplete && control.hasAttribute("data-done")) ||
        (canFilter && control.hasAttribute("data-hidedone"))) {
      control.removeAttribute("disabled");
      continue;
    }
    if (control.hasAttribute("data-z44-readonly-content")) continue;
    if (writable && control.hasAttribute("data-z44-recovery-wired")) continue;
    control.removeAttribute("disabled");
    if (control.hasAttribute("data-z44-group-fold") || control.hasAttribute("data-z44-section-fold") ||
        control.hasAttribute("data-z44-note-fold")) {
      control.setAttribute("type", "button");
      continue;
    }
    if (control.hasAttribute("data-clipopen") || control.hasAttribute("data-footthumb") ||
        control.hasAttribute("data-foottitle")) {
      control.setAttribute("type", "button");
      if (writable && control.hasAttribute("data-z44-preview-identity")) continue;
      const reason = writable ? "This saved clip has no verified Research version." :
        "Clip preview is unavailable in this read-only session.";
      control.setAttribute("disabled", "");
      control.setAttribute("data-z44-readonly-content", "");
      control.setAttribute("title", reason);
      control.setAttribute("aria-description", reason);
      continue;
    }
    if (writable && ["data-open", "data-more", "data-addnote", "data-addnotemenu", "data-addsec", "data-secmorest", "data-secnote", "data-secclip"].some(marker => control.hasAttribute(marker))) {
      control.setAttribute("type", "button");
      if (control.hasAttribute("data-more") || control.hasAttribute("data-addnotemenu") || control.hasAttribute("data-secmorest")) control.setAttribute("aria-expanded", "false");
      continue;
    }
    markUnavailable(control, "data-z44-unwired", controlDescriptor(control, {
      "data-addnote": debt("stash.add-note"),
      "data-addnotemenu": debt("stash.add-menu"),
      "data-addsec": condition("stash.add-section.read-only"),
      "data-hidedone": condition("stash.hide-completed.no-controller"),
      "data-done": condition("stash.complete-item.no-controller"),
      "data-open": condition("stash.edit-item.read-only"),
      "data-more": condition("stash.item-menu.read-only"),
      "data-sechead": condition("stash.section-fold.no-controller"),
      "data-secmorest": condition("stash.section-menu.read-only"),
      "data-chev": condition("stash.note-fold.no-controller"),
      // Recovery buttons are inert only in read-only views or when their
      // respective Find/Replace action is not wired by the recovery controller.
      "data-stfind": condition("stash.find-source.unavailable"),
      "data-streplace": condition("stash.replace-source.unavailable"),
      "data-secnote": debt("stash.section-add-note"),
      "data-secclip": debt("stash.section-add-clip")
    }));
    if (control.localName === "button") control.setAttribute("type", "button");
    control.addEventListener("click", stop);
    if (control.localName === "input") {
      control.addEventListener("keydown", keep);
      control.addEventListener("pointerdown", stop);
      control.addEventListener("mousedown", stop);
    }
  }
  // The wrapper's inherited tooltip must not promise an unavailable action.
  for (const foot of root.querySelectorAll("[data-foot]")) {
    const thumb = foot.querySelectorAll("[data-footthumb]")[0];
    if (thumb?.hasAttribute("disabled")) foot.setAttribute("title", thumb.getAttribute("title"));
  }
  for (const input of root.querySelectorAll("input")) {
    if (input.hasAttribute("data-strel")) continue;
    input.setAttribute("type", "checkbox");
  }
  return root;
}

// The captured r36 shapes. Paths name a family shape (depth, children, kind),
// never a saved item; every value bound below is static r36 chrome or comes
// from a saved entry.
const paths = {
  top: "0.1.0", section: "0.1.1", emptySection: "0.1.2",
  header: "0.1.1.0", footer: "0.1.1.6", emptyFooter: "0.1.2.2", emptyMessage: "0.1.2.1",
  // Item rows by depth (0, 1, 2+) and whether they hold children. r36 indents and
  // draws guides by min(depth, 2), so deeper items look like depth 2.
  row: { "0": "0.1.0.1", "0+": "0.1.1.1", "1": "0.1.1.4", "1+": "0.1.1.2", "2": "0.1.1.3", "2+": "0.1.1.3" },
  clipRow: { "0": "0.1.1.5" },
  chev: "0.1.1.1.0", noChev: "0.1.0.1.0", done: "0.1.0.1.1", more: "0.1.0.1.3",
  box: "0.1.0.1.2", footBox: "0.1.1.1.2", clipBox: "0.1.1.5.2",
  open: "0.1.0.1.2.0", openDone: "0.1.1.2.2.0", foot: "0.1.1.1.2.1",
  // A clip starts with r36's "No thumbnail" shape until a verified picture arrives.
  missing: "0.1.1.5.2.0.1.2", recovery: "0.1.1.5.2.1", clip: "0.1.1.5.2.0", clipPicture: "0.1.1.4.2.0.0",
};
const partAt = (viewport, path) => {
  const node = z44Elements(populated.variants[viewport].tree).find(node => node.path === path);
  if (!node) throw Error("Missing captured Stash path " + path);
  return node;
};
const markerOf = node => Object.keys(node.attrs ?? {}).find(key => key.startsWith("data-"));
function part(document, viewport, path, bind, { shallow = false, skip = () => false } = {}) {
  const node = partAt(viewport, path), values = {};
  // A skipped part is built with empty slots and removed below, never filled.
  function visit(element, inherited, skipped = false) {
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
  visit(node);
  const built = populated.instantiate(document, viewport, values, { path, shallow });
  for (const child of [...built.querySelectorAll("[data-df-node]")]) {
    const captured = z44Elements(node).find(item => item.path === child.getAttribute("data-df-node"));
    if (captured && skip(captured)) child.remove();
  }
  return built;
}

const quoted = text => "“" + text + "”";
function sectionPart(document, viewport, path, section, options, collapsed = false) {
  const id = section.id ?? "_top";
  return part(document, viewport, path, (key, marker, nodePath) => {
    if (key.startsWith("data-")) return id;
    if (key === "aria-haspopup") return "menu";
    if (key === "aria-label") {
      if (marker === "data-secmorest") return "Section actions for " + quoted(section.title) + ": Rename, Delete section";
      if (marker === "data-sechead") return (collapsed ? "Expand section " : "Collapse section ") + section.title + ", " + section.count + " items";
      return section.id === null ? "Top of Stash" : "Section " + section.title;
    }
    if (key === "text") {
      if (marker === "data-sechead") return nodePath.endsWith(".0.0.0.0") ? (collapsed ? "▸" : "▾") : nodePath.endsWith(".0.2.0.0") ? section.count : section.title;
      if (marker === "data-secmorest") return "⋯";
      if (marker === "data-secnote") return "+ Note";
      if (marker === "data-secclip") return "+ Clip";
      if (nodePath.startsWith(paths.emptyMessage)) return "No items yet. Drag items here, or use + Note.";
    }
    throw Error("Unknown Stash section binding: " + key + " " + marker + " " + nodePath);
  }, options);
}

// r36 stVals `item`: the labels of one saved Stash item.
function itemLabels(entry) {
  const name = stashName(entry, 80), foot = entry.attachment;
  const what = entry.kind === "note" ? "note " : entry.kind === "clip" ? "clip " : "saved row ";
  return {
    aria: entry.kind === "note" ? "Note: " + name + (foot ? ". With footage " + foot.title : "") :
      entry.kind === "clip" ? "Clip: " + clipPresentation(entry.row).title : "Saved row: " + name,
    chev: "Collapse items under " + quoted(name),
    done: (entry.completed ? "Completed: " : "Not completed: ") + stashName(entry, 50),
    more: "Actions for " + what + quoted(stashName(entry, 40)),
    row: (entry.groupId ? "Saved group row · " : "Saved row · ") + name,
  };
}

function entryPart(document, viewport, path, entry, options) {
  const labels = itemLabels(entry);
  const clip = entry.kind === "clip" ? clipPresentation(entry.row) : entry.attachment;
  return part(document, viewport, path, (key, marker, nodePath) => {
    if (key === "data-kind") return entry.kind;
    if (key.startsWith("data-")) return entry.rowId;
    if (key === "aria-level") return entry.depth + 1;
    if (key === "aria-haspopup") return "menu";
    if (key === "title") {
      if (marker === "data-open") return entry.kind === "row" ? "Edit row" : "Edit note"; // r36 data-rowopen
      if (marker === "data-foot") return "Attached footage. Open it to preview.";
    }
    if (key === "aria-label") {
      if (marker === "data-strec") return "Recover this clip";
      if (marker === "data-sitem") return labels.aria;
      if (marker === "data-done") return labels.done;
      if (marker === "data-more") return labels.more;
      if (marker === "data-chev") return labels.chev;
      if (marker === "data-footthumb") return "Open the attached footage " + clip.title + " in the clip player";
      if (marker === "data-clipopen") return "Open the clip " + clip.title + " in the clip player";
    }
    if (key === "text") {
      if (marker === "data-unavail") return "Source unavailable";
      if (marker === "data-stfind") return "Find original…";
      if (marker === "data-streplace") return "Replace…";
      if (marker === "data-more") return "⋯";
      if (marker === "data-chev") return "▾";
      if (marker === "data-open") return entry.kind === "row" ? labels.row : entry.row.text ?? "";
      if (nodePath === paths.clip + ".0.0.0") return "No thumbnail";
      if (marker === "data-clipopen" || marker === "data-foottitle") return nodePath.endsWith(".1.1.0.0") ? clip.duration : clip.title;
    }
    throw Error("Unknown Stash entry binding: " + key + " " + marker + " " + nodePath);
  }, options);
}

function researchNode(document, saved) {
  // No quote/still/audio sample shape exists in the locked Stash states.
  // Preserve the real saved content in a plain, explicitly typed item; the placement controller owns actions.
  const node = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
  node.setAttribute("data-z44-research-id", saved.id);
  node.setAttribute("data-z44-research-kind", saved.kind);
  node.append(document.createTextNode([saved.type, saved.label, saved.detail].filter(Boolean).join(" · ")));
  return node;
}

// The saved receipt holds no adder or date for a Stash item, so r36's "@name date"
// line (data-by) is left out rather than invented.
const noAttribution = node => Object.hasOwn(node.attrs ?? {}, "data-by") ||
  Object.hasOwn(node.attrs ?? {}, "data-unavail");

function markPreview(control, entry, kind) {
  const row = stashPreviewEntryRow(entry, kind);
  if (!row) return;
  control.setAttribute("data-z44-preview-row", row.id);
  control.setAttribute("data-z44-preview-identity", stashPreviewIdentity(row));
}

function renderEntry(document, viewport, entry, model, fold = null, complete = null, recovery = null) {
  const shape = String(Math.min(entry.depth, 2)) + (entry.hasChildren ? "+" : "");
  const node = entryPart(document, viewport,
    (entry.kind === "clip" && paths.clipRow[shape]) || paths.row[shape], entry, { shallow: true });
  node.setAttribute("role", "treeitem"); // r36's role; the lift does not carry role attributes.
  node.setAttribute("data-z44-parent", entry.parentRowId ?? "");
  if (entry.hasChildren) node.setAttribute("aria-expanded", String(!(fold?.kind === "note" && fold.collapsed)));
  else node.removeAttribute("aria-expanded");
  if (entry.groupId) {
    node.setAttribute("data-z44-group-id", entry.groupId);
    node.setAttribute("data-z44-group-size", String(entry.groupSize));
  }
  const chevron = entryPart(document, viewport, fold || entry.hasChildren ? paths.chev : paths.noChev, entry);
  if (fold) {
    const noteFold = fold.kind === "note";
    const id = noteFold ? entry.rowId : entry.groupId;
    chevron.setAttribute(noteFold ? "data-z44-note-fold" : "data-z44-group-fold", id);
    chevron.setAttribute("aria-expanded", String(!fold.collapsed));
    chevron.setAttribute("aria-label", (fold.collapsed ? "Expand" : "Collapse") +
      (noteFold ? " items under " + quoted(stashName(entry, 80)) : " saved group"));
    chevron.textContent = fold.collapsed ? "▸" : "▾";
    chevron.addEventListener("click", () => fold.toggle(id));
  }
  node.append(chevron);
  if (entry.completed) node.setAttribute("data-z44-completed", "");
  // The approved checklist applies to notes and standalone clips, not saved rows/groups.
  if (entry.kind !== "row") {
    const checkbox = entryPart(document, viewport, paths.done, entry);
    checkbox.checked = entry.completed;
    if (complete) checkbox.addEventListener("change", () => {
      const next = checkbox.checked;
      // Display the acknowledged saved value until the writer redraws.
      checkbox.checked = entry.completed;
      if (next !== entry.completed) void complete(entry, next);
    });
    node.append(checkbox);
  }
  let content;
  if (entry.kind === "clip") {
    content = entryPart(document, viewport, paths.clipBox, entry, { shallow: true });
    const clip = entryPart(document, viewport, paths.clip, entry, { skip: noAttribution });
    clip.querySelectorAll("[aria-hidden]")[0].setAttribute("data-z44-picture-row", entry.rowId);
    markPreview(clip, entry, "clip");
    content.append(clip);
    if (clipPresentation(entry.row).approximateTimes) content.append(approximateTimesMark(document));
  } else {
    content = entryPart(document, viewport, entry.attachment ? paths.footBox : paths.box, entry, { shallow: true });
    // r36 draws saved rows and groups (ROW badge) with no captured sample. A row's
    // short name goes in the note's own text element, which carries r36's item colour.
    content.append(entryPart(document, viewport, entry.completed ? paths.openDone : paths.open, entry));
    if (entry.attachment) {
      const foot = entryPart(document, viewport, paths.foot, entry);
      const thumb = foot.querySelectorAll("[data-footthumb]")[0];
      markPreview(thumb, entry, "attachment");
      markPreview(foot.querySelectorAll("[data-foottitle]")[0], entry, "attachment");
      thumb.setAttribute("data-z44-nothumb", "");
      thumb.setAttribute("data-z44-picture-row", entry.attachment.row.id);
      if (entry.attachment.approximateTimes) foot.append(approximateTimesMark(document));
      content.append(foot);
    }
  }
  if (entry.kind === "row") {
    content.setAttribute("data-z44-saved-row", "1");
    // One line only for a name too long to show whole. A shorter one wraps, so no word of it is hidden.
    if (!entry.toldApartBy && stashName(entry, 80) !== entry.label) content.setAttribute("data-z44-long-name", "");
    const provenance = sourceSection(model, entry.rowId);
    if (provenance) {
      const line = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      line.setAttribute("data-r32from", entry.rowId);
      line.append(document.createTextNode(provenance));
      content.append(line);
    }
    // A Footage card stashed whole from the script.
    if (rowHasApproximateTimes(entry.row)) content.append(approximateTimesMark(document));
  }
  const missing = missingStashOriginal(entry, recovery?.files);
  if (missing) {
    content.append(entryPart(document, viewport, paths.missing, entry));
    const controls = entryPart(document, viewport, paths.recovery, entry);
    for (const [marker, action] of [["data-stfind", recovery.find], ["data-streplace", recovery.replace]]) {
      const control = controls.querySelectorAll("[" + marker + "]")[0];
      if (action) {
        control.setAttribute("data-z44-recovery-wired", "");
        control.addEventListener("click", () => action(entry, missing, control));
      }
    }
    content.append(controls);
  }
  if (recovery?.message?.rowId === entry.rowId && recovery.message.text) {
      const message = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      message.setAttribute("data-strecmsg", entry.rowId);
      message.setAttribute("role", "status");
      message.append(document.createTextNode(recovery.message.text));
      content.append(message);
  }
  for (const saved of entry.research) content.append(researchNode(document, saved));
  node.append(content, entryPart(document, viewport, paths.more, entry));
  return node;
}

// Only the authorized picture service's encoded raster images may be painted.
// Keep the existing buttons and rows (including a live Z57 menu) intact.
export function paintZ44Picture(document, viewport, root, rowId, picture) {
  if (typeof picture !== "string" ||
      !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(picture) ||
      picture.trim() !== picture) return;
  let thumb = [...root.querySelectorAll("[data-z44-picture-row]")]
    .find(node => node.getAttribute("data-z44-picture-row") === rowId);
  if (!thumb) return;
  if (!thumb.hasAttribute("data-footthumb") && !thumb.hasAttribute("data-z44-picture")) {
    // The picture's captured wrapper owns the background, not its inner overlay.
    const next = populated.instantiate(document, viewport, {}, { path: paths.clipPicture });
    next.setAttribute("data-z44-picture-row", rowId);
    thumb.replaceWith(next);
    thumb = next;
  }
  thumb.removeAttribute("data-z44-nothumb");
  thumb.setAttribute("data-z44-picture", "");
  thumb.style.backgroundImage = 'url("' + picture + '")';
}

export function renderZ44Shell(document, viewport, savedProject, template, writable = false, pictures = new Map(), preferences, folding = null, trial, putBack, checklist = null, recovery = null) {
  const projection = projectZ44(savedProject.head.document);
  if (!projection) throw Error("Invalid saved Stash projection");
  const breakdown = stashBreakdown(projection);
  const restricted = ["viewer", "researcher"].includes(savedProject.headerContext?.role);
  if ((!writable || restricted) && recovery) recovery = { files: recovery.files };
  const complete = writable && !restricted ? checklist?.complete : null;
  const root = z44ChromePart(document, template, viewport, "data-cmt-stash", breakdown, true);
  root.append(z44ChromePart(document, template, viewport, "data-stashctl", breakdown));
  const hide = root.querySelectorAll("[data-hidedone]")[0];
  hide.checked = checklist?.hideCompleted === true;
  if (checklist?.setHideCompleted) hide.addEventListener("change", () => checklist.setHideCompleted(hide.checked));
  if (!projection.count && !trial?.pendingOut?.length) root.append(z44ChromePart(document, template, viewport, "data-empty", breakdown));
  const tree = z44ChromePart(document, template, viewport, "data-tree", breakdown, true);
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Stash items");
  root.append(tree);
  for (const [index, section] of projection.sections.entries()) {
    // r36 shows the top block only when it holds items, and every section heading.
    if (section.id === null && !section.entries.length && !section.research.length) continue;
    const noItems = !section.entries.length && !section.research.length;
    const group = sectionPart(document, viewport, section.id === null ? paths.top :
      noItems ? paths.emptySection : paths.section, section, { shallow: true });
    group.setAttribute("data-z44-section-index", String(index));
    if (section.id !== null) {
      const collapsed = Boolean(folding?.foldedSections?.has(section.id));
      const header = sectionPart(document, viewport, paths.header, section, undefined, collapsed);
      if (folding?.toggleSection) {
        const toggle = header.querySelectorAll("[data-sechead]")[0];
        toggle.setAttribute("data-z44-section-fold", section.id);
        toggle.setAttribute("aria-expanded", String(!collapsed));
        toggle.addEventListener("click", () => folding.toggleSection(section.id));
      }
      group.append(header);
      if (collapsed) { tree.append(group); continue; }
    }
    if (noItems && section.id !== null) group.append(sectionPart(document, viewport, paths.emptyMessage, section));
    let groupNode, previousGroup;
    for (const entry of visibleZ44Entries(section.entries, folding?.toggleNote ? folding.foldedNotes : null, hide.checked)) {
      if (!entry.groupId) {
        const noteFold = entry.kind === "note" && entry.hasChildren && folding?.toggleNote
          ? { kind: "note", collapsed: Boolean(folding.foldedNotes?.has(entry.rowId)), toggle: folding.toggleNote }
          : null;
        group.append(renderEntry(document, viewport, entry, savedProject.head.document, noteFold, complete, recovery));
        previousGroup = null;
        continue;
      }
      const first = entry.groupId !== previousGroup;
      if (first) {
        groupNode = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
        groupNode.setAttribute("role", "group");
        groupNode.setAttribute("data-z44-group", entry.groupId);
        groupNode.setAttribute("aria-label", "Saved group · " + entry.groupSize + " rows");
        group.append(groupNode);
      }
      const collapsed = Boolean(folding?.folded.has(entry.groupId));
      if (first || !collapsed) groupNode.append(renderEntry(document, viewport, entry, savedProject.head.document,
        first && folding ? { collapsed, toggle: folding.toggle } : null, complete));
      previousGroup = entry.groupId;
    }
    for (const saved of section.research) group.append(researchNode(document, saved));
    if (section.id !== null) group.append(sectionPart(document, viewport, noItems ? paths.emptyFooter : paths.footer, section));
    tree.append(group);
  }
  for (const [rowId, picture] of pictures) paintZ44Picture(document, viewport, root, rowId, picture);
  if (["viewer", "researcher"].includes(savedProject.headerContext?.role)) {
    writable = false;
    for (const marker of ["data-addsplit", "data-addsec", "data-secmorest", "data-secnote", "data-secclip", "data-more", "data-done"]) {
      for (const control of root.querySelectorAll("[" + marker + "]")) control.remove();
    }
    // Preserve the content and the design's typography, but make the edit label static.
    for (const marker of ["data-open", "data-footopen"]) {
      for (const control of root.querySelectorAll("[" + marker + "]")) {
        control.removeAttribute(marker);
        control.removeAttribute("aria-label");
        control.setAttribute("data-z44-readonly-content", "");
        control.setAttribute("disabled", "");
        control.setAttribute("tabindex", "-1");
      }
    }
  }
  root.setAttribute("data-audit-stash-folding", String(!!folding?.toggleSection));
  z44Inert(root, writable, checklist);
  const drop = renderStashDrop(document, savedProject, trial);
  if (drop) tree.before(drop);
  const pending = renderPendingStash(document, trial, sortingStashWritable(savedProject, trial), putBack);
  if (pending) tree.prepend(pending);
  wireStashSize(root, preferences);
  return root;
}
