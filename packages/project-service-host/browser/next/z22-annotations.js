import { isAuthoringReadOnly } from "./authoring-role.js";
import { verifyWords, wordElement } from "./narration-region.js";
import { isFootage, visualOrdinals } from "./z20-card-order.js";
import { bracketEndpoints, commentRanges, joinedBracketSlots } from "./z22-data.js";
import { z20Blocks } from "./z20-model.js";
import * as open from "./z22-cap-open-default.generated.js";
import * as close from "./z22-cap-close-default.generated.js";
import * as clipOpen from "./z22-clip-cap-open-default.generated.js";
import * as clipClose from "./z22-clip-cap-close-default.generated.js";
import * as viewerOpen from "./z22-cap-open-viewer.generated.js";
import * as viewerClose from "./z22-cap-close-viewer.generated.js";
import * as viewerClipOpen from "./z22-clip-cap-open-viewer.generated.js";
import * as viewerClipClose from "./z22-clip-cap-close-viewer.generated.js";
import * as headTemplate from "./z22-highlight-head.generated.js";
import * as continuation from "./z22-highlight-continuation.generated.js";

export const capTemplates = role => isAuthoringReadOnly(role)
  ? [viewerOpen, viewerClose, viewerClipOpen, viewerClipClose]
  : [open, close, clipOpen, clipClose];

// The shared r36 numbering (cards and lanes use the same map). Overlays
// occupy ordinal positions but never get primary caps. No timing estimates.
export function primaryOrdinals(row, savedDocument) {
  const primary = new Set((row.primaryVisualSequence?.slots ?? []).map(slot => slot.id));
  return new Map([...visualOrdinals(row, savedDocument)].filter(([id]) => primary.has(id)));
}

// r36's label: the row's name (as the row frame names it), then the saved word.
export function capLabel(rowName, ordinal, edge, word) {
  return "“" + rowName + "”, visual " + ordinal + (edge === "start" ? " starts on “" : " ends on “") + word + "”.";
}

function cap(document, template, size, bracket, ordinal, edge, label) {
  const glyph = edge === "start" ? "⟦" + ordinal : ordinal + "⟧";
  // Use the captured shell/style, but an inert inline span instead of the
  // prototype's editable button. Generated content reserves real inline
  // space at the saved token boundary without contaminating prose textContent.
  const lifted = template.instantiate(document, size, {
    "0:data-cap": bracket.slotId + ":" + edge,
    "0:id": "z22-cap-" + bracket.slotId + "-" + edge,
    "0:aria-label": label,
  }, { shallow: true });
  const node = document.createElement("span");
  for (const attr of lifted.attributes) if (attr.name !== "type") node.setAttribute(attr.name, attr.value);
  node.dataset.z22Cap = edge;
  node.dataset.z22Glyph = glyph;
  node.dataset.z22Slot = bracket.slotId;
  node.dataset.z22Token = edge === "start" ? bracket.startTokenId : bracket.lastTokenId;
  node.dataset.z22Ordinal = String(ordinal);
  return node;
}

// r36 draws "word " then the close bracket: the bracket follows the word's
// trailing space (Z21 keeps that space as the word's own gap element).
function trailingGap(anchor) {
  const gap = anchor.nextElementSibling;
  return gap && gap.dataset.w === undefined && !gap.querySelectorAll("[data-w]").length &&
    /^\s+$/u.test(gap.textContent) ? gap : null;
}

