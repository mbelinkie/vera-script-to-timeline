// DF-51 (#1158): add, change type and delete a visual from S03 r29's menus, as r36
// carries them. Every menu is r36's one popover ([data-menu-pop], lifted: its box,
// heading and two item shapes); only its heading and items change (r36 baseVals).
// Picks go through the page's one writer as the model's own commands, the same the
// classic editor sends (view.js mountVisualCardMenus). Items the app cannot do yet
// look as designed and say "Not available yet" on hover or focus (z51-visual-menus.css).
import { footageCardForNode, footageSelector, footageCardIndex } from "./youtube-footage-entry.js";
import { cardOwner, z32Kind } from "./z20-card-order.js";
import { resolveSelection, selectionHeading, selectionTypeAvailable } from "./z51-selection-model.js";
import * as shell from "./z51-menu.generated.js";
import * as heading from "./z51-menu-heading.generated.js";
import * as item from "./z51-menu-item.generated.js";
import * as itemMeta from "./z51-menu-item-meta.generated.js";

// r36's TYPES, SHORT_NAME, ADD_ORDER and ST_VIS_OK.
const KIND_NAME = { undefined: "Visual Undefined", oc: "On Camera", clip: "Footage", still: "Still Image",
  capture: "Web Capture", graphic: "Graphic", placeholder: "Onscreen Placeholder", needfind: "Need to Find" };
const SHORT_NAME = { clip: "Footage", still: "Still Image", capture: "Web Capture", graphic: "Graphic",
  placeholder: "Placeholder", needfind: "Need to Find", oc: "On Camera", undefined: "Undefined" };
const ADD_ORDER = ["clip", "oc", "still", "capture", "graphic", "placeholder", "needfind", "undefined"];
const STASHABLE = ["clip", "still", "capture", "graphic", "placeholder", "needfind"];
// The types the Authoring host saves without a source picked (authoring.ts visualCommand).
const CHANGE_TO = { undefined: { type: "visual_undefined" }, placeholder: { type: "onscreen_placeholder" },
  needfind: { type: "need_to_find" }, still: { type: "still_image" } };
const WORDLESS_ADD = { placeholder: "onscreen_placeholder", needfind: "need_to_find" };
const R36_KIND = { still: "still", "web-capture": "capture", placeholder: "placeholder", "need-to-find": "needfind", undefined: "undefined" };

function kindOf(payload) {
  if (payload?.kind === "on_camera") return "oc";
  const owner = cardOwner(payload);
  if (owner === "z31") return "clip";
  if (owner === "z33") return "graphic";
  return R36_KIND[z32Kind(payload)] ?? null;
}

/** The saved visual behind a card's ⋯: its row, slot and r36 kind, or null if it is not a row's own visual. */
export function visualOf(savedDocument, rowId, slotId) {
  const row = savedDocument.activeDraft.blocks.find(block => block.id === rowId);
  const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots.find(item => item.id === slotId && item.kind === "content") : null;
  const kind = slot ? kindOf(slot.payload) : null;
  if (!kind) return null;
  return { rowId, slotId, kind, words: row.tokens.some(token => token.spoken !== false),
    cutaway: slot.relation?.kind === "cutaway", pinned: !!slot.payload.researchClip };
}

const entry = (label, action = null, meta) => ({ label, action, ...(meta ? { meta } : {}) });

/**
 * r36 "vmore": the card's ⋯. The model keeps On Camera as what fills uncovered
 * words, so it has no type to change and cannot be deleted; and a plain save may
 * not change a pinned Research clip in place (research-choices.ts
 * assertFrozenResearchPinsOnPut). Those items wait, unwired.
 */
