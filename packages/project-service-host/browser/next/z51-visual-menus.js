import { markUnavailable, debt, condition } from "./unavailable-control.js";
import { canReselect } from "./z51-reselect-model.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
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
const SELECTION_ADD_ORDER = ["clip", "oc", "still", "capture", "graphic", "placeholder", "needfind"];
const STASHABLE = ["clip", "still", "capture", "graphic", "placeholder", "needfind"];
// The types the Authoring host saves without a source picked (authoring.ts visualCommand).
const CHANGE_TO = { undefined: { type: "visual_undefined" }, placeholder: { type: "onscreen_placeholder" },
  needfind: { type: "need_to_find" }, still: { type: "still_image" }, capture: { type: "web_capture" } };
const WORDLESS_ADD = { placeholder: "onscreen_placeholder", needfind: "need_to_find", capture: "web_capture" };
const R36_KIND = { still: "still", "web-capture": "capture", placeholder: "placeholder", "need-to-find": "needfind", undefined: "undefined" };

function kindOf(payload, pin = payload?.researchClip) {
  if (payload?.kind === "on_camera") return "oc";
  const owner = cardOwner(payload, { pin });
  if (owner === "z31") return "clip";
  if (owner === "z33") return "graphic";
  return R36_KIND[z32Kind(payload, pin)] ?? null;
}

/** The saved visual behind a card's ⋯, matched by the renderer's row-scoped occurrence identity. */
export function visualOf(savedDocument, rowId, slotId) {
  if (typeof slotId !== "string" || !slotId) return null;
  const row = savedDocument.activeDraft.blocks.find(block => block.id === rowId);
  if (!row) return null;
  let payload, pin, placement, cutaway = false, words = false;
  if (row.type === "narration") {
    const slot = row.primaryVisualSequence?.slots.find(item => item.id === slotId);
    if (slot) {
      if (slot.kind !== "content") return null;
      payload = slot.payload;
      placement = "placed";
      cutaway = slot.relation?.kind === "cutaway";
      words = (row.tokens ?? []).some(token => token.spoken !== false);
    } else {
      const waiting = (row.unattachedVisuals ?? []).find(item => item.slotId === slotId);
      if (!waiting) return null;
      payload = waiting.payload;
      placement = "waiting";
    }
    pin = payload?.researchClip;
  } else if (row.type === "visual_only") {
    const items = [row, ...(row.additionalVisuals ?? [])];
    const matches = items.filter((item, index) => {
      const p = item.payload;
      const owner = cardOwner(p, { pin: item.researchClip ?? p?.researchClip });
      if (!owner || owner === "z30") return false;
      // Z32 uses the payload ID even on the first card; Z31/Z33 use the row
      // ID on the first card and the payload ID on subsequent cards.
      return (owner === "z32" || index > 0 ? p?.payloadId : row.id) === slotId;
    });
    if (matches.length !== 1) return null;
    payload = matches[0].payload;
    pin = matches[0].researchClip ?? payload?.researchClip;
    placement = "standalone";
  } else return null;
  const kind = kindOf(payload, pin);
  if (!kind || (placement === "waiting" && (kind === "oc" || kind === "undefined"))) return null;
  return { rowId, slotId, kind, words, cutaway, pinned: !!pin, placement };
}

// The current host's delete and type-change commands address narration slots,
// including waiting slots, not visual-only rows. Never manufacture such a command.
const canDelete = visual => !!visual && visual.kind !== "oc" && visual.placement !== "standalone";
const canChange = (visual, type) => canDelete(visual) && !visual.pinned &&
  Object.hasOwn(CHANGE_TO, type) && !(visual.placement === "waiting" && type === "undefined");

const entry = (label, action = null, meta, unavailable) => ({ label, action, ...(meta ? { meta } : {}), ...(action ? {} : { unavailable }) });

/**
 * r36 "vmore": the card's ⋯. The model keeps On Camera as what fills uncovered
 * words, so it has no type to change and cannot be deleted; and a plain save may
 * not change a pinned Research clip in place (research-choices.ts
 * assertFrozenResearchPinsOnPut). Those items wait, unwired.
 */
