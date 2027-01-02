import { isYouTubeThumbnail } from "./clip-pictures.js";
import { condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { resolveScriptUse } from "./saved-research-uses.js";
import { markThumbnail } from "./view-thumbnails.js";
import { mountReselectHover } from "./z51-reselect-hover.js";
import { isAuthoringReadOnly } from "./authoring-role.js";
import { APPROXIMATE_TIMES, approximateTimesMark } from "./approximate-times.js";
import { insertCard } from "./z20-card-order.js";
import { footageCommentAnchorId, footageOccurrences } from "./z31-footage-model.js";
import * as narrated from "./z31-footage-narrated.generated.js";
import * as viewerNarrated from "./z31-footage-viewer-narrated.generated.js";
import * as wordless from "./z31-footage-wordless.generated.js";
import * as viewerWordless from "./z31-footage-viewer-wordless.generated.js";
import * as wordlessComment from "./z31-footage-wordless-comment.generated.js";
import * as viewerWordlessComment from "./z31-footage-viewer-wordless-comment.generated.js";

export function footageTemplate(card, role) {
  const viewer = isAuthoringReadOnly(role);
  if (card.kind !== "visual_only") return viewer ? viewerNarrated : narrated;
  if (card.commentCount > 0) return viewer ? viewerWordlessComment : wordlessComment;
  return viewer ? viewerWordless : wordless;
}

const quoted = text => "“" + text.replace(/[“”]/g, "") + "”";
const seconds = value => value.toFixed(1) + "s";

// r36's card text (headline, durationLine, soundLine) and labels (cardAria, defaultNote,
// vmAria), from the saved occurrence. A visuals-only row reads its clip's words; a
// narrated card reads its title, the time its words need and its sound.
function footageText(card) {
  const standalone = card.kind === "visual_only";
  const headline = standalone && !card.plain ? card.displayName || quoted(card.transcript) : card.title;
  const duration = card.plain ? [card.plain.range, card.plain.words].filter(Boolean).join(" · ") :
    standalone || card.needSeconds === null
    ? (card.selectedSeconds === null ? "Selected range unavailable" : seconds(card.selectedSeconds) + " selected")
    : "~" + seconds(card.needSeconds) + " needed";
  const soundDescription = { mute: "No program sound plays.", quiet: "Program sound plays quietly.",
    full: "Program sound plays at full level." }[card.audioPolicy] ?? "Program sound is unavailable.";
  const note = card.plain ? duration : card.localVideoId
    ? "Local video in a visual-only row." + (card.audioPolicy === "mute" ? " No sound." : "")
    : standalone
    ? "Visual-only footage row timed by its media. " + soundDescription + " There are no narration anchors."
    : card.waiting ? "Waiting for words."
      : card.cutaway ? "Full-frame footage cutaway. Narration is VO until On Camera resumes."
        : "Full-frame footage. Narration is VO over this range.";
  const row = !standalone && card.ordinal !== null && card.rowName ? quoted(card.rowName) + ", visual " + card.ordinal + ", " : "";
  return {
    headline, note, label: row + "Footage, " + headline + ". " + note +
      (card.approximateTimes ? " " + APPROXIMATE_TIMES : "") + " — activate for details",
    duration: card.waiting ? "Waiting for words · " + duration : duration,
    sound: { mute: "No sound", quiet: "Quiet sound", full: "Full sound" }[card.audioPolicy] ?? "Sound unavailable",
  };
}

function commentMarkerLabel(card) {
  return "Visual · " + card.title + ". " + card.commentCount +
    (card.commentCount === 1 ? " comment." : " comments.") + " Opens in the Comments sidebar.";
}

// Every lift's header ends its badges with a flexible spacer. Add a runtime chip
// before it, in the spacer's own room, without changing captured paths.
function insertBeforeSpacer(element, spacerPath, chip) {
  const header = [...element.children].find(node => node.getAttribute("data-df-node") === "0.0");
  const spacer = [...(header?.children ?? [])].find(node => node.getAttribute("data-df-node") === spacerPath);
  if (!spacer) throw new Error("Missing footage header spacer");
  header.insertBefore(chip, spacer);
}

function insertNarratedCommentMarker(document, element, card) {
  const marker = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
  marker.setAttribute("type", "button");
  marker.setAttribute("data-cmt-marker", footageCommentAnchorId(card));
  marker.setAttribute("data-z31-narrated-comment", "");
  marker.setAttribute("aria-label", commentMarkerLabel(card));
  marker.append(document.createTextNode("❝ " + card.commentCount));
  insertBeforeSpacer(element, "0.0.2", marker);
}

export function createFootageCard(document, card, viewport, role) {
  const template = footageTemplate(card, role);
  const standalone = card.kind === "visual_only";
  const comments = standalone && card.commentCount > 0;
  const text = footageText(card);
  const values = {
    "0:data-slot": card.placementId,
    "0:aria-label": text.label,
    "0.0.0.0.0:text": standalone ? "Footage" : card.ordinal === null ? "—" : String(card.ordinal),
    "0.1.0:aria-label": text.headline,
    "0.1.1.0.0.0:text": standalone && !card.plain && card.displayName && card.sourceTitle ? quoted(card.transcript) : text.headline,
    "0.1.1.1.0.0:text": text.duration,
  };
  if (!standalone) {
    values["0.0.1.0.0:text"] = "Footage";
    values["0.1.1.2.0.0:text"] = text.sound;
  }
  if (comments) Object.assign(values, {
    "0.0.1:data-cmt-marker": footageCommentAnchorId(card),
    "0.0.1:aria-label": commentMarkerLabel(card),
    "0.0.1.0.0:text": "❝ " + card.commentCount,
  });
  if (!isAuthoringReadOnly(role)) {
    const path = standalone && !comments ? "0.0.2" : "0.0.3";
    Object.assign(values, {
      [path + ":data-vmore"]: card.placementId,
      [path + ":aria-haspopup"]: "menu",
      [path + ":aria-label"]: "Visual actions: Trim, Change type, Stash, Comment, Delete",
      [path + ".0:text"]: "⋯",
    });
  }
  // The media slot starts empty; paintFootageFrame may later fill it with a
  // verified frame. No src or player.
  const element = template.instantiate(document, viewport, values);
  if (standalone) {
    const body = [...element.children].find(node => node.getAttribute("data-df-node") === "0.1");
    const lines = [...(body?.children ?? [])].find(node => node.getAttribute("data-df-node") === "0.1.1");
    if (!lines) throw new Error("Missing footage text lines");
    const sound = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    sound.setAttribute("data-z31-sound", "");
    sound.append(document.createTextNode(text.sound));
    lines.append(sound);
  }
  if (!standalone && footageCommentAnchorId(card) && card.commentCount > 0) {
    insertNarratedCommentMarker(document, element, card);
  }
  // The card is a button, so its own name (footageText) says the sentence as well.
  if (card.approximateTimes) insertBeforeSpacer(element, standalone && !comments ? "0.0.1" : "0.0.2", approximateTimesMark(document));
  if (card.displayName && card.sourceTitle) {
    const body = [...element.children].find(node => node.getAttribute("data-df-node") === "0.1");
    const [names, name, source] = ["div", "span", "span"].map(tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag));
    names.setAttribute("data-dispname", card.placementId);
    name.setAttribute("data-z51-renamed-title", "");
    source.setAttribute("data-z51-source-name", "");
    name.append(document.createTextNode(card.displayName));
    source.append(document.createTextNode("Source: " + card.sourceTitle));
    // Retain the source attribution; only standalone footage keeps the transcript beside the picture.
    names.append(name, source);
    if (body) element.insertBefore(names, body);
  }
  const attributes = {
    "data-z31-footage": card.key, "data-z31-row": card.rowId,
    "data-z31-placement": card.placementId, "data-z31-payload": card.payloadId,
    "data-z31-kind": card.kind, "data-z31-media": "unavailable",
  };
  if (footageCommentAnchorId(card)) attributes["data-card-comment-id"] = footageCommentAnchorId(card);
  if (card.clipId) Object.assign(attributes, {
    "data-z31-clip": card.clipId, "data-z31-clip-version": String(card.clipVersion),
    "data-z31-repeat-count": String(card.repeatCount), "data-z31-repeat-index": String(card.repeatIndex),
  });
  if (card.selected) Object.assign(attributes, {
    "data-z31-start-frame": String(card.selected.startFrame),
    "data-z31-end-frame": String(card.selected.endFrame),
  });
  attributes["data-audit-controller"] = "false";
  if (card.cue !== null) attributes["data-z31-cue"] = String(card.cue);
  if (card.waiting) attributes["data-z31-waiting"] = "true";
  if (card.cutaway) attributes["data-z31-cutaway"] = "true";
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  // Opening the clip (the card itself), ⋯ and the comment marker are not wired yet. They
  // look as designed, say "Not available yet" only on hover or focus (z31-footage.css),
  // and do nothing.
  for (const control of [element, ...element.querySelectorAll("button")]) markUnavailable(control, "data-z31-unwired",
    control === element ? condition("script.card.footage.no-selector") : controlDescriptor(control, {
      "data-vmore": condition("script.card.menu.not-editing"),
      "data-cmt-marker": condition("script.card.comment-marker.no-thread"),
    }));
  markThumbnail(element, element.children[1], mediaSlot(element));
  return element;
}

