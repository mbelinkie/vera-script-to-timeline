import { condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { markThumbnail } from "./view-thumbnails.js";
import * as still from "./z32-still-default.generated.js";
import * as viewer from "./z32-still-viewer.generated.js";
import * as standalone from "./z32-still-standalone.generated.js";
import * as capture from "./z32-capture.generated.js";
import * as placeholder from "./z32-placeholder.generated.js";
import * as need from "./z32-need-to-find.generated.js";
import * as undefinedCard from "./z32-undefined.generated.js";
import { createWallOfTextCard } from "./z32-wall-of-text.js";
import { sameOriginImageURL } from "./z32-card-model.js";
import { parseHoldSeconds } from "../visual-only-actions.js";

const labels = new Map([
  ["still", "Still Image"], ["web-capture", "Web Capture"],
  ["placeholder", "Onscreen Placeholder"], ["need-to-find", "Need to Find"],
  ["undefined", "Visual Undefined"],
]);
const templates = new Map([
  ["web-capture", capture], ["placeholder", placeholder],
  ["need-to-find", need], ["undefined", undefinedCard],
]);

export function z32Template(card, role) {
  if (card.kind === "wall-of-text") return null;
  if (card.kind !== "still") {
    const template = templates.get(card.kind);
    if (!template) throw Error("Unknown Z32 card kind");
    return template;
  }
  // Only the ordinary still viewer shape was captured. createZ32Card takes the
  // editing controls off the other shapes for a Viewer.
  if (card.placement === "standalone") return standalone;
  // r36 draws a Still Image card the same way whether or not its picture is chosen yet.
  if (!canEdit(role)) return viewer;
  return still;
}

const canEdit = role => role === "producer" || role === "editor";

const optionLabels = [
  ["undefined", "Visual Undefined"], ["oc", "On Camera"], ["clip", "Footage"],
  ["still", "Still Image"], ["capture", "Web Capture"], ["graphic", "Graphic"],
  ["placeholder", "Onscreen Placeholder"], ["needfind", "Need to Find"],
];
const actionLabel = "Visual actions: Trim, Change type, Stash, Comment, Delete";
// A Still Image's ⋯ names exactly the items in its menu (z51-visual-menus.js cardMenu).
// A standalone card opens no menu yet, so it keeps r36's label.
const cardActionLabel = card => card.kind !== "still" || card.placement === "standalone" ? actionLabel :
  "Visual actions: Rename, " + (card.canReselect ? "Reselect range, " : "") + "Change type, " + (card.canStash === false ? "" : "Stash, ") + "Comment, Delete";

const notes = new Map([
  ["need-to-find", "Full-frame visual request. Narration is VO over this range; found footage replaces the request without changing its row-local ordinal or exact anchors."],
  ["placeholder", "Full-frame placeholder. Narration is VO over this range until the future visual is designed; replacing it keeps the same ordinal and anchors."],
  ["still", "Full-frame still image. Narration is VO over this range."],
  ["web-capture", "Full-frame web capture. Narration is VO over this range."],
]);

// r36's card label (cardAria with defaultNote, then stripAria and the row-name rewrite in S03
// Integrated Authoring r36). Only the swap hint's full stop survives stripAria.
export function z32CardLabel(card) {
  const label = labels.get(card.kind);
  const headline = z32Headline(card);
  const note = card.kind === "undefined" ? "" : card.placement === "waiting" ? "Waiting to attach to words." :
    !card.rowWords ? "Visual-only row timed by duration; there are no narration anchors." : notes.get(card.kind);
  return (card.rowWords && card.displayOrdinal ? "“" + card.rowName + "”, visual " + card.displayOrdinal + ", " : "") +
    label + (headline ? ", " + headline : "") + (note ? ". " + note : "") +
    (card.kind === "undefined" ? "" : " — activate for details") + (card.swappable ? "." : "");
}

const z32Headline = card => card.detail ?? (card.kind === "placeholder" ? "Placeholder" : "");

// r36 bigText: Need to Find says so; a placeholder shows its text up to the first dash or
// sentence end, at most 42 characters; a still or capture with no picture shows its title.
function thumbText(card) {
  if (card.kind === "need-to-find") return "NEED TO FIND";
  // A web address is too long for the small picture, and is the title beside it anyway.
  if (card.kind === "web-capture" && card.url && card.detail) return "WEB CAPTURE";
  if (card.kind !== "placeholder") return z32Headline(card);
  const text = (card.detail || "PLACEHOLDER").split("—")[0].trim().split(/(?<=[.:])\s/u)[0] || "PLACEHOLDER";
  return text.slice(0, 42);
}

// Saved hold seconds, written as the existing app writes them (4 → "4.0").
const holdText = value => value === null ? "" : Number.isInteger(Number(value)) ? Number(value).toFixed(1) : value;

function wireHold(input, root, card, edits) {
  let saved = holdText(card.holdSeconds), pending = false;
  input.setAttribute("inputmode", "decimal");
  const commit = async () => {
    if (pending || !root.isConnected) return;
    if (!edits.writable) { input.value = saved; return; }
    const seconds = parseHoldSeconds(input.value);
    if (seconds === null) {
      input.value = saved;
      input.setCustomValidity("Enter a positive hold in seconds with up to three decimal places.");
      input.reportValidity();
      input.setCustomValidity("");
      return;
    }
    if (seconds === Number(saved)) { input.value = saved; return; }
    pending = input.readOnly = true;
    try {
      const { rowId, payloadId } = card;
      const result = await edits.visual(rowId, { kind: "set_visual_only_hold", rowId, payloadId, holdSeconds: seconds },
        "Set visual hold");
      if (result.ok) saved = holdText(String(seconds));
    } finally {
      pending = input.readOnly = false;
      input.value = saved;
    }
  };
  input.addEventListener("change", commit);
  input.addEventListener("keydown", event => {
    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { if (!pending) input.value = saved; return; }
    return commit();
  });
}

// Native label/input, outside the generated template's captured control loop.
function appendStillCredit(document, root, card, role, edits, mounted) {
  const { show, basis } = card.stillCredit;
  const label = document.createElement("label"), input = document.createElement("input");
  label.className = "z32-still-credit";
  input.type = "checkbox";
  input.setAttribute("data-still-credit", "");
  input.checked = show;
  const writable = () => canEdit(role) && !!edits?.writable && !!basis?.credit;
  input.disabled = !writable();
  label.append(input, document.createTextNode("Show credit on screen"));
  // A label click must neither activate the card nor initiate its drag.
  for (const type of ["pointerdown", "mousedown", "click", "keydown", "keyup"])
    label.addEventListener(type, event => event.stopPropagation());
  let pending = false, saved = show;
  input.addEventListener("change", async () => {
    if (pending || !root.isConnected || !writable()) { input.checked = saved; return; }
    const choice = input.checked;
    if (choice === saved) return;
    pending = input.disabled = true;
    // The page owns the pointer gesture up to native change. Keep its blur
    // redraw deferred while we wait for the typing receipt and exact basis.
    const release = edits.holdBlurRefresh({ stillCredit: true });
    try {
      const current = await edits.stillCreditBasis(mounted, basis, choice);
      if (!root.isConnected || !writable()) return;
      if (!current) {
        edits.refuseAction("This card changed or its text is not saved. Choose it again.");
        return;
      }
      const result = await edits.visual(card.rowId, { kind: "still_credit_intent", basis: current, show: choice },
        "Show still credit");
      if (result.ok || result.committed) saved = choice;
    } finally {
      pending = false;
      input.checked = saved;
      // An acknowledged edit changes the sequence version; the replacement
      // card owns the next intent. Do not reuse this now-stale opening basis.
      input.disabled = !writable() || saved !== basis.show;
      await release();
    }
  });
  root.append(label);
}

export function z32Bindings(card, template, viewport) {
  const label = labels.get(card.kind);
  if (!label || !template.variants[viewport]) throw Error("Unknown Z32 template or viewport");
  const headline = z32Headline(card);
  const id = card.occurrenceId;
  const values = { "0:data-slot": id, "0:aria-label": z32CardLabel(card) };
  function action(path) {
    values[path + ":data-vmore"] = id;
    values[path + ":aria-haspopup"] = "menu";
    values[path + ":aria-label"] = cardActionLabel(card);
    values[path + ".0:text"] = "⋯";
  }
  function body(path) {
    values[path + ".0:aria-label"] = headline || label;
    values[path + ".0.0.0.0:text"] = thumbText(card);
    values[path + ".1.0.0.0:text"] = headline;
  }
  if (template === undefinedCard) {
    values["0.0.0:aria-label"] = "Visual type for this new visual in “" + card.rowName + "”";
    values["0.0.0:data-sel"] = id;
    optionLabels.forEach(([value, name], index) => {
      values["0.0.0." + index + ":value"] = value;
      values["0.0.0." + index + ".0.0:text"] = name;
    });
    action("0.0.2");
    values["0.1.0.0.0.0:text"] = headline;
  } else if (template === standalone) {
    values["0.0.0.0.0:text"] = label;
    action("0.0.2");
    values["0.1:data-hold"] = id;
    values["0.1.0.0:text"] = "Hold";
    values["0.1.0.1:data-holdin"] = id;
    values["0.1.0.1:aria-label"] = "Hold " + (headline || label) + " for this many seconds";
    values["0.1.0.1:value"] = holdText(card.holdSeconds);
    values["0.1.0.2:text"] = "s";
    body("0.2");
  } else {
    values["0.0.0.0.0:text"] = card.displayOrdinal === null ? "" : String(card.displayOrdinal);
    values["0.0.1.0.0:text"] = label;
    if (template !== viewer) action("0.0.3");
    body("0.1");
  }
  // Fail closed on any newly captured or accidentally stale binding.
  const slots = template.variants[viewport].slots;
  const expectedMedia = template === undefinedCard ? [] : [template === standalone ? "0.2.0:media" : "0.1.0:media"];
  const media = slots.filter(slot => slot.kind === "media").map(slot => slot.key);
  if (media.length !== expectedMedia.length || media.some((key, index) => key !== expectedMedia[index])) {
    throw Error("Z32 captured media slot mismatch: " + template.name);
  }
  const required = slots.filter(slot => slot.kind !== "media").map(slot => slot.key);
  if (required.length !== Object.keys(values).length ||
      required.some(key => !Object.hasOwn(values, key) || typeof values[key] !== "string")) {
    throw Error("Z32 captured slot binding mismatch: " + template.name);
  }
  return values;
}

// r36 draws no editing control for a Viewer. The saved type and hold stay as plain text
// (r36 omits the hold value with its input, which would leave a bare "Hold s").
function removeEditControls(document, root, card) {
  for (const control of root.querySelectorAll("button, input, select")) {
    const text = control.localName === "select" ? labels.get(card.kind) :
      control.localName === "input" ? holdText(card.holdSeconds) : "";
    if (text) {
      const span = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      span.append(document.createTextNode(text));
      control.replaceWith(span);
    } else if (control.localName === "input") {
      root.querySelector('[data-df-node="0.1"]').remove(); // No saved hold: no Hold line.
    } else control.remove();
  }
}

// The kept still, drawn into the design's own 16:9 tile, which keeps its label.
export function paintStillPicture(element, url) {
  const tile = element.querySelector("[data-view-thumbnail]");
  if (!url || !element.isConnected || !tile) return;
  Object.assign(tile.style, { backgroundImage: `url("${url}")`, backgroundSize: "cover", backgroundPosition: "center" });
  tile.replaceChildren();
  tile.setAttribute("data-view-thumbnail", "frame");
  element.setAttribute("data-z32-media", "ready");
  const Event = element.ownerDocument.defaultView?.CustomEvent;
  if (Event) element.dispatchEvent(new Event("vera-thumbnail-painted", { bubbles: true }));
}

export function createZ32Card(document, card, viewport, role, edits, mounted) {
  if (card.kind === "wall-of-text") return createWallOfTextCard(document, card, edits);
  const template = z32Template(card, role);
  const root = template.instantiate(document, viewport, z32Bindings(card, template, viewport));
  root.setAttribute("data-z32-row", card.rowId);
  root.setAttribute("data-z32-occurrence", card.occurrenceId);
  root.setAttribute("data-z32-payload", card.payloadId);
  root.setAttribute("data-z32-kind", card.kind);
  root.setAttribute("data-card-comment-id", card.placement === "standalone" ? card.payloadId : card.occurrenceId);
  root.setAttribute("data-z32-placement", card.placement);
  if (card.cutaway) root.setAttribute("data-z32-cutaway", "true");
  root.setAttribute("data-z32-order", String(card.ordinal));
  root.setAttribute("data-z32-pending", String(card.pending));
  root.setAttribute("data-z32-selected", String(card.selected));
  if (!canEdit(role)) removeEditControls(document, root, card);
  // Only the authorized Hold field is wired here. Keep all other captured
  // controls inert until their own action owner connects them.
  for (const control of root.querySelectorAll("button, input, select")) {
    control.removeAttribute("disabled");
    if (control.localName === "input" && template === standalone && card.canEditHold && edits?.writable) {
      wireHold(control, root, card, edits);
      continue;
    }
    markUnavailable(control, "data-z32-unwired", controlDescriptor(control, {
      "data-vmore": condition("script.card.menu.not-editing"),
      "data-sel": condition("script.card.type-picker.not-editing"),
      "data-holdin": condition("script.card.hold-duration.not-editing"),
    }));
    if (control.localName === "input") control.setAttribute("readonly", "");
    if (control.localName === "select") {
      control.addEventListener("keydown", event => { if (control.hasAttribute("data-z32-unwired") && event.key !== "Tab") event.preventDefault(); });
      control.addEventListener("mousedown", event => { if (control.hasAttribute("data-z32-unwired")) event.preventDefault(); });
    }
  }
  if (card.displayName && card.sourceTitle) {
    const [names, name, source] = ["div", "span", "span"].map(tag => document.createElement(tag));
    names.setAttribute("data-dispname", card.occurrenceId);
    name.setAttribute("data-z51-renamed-title", "");
    source.setAttribute("data-z51-source-name", "");
    name.textContent = card.displayName;
    source.textContent = "Source: " + card.sourceTitle;
    const body = root.querySelector('[data-df-node="' + (template === standalone ? "0.2" : "0.1") + '"]');
    names.append(name, source);
    body?.before(names);
  }
  const mediaSlot = template.variants[viewport].slots.find(slot => slot.kind === "media");
  if (mediaSlot) {
    const node = root.querySelector('[data-df-node="' + mediaSlot.key.slice(0, -6) + '"]');
    if (!node) throw Error("Missing Z32 media slot");
    const url = sameOriginImageURL(card.url, document.baseURI);
    // The captured thumbnail is a CSS-backed span. No authorized resolver
    // for the saved occurrence has been verified in /next/. Keep the lifted
    // gradient and literal title; even a same-origin URL is not proof that
    // its endpoint serves this image (or cannot redirect). No network or
    // dynamic CSS here. A future verified resolver can own that binding.
    root.setAttribute("data-z32-media", url ? "safe-url-unresolved" : card.selected ? "unavailable" : "none");
    // The lifted title tile itself is safe preview art, even for selected
    // media whose actual picture is unavailable. Keep the resolver state separate.
    markThumbnail(root, root.querySelector('[data-df-node="' + (template === standalone ? "0.2" : "0.1") + '"]'), node,
      "design");
  }
  if (card.stillCredit && canEdit(role)) appendStillCredit(document, root, card, role, edits, mounted);
  return root;
}
