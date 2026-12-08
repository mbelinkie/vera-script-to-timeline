import { insertCard } from "./z20-card-order.js";
import { footageOccurrences } from "./z31-footage-model.js";
import * as narrated from "./z31-footage-narrated.generated.js";
import * as viewerNarrated from "./z31-footage-viewer-narrated.generated.js";
import * as wordless from "./z31-footage-wordless.generated.js";
import * as viewerWordless from "./z31-footage-viewer-wordless.generated.js";
import * as wordlessComment from "./z31-footage-wordless-comment.generated.js";
import * as viewerWordlessComment from "./z31-footage-viewer-wordless-comment.generated.js";

export function footageTemplate(card, role) {
  const viewer = role === "viewer";
  if (card.kind !== "visual_only") return viewer ? viewerNarrated : narrated;
  if (card.commentCount > 0) return viewer ? viewerWordlessComment : wordlessComment;
  return viewer ? viewerWordless : wordless;
}

export function createFootageCard(document, card, viewport, role) {
  const template = footageTemplate(card, role);
  const standalone = card.kind === "visual_only";
  const comments = standalone && card.commentCount > 0;
  const label = "Footage: " + card.title + (card.waiting ? " · Waiting for words" : "") +
    (card.selected ? " · Frames " + card.selected.startFrame + "–" + card.selected.endFrame + " (end exclusive)" : " · Selected range unavailable") +
    (card.repeatCount > 1 ? " · Use " + card.repeatIndex + " of " + card.repeatCount : "");
  const selected = card.selected
    ? "Selected: " + card.selected.durationFrames + " frames"
    : "Selected range unavailable";
  const values = {
    "0:data-slot": card.placementId,
    "0:aria-label": label,
    "0.0.0.0.0:text": standalone ? "Footage" : card.ordinal === null ? "—" : String(card.ordinal),
    "0.1.0:aria-label": "Thumbnail unavailable: " + card.title,
    "0.1.1.0.0.0:text": standalone ? card.transcript : card.title,
    "0.1.1.1.0.0:text": standalone ? selected : card.waiting ? "Waiting for words · " + selected : selected,
  };
  if (!standalone) {
    values["0.0.1.0.0:text"] = "Footage";
    values["0.1.1.2.0.0:text"] = card.audioPolicy === "mute" ? "Sound off" :
      card.audioPolicy === "quiet" ? "Sound quiet" : card.audioPolicy === "full" ? "Sound on" : "Sound unavailable";
  }
  if (comments) Object.assign(values, {
    "0.0.1:data-cmt-marker": card.placementId,
    "0.0.1:aria-label": card.commentCount + " comments · Read only",
    "0.0.1.0.0:text": String(card.commentCount),
  });
  if (role !== "viewer") {
    const path = standalone && !comments ? "0.0.2" : "0.0.3";
    Object.assign(values, {
      [path + ":data-vmore"]: card.placementId,
      [path + ":aria-haspopup"]: "menu",
      [path + ":aria-label"]: "Footage menu: " + card.title,
      [path + ".0:text"]: "⋯",
    });
  }
  // The media slot starts empty; paintFootageFrame may later fill it with a
  // verified frame. No src, player or click handlers.
  const element = template.instantiate(document, viewport, values);
  const attributes = {
    "data-z31-footage": card.key, "data-z31-row": card.rowId,
    "data-z31-placement": card.placementId, "data-z31-payload": card.payloadId,
    "data-z31-kind": card.kind, "data-z31-media": "unavailable",
    "aria-disabled": "true", title: "Read-only footage draft · Playback unavailable",
  };
  if (card.clipId) Object.assign(attributes, {
    "data-z31-clip": card.clipId, "data-z31-clip-version": String(card.clipVersion),
    "data-z31-repeat-count": String(card.repeatCount), "data-z31-repeat-index": String(card.repeatIndex),
  });
  if (card.selected) Object.assign(attributes, {
    "data-z31-start-frame": String(card.selected.startFrame),
    "data-z31-end-frame": String(card.selected.endFrame),
  });
  if (card.cue !== null) attributes["data-z31-cue"] = String(card.cue);
  if (card.waiting) attributes["data-z31-waiting"] = "true";
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  // Keep the captured chrome but explicitly mark each button as inert.
  for (const button of element.querySelectorAll("button")) {
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("title", "Not available in the read-only draft");
  }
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
  if (!slot || typeof url !== "string" || !url.startsWith("data:image/")) return false;
  Object.assign(slot.style, { backgroundColor: "#0f1116", backgroundImage: `url("${url}")`,
    backgroundSize: "cover", backgroundPosition: "center" });
  slot.setAttribute("aria-label", "Footage frame: " + card.title);
  element.setAttribute("data-z31-media", "frame");
  return true;
}

export function mountFootage(root, savedDocument, viewport, role, commentCounts, picture) {
  const cards = footageOccurrences(savedDocument, commentCounts);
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
  let disposed = false;
  const dispose = () => { disposed = true; for (const { node } of mounts) node.remove(); };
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
  } };
}
