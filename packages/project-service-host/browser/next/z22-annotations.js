import { bracketEndpoints, commentRanges } from "./z22-data.js";
import { spokenBoundary } from "./narration-data.js";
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

export const capTemplates = role => role === "viewer"
  ? [viewerOpen, viewerClose, viewerClipOpen, viewerClipClose]
  : [open, close, clipOpen, clipClose];

// Same untimed occurrence ordering as projectPrimarySequenceV2: overlays
// occupy ordinal positions but never get primary caps. No timing estimates.
export function primaryOrdinals(row, savedDocument) {
  const edge = anchor => {
    const index = spokenBoundary(row, anchor);
    return index === null ? null : index - (anchor.affinity === "after" ? 0.5 : 0);
  };
  const events = new Map((row.overlayEvents ?? []).map(event => [event.id, event]));
  const pointOrder = event => {
    let point = event.timing.start;
    const seen = new Set();
    if (point?.kind === "event_edge" && point.eventId === event.id) return null;
    while (point?.kind === "event_edge") {
      const key = point.eventId + ":" + point.edge;
      if (seen.has(key)) return null;
      seen.add(key);
      point = events.get(point.eventId)?.timing[point.edge];
    }
    if (point?.kind === "word" || point?.kind === "audible_word_end") return edge(point.anchor);
    if (point?.kind === "between_blocks") {
      const blocks = savedDocument.activeDraft.blocks;
      const index = blocks.findIndex(block => block.id === row.id);
      const before = blocks.findIndex(block => block.id === point.beforeBlockId);
      const after = blocks.findIndex(block => block.id === point.afterBlockId);
      if (before === index - 1 && after === index) return 0;
      if (before === index && after === index + 1) return row.tokens.filter(token => token.spoken !== false).length;
    }
    return null;
  };
  const candidates = (row.primaryVisualSequence?.slots ?? []).flatMap(slot =>
    slot.kind !== "content" || slot.payload.kind === "on_camera" ? [] : [{
      id: slot.id, primary: true, start: slot.boundaryBefore.kind === "row_start" ? 0 : edge(slot.boundaryBefore.anchor),
    }]);
  for (const event of events.values()) candidates.push({ id: event.id, primary: false, start: pointOrder(event) });
  const sorted = candidates.filter(item => item.start !== null).sort((a, b) =>
    a.start - b.start || Number(b.primary) - Number(a.primary) || a.id.localeCompare(b.id));
  return new Map(sorted.flatMap((item, index) => item.primary ? [[item.id, index + 1]] : []));
}

function cap(document, template, size, bracket, ordinal, edge) {
  const glyph = edge === "start" ? "⟦" + ordinal : ordinal + "⟧";
  const label = "Visual " + ordinal + (edge === "start" ? " starts" : " ends");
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

export function mountAnnotations(root, saved, size) {
  const document = root.ownerDocument;
  const variants = capTemplates(saved.headerContext?.role);
  const owned = [], undo = [];
  const dispose = () => {
    while (undo.length) undo.pop()();
    owned.length = 0;
  };
  try {
    const proseNodes = [...root.querySelectorAll("[data-prose]")];
    const proseById = new Map(proseNodes.map(p => [p.dataset.prose, p]));
    if (proseById.size !== proseNodes.length || root.querySelectorAll("[data-z22-row]").length) {
      throw new Error("Z22 ambiguous or already annotated prose");
    }
    for (const row of saved.head.document.activeDraft.blocks) {
      if (row.type !== "narration" || row.plainDirection) continue;
      const prose = proseById.get(row.id);
      if (!prose || prose.textContent !== row.text) throw new Error("Z22 saved prose mismatch");
      const words = [...prose.querySelectorAll("[data-w]")];
      if (words.length !== row.tokens.length || words.some((word, i) =>
        word.dataset.w !== row.tokens[i].id || word.textContent !== row.tokens[i].value)) {
        throw new Error("Z22 saved token mismatch");
      }
      const byId = new Map(words.map(word => [word.dataset.w, word]));
      const brackets = bracketEndpoints(row);
      const ranges = commentRanges(row, saved.commentView, saved.head);
      if (!brackets.length && !ranges.length) continue;
      prose.setAttribute("data-z22-row", "");
      undo.push(() => prose.removeAttribute("data-z22-row"));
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
        const ordinal = ordinals.get(bracket.slotId);
        const isClip = slots.get(bracket.slotId)?.payload?.pictureKind === "clip";
        for (const [edge, token, index] of [["start", bracket.startTokenId, 0], ["end", bracket.lastTokenId, 1]]) {
          const anchor = anchors.get(token) ?? byId.get(token);
          if (!anchor || ordinal === undefined) throw new Error("Z22 unresolved cap identity");
          const node = cap(document, variants[index + (isClip ? 2 : 0)], size, bracket, ordinal, edge);
          if (edge === "start") anchor.before(node);
          else anchor.after(node);
          owned.push(node);
          undo.push(() => node.remove());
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