export function mountAnnotations(root, saved, size) {
  const document = root.ownerDocument;
  const variants = capTemplates(saved.headerContext?.role);
  const owned = [], undo = [];
  const dispose = () => {
    while (undo.length) undo.pop()();
    owned.length = 0;
  };
  try {
    const names = new Map(z20Blocks(saved.head.document).map(block => [block.id, block.name]));
    const proseNodes = [...root.querySelectorAll("[data-prose]")];
    const proseById = new Map(proseNodes.map(p => [p.dataset.prose, p]));
    if (proseById.size !== proseNodes.length || root.querySelectorAll("[data-z22-row]").length) {
      throw new Error("Z22 ambiguous or already annotated prose");
    }
    for (const row of saved.head.document.activeDraft.blocks) {
      if (row.type !== "narration" || row.plainDirection) continue;
      const prose = proseById.get(row.id);
      if (!prose || prose.textContent !== row.text) throw new Error("Z22 saved prose mismatch");
      verifyWords(prose,row);
      const byId = new Map();
      const values = new Map(row.tokens.map(token => [token.id, token.value]));
      const brackets = bracketEndpoints(row);
      const joined = joinedBracketSlots(row);
      const ranges = commentRanges(row, saved.commentView, saved.head);
      if (!brackets.length && !ranges.length) continue;
      prose.setAttribute("data-z22-row", "");
      undo.push(() => prose.removeAttribute("data-z22-row"));
      const ids = new Set(brackets.flatMap(b => [b.startTokenId,b.lastTokenId]));
      for (const token of row.tokens) {
        if (ranges.some(r => token.startOffset >= r.start && token.endOffset <= r.end)) ids.add(token.id);
      }
      for (const id of ids) byId.set(id,wordElement(prose,id,undo));
      // Wrap the existing complete runs (including literal intervening spaces).
      // Never replace their saved text nodes, IDs, or camera/direction styles.
      const runs = [...prose.children].flatMap(chunk =>
        [...chunk.children].flatMap(wrapper => [...wrapper.children]));
      let offset = 0;
      const first = new Set();
      const anchors = new Map();
      for (const run of runs) {
        const start = offset;
        offset += run.textContent.length;
        const matching = ranges.filter(range => start >= range.start && offset <= range.end && offset > start);
        if (!matching.length) continue;
        const starts = matching.filter(range => !first.has(range.threadId));
        matching.forEach(range => first.add(range.threadId));
        const template = starts.length ? headTemplate : continuation;
        const wrapper = template.instantiate(document, size, {
          "0:data-w": run.dataset.w ?? "",
          "0:data-cmt-hl": matching.map(range => range.threadId).join(" "),
          "0:aria-label": "Attached text comment",
        }, { shallow: true });
        wrapper.removeAttribute("data-w");
        wrapper.removeAttribute("role");
        wrapper.removeAttribute("tabindex");
        wrapper.dataset.z22Highlight = "";
        run.before(wrapper);
        wrapper.append(run);
        if (run.dataset.w) anchors.set(run.dataset.w, wrapper);
        owned.push(wrapper);
        undo.push(() => { wrapper.before(run); wrapper.remove(); });
      }
      if (offset !== row.text.length || prose.textContent !== row.text) throw new Error("Z22 run coverage mismatch");
      const ordinals = primaryOrdinals(row, saved.head.document);
      const slots = new Map((row.primaryVisualSequence?.slots ?? []).map(slot => [slot.id, slot]));
      for (const bracket of brackets) {
        const slot = slots.get(bracket.slotId);
        // r36 draws no caps for Visual Undefined (isBroll): it has no number.
        if (slot?.payload?.kind === "undefined") continue;
        const ordinal = ordinals.get(bracket.slotId);
        const isClip = isFootage(slot?.payload);
        for (const [edge, token, index] of [["start", bracket.startTokenId, 0], ["end", bracket.lastTokenId, 1]]) {
          const anchor = anchors.get(token) ?? byId.get(token);
          if (!anchor || ordinal === undefined) throw new Error("Z22 unresolved cap identity");
          const label = capLabel(names.get(row.id), ordinal, edge, values.get(token));
          const node = cap(document, variants[index + (isClip ? 2 : 0)], size, bracket, ordinal, edge, label);
          // r36 suppresses the opening glyph for derived in-word starts.
          // The saved contract has exact structural boundaries but no derived
          // start provenance. Viewer-only display fallback for primary clip
          // cutaways: retain the inert shell, true anchor and accessible label.
          // This is presentation policy, not an inferred timing estimate.
          if (isAuthoringReadOnly(saved.headerContext?.role) && edge === "start" &&
              slot?.kind === "content" && slot.relation?.kind === "cutaway" &&
              slot.payload?.kind === "visual" && slot.payload.pictureKind === "clip") node.dataset.z22Glyph = "";
          if (edge === "start" && joined.has(bracket.slotId)) node.dataset.z22Join = "";
          if (edge === "start") anchor.before(node);
          else if (trailingGap(anchor)) trailingGap(anchor).after(node);
          else {
            // r36 gives every word a trailing space, even the row's last; saved
            // text has none there, so the word draws it as generated content.
            const word = byId.get(token);
            word.dataset.z22Tail = "";
            undo.push(() => word.removeAttribute("data-z22-tail"));
            anchor.after(node);
          }
          owned.push(node);
          undo.push(() => node.remove());
          // r36 keeps a bracket on the line of its word (the word wrapper is nowrap).
          const wrapper = node.parentElement;
          if (wrapper !== prose && wrapper.dataset.z22Nowrap === undefined) {
            wrapper.dataset.z22Nowrap = "";
            undo.push(() => wrapper.removeAttribute("data-z22-nowrap"));
          }
        }
      }
      if (prose.textContent !== row.text) throw new Error("Z22 altered saved text");
    }
  } catch (error) { dispose(); throw error; }
  return {
    dispose,
    resize(viewport) { for (const node of owned) node.dataset.dfVariant = viewport; },
  };
}