export function cardMenu({ kind, words, pinned, placement, reselect = false, trim = false, standalone = false }) {
  const visual = canDelete({ kind, placement });
  const items = [];
  const named = kind === "clip" || kind === "still";
  if (named) items.push(entry("Rename…", null, "this placement only; the source file keeps its name", debt("script.menu.card.rename")));
  if (named && words) items.push(entry("Reselect range", reselect ? "reselect" : null, "select new words; the current range stays until you confirm", condition("script.menu.card.reselect.no-controller")));
  if (kind === "clip") items.push(entry("Trim", trim ? "trim" : null, undefined, condition("script.menu.card.trim.no-selector")));
  items.push(entry("Change type…", visual && !pinned ? "type" : null, undefined,
    placement === "standalone" ? debt("script.menu.card.standalone.change") : condition("script.menu.card.change.restricted")));
  if (STASHABLE.includes(kind)) items.push(entry("Stash", null, undefined, debt("script.menu.card.stash")));
  items.push(entry("Comment", null, undefined, debt("script.menu.card.comment")), entry("Delete", visual && !standalone ? "delete" : null, undefined,
    placement === "standalone" || standalone ? debt("script.menu.card.standalone.delete") : condition("script.menu.card.delete.restricted")));
  return { label: (KIND_NAME[kind] || "Visual") + " actions", items, visual: { kind, words: !!words, pinned: !!pinned, placement, reselect, trim, standalone } };
}

/** r36 "vtype": every type except the card's own; a cutaway cannot become On Camera. */
export function typeMenu({ kind, cutaway, pinned, placement }) {
  const unavailable = {
      "clip": debt("script.menu.change.clip"),
      "oc": debt("script.menu.change.oc"),
      "still": condition("script.menu.change.still.restricted"),
      "capture": condition("script.menu.change.restricted"),
      "graphic": debt("script.menu.change.graphic"),
      "placeholder": condition("script.menu.change.placeholder.restricted"),
      "needfind": condition("script.menu.change.needfind.restricted"),
      "undefined": condition("script.menu.change.undefined.restricted")
    };
  return { label: "Change type", visual: { kind, pinned: !!pinned, placement, cutaway: !!cutaway }, items: ADD_ORDER.filter(type => type !== kind && !(cutaway && type === "oc"))
    .map(type => entry(KIND_NAME[type], canChange({ kind, pinned, placement }, type) ? "change:" + type : null, undefined,
      pinned || kind === "oc" || (placement === "waiting" && type === "undefined") ? condition("script.menu.change.restricted") : unavailable[type])) };
}

/** r36 "add": + Visual. Only a row with no words can save a new visual with no words chosen. */
export function addMenu({ wordless }) {
  const unavailable = {
      "clip": debt("script.menu.add.clip"),
      "oc": debt("script.menu.add.oc"),
      "still": debt("script.menu.add.still"),
      "capture": debt("script.menu.add.capture"),
      "graphic": debt("script.menu.add.graphic"),
      "placeholder": debt("script.menu.add.placeholder"),
      "needfind": debt("script.menu.add.needfind"),
      "undefined": debt("script.menu.add.undefined")
    };
  return { label: "Add a visual", items: ADD_ORDER.map(type => entry(KIND_NAME[type],
    wordless && WORDLESS_ADD[type] ? "add:" + type : null,
    type === "clip" ? "choose from clips logged in VERA Research" : type === "undefined" ? "choose the type later" : undefined, unavailable[type])) };
}

/** r36 "addsel": the selection heading and the two source-free picks. */
export function selectionMenu(words, shortcut, graphics = false) {
  const unavailable = {
      "clip": debt("script.menu.selection.clip"),
      "oc": debt("script.menu.selection.oc"),
      "still": debt("script.menu.selection.still"),
      "graphic": debt("script.menu.selection.graphic")
    };
  return { label: selectionHeading(words), items: SELECTION_ADD_ORDER.map(type => entry(KIND_NAME[type],
    (selectionTypeAvailable(type) || (graphics && type === "graphic")) ? "select:" + type : null, type === "clip" ? shortcut : undefined, unavailable[type])) };
}

/** A wired pick as the model's command and r36's Undo label; null when it only opens another menu. */
export function menuAction(action, { visual, rowId }, newId) {
  if (action === "delete" && canDelete(visual)) {
    return { command: { kind: "delete_visual", blockId: visual.rowId, slotId: visual.slotId },
      label: "Delete " + SHORT_NAME[visual.kind] };
  }
  const [verb, type] = String(action).split(":");
  if (verb === "change" && canChange(visual, type)) {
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
  if (menu.visual) root.setAttribute("data-audit-visual", JSON.stringify(menu.visual));
  root.append(heading.instantiate(document, viewport, { "0.0.0:text": menu.label }));
  for (const choice of menu.items) {
    const node = choice.meta
      ? itemMeta.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label, "0.0.1.0.0:text": choice.meta })
      : item.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label });
    node.setAttribute("data-audit-choice", choice.label);
    if (choice.action) node.setAttribute("data-z51-action", choice.action);
    else markUnavailable(node, "data-z51-unwired", choice.unavailable);
    root.append(node);
  }
  return root;
}