export function cardMenu({ kind, words, pinned, trim = false, standalone = false }) {
  const visual = kind !== "oc";
  const items = [];
  const named = kind === "clip" || kind === "still";
  if (named) items.push(entry("Rename…", null, "this placement only; the source file keeps its name"));
  if (named && words) items.push(entry("Reselect range", null, "select new words; the current range stays until you confirm"));
  if (kind === "clip") items.push(entry("Trim", trim ? "trim" : null));
  items.push(entry("Change type…", visual && !pinned ? "type" : null));
  if (STASHABLE.includes(kind)) items.push(entry("Stash"));
  items.push(entry("Comment"), entry("Delete", visual && !standalone ? "delete" : null));
  return { label: (KIND_NAME[kind] || "Visual") + " actions", items };
}

/** r36 "vtype": every type except the card's own; a cutaway cannot become On Camera. */
export function typeMenu({ kind, cutaway }) {
  return { label: "Change type", items: ADD_ORDER.filter(type => type !== kind && !(cutaway && type === "oc"))
    .map(type => entry(KIND_NAME[type], CHANGE_TO[type] ? "change:" + type : null)) };
}

/** r36 "add": + Visual. Only a row with no words can save a new visual with no words chosen. */
export function addMenu({ wordless }) {
  return { label: "Add a visual", items: ADD_ORDER.map(type => entry(KIND_NAME[type],
    wordless && WORDLESS_ADD[type] ? "add:" + type : null,
    type === "clip" ? "choose from clips logged in VERA Research" : type === "undefined" ? "choose the type later" : undefined)) };
}

/** r36 "addsel": the selection heading and the three source-free picks. */
export function selectionMenu(words, shortcut) {
  return { label: selectionHeading(words), items: ADD_ORDER.map(type => entry(KIND_NAME[type],
    selectionTypeAvailable(type) ? "select:" + type : null, type === "clip" ? shortcut : undefined)) };
}

/** A wired pick as the model's command and r36's Undo label; null when it only opens another menu. */
export function menuAction(action, { visual, rowId }, newId) {
  if (action === "delete") {
    return { command: { kind: "delete_visual", blockId: visual.rowId, slotId: visual.slotId },
      label: "Delete " + SHORT_NAME[visual.kind] };
  }
  const [verb, type] = String(action).split(":");
  if (verb === "change" && CHANGE_TO[type]) {
    return { command: { kind: "change_visual_type", blockId: visual.rowId, slotId: visual.slotId, to: CHANGE_TO[type] },
      label: "Change type to " + KIND_NAME[type] };
  }
  if (verb === "add" && WORDLESS_ADD[type]) {
    return { command: { kind: "add_visual_to_wordless_row", rowId, payloadId: newId(), slotId: newId(),
      visualType: WORDLESS_ADD[type] }, label: "Add " + SHORT_NAME[type] };
  }
  return null;
}

/** r36 openMenu and menuPlace: below the trigger if it fits inside the script, else above. */
export function placeMenu({ trigger, height, scroller, viewport, align }) {
  const gap = 6, edge = 10;
  const x = align === "right" ? Math.max(8, Math.min(Math.round(trigger.right) - 280, viewport.width - 300))
    : Math.min(Math.round(trigger.left), viewport.width - 300);
  const lo = Math.max(edge, scroller.top + 6), hi = Math.min(viewport.height, scroller.bottom) - edge;
  const natural = Math.min(height, 460), below = hi - trigger.bottom - gap, above = trigger.top - gap - lo;
  const left = Math.max(10, x);
  if (natural <= below) return { left, top: trigger.bottom + gap, maxHeight: below };
  if (natural <= above) return { left, top: trigger.top - gap - natural, maxHeight: above };
  return above > below ? { left, top: lo, maxHeight: Math.max(120, above) }
    : { left, top: trigger.bottom + gap, maxHeight: Math.max(120, below) };
}

export function renderMenu(document, viewport, menu) {
  const root = shell.instantiate(document, viewport, { "0:data-menu-pop": "1", "0:aria-label": menu.label });
  root.append(heading.instantiate(document, viewport, { "0.0.0:text": menu.label }));
  for (const choice of menu.items) {
    const node = choice.meta
      ? itemMeta.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label, "0.0.1.0.0:text": choice.meta })
      : item.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label });
    if (choice.action) node.setAttribute("data-z51-action", choice.action);
    else node.setAttribute("data-z51-unwired", "");
    root.append(node);
  }
  return root;
}