// Walks any iterable children (a browser HTMLCollection or a test double).
function mediaSlot(node) {
  if (node.getAttribute?.("data-df-node") === "0.1.0") return node;
  for (const child of node.children ?? []) {
    const found = mediaSlot(child);
    if (found) return found;
  }
  return null;
}

// Paint exactly as S03 r36 draws a clip thumbnail, into the captured slot only.
export function paintFootageFrame(element, card, url) {
  const slot = mediaSlot(element);
  if (!slot || typeof url !== "string" || !(url.startsWith("data:image/") || isYouTubeThumbnail(url))) return false;
  Object.assign(slot.style, { backgroundColor: "#0f1116", backgroundImage: `url("${url}")`,
    backgroundSize: "cover", backgroundPosition: "center" });
  // r36 thumbAria: a shown picture is named by its clip's words.
  slot.setAttribute("aria-label", quoted(card.transcript));
  element.setAttribute("data-z31-media", "frame");
  slot.setAttribute("data-view-thumbnail", "frame");
  if (element.ownerDocument?.defaultView?.CustomEvent) {
    element.dispatchEvent(new element.ownerDocument.defaultView.CustomEvent("vera-thumbnail-painted", { bubbles: true }));
  }
  return true;
}

// The footage jump (r36 r12Goto and visFlash): bring use `index` (0-based, script order)
// of a logged clip to 90 px below the top of the script pane, then flash a gold ring.
export function jumpToFootage(root, clipId, index, timers = globalThis) {
  const card = [...root.querySelectorAll("[data-z31-footage]")]
    .filter(node => node.getAttribute("data-z31-clip") === clipId)[index];
  return flashScriptLocation(card, timers);
}