const unwiredMark = /^data-z\d+-unwired$/u;

/**
 * Wire eligible card ⋯ and + Visual controls in a writable session. The card and add-zone
 * regions draw them inert; this region takes them over without redrawing them.
 */
export function mountVisualMenus({ root, frame, edits, savedDocument, viewport, onOpen, onReselect, onLowerThird, onTable }) {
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
    if (visual && onReselect && canReselect(savedDocument, rowId, visual.slotId)) visual = { ...visual, reselect: true };
    if (visual && trim) visual = { ...visual, trim: true };
    if (!visual && trim && footage.kind === "visual_only" && footage.placementId === footage.rowId)
      visual = { rowId: footage.rowId, slotId: footage.placementId, kind: "clip", trim: true, standalone: true, pinned: true, placement: "standalone" };
    if (!row || (button.hasAttribute("data-vmore") && !visual)) continue;
    // Excluded rows cannot pass liveTrigger; standalone cards only offer a
    // menu when their actual occurrence supports at least one action.
    if (row.state === "excluded" ||
        (visual?.placement === "standalone" && !cardMenu(visual).items.some(item => item.action))) {
      button.setAttribute("aria-disabled", "true");
      button.removeAttribute("aria-haspopup");
      button.removeAttribute("aria-expanded");
      continue;
    }
    for (const { name } of [...button.attributes]) if (unwiredMark.test(name)) button.removeAttribute(name);
    // r36 gives a card's ⋯ aria-expanded, but not + Visual (open or closed); keep its markup.
    const expands = button.hasAttribute("data-vmore");
    if (expands) button.setAttribute("aria-expanded", "false");
    triggers.push({ button, rowId, visual, footage, expands,
      wordless: !row.tokens?.some(token => token.spoken !== false) });
  }
  let open = null, release = null, pointer = null, cancelTimer = null;
  let pendingPick = null, disposed = false;
  const inside = (target) => !!target && !!open && (open.node.contains(target) || open.submenu?.contains(target));
  function showGraphicMenu(selected) {
    if (selected.submenu) { selected.submenu.querySelector("[data-z51-action]")?.focus(); return; }
    const node = document.createElement("div");
    node.setAttribute("data-menu-pop", "1");
    node.setAttribute("data-z73-graphic-menu", "");
    node.setAttribute("role", "menu");
    node.setAttribute("aria-label", "Graphic");
    node.setAttribute("data-audit-lower-third-controller", String(!!onLowerThird));
    node.setAttribute("data-audit-table-controller", String(!!onTable));
    const element = (tag, className, text) => { const made = document.createElement(tag); made.className = className; made.textContent = text; return made; };
    const heading = (name, meaning) => {
      const line = element("div", "z73-menu-heading", "");
      line.append(element("span", "", name), element("span", "", meaning));
      node.append(line);
    };
    heading("TRANSPARENT", "over the picture underneath");
    for (const [name, action, detail, unavailable] of [["EV24 Lower third", onLowerThird && "select:lower-third", "Pinned revision 2", condition("script.menu.graphic.lower-third.no-controller")], ["EV24 Quote Box", null, "Pinned revision", debt("script.menu.graphic.quote-box")],
      ["EV24 Table", onTable && "select:table", "Pinned revision 1 · paste from a sheet", condition("script.menu.graphic.table.no-controller")]]) {
      const choice = element("button", "", "");
      choice.type = "button";
      choice.setAttribute("role", "menuitem");
      choice.setAttribute("data-audit-choice", name);
      choice.append(element("span", "", name), element("span", "", detail));
      if (action) choice.setAttribute("data-z51-action", action);
      else markUnavailable(choice, "data-z51-unwired", unavailable);
      node.append(choice);
    }
    node.append(element("div", "z73-menu-rule", ""));
    heading("OPAQUE", "replaces the picture");
    node.append(element("div", "z73-menu-empty", "None set up for this project yet."));
    selected.submenu = node;
    selected.node.querySelector('[data-z51-action="select:graphic"]').setAttribute("aria-expanded", "true");
    selected.node.setAttribute("data-z73-graphic-open", "");
    frame.append(node);
    const rect = selected.node.getBoundingClientRect();
    const left = rect.right + 306 <= window.innerWidth ? rect.right + 4 : Math.max(6, rect.left - 306);
    node.style.left = left + "px";
    node.style.top = Math.max(6, Math.min(rect.top, window.innerHeight - node.getBoundingClientRect().height - 6)) + "px";
    node.querySelector("[data-z51-action]")?.focus({ preventScroll: true });
  }
  const releasePick = intent => {
    if (pendingPick !== intent) return;
    pendingPick = null;
    void intent.release();
  };
  const triggerOf = target => {
    const button = target.closest?.("[data-vmore], [data-addvisual]");
    return triggers.find(candidate => candidate.button === button && root.contains(button));
  };
  const focusFor = (trigger, deleted = false) => ({ selector:
    '#z20-script [data-rowid="' + CSS.escape(trigger.rowId) + '"] ' +
    (trigger.visual && !deleted ? '[data-vmore="' + CSS.escape(trigger.visual.slotId) + '"]'
      : '[data-addvisual="' + CSS.escape(trigger.rowId) + '"]') });
  const hold = () => { release ??= edits.holdBlurRefresh(); };
  const endHold = (focus) => {
    const done = release;
    release = null;
    void done?.(focus);
  };
  const endPointer = () => {
    window.clearTimeout(cancelTimer);
    cancelTimer = null;
    pointer = null;
    if (!open) endHold();
  };
  const liveTrigger = trigger => {
    const state = edits.state();
    if (disposed || !state?.writable || !root.contains(trigger.button)) return null;
    if (state.document.projectId !== savedDocument.projectId || state.document.id !== savedDocument.id ||
        state.document.activeDraft.id !== savedDocument.activeDraft.id) return null;
    const row = state.document.activeDraft.blocks.find(block => block.id === trigger.rowId);
    if (!row || row.state === "excluded") return null;
    let visual = trigger.visual && visualOf(state.document, trigger.rowId, trigger.visual.slotId);
    if (trigger.visual && (!visual || ["kind", "placement", "pinned", "cutaway"].some(key => visual[key] !== trigger.visual[key]))) return null;
    if (visual && onReselect && canReselect(state.document, trigger.rowId, visual.slotId)) visual = { ...visual, reselect: true };
    // Trim support belongs to the mounted occurrence, not the saved visual.
    return { ...trigger, visual: trigger.visual?.trim ? { ...visual, trim: true } : visual, wordless: !row.tokens?.some(token => token.spoken !== false) };
  };
  const close = (restore, keepHold = false, leave = true) => {
    releaseOverlay(document, close);
    if (!open) return;
    const { node, trigger, submenu } = open;
    // Navigation is not a committed action; dismissal cancels it immediately.
    if (pendingPick?.navigation && pendingPick.selected === open) releasePick(pendingPick);
    open = null;
    submenu?.remove();
    node.remove();
    if (trigger.expands) trigger.button.setAttribute("aria-expanded", "false");
    if (restore) (trigger.prose ?? trigger.button)?.focus();
    if (!pointer && !keepHold) endHold(restore && trigger.button ? { ...focusFor(trigger), ifActive: trigger.button } : undefined);
    if (trigger.snapshot && leave) void edits.leave(null);
  };
  const show = (trigger, menu, keyboard) => {
    close(false, true, false);
    claimOverlay(document, close);
    if (!trigger.snapshot) onOpen?.();
    const node = renderMenu(document, viewport(), menu);
    // Mark the selection variant before insertion and measurement: no descendant
    // :has() query is needed to distinguish its hint geometry.
    if (trigger.snapshot) node.setAttribute("data-z51-selection-menu", "");
    node.style.visibility = "hidden";
    frame.append(node);
    const scroller = document.getElementById("next-page-scroller")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const anchor = { trigger: trigger.rect ?? trigger.button.getBoundingClientRect(), scroller,
      viewport: { width: window.innerWidth, height: window.innerHeight }, align: trigger.visual ? "right" : "left" };
    // A lifted fixed-position menu has an intrinsic width constrained by its
    // left edge. Measure at the actual anchor, not the captured reference's
    // left edge (which can wrap hints differently at 1024px). Measure the
    // border box at the approved height cap so flipping uses rendered height.
    node.style.left = placeMenu({ ...anchor, height: 0 }).left + "px";
    node.style.maxHeight = "460px";
    const place = placeMenu({ ...anchor, height: node.getBoundingClientRect().height });
    node.style.top = place.top + "px";
    node.style.maxHeight = place.maxHeight + "px";
    node.style.visibility = "visible";
    if (trigger.expands) trigger.button.setAttribute("aria-expanded", "true");
    const at = trigger.rect ?? trigger.button.getBoundingClientRect();
    open = { trigger, node, at: { left: at.left, top: at.top } };
    if (keyboard) node.querySelector("[role=menuitem]")?.focus({ preventScroll: true });
    // A mouse-picked "Change type…" removed the focused item; keep focus inside so arrows still work.
    else if (trigger.snapshot || !trigger.button?.contains(document.activeElement)) { node.tabIndex = -1; node.focus({ preventScroll: true }); }
  };
  const pick = async (choice, keyboard) => {
    const selected = open;
    if (disposed || pendingPick) return;
    const { trigger } = selected;
    const action = choice.getAttribute("data-z51-action");
    if (!action) return;
    if (trigger.snapshot) {
      const type = action.startsWith("select:") ? action.slice(7) : null;
      if (!edits.writable) return;
      if (type === "graphic" && (onTable || onLowerThird)) { showGraphicMenu(selected); return; }
      const openPanel = type === "lower-third" ? onLowerThird : type === "table" ? onTable : null;
      if (openPanel) {
        if (openPanel(trigger.snapshot, trigger.prose) && open === selected) close(false, false, false);
        return;
      }
      if (!selectionTypeAvailable(type)) return;
      close(false, false, false);
      void edits.visual(trigger.rowId, { kind: "selected_words_visual", type, snapshot: trigger.snapshot },
        undefined, { rowId: trigger.rowId, offset: trigger.words.endOffset });
      return;
    }
    // A committed action owns a separate blur hold, even after its popover
    // closes. Navigation alone remains tied to the open menu.
    const intent = { selected, navigation: action === "type" || action === "reselect", release: edits.holdBlurRefresh() };
    pendingPick = intent;
    try {
      await edits.settled();
      if (disposed || pendingPick !== intent) return;
      const stillOpen = open === selected;
      if (intent.navigation && !stillOpen) return;
      // Settlement is not acknowledgment: a failed PUT remains writable but
      // must not be followed by another command or an implicit save retry.
      if (edits.state()?.save !== "saved") { if (stillOpen) close(false); return; }
      const live = liveTrigger(trigger);
      if (!live) { if (stillOpen) close(false); return; }
      const choices = action === "type" ? cardMenu(live.visual) : live.visual
        ? (action.startsWith("change:") ? typeMenu(live.visual) : cardMenu(live.visual)) : addMenu(live);
      if (!choices.items.some(item => item.action === action)) { if (stillOpen) close(false); return; }
      if (action === "reselect") {
        // Acquire the new owner synchronously before either menu hold is released.
        onReselect?.(live.rowId, live.visual.slotId, trigger.button);
        if (stillOpen) close(false);
        return;
      }
      if (intent.navigation) { show(trigger, typeMenu(live.visual), keyboard); return; }
      if (action === "trim" && trigger.footage) {
        // Open before releasing the hold, so a pending blur cannot redraw over it.
        void edits.openFootage(trigger.footage, true);
        if (stillOpen) close(false);
        return;
      }
      const picked = menuAction(action, live, () => window.crypto.randomUUID());
      if (!picked) return;
      // Queue before releasing the hold. Do not steal focus after dismissal.
      void edits.visual(trigger.rowId, picked.command, picked.label,
        stillOpen ? focusFor(trigger, action === "delete") : undefined);
      if (stillOpen) close(false);
    } finally {
      releasePick(intent);
    }
  };
  const click = (event) => {
    const trigger = triggerOf(event.target);
    const keyboard = event.detail === 0;
    const live = trigger && liveTrigger(trigger);
    if (live) {
      // Do not admit another card pick while a committed one is settling.
      // The current trigger may still dismiss its own popover.
      if (pendingPick && !pendingPick.navigation && open?.trigger !== trigger) {
        endPointer();
        return;
      }
      hold();
      if (open?.trigger === trigger) close(false);
      else {
        if (open) close(false, true);
        show(trigger, live.visual ? cardMenu(live.visual) : addMenu(live), keyboard);
      }
    } else if (trigger) {
      close(false);
    } else {
      const choice = open && event.target.closest?.("[data-menu-pop] [role=menuitem]");
      if (choice && inside(choice)) void pick(choice, keyboard);
    }
    endPointer();
  };
  const pointerdown = (event) => {
    if (triggers.some(t => t.footage && t.button?.contains(event.target)) ||
        (open?.trigger.footage && inside(event.target))) event.preventDefault();
    if (event.isPrimary && event.button === 0 && (open || (edits.writable && triggerOf(event.target)))) {
      window.clearTimeout(cancelTimer);
      hold();
      pointer = event.pointerId;
    }
    if (open && !inside(event.target) && !open.trigger.button?.contains(event.target)) close(false);
  };
  const pointerup = event => {
    if (pointer !== event.pointerId) return;
    // A native click follows pointerup. A drag off the trigger may never
    // produce one, so release in the next task if click did not consume it.
    cancelTimer = window.setTimeout(endPointer, 0);
  };
  const pointercancel = event => { if (pointer === event.pointerId) endPointer(); };
  const windowBlur = () => { endPointer(); close(false); };
  // r36 menuKey: arrows, Home and End move between items; Escape closes back to the
  // trigger. Tab leaves the menu and closes it, as a menu does (WAI-ARIA menu button).
  const keydown = (event) => {
    if (!open || event.isComposing || !(inside(event.target) || open.trigger.button?.contains(event.target) || open.trigger.snapshot)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === "Tab") { close(false); return; }
    // The Graphic submenu, as a submenu does: Right opens it and Left goes back.
    const graphic = open.node.querySelector('[data-z51-action="select:graphic"]');
    if (event.key === "ArrowRight" && graphic && event.target === graphic) { event.preventDefault(); graphic.click(); return; }
    if (event.key === "ArrowLeft" && open.submenu?.contains(event.target)) {
      event.preventDefault();
      const { submenu } = open;
      open.submenu = undefined;
      open.node.removeAttribute("data-z73-graphic-open");
      graphic.setAttribute("aria-expanded", "false");
      graphic.focus();
      submenu.remove();
      return;
    }
    if (!/^(ArrowDown|ArrowUp|Home|End)$/u.test(event.key)) return;
    const items = [...(open.submenu?.contains(event.target) ? open.submenu : open.node).querySelectorAll("[role=menuitem]")];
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
    if (!open || inside(event.target)) return;
    if (open.trigger.snapshot) {
      if (event.target === document.getElementById("next-page-scroller")) close(false);
      return;
    }
    const now = open.trigger.button.getBoundingClientRect();
    if (Math.abs(now.left - open.at.left) > 0.5 || Math.abs(now.top - open.at.top) > 0.5) close(false);
  };
  document.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", pointerup, true);
  document.addEventListener("pointercancel", pointercancel, true);
  window.addEventListener("blur", windowBlur);
  document.addEventListener("keydown", keydown);
  const focusout = event => {
    if (open?.trigger.snapshot && inside(event.target) &&
        !inside(event.relatedTarget)) close(false);
  };
  document.addEventListener("scroll", scroll, true);
  document.addEventListener("focusout", focusout);
  const dispose = () => {
    disposed = true;
    if (pendingPick) releasePick(pendingPick);
    endPointer();
    close(false, false, false);
    endHold();
    document.removeEventListener("focusout", focusout);
    document.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("pointerup", pointerup, true);
    document.removeEventListener("pointercancel", pointercancel, true);
    window.removeEventListener("blur", windowBlur);
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("scroll", scroll, true);
  };
  // Keep the existing callable disposer API; expose the same single owner.
  dispose.openSelection = ({ snapshot, rect, prose, keyboard }) => {
    if (disposed || !edits.writable) return false;
    const words = resolveSelection(edits.state().document, snapshot);
    if (!words) return false;
    const shortcut = /Mac/u.test(window.navigator.platform) ? "⌘⇧F" : "Ctrl+Shift+F";
    show({ snapshot, words, rect, prose, rowId: snapshot.rowId }, selectionMenu(words, shortcut, !!(onTable || onLowerThird)), keyboard);
    const graphic = open?.node.querySelector('[data-z51-action="select:graphic"]');
    graphic?.setAttribute("aria-haspopup", "menu");
    graphic?.setAttribute("aria-expanded", "false");
    return true;
  };
  dispose.close = () => close(false);
  dispose.isSelectionOpen = () => !!open?.trigger.snapshot;
  return dispose;
}