const unwiredMark = /^data-z\d+-unwired$/u;

/**
 * Wire every card ⋯ and + Visual in a writable session. The card and add-zone
 * regions draw them inert; this region takes them over without redrawing them.
 */
export function mountVisualMenus({ root, frame, edits, savedDocument, viewport, onOpen }) {
  let footageIndex;
  const document = root.ownerDocument;
  const window = document.defaultView;
  const triggers = [];
  for (const button of root.querySelectorAll("[data-vmore], [data-addvisual]")) {
    const rowId = button.closest("[data-rowid]")?.getAttribute("data-rowid");
    const row = savedDocument.activeDraft.blocks.find(block => block.id === rowId);
    const footage = edits.openFootage && footageCardForNode(savedDocument, button.closest("[data-z31-footage]"), footageIndex ??= footageCardIndex(savedDocument));
    const trim = !!footageSelector(footage);
    let visual = button.hasAttribute("data-vmore") ? visualOf(savedDocument, rowId, button.getAttribute("data-vmore")) : null;
    if (visual && trim) visual = { ...visual, trim: true };
    if (!visual && trim && footage.kind === "visual_only" && footage.placementId === footage.rowId)
      visual = { rowId: footage.rowId, slotId: footage.placementId, kind: "clip", trim: true, standalone: true, pinned: true };
    if (!row || (button.hasAttribute("data-vmore") && !visual)) continue;
    for (const { name } of [...button.attributes]) if (unwiredMark.test(name)) button.removeAttribute(name);
    // r36 gives a card's ⋯ aria-expanded, but not + Visual (open or closed); keep its markup.
    const expands = button.hasAttribute("data-vmore");
    if (expands) button.setAttribute("aria-expanded", "false");
    triggers.push({ button, rowId, visual, footage, expands,
      wordless: !row.tokens?.some(token => token.spoken !== false) });
  }
  let open = null;
  const close = (restore, leave = true) => {
    if (!open) return;
    const { node, trigger } = open;
    open = null;
    if (trigger.expands) trigger.button.setAttribute("aria-expanded", "false");
    if (restore) (trigger.prose ?? trigger.button)?.focus();
    node.remove();
    if (trigger.snapshot && leave) void edits.leave(null);
  };
  const show = (trigger, menu, keyboard) => {
    close(false, false);
    if (!trigger.snapshot) onOpen?.();
    const node = renderMenu(document, viewport(), menu);
    node.style.visibility = "hidden";
    frame.append(node);
    const scroller = document.getElementById("next-page-scroller")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const place = placeMenu({ trigger: (trigger.rect ?? trigger.button.getBoundingClientRect()), height: node.scrollHeight, scroller,
      viewport: { width: window.innerWidth, height: window.innerHeight }, align: trigger.visual ? "right" : "left" });
    node.style.left = place.left + "px";
    node.style.top = place.top + "px";
    node.style.maxHeight = place.maxHeight + "px";
    node.style.visibility = "visible";
    if (trigger.expands) trigger.button.setAttribute("aria-expanded", "true");
    if (trigger.snapshot) node.setAttribute("data-z51-selection-menu", "");
    const at = trigger.rect ?? trigger.button.getBoundingClientRect();
    open = { trigger, node, at: { left: at.left, top: at.top } };
    if (keyboard) node.querySelector("[role=menuitem]")?.focus({ preventScroll: true });
    else if (trigger.snapshot) { node.tabIndex = -1; node.focus({ preventScroll: true }); }
  };
  const pick = (choice, keyboard) => {
    const { trigger } = open;
    const action = choice.getAttribute("data-z51-action");
    if (action === "trim" && trigger.footage) {
      close(false);
      void edits.openFootage(trigger.footage, true);
      return;
    }
    if (action === "type") { show(trigger, typeMenu(trigger.visual), keyboard); return; }
    if (trigger.snapshot) {
      const type = action?.startsWith("select:") ? action.slice(7) : null;
      if (!selectionTypeAvailable(type) || !edits.writable) return;
      close(false, false);
      void edits.visual(trigger.rowId, { kind: "selected_words_visual", type, snapshot: trigger.snapshot },
        undefined, { rowId: trigger.rowId, offset: trigger.words.endOffset });
      return;
    }
    const picked = menuAction(action, trigger, () => window.crypto.randomUUID());
    if (!picked) return;
    close(false);
    const focus = trigger.visual && action !== "delete" ? '[data-vmore="' + trigger.visual.slotId + '"]'
      : '[data-addvisual="' + trigger.rowId + '"]';
    void edits.visual(trigger.rowId, picked.command, picked.label, { selector: "#z20-script " + focus });
  };
  const click = (event) => {
    const button = event.target.closest?.("[data-vmore], [data-addvisual]");
    const trigger = triggers.find(candidate => candidate.button === button);
    const keyboard = event.detail === 0;
    if (trigger) {
      if (open?.trigger === trigger) { close(false); return; }
      show(trigger, trigger.visual ? cardMenu(trigger.visual) : addMenu(trigger), keyboard);
      return;
    }
    const choice = open && event.target.closest?.("[data-menu-pop] [role=menuitem]");
    if (choice && open.node.contains(choice)) pick(choice, keyboard);
  };
  const pointerdown = (event) => {
    if (triggers.some(t => t.footage && t.button?.contains(event.target)) ||
        (open?.trigger.footage && open.node.contains(event.target))) event.preventDefault();
    if (open && !open.node.contains(event.target) && !open.trigger.button?.contains(event.target)) close(false);
  };
  // r36 menuKey: arrows, Home and End move between items; Escape closes back to the
  // trigger. Tab leaves the menu and closes it, as a menu does (WAI-ARIA menu button).
  const keydown = (event) => {
    if (!open || event.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); close(true); return; }
    if (event.key === "Tab") { close(false); return; }
    if (!/^(ArrowDown|ArrowUp|Home|End)$/u.test(event.key)) return;
    const items = [...open.node.querySelectorAll("[role=menuitem]")];
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
    items[next].focus();
  };
  // r36 onScroll closes an open menu when the script scrolls, rather than leave it floating.
  // Scroll events arrive a frame late, so a scroll that brought the trigger into view
  // before the menu opened still fires afterwards; close only once the trigger has moved.
  const scroll = (event) => {
    if (!open || open.node.contains(event.target)) return;
    if (open.trigger.snapshot) {
      if (event.target === document.getElementById("next-page-scroller")) close(false);
      return;
    }
    const now = open.trigger.button.getBoundingClientRect();
    if (Math.abs(now.left - open.at.left) > 0.5 || Math.abs(now.top - open.at.top) > 0.5) close(false);
  };
  document.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("keydown", keydown);
  const focusout = event => {
    if (open?.trigger.snapshot && open.node.contains(event.target) &&
        !open.node.contains(event.relatedTarget)) close(false);
  };
  document.addEventListener("scroll", scroll, true);
  document.addEventListener("focusout", focusout);
  const dispose = () => {
    close(false, false);
    document.removeEventListener("focusout", focusout);
    document.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("scroll", scroll, true);
  };
  // Keep the existing callable disposer API; expose the same single owner.
  dispose.openSelection = ({ snapshot, rect, prose, keyboard }) => {
    if (!edits.writable) return false;
    const words = resolveSelection(edits.state().document, snapshot);
    if (!words) return false;
    const shortcut = /Mac/u.test(window.navigator.platform) ? "⌘⇧F" : "Ctrl+Shift+F";
    show({ snapshot, words, rect, prose, rowId: snapshot.rowId }, selectionMenu(words, shortcut), keyboard);
    return true;
  };
  dispose.close = () => close(false);
  dispose.isSelectionOpen = () => !!open?.trigger.snapshot;
  return dispose;
}