export function flashScriptLocation(card, timers) {
  const scroller = card?.closest("[data-scroller]");
  if (!card || !scroller) return null;
  scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 90;
  timers.setTimeout(() => card.animate?.([{ boxShadow: "0 0 0 3px #c49b50" },
    { boxShadow: "0 0 0 3px #c49b50", offset: 0.6 }, { boxShadow: "0 0 0 3px rgb(196 155 80 / 0%)" }],
  { duration: 1200, easing: "ease-out" }), 60);
  return card;
}

// Exact saved occurrence, not the order of rendered cards. Some valid uses
// (audio, legacy attachments) do not have a Z31 card; land on their exact row.
export function jumpToFootageUse(root, savedDocument, snapshot, timers = globalThis) {
  const use = resolveScriptUse(savedDocument, snapshot);
  if (!use) return null;
  const row = [...root.querySelectorAll("[data-rowband]")].find(node => node.getAttribute("data-rowband") === use.rowId);
  if (!row) return null;
  const card = [...row.querySelectorAll("[data-z31-footage]")].find(node =>
    node.getAttribute("data-z31-placement") === use.placementId &&
    node.getAttribute("data-z31-clip") === use.clipId &&
    node.getAttribute("data-z31-clip-version") === String(use.version));
  return flashScriptLocation(card ?? row, timers);
}

export function mountFootage(root, savedDocument, viewport, role, commentCounts, picture, writable = role === "producer" || role === "editor", localFiles) {
  const cards = footageOccurrences(savedDocument, commentCounts, localFiles);
  if (root.id !== "z20-script" || root.querySelector("[data-z31-footage]")) {
    throw new Error("Invalid or already populated footage root");
  }
  const expected = new Map(cards.map(card => [card.rowId, card.rowType]));
  const joined = new Map(), seen = new Set();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw new Error("Invalid or duplicate Z20 block identity");
    seen.add(id);
    if (!expected.has(id)) continue;
    const cells = side => [...block.children].filter(cell => cell.getAttribute("data-z20-mount") === side);
    const left = cells("left"), right = cells("right");
    if (block.getAttribute("data-z20-kind") !== "row" || block.getAttribute("data-z20-row-kind") !== expected.get(id) ||
        block.getAttribute("data-rowband") !== id || left.length !== 1 || right.length !== 1 ||
        left[0].getAttribute("data-leftcell") !== id || right[0].getAttribute("data-rowid") !== id) {
      throw new Error("Invalid Z20 footage slot: " + id);
    }
    const strips = [...right[0].children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw new Error("Invalid Z20 footage strip: " + id);
    }
    joined.set(id, right[0]);
  }
  if (joined.size !== expected.size) throw new Error("Missing Z20 footage slot");
  const mounts = cards.map(card => ({ card, cell: joined.get(card.rowId),
    node: createFootageCard(root.ownerDocument, card, viewport, role) }));
  const hover = mountReselectHover(root, savedDocument, mounts.map(({ node, card }) => ({
    element: node, rowId: card.rowId, slotId: card.placementId, kind: "footage",
  })), viewport, writable && (role === "producer" || role === "editor"));
  let disposed = false;
  const dispose = () => { disposed = true; hover.dispose(); for (const { node } of mounts) node.remove(); };
  try {
    for (const { cell, card, node } of mounts) insertCard(cell, savedDocument, "z31", card.placementId, node);
  } catch (error) {
    dispose();
    throw error;
  }
  if (typeof picture === "function") {
    for (const { card, node } of mounts) {
      Promise.resolve().then(() => picture(card))
        .then(url => { if (!disposed && url) paintFootageFrame(node, card, url); })
        .catch(() => { /* Any failure keeps the design's empty look. */ });
    }
  }
  return { dispose, resize(size) {
    for (const { node } of mounts) node.setAttribute("data-df-variant", size);
    hover.resize(size);
  } };
}
