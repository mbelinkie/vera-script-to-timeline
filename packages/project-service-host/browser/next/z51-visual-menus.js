import { standaloneSoundModel } from "./z31-footage-model.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
import { quotePassageFor } from "./quote-passage.js";
import { captureCameraFraming, fullCameraCards, liveCameraCard } from "./z30-on-camera-data.js";
import { captureMoveRow } from "./z53-card-drag-model.js";
import { cardAnchorFor } from "./z45-comments-model.js";
import { capturePlacement, captureStashCard, graphicOverlayFor, captureGraphicOverlay, removeGraphicOverlayFor, captureQuoteStash } from "./z51-card-action-model.js";
import { canAddWallOfText } from "../visual-only-actions.js";
import { canReselect } from "./z51-reselect-model.js";
import { bracketEndpoints } from "./z22-data.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
// DF-51 (#1158): add, change type and delete a visual from S03 r29's menus, as r36
// carries them. Every menu is r36's one popover ([data-menu-pop], lifted: its box,
// heading and two item shapes); only its heading and items change (r36 baseVals).
// Picks go through the page's one writer as the model's own commands, the same the
// classic editor sends (view.js mountVisualCardMenus). Items the app cannot do yet
// look as designed and say "Not available yet" on hover or focus (z51-visual-menus.css).
import { footageCardForNode, footageTrimSelector, footageCardIndex } from "./youtube-footage-entry.js";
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
const SELECTION_ADD_ORDER = ADD_ORDER;
const STASHABLE = ["clip", "still", "capture", "graphic", "placeholder", "needfind"];
// The types the Authoring host saves without a source picked (authoring.ts visualCommand).
const CHANGE_TO = { undefined: { type: "visual_undefined" }, placeholder: { type: "onscreen_placeholder" },
  needfind: { type: "need_to_find" }, still: { type: "still_image" }, capture: { type: "web_capture" }, oc: { type: "on_camera" } };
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
  const rows = savedDocument.activeDraft.blocks.filter(block => block.id === rowId);
  if (rows.length !== 1) return null;
  const row = rows[0];
  let payload, pin, placement, cutaway = false, words = false, replacePinned = false;
  if (row.type === "narration") {
    const placed = (row.primaryVisualSequence?.slots ?? []).filter(item => item.id === slotId);
    const waiting = (row.unattachedVisuals ?? []).filter(item => item.slotId === slotId);
    if ((row.overlayEvents ?? []).some(event => event.id === slotId)) {
      const found = graphicOverlayFor(savedDocument, rowId, slotId);
      const overlayBasis = found && captureGraphicOverlay(savedDocument, rowId, slotId, found.event.payload.payloadId);
      if (!found || !Number.isSafeInteger(found.event.version) || found.event.version < 1) return null;
      return { rowId, slotId, kind: "graphic", words: false, cutaway: false, pinned: false, placement: "overlay",
        payloadId: found.event.payload.payloadId, overlayBasis,
        ...(found.event.quoteBox ? { quote: true,
          quoteStashBasis: captureQuoteStash(savedDocument, rowId, slotId, found.event.payload.payloadId) } : {}),
        overlayDelete: !!removeGraphicOverlayFor(savedDocument, overlayBasis) };
    }
    if (placed.length + waiting.length !== 1) return null;
    const slot = placed[0];
    if (slot) {
      if (slot.kind !== "content") return null;
      payload = slot.payload;
      placement = "placed";
      cutaway = slot.relation?.kind === "cutaway";
      words = (row.tokens ?? []).some(token => token.spoken !== false);
      replacePinned = !!payload?.researchClip && !row.attachedFootage && !payload.youtubePresentation &&
        !!captureMoveRow(savedDocument, rowId) && bracketEndpoints(row).some(bracket => bracket.slotId === slotId);
    } else {
      payload = waiting[0].payload;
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
  const payloadId = payload?.payloadId;
  const renameBasis = (kind === "clip" || kind === "still") && capturePlacement(savedDocument, rowId, slotId, payloadId);
  const stashBasis = STASHABLE.includes(kind) && captureStashCard(savedDocument, rowId, slotId, payloadId);
  const stashRefused = placement !== "standalone" && kind === "capture" && payload.pageCues?.length;
  const passage = placement === "placed" ? quotePassageFor(row, payload) : null;
  const sound = kind === "clip" && placement === "standalone" ? standaloneSoundModel(savedDocument, rowId, slotId, payloadId) : null;
  return { rowId, slotId, kind, words, cutaway, pinned: !!(pin || payload?.researchStill), placement,
    ...(passage ? { passage } : {}),
    ...(sound ? { sound } : {}),
    ...(replacePinned ? { replacePinned } : {}),
    ...(payloadId ? { payloadId } : {}), ...(renameBasis ? { renameBasis } : {}),
    ...(stashBasis ? { stashBasis } : {}), ...(stashRefused ? { stashRefused: true } : {}) };
}

// The current host's delete and type-change commands address narration slots,
// including waiting slots, not visual-only rows. Never manufacture such a command.
// On Camera in the middle of a visual is a cutaway of it: deleting it gives the words back to that visual.
const canDelete = visual => !!visual && (visual.kind !== "oc" || !!visual.cutaway) && !["standalone", "overlay"].includes(visual.placement);
// On Camera isn't a saved visual: a new type is a new visual on exactly its words, so only types with no source to pick.
const CAMERA_TO = { capture: "web_capture", placeholder: "onscreen_placeholder", needfind: "need_to_find", undefined: "visual_undefined" };
function canChange(visual, type) {
  if (visual?.kind === "oc") return !!visual.camera && Object.hasOwn(CAMERA_TO, type);
  if (!canDelete(visual) || visual.cutaway && type === "oc") return false;
  if (visual.pinned) return visual.replacePinned && (type === "oc" || Object.hasOwn(CAMERA_TO, type));
  return Object.hasOwn(CHANGE_TO, type) && !(visual.placement === "waiting" && ["undefined", "oc"].includes(type));
}

const entry = (label, action = null, meta, trail) => ({ label, action, ...(meta ? { meta } : {}), ...(trail ? { trail } : {}) });

/** #2558: the show's own Intro and Outro. One already in the script says so. */
export function introOutroMenu({ name, intro, outro }) {
  const choice = (label, kind, meta, used) => used ? entry(label, null, "Already in this script") : entry(label, "io:" + kind, meta, "Add");
  return { label: "Intro / Outro · " + name, introOutro: true, items: [
    ...(intro === null ? [] : [choice("Intro", "intro", "Two animations, swishes and music", intro)]),
    ...(outro === null ? [] : [choice("Outro", "outro", "Animation, held last frame and music", outro)]),
    entry("‹ All visual types", "io:back")] };
}

/** The stored policy stays checked even if Full is currently unavailable. */
export function standaloneSoundItems(sound) {
  if (!sound) return [];
  return [
    { ...entry("Full sound", sound.fullRefusal ? null : "sound:full", sound.fullRefusal),
      radio: true, checked: sound.policy === "full", separatorBefore: true },
    { ...entry("No sound", "sound:mute"), radio: true, checked: sound.policy === "mute" },
  ];
}

/** r36 "vmore": the card's ⋯. Pinned clips use a new occurrence when their type changes. */
export function cardMenu({ kind, words, cutaway, pinned, replacePinned, placement, reselect = false, trim = false, standalone = false, renameBasis, stashBasis, stashRefused, commentAnchor, camera, overlayBasis, overlayDelete, quoteStashBasis, quote, passage, sound }) {
  if (placement === "overlay") return { label: quote ? "Quote actions" : "Graphic actions", items: [
    ...(quoteStashBasis ? [entry("Stash", "stash")] : []),
    ...(commentAnchor ? [entry("Comment", "comment")] : []),
    ...(overlayBasis && overlayDelete ? [entry("Delete", "delete")] : []),
  ] };
  const visual = canDelete({ kind, cutaway, placement });
  const items = [];
  const named = kind === "clip" || kind === "still";
  if (named) items.push(entry("Rename…", renameBasis ? "rename" : null, "this placement only; the source file keeps its name"));
  if (named && words) items.push(entry("Reselect range", reselect ? "reselect" : null, "select new words; the current range stays until you confirm"));
  if (passage) items.push({ ...entry("Highlight the passage", "passage:" + !passage.enabled), checked: passage.enabled });
  if (kind === "clip") items.push(entry("Trim", trim ? "trim" : null));
  const soundItems = kind === "clip" && placement === "standalone" ? standaloneSoundItems(sound) : [];
  items.push(...soundItems);
  items.push(entry("Change type…", (kind === "oc" ? camera : visual && (!pinned || replacePinned)) ? "type" : null));
  if (stashBasis) items.push(entry("Stash", "stash"));
  else if (stashRefused) items.push(entry("Stash", null, "Stash the whole row to keep this page picture’s saved pin, cues and framing."));
  if (commentAnchor !== null) items.push(entry("Comment", commentAnchor ? "comment" : null));
  items.push(entry("Delete", visual && !standalone ? "delete" : null));
  const visible = items.filter(item => item.action || item.label === "Stash" || item.radio && item.meta);
  if (soundItems.length) {
    const afterSound = visible.findIndex(item => item.action === "sound:mute") + 1;
    if (visible[afterSound]) visible[afterSound] = { ...visible[afterSound], separatorBefore: true };
  }
  return { label: (KIND_NAME[kind] || "Visual") + " actions", items: visible,
    ...(soundItems.length ? { sound } : {}) };
}

/** r36 "vtype": every type except the card's own; a cutaway cannot become On Camera. */
export function typeMenu(visual) {
  return { label: "Change type", items: ADD_ORDER.filter(type => type !== visual.kind && canChange(visual, type))
    .map(type => entry(KIND_NAME[type], "change:" + type)),
    ...(visual.replacePinned && { note: "Still Image, Graphic and Footage need a source picked." }) };
}

/** r36 "add": + Visual. Only a row with no words can save a new visual with no words chosen. */
export function addMenu({ wordless, graphics = false, picker = false, range = false, wallAllowed = false, introOutro = null }) {
  const items = ADD_ORDER.flatMap(type => {
    const action = wordless ? WORDLESS_ADD[type] && "add:" + type
      : WORDLESS_ADD[type] || type === "capture" ? "add:" + type
      : picker && ["clip", "still"].includes(type) ? "pick:" + type
      : range && (["oc", "undefined"].includes(type) || type === "graphic" && graphics) ? "range:" + type : null;
    return [...(action ? [entry(KIND_NAME[type], action,
      type === "clip" ? "choose from clips logged in VERA Research" : type === "undefined" ? "choose the type later" : undefined)] : []),
      ...(type === "graphic" && introOutro ? [entry("Intro / Outro", "io:menu", undefined, "›")] : [])];
  });
  if (wallAllowed) items.push(entry("Wall of Text", "add:wall"));
  return { label: "Add a visual", items };
}

export function selectionMenu(words, shortcut, graphics = false, picker = false) {
  return { label: selectionHeading(words), items: SELECTION_ADD_ORDER.flatMap(type =>
    selectionTypeAvailable(type) || graphics && type === "graphic" || picker && ["clip", "still"].includes(type)
      ? [entry(KIND_NAME[type], "select:" + type, type === "clip" ? shortcut : undefined)] : []) };
}

/** A wired pick as the model's command and r36's Undo label; null when it only opens another menu. */
export function menuAction(action, { visual, rowId, wallAllowed }, newId) {
  if (action === "sound:full" || action === "sound:mute") {
    const sound = visual?.sound;
    const policy = action.slice(6);
    if (visual?.kind !== "clip" || visual.placement !== "standalone" || !sound ||
        sound.policy === policy || policy === "full" && sound.fullRefusal) return null;
    return { command: { kind: "set_visual_only_clip_audio_policy", rowId: sound.row.id,
      payloadId: sound.row.payload.payloadId, expectedRowVersion: sound.row.version,
      expectedPolicy: sound.policy, policy }, label: policy === "full" ? "Full sound" : "No sound" };
  }
  if (visual?.placement === "overlay" && action === "stash" && visual.quoteStashBasis)
    return { command: { kind: "stash_quote_intent", basis: visual.quoteStashBasis }, label: "Stash Quote" };
  if (visual?.placement === "overlay") return action === "delete" && visual.overlayBasis && visual.overlayDelete
    ? { command: { kind: "graphic_delete_intent", basis: visual.overlayBasis }, label: "Delete Graphic" } : null;
  if (visual?.passage && action === "passage:" + !visual.passage.enabled) {
    const enabled = !visual.passage.enabled;
    return { command: { kind: "set_quote_passage_highlight", rowId, payloadId: visual.payloadId,
      overlayId: visual.passage.overlayId, enabled }, label: enabled ? "Highlight the passage" : "Show top of article" };
  }
  if (action === "stash" && visual?.stashBasis) {
    return { command: { kind: "stash_card_intent", basis: visual.stashBasis }, label: "Stash " + SHORT_NAME[visual.kind] };
  }
  if (visual?.kind === "oc" && action.startsWith("change:") && canChange(visual, action.slice(7))) {
    return { command: { kind: "camera_type_intent", basis: visual.camera, visualType: CAMERA_TO[action.slice(7)] },
      label: "Change type to " + KIND_NAME[action.slice(7)] };
  }
  if (action === "add:wall" && wallAllowed) {
    return { command: { kind: "add_visual_to_wordless_row", rowId, payloadId: newId(), slotId: newId(),
      visualType: "wall_of_text" }, label: "Add Wall of Text" };
  }
  if (action === "delete" && canDelete(visual)) {
    return { command: { kind: "delete_visual", blockId: visual.rowId, slotId: visual.slotId },
      label: "Delete " + SHORT_NAME[visual.kind] };
  }
  const [verb, type] = String(action).split(":");
  if (verb === "change" && canChange(visual, type)) {
    if (visual.replacePinned) {
      return { command: { kind: "replace_research_clip", blockId: visual.rowId, slotId: visual.slotId,
        payloadId: visual.payloadId, visualType: CHANGE_TO[type].type,
        ...(type === "oc" ? {} : { newSlotId: newId(), newPayloadId: newId() }) },
        label: "Change type to " + KIND_NAME[type] };
    }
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
  if (menu.introOutro) root.setAttribute("data-z51-intro-outro", "");
  root.append(heading.instantiate(document, viewport, { "0.0.0:text": menu.label }));
  // A menu offers what works here, or says why an item cannot. Nothing is drawn dead without a reason.
  for (const choice of menu.items.filter(item => item.action || item.meta)) {
    if (choice.separatorBefore) {
      const separator = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
      separator.setAttribute("role", "separator");
      separator.setAttribute("data-z51-sound-separator", "");
      root.append(separator);
    }
    const node = choice.meta
      ? itemMeta.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label, "0.0.1.0.0:text": choice.meta })
      : item.instantiate(document, viewport, { "0.0.0.0.0:text": choice.label });
    if (choice.radio) {
      node.setAttribute("role", "menuitemradio");
      node.setAttribute("aria-checked", String(choice.checked));
      node.setAttribute("data-z51-sound-choice", choice.label === "Full sound" ? "full" : "mute");
      const mark = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      mark.setAttribute("aria-hidden", "true");
      mark.setAttribute("data-z51-radio-mark", "");
      mark.append(document.createTextNode(choice.checked ? "✓" : ""));
      node.append(mark);
    } else if (typeof choice.checked === "boolean") {
      node.setAttribute("role", "menuitemcheckbox");
      node.setAttribute("aria-checked", String(choice.checked));
      if (choice.checked) node.querySelector("[data-df-node='0.0.0.0']").prepend("✓ ");
    }
    if (choice.action) node.setAttribute("data-z51-action", choice.action);
    else node.setAttribute("aria-disabled", "true");
    if (choice.trail) node.setAttribute("data-z51-trail", choice.trail);
    root.append(node);
  }
  if (menu.note) root.append(heading.instantiate(document, viewport, { "0.0.0:text": menu.note }));
  return root;
}

