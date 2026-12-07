import * as still from "./z32-still-default.generated.js";
import * as viewer from "./z32-still-viewer.generated.js";
import * as unpicked from "./z32-still-unpicked.generated.js";
import * as standalone from "./z32-still-standalone.generated.js";
import * as capture from "./z32-capture.generated.js";
import * as placeholder from "./z32-placeholder.generated.js";
import * as need from "./z32-need-to-find.generated.js";
import * as undefinedCard from "./z32-undefined.generated.js";
import { sameOriginImageURL } from "./z32-card-model.js";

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
  if (card.kind !== "still") {
    const template = templates.get(card.kind);
    if (!template) throw Error("Unknown Z32 card kind");
    return template;
  }
  // Only the ordinary still viewer shape was captured. The other shapes
  // retain inert chrome, even for viewers; never grant edit capability.
  if (card.placement === "standalone") return standalone;
  if (role !== "producer" && role !== "editor") return viewer;
  if (card.pending || !card.selected) return unpicked;
  return still;
}

const optionLabels = [
  ["undefined", "Visual Undefined"], ["oc", "On Camera"], ["clip", "Footage"],
  ["still", "Still Image"], ["capture", "Web Capture"], ["graphic", "Graphic"],
  ["placeholder", "Onscreen Placeholder"], ["needfind", "Need to Find"],
];
const actionLabel = "Visual actions: Trim, Change type, Stash, Comment, Delete";

export function z32Bindings(card, template, viewport) {
  const label = labels.get(card.kind);
  if (!label || !template.variants[viewport]) throw Error("Unknown Z32 template or viewport");
  const detail = card.detail ?? (card.pending ? label + " to choose" : label);
  const mediaLabel = ["still", "web-capture"].includes(card.kind)
    ? (card.selected ? "Preview unavailable: " : "Media not selected: ") + detail : detail;
  const id = card.occurrenceId;
  const values = {
    "0:data-slot": id,
    "0:aria-label": [card.displayOrdinal === null ? null : "Visual " + card.displayOrdinal,
      label, card.detail, card.placement === "waiting" ? "Waiting to attach to words" : null,
      card.pending ? "Media not selected" : null, card.credit ? "Credit: " + card.credit : null]
      .filter(Boolean).join(", "),
  };
  function action(path) {
    values[path + ":data-vmore"] = id;
    values[path + ":aria-haspopup"] = "menu";
    values[path + ":aria-label"] = actionLabel;
    values[path + ".0:text"] = "⋯";
  }
  function body(path) {
    values[path + ".0:aria-label"] = mediaLabel;
    values[path + ".0.0.0.0:text"] = detail;
    values[path + ".1.0.0.0:text"] = detail;
  }
  if (template === undefinedCard) {
    values["0.0.0:aria-label"] = "Visual type";
    values["0.0.0:data-sel"] = id;
    optionLabels.forEach(([value, name], index) => {
      values["0.0.0." + index + ":value"] = value;
      values["0.0.0." + index + ".0.0:text"] = name;
    });
    action("0.0.2");
    values["0.1.0.0.0.0:text"] = detail;
  } else if (template === standalone) {
    values["0.0.0.0.0:text"] = label;
    action("0.0.2");
    values["0.1:data-hold"] = id;
    values["0.1.0.0:text"] = "Hold";
    values["0.1.0.1:data-holdin"] = id;
    values["0.1.0.1:aria-label"] = "Hold duration in seconds";
    values["0.1.0.1:value"] = card.holdSeconds ?? "";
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

export function createZ32Card(document, card, viewport, role) {
  const template = z32Template(card, role);
  const root = template.instantiate(document, viewport, z32Bindings(card, template, viewport));
  root.setAttribute("data-z32-row", card.rowId);
  root.setAttribute("data-z32-occurrence", card.occurrenceId);
  root.setAttribute("data-z32-payload", card.payloadId);
  root.setAttribute("data-z32-kind", card.kind);
  root.setAttribute("data-z32-placement", card.placement);
  root.setAttribute("data-z32-order", String(card.ordinal));
  root.setAttribute("data-z32-pending", String(card.pending));
  root.setAttribute("data-z32-selected", String(card.selected));
  root.setAttribute("aria-disabled", "true");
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
  }
  return root;
}