const unwiredMark = /^data-z\d+-unwired$/u;

/**
 * Wire eligible card ⋯ and + Visual controls in a writable session. The card and add-zone
 * regions draw them inert; this region takes them over without redrawing them.
 */
export function mountVisualMenus({ root, frame, edits, savedDocument, viewport, onOpen, onReselect, onLowerThird, onTable, onQuoteBox, onStashed, onComment, onPicker, onRange, introOutro = () => null, commentable = () => false }) {
  let footageIndex;
  edits.resetCardTypeTyping?.();
  const document = root.ownerDocument;
  const window = document.defaultView;
  const triggers = [];
  for (const button of root.querySelectorAll("[data-vmore], [data-addvisual]")) {
    const rowId = button.closest("[data-rowid]")?.getAttribute("data-rowid");
    const row = savedDocument.activeDraft.blocks.find(block => block.id === rowId);
    const footage = edits.openFootage && footageCardForNode(savedDocument, button.closest("[data-z31-footage]"), footageIndex ??= footageCardIndex(savedDocument));
    const trim = !!footageTrimSelector(footage);
    let visual = button.hasAttribute("data-vmore") ? visualOf(savedDocument, rowId, button.getAttribute("data-vmore")) : null;
    const graphicCard = button.closest("[data-z33-card]");
    if (visual?.kind === "graphic" && (!graphicCard && visual.placement === "overlay" ||
        graphicCard && (graphicCard.getAttribute("data-z33-card") !== visual.slotId ||
          graphicCard.getAttribute("data-z33-payload") !== visual.payloadId))) continue;
    if (visual && onReselect && canReselect(savedDocument, rowId, visual.slotId)) visual = { ...visual, reselect: true };
    if (visual && trim) visual = { ...visual, trim: true };
    if (!visual && trim && footage.kind === "visual_only" && footage.placementId === footage.rowId)
      visual = { rowId: footage.rowId, slotId: footage.placementId, kind: "clip", trim: true, standalone: true, pinned: true, placement: "standalone" };
    if (!row || (button.hasAttribute("data-vmore") && !visual)) continue;
    // One camera slot can show as several cards; this is the one the ⋯ is on.
    const card = visual?.kind === "oc" && fullCameraCards(row).find(item =>
      item.slotId + ":" + item.startTokenIndex === button.closest("[data-z30-card]")?.getAttribute("data-z30-card"));
    const camera = card && captureCameraFraming(savedDocument, rowId, card);
    // A blank row's camera has no words to put another visual on.
    if (camera && card.endTokenIndexExclusive > card.startTokenIndex) visual.camera = camera;
    if (visual) visual.commentAnchor = commentable() ? cardAnchorFor(savedDocument, rowId, visual.slotId, visual.kind === "oc" ? "on_camera" : visual.payloadId) : null;
    // Excluded rows cannot pass liveTrigger; standalone cards only offer a
    // menu when their actual occurrence supports at least one action.
    const basis = captureMoveRow(savedDocument, rowId);
    if (row.state === "excluded" || (visual && !cardMenu(visual).items.length) || (!visual && !basis)) {
      if (visual && !cardMenu(visual).items.length && row.state !== "excluded") {
        for (const { name } of [...button.attributes]) if (unwiredMark.test(name)) button.removeAttribute(name);
        button.setAttribute("hidden", "");
      }
      if (visual?.kind === "graphic") for (const { name } of [...button.attributes])
        if (unwiredMark.test(name)) button.removeAttribute(name);
      button.setAttribute("aria-disabled", "true");
      button.removeAttribute("aria-haspopup");
      button.removeAttribute("aria-expanded");
      continue;
    }
    for (const { name } of [...button.attributes]) if (unwiredMark.test(name)) button.removeAttribute(name);
    // r36 gives a card's ⋯ aria-expanded, but not + Visual (open or closed); keep its markup.
    const expands = button.hasAttribute("data-vmore");
    if (expands) {
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-label", "Visual actions: " + cardMenu(visual).items.map(item => item.label.replace("…", "")).join(", "));
    }
    triggers.push({ button, rowId, visual, footage, expands, basis,
      wordless: !row.tokens?.some(token => token.spoken !== false) });
  }
  const selects = [...root.querySelectorAll("[data-sel]")].flatMap(control => {
    const rowId = control.closest("[data-rowid]")?.getAttribute("data-rowid");
    const visual = visualOf(savedDocument, rowId, control.getAttribute("data-sel"));
    if (visual?.kind !== "undefined" || visual.placement !== "placed") return [];
    const basis = captureMoveRow(savedDocument, rowId);
    if (!basis) return [];
    const allowed = typeMenu(visual).items.map(item => item.action.slice(7));
    for (const option of [...control.options]) {
      if (option.value !== "undefined" && !allowed.includes(option.value)) option.remove();
    }
    for (const {name} of [...control.attributes]) if (unwiredMark.test(name)) control.removeAttribute(name);
    const changeType = async () => {
      const type = control.value;
      control.value = "undefined";
      if (!allowed.includes(type) || !edits.writable) return;
      await edits.settled();
      const current = visualOf(edits.state().document, rowId, visual.slotId);
      if (!current || current.payloadId !== visual.payloadId || current.kind !== "undefined") return;
      const action = menuAction("change:" + type, { visual: current, rowId }, () => window.crypto.randomUUID());
      const captured = edits.cardTypeBasis(savedDocument, basis, visual.slotId, visual.payloadId);
      if (action && captured) void edits.visual(rowId, { kind: "card_type_intent", basis: captured,
        slotId: visual.slotId, payloadId: visual.payloadId, to: action.command.to }, action.label);
    };
    control.addEventListener("change", changeType);
    return [{control, changeType}];
  });
  let open = null, release = null, pointer = null, cancelTimer = null;
  let pendingPick = null, disposed = false, rename = null;
  const inside = (target) => !!target && !!open && (open.node.contains(target) || open.submenu?.contains(target));
  function showGraphicMenu(selected) {
    if (selected.submenu) { selected.submenu.querySelector("[data-z51-action]")?.focus(); return; }
    const node = document.createElement("div");
    node.setAttribute("data-menu-pop", "1");
    node.setAttribute("data-z73-graphic-menu", "");
    node.setAttribute("role", "menu");
    node.setAttribute("aria-label", "Graphic");
    const element = (tag, className, text) => { const made = document.createElement(tag); made.className = className; made.textContent = text; return made; };
    const heading = (name, meaning) => {
      const line = element("div", "z73-menu-heading", "");
      line.append(element("span", "", name), element("span", "", meaning));
      node.append(line);
    };
    heading("TRANSPARENT", "over the picture underneath");
    for (const [name, action, detail] of [["EV24 Lower third", onLowerThird && "select:lower-third", "Pinned revision 2"], ["EV24 Quote Box", onQuoteBox && "select:quote-box", "Choose a saved Research quote"],
      ["EV24 Table", onTable && "select:table", "Pinned revision 1 · paste from a sheet"]]) {
      if (!action) continue;
      const choice = element("button", "", "");
      choice.type = "button";
      choice.setAttribute("role", "menuitem");
      choice.append(element("span", "", name), element("span", "", detail));
      choice.setAttribute("data-z51-action", action);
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
    // Whole pixels: the menu it opens from can sit on a fraction of one.
    node.style.top = Math.round(Math.max(6, Math.min(rect.top, window.innerHeight - node.getBoundingClientRect().height - 6))) + "px";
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
    // Typing since this was drawn gives the row a new version. The target is still this row and this
    // visual, so take what they are now; the writer refuses anything that changes after this.
    const basis = row && captureMoveRow(state.document, trigger.rowId);
    if (!row || row.state === "excluded" || !trigger.visual && basis?.type !== trigger.basis.type) return null;
    let visual = trigger.visual && visualOf(state.document, trigger.rowId, trigger.visual.slotId);
    if (trigger.visual && (!visual || ["kind", "placement", "pinned", "cutaway", "payloadId"].some(key => visual[key] !== trigger.visual[key]))) return null;
    const graphicCard = trigger.button.closest("[data-z33-card]");
    if (visual?.kind === "graphic" && (!graphicCard && visual.placement === "overlay" ||
        graphicCard && (graphicCard.getAttribute("data-z33-card") !== visual.slotId ||
          graphicCard.getAttribute("data-z33-payload") !== visual.payloadId))) return null;
    for (const key of ["renameBasis", "stashBasis", "quoteStashBasis"]) if (visual && !trigger.visual[key]) delete visual[key];
    if (visual?.quoteStashBasis && JSON.stringify(visual.quoteStashBasis) !== JSON.stringify(trigger.visual.quoteStashBasis))
      delete visual.quoteStashBasis;
    if (visual && trigger.visual.camera) visual.camera = captureCameraFraming(state.document, trigger.rowId,
      liveCameraCard(savedDocument, state.document, trigger.rowId, trigger.visual.camera));
    if (visual) visual.commentAnchor = commentable() && trigger.visual.commentAnchor ? cardAnchorFor(state.document, trigger.rowId, visual.slotId, visual.kind === "oc" ? "on_camera" : visual.payloadId) : null;
    if (visual && onReselect && canReselect(state.document, trigger.rowId, visual.slotId)) visual = { ...visual, reselect: true };
    // Trim support belongs to the mounted occurrence, not the saved visual.
    return { ...trigger, basis, graphics: !!(onLowerThird || onTable || onQuoteBox), picker: !!onPicker, range: !!onRange, visual: trigger.visual?.trim ? { ...visual, trim: true } : visual, wordless: !row.tokens?.some(token => token.spoken !== false),
      wallAllowed: canAddWallOfText(row, state.document.rowTransitions),
      introOutro: trigger.visual ? null : introOutro()?.offer(row) ?? null };
  };
  const close = (restore, keepHold = false, leave = true) => {
    releaseOverlay(document, close);
    if (!open) return;
    const { node, trigger, submenu } = open;
    // Navigation is not a committed action; dismissal cancels it immediately.
    if (pendingPick?.navigation && pendingPick.selected === open) releasePick(pendingPick);
    open.soundController?.abort();
    open = null;
    submenu?.remove();
    node.remove();
    if (trigger.expands) trigger.button.setAttribute("aria-expanded", "false");
    if (restore) (trigger.prose ?? trigger.button)?.focus();
    if (!pointer && !keepHold) endHold(restore && trigger.button ? { ...focusFor(trigger), ifActive: trigger.button } : undefined);
    if (trigger.snapshot && leave) void edits.leave(null);
  };
  const closeRename = (restore = false) => {
    if (!rename) return;
    const { node, trigger, release: done } = rename;
    rename = null;
    releaseOverlay(document, closeRename);
    node.remove();
    if (restore && root.contains(trigger.button)) trigger.button.focus({ preventScroll: true });
    void done(restore ? { ...focusFor(trigger), ifActive: trigger.button } : undefined);
  };
  const showRename = (trigger, basis) => {
    const done = edits.holdBlurRefresh();
    close(false);
    closeRename();
    claimOverlay(document, closeRename);
    // S03 r36's placement-name dialog (data-r20ren), anchored to the card.
    const node = document.createElement("div");
    node.setAttribute("role", "dialog");
    node.setAttribute("aria-label", "Rename this placement");
    node.setAttribute("data-r20ren", "1");
    const label = document.createElement("label");
    label.append(document.createTextNode("Display name for this placement"));
    const input = document.createElement("input");
    input.type = "text";
    input.setAttribute("data-r20renin", "1");
    input.value = basis.displayName || basis.sourceName;
    label.append(input);
    const hint = document.createElement("span");
    hint.textContent = (basis.sourceName ? "Source: " + basis.sourceName + ". " : "") +
      "Other placements and the source keep their names. Leave it empty to use the source name.";
    const buttons = document.createElement("div");
    const save = document.createElement("button"), cancel = document.createElement("button");
    save.type = cancel.type = "button";
    save.setAttribute("data-r20rensave", "1");
    cancel.setAttribute("data-r20rencancel", "1");
    save.textContent = "Save";
    cancel.textContent = "Cancel";
    buttons.append(save, cancel);
    node.append(label, hint, buttons);
    const card = trigger.button.closest("[data-slot]") ?? trigger.button;
    const rect = card.getBoundingClientRect();
    node.style.left = Math.max(8, Math.min(rect.right - 300, window.innerWidth - 308)) + "px";
    node.style.top = Math.max(8, Math.min(window.innerHeight - 190, rect.bottom + 6)) + "px";
    rename = { node, trigger, release: done };
    const submit = () => {
      if (rename?.node !== node) return;
      const value = input.value;
      const name = value.trim();
      // A deliberate Save is the only dispatch. Cancel/Escape/no-op never
      // creates an Undo or save. Staleness is checked again by the writer.
      if (name === (basis.displayName || basis.sourceName) || (!basis.displayName && !name)) {
        closeRename(true);
        return;
      }
      const undoLabel = name && name !== basis.sourceName ? "Rename placement to “" + name + "”" : "Restore placement name";
      const focus = { ...focusFor(trigger), ifActive: trigger.button };
      const queued = edits.visual(trigger.rowId, { kind: "rename_card_intent", basis, name: value }, undoLabel, focus);
      closeRename(true);
      void queued;
    };
    save.addEventListener("click", submit);
    cancel.addEventListener("click", () => closeRename(true));
    node.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape" || (event.key === "Enter" && event.target === input)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") closeRename(true);
        else submit();
      }
    });
    frame.append(node);
    input.focus({ preventScroll: true });
  };
  const show = (trigger, menu, keyboard, evidence = null, checkedAudio = false) => {
    // The protected read runs only on opening this specific menu. No sound is
    // always selectable; Full stays disabled until the saved evidence returns.
    const probing = !checkedAudio && menu.sound?.canCheck && !!edits.standaloneSoundEvidence;
    if (probing) menu = cardMenu({ ...liveTrigger(trigger)?.visual,
      sound: { ...menu.sound, fullRefusal: "Checking clip audio…" } });
    closeRename(false);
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
    open = { trigger, node, at: { left: at.left, top: at.top }, sound: menu.sound, soundEvidence: evidence };
    if (probing) {
      const selected = open, controller = new AbortController();
      selected.soundController = controller;
      void Promise.resolve().then(() => edits.standaloneSoundEvidence(menu.sound.row, controller.signal)).catch(() => null).then(receipt => {
        if (disposed || controller.signal.aborted || open !== selected || pendingPick) return;
        const live = liveTrigger(trigger), sound = live?.visual?.sound, state = edits.state();
        if (!sound || !same(sound.row, selected.sound.row)) { close(true); return; }
        const valid = receipt && receipt.revision === state.revision && receipt.digest === state.digest &&
          state.save === "saved";
        const audio = valid ? receipt.audio : null;
        const active = document.activeElement;
        const focusedRadio = active?.getAttribute?.("data-z51-sound-choice");
        const focusedAction = active?.getAttribute?.("data-z51-action");
        const resolved = { ...sound, fullRefusal: sound.canCheck && audio === "audible" ? null :
          sound.canCheck && audio === "silent" ? "This clip has no audio." : sound.fullRefusal };
        show(trigger, cardMenu({ ...live.visual, sound: resolved }), false, valid ? receipt : null, true);
        if (focusedRadio || focusedAction) {
          const next = [...open.node.querySelectorAll("[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]")]
            .find(item => focusedRadio ? item.getAttribute("data-z51-sound-choice") === focusedRadio :
              item.getAttribute("data-z51-action") === focusedAction);
          next?.focus({ preventScroll: true });
        }
      });
    }
    if (keyboard) node.querySelector("[data-z51-action]")?.focus({ preventScroll: true });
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
      if (type === "graphic" && (onTable || onLowerThird || onQuoteBox)) { showGraphicMenu(selected); return; }
      const openPanel = type === "lower-third" ? onLowerThird : type === "table" ? onTable : type === "quote-box" ? onQuoteBox : null;
      if (openPanel) {
        if (openPanel(trigger.snapshot, trigger.prose) && open === selected) close(false, false, false);
        return;
      }
      if (["clip", "still"].includes(type) && onPicker) {
        if (onPicker(type, trigger.rowId, trigger.snapshot)) close(false, false, false);
        return;
      }
      if (!selectionTypeAvailable(type)) return;
      close(false, false, false);
      void edits.visual(trigger.rowId, { kind: "selected_words_visual", type, snapshot: trigger.snapshot },
        "Add " + SHORT_NAME[type] + " on selected words", { rowId: trigger.rowId, offset: trigger.words.endOffset });
      return;
    }
    // A committed action owns a separate blur hold, even after its popover
    // closes. Navigation alone remains tied to the open menu.
    const intent = { selected, navigation: action === "io:menu" || action === "io:back" || action === "type" || action === "reselect" || action === "rename" || action === "comment" || action.startsWith("pick:") || action.startsWith("range:"), release: edits.holdBlurRefresh() };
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
      if (live.visual?.placement === "overlay" &&
          JSON.stringify(live.visual.overlayBasis) !== JSON.stringify(selected.overlayBasis)) {
        if (stillOpen) close(false);
        return;
      }
      if (action.startsWith("passage:") &&
          live.visual?.passage?.overlayId !== trigger.visual?.passage?.overlayId) { if (stillOpen) close(false); return; }
      if (action.startsWith("sound:")) {
        const sound = live.visual?.sound, receipt = selected.soundEvidence, state = edits.state();
        if (!sound || !selected.sound || !same(sound.row, selected.sound.row)) {
          if (stillOpen) close(true);
          return;
        }
        if (action === "sound:" + sound.policy) {
          if (stillOpen) close(true);
          return;
        }
        if (action === "sound:full") {
          if (!sound.canCheck || receipt?.audio !== "audible" || receipt.revision !== state.revision || receipt.digest !== state.digest) {
            if (stillOpen) close(true);
            return;
          }
          live.visual.sound = { ...sound, fullRefusal: null };
        }
      }
      const choices = action === "type" ? cardMenu(live.visual) : live.visual
        ? (action.startsWith("change:") ? typeMenu(live.visual) : cardMenu(live.visual)) : addMenu(live);
      if (action.startsWith("io:")) {
        if (action === "io:back") { show(trigger, addMenu(live), keyboard); return; }
        // Someone else has just added it here. Closing lets the page draw their card.
        if (!live.introOutro) { if (stillOpen) close(false); return; }
        const menu = introOutroMenu(live.introOutro);
        if (action === "io:menu") { show(trigger, menu, keyboard); return; }
        if (menu.items.some(item => item.action === action)) void introOutro()?.add(action.slice(3), live.rowId);
        if (stillOpen) close(false);
        return;
      }
      if (!choices.items.some(item => item.action === action)) { if (stillOpen) close(false); return; }
      if (action === "reselect") {
        // Acquire the new owner synchronously before either menu hold is released.
        onReselect?.(live.rowId, live.visual.slotId, trigger.button);
        if (stillOpen) close(false);
        return;
      }
      if (action === "comment") {
        onComment?.(live.visual.commentAnchor);
        if (stillOpen) close(false);
        return;
      }
      if (action === "rename") {
        showRename(trigger, live.visual.renameBasis);
        return;
      }
      if (action === "type") { show(trigger, typeMenu(live.visual), keyboard); return; }
      if (action === "trim" && trigger.footage) {
        // Open before releasing the hold, so a pending blur cannot redraw over it.
        void edits.openFootage(trigger.footage, true);
        if (stillOpen) close(false);
        return;
      }
      if (action.startsWith("pick:") || action.startsWith("range:")) {
        const type = action.split(":")[1];
        const accepted = action.startsWith("pick:") ? onPicker?.(type, live.rowId, null, live.basis)
          : onRange?.(type, live.basis, trigger.button);
        if (accepted && stillOpen) close(false);
        return;
      }
      if (action.startsWith("add:") && action !== "add:wall" && live.basis) {
        void edits.visual(live.rowId, { kind: "row_add_visual", type: action.slice(4), basis: live.basis }, "Add " + SHORT_NAME[action.slice(4)], focusFor(trigger));
        if (stillOpen) close(false);
        return;
      }
      const picked = menuAction(action, live, () => window.crypto.randomUUID());
      if (!picked) return;
      // Queue before releasing the hold. Do not steal focus after dismissal.
      const replacement = picked.command.kind === "replace_research_clip";
      const command = action.startsWith("change:") && trigger.basis && live.visual?.payloadId
        ? { kind: "card_type_intent", basis: edits.cardTypeBasis(savedDocument, trigger.basis, live.visual.slotId, live.visual.payloadId),
          slotId: live.visual.slotId, payloadId: live.visual.payloadId, to: picked.command.to,
          ...(replacement && { replacement: picked.command,
            confirmReplacement: dropped => window.confirm(picked.label + "?\n\n" + dropped.map(detail => detail.message).join("\n")) }) }
        : picked.command;
      const result = edits.visual(trigger.rowId, command, picked.label,
        stillOpen ? (action === "stash" ? { selector: "#next-z11-row2 [data-stash-btn]" }
          : action === "add:wall" ? { selector: '[data-rowid="' + CSS.escape(trigger.rowId) + '"] [data-wall-copy] summary' }
          // Changed, On Camera is a new visual under a new name, so its own ⋯ is gone too.
          : focusFor(trigger, replacement || action === "delete" || live.visual?.kind === "oc")) : undefined);
      if (action === "stash") void result.then(saved => { if (saved?.ok) onStashed?.(live.visual?.quote === true); });
      if (stillOpen) close(action.startsWith("sound:"));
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
        const menu = live.visual ? cardMenu(live.visual) : addMenu(live);
        if (menu.items.length) {
          show(trigger, menu, keyboard);
          if (live.visual?.placement === "overlay") open.overlayBasis = live.visual.overlayBasis;
        }
      }
    } else if (trigger) {
      close(false);
    } else {
      const choice = open && (event.target.closest?.("[data-menu-pop] [role=menuitem]") ??
        event.target.closest?.("[data-menu-pop] [role=menuitemcheckbox]") ??
        event.target.closest?.("[data-menu-pop] [role=menuitemradio]"));
      if (choice && inside(choice)) void pick(choice, keyboard);
    }
    endPointer();
  };
  const pointerdown = (event) => {
    if (rename && !rename.node.contains(event.target)) closeRename(false);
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
  // Switching apps closes a menu, but never throws away a half-typed name.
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
    const items = [...(open.submenu?.contains(event.target) ? open.submenu : open.node).querySelectorAll("[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]")];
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
    for (const {control, changeType} of selects) control.removeEventListener("change", changeType);
    closeRename(false);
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
  dispose.openSelection = ({ snapshot, rect, prose, keyboard, graphicOnly = false }) => {
    if (disposed || !edits.writable) return false;
    const words = resolveSelection(edits.state().document, snapshot);
    if (!words) return false;
    const shortcut = /Mac/u.test(window.navigator.platform) ? "⌘⇧F" : "Ctrl+Shift+F";
    show({ snapshot, words, rect, prose, rowId: snapshot.rowId }, selectionMenu(words, shortcut, !!(onTable || onLowerThird || onQuoteBox), !!onPicker), keyboard);
    const graphic = open?.node.querySelector('[data-z51-action="select:graphic"]');
    graphic?.setAttribute("aria-haspopup", "menu");
    graphic?.setAttribute("aria-expanded", "false");
    if (graphicOnly && graphic) showGraphicMenu(open);
    return true;
  };
  dispose.close = () => { closeRename(false); close(false); };
  dispose.isSelectionOpen = () => !!open?.trigger.snapshot;
  dispose.isRenameOpen = () => !!rename;
  return dispose;
}
