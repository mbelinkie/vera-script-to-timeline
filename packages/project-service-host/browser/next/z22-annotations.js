import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { verifyWords, wordElement } from "./narration-region.js";
import { isFootage, visualOrdinals } from "./z20-card-order.js";
import { bracketEndpoints, commentRanges, joinedBracketSlots, textAttachmentRange } from "./z22-data.js";
import { continuedPattern, segmentStyle, typeName, typeOf } from "./comment-types.js";
import { z20Blocks } from "./z20-model.js";
import { cssZoom } from "./css-zoom.js";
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

// The words being commented on take the chosen type's look before the first post (r2).
function draftRange(row, open) {
  if (open?.anchor?.kind !== "text" || open.anchor.blockId !== row.id) return [];
  const first = row.tokens.findIndex(token => token.id === open.anchor.startTokenId);
  const last = row.tokens.findIndex(token => token.id === open.anchor.endTokenId);
  const range = first < 0 || last < first ? null : textAttachmentRange(row, {id: "new", resolved: false,
    attachment: {status: "attached", anchor: open.anchor, tokens: row.tokens.slice(first, last + 1)}});
  return range ? [range] : [];
}

// r2's words for a marked stretch: every thread on it, then which one a click opens.
function segmentLabel(text, threads) {
  return "“" + text.trim() + "”, " + threads.map(({type, count}) => typeName(type) + (count === undefined ? "" : " (" + count + ")"))
    .join(" and ") + ". Opens the " + typeName(threads[0].type).toLowerCase() + " in the Comments sidebar.";
}

/** Marks can only be placed on the saved words. Typing shows words before they are saved. */
export function showsSavedWords(root, saved) {
  return saved.head.document.activeDraft.blocks.every(row => {
    if (row.type !== "narration" || row.plainDirection) return true;
    const prose = root.querySelector(`[data-prose="${CSS.escape(row.id)}"]`);
    if (prose?.textContent !== row.text) return false;
    try { verifyWords(prose, row); } catch { return false; }
    return true;
  });
}

const proseAt = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest("[data-prose]") ?? null;
function textOffset(prose, node, at) {
  const range = prose.ownerDocument.createRange();
  range.selectNodeContents(prose);
  range.setEnd(node, at);
  return range.toString().length;
}
function textPoint(prose, offset) {
  const walker = prose.ownerDocument.createTreeWalker(prose, 4 /* SHOW_TEXT */);
  let last = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (offset <= node.data.length) return [node, offset];
    offset -= node.data.length;
    last = node;
  }
  return last ? [last, last.data.length] : [prose, 0];
}
/** Marking words moves their text nodes, which drops a caret or selection in them. Returns the function that puts it back. */
export function holdSelection(document) {
  const read = () => {
    const selection = document.getSelection();
    return selection?.rangeCount ? [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]]
      .map(([node, at]) => { const prose = proseAt(node); return {prose, node, at: prose ? textOffset(prose, node, at) : at}; }) : null;
  };
  const before = read();
  return () => {
    if (!before?.some(point => point.prose)) return;
    const now = read();
    if (now && before.every(({prose, node, at}, i) => now[i].prose === prose && now[i].at === at && (prose || now[i].node === node))) return;
    if (before.some(({prose, node}) => !(prose ?? node).isConnected)) return;
    const [from, to] = before.map(({prose, node, at}) => prose ? textPoint(prose, at) : [node, at]);
    document.getSelection().setBaseAndExtent(...from, ...to);
  };
}

export function mountAnnotations(root, saved, size, { inspectionRowId, writable = false } = {}) {
  if (inspectionRowId !== undefined && (!isAuthoringReadOnly(scriptPageRole(saved)) ||
      root.getAttribute("data-z56-detail") !== inspectionRowId || root.children.length !== 1 ||
      root.children[0].getAttribute("data-z20-block") !== inspectionRowId)) {
    throw Error("Invalid inspection annotation root");
  }
  const document = root.ownerDocument;
  const variants = capTemplates(scriptPageRole(saved));
  const owned = [], undo = [], stretches = [];
  const clickable = !!saved.openCommentThread;
  // Wrapping changes with the width, so measure the words that are really there.
  const continuePatterns = () => {
    for (const { marks, wrappers } of stretches) {
      const widths = wrappers.map(node => {
        const box = node.getBoundingClientRect();
        return box.width / (cssZoom(node, box) || 1);
      });
      const total = widths.reduce((sum, width) => sum + width, 0);
      let offset = 0;
      wrappers.forEach((node, index) => {
        const pattern = continuedPattern(marks, offset, total);
        if (pattern) Object.assign(node.style, pattern);
        offset += widths[index];
      });
    }
  };
  const dispose = () => {
    while (undo.length) undo.pop()();
    owned.length = stretches.length = 0;
  };
  try {
    const names = new Map(z20Blocks(saved.head.document).map(block => [block.id, block.name]));
    const open = saved.commentOpen;
    const threads = new Map((saved.commentView?.threads ?? []).map(thread =>
      [thread.id, {type: typeOf(thread), count: thread.count, on: open?.threadId === thread.id}]));
    if (open?.anchor) threads.set("new", {type: open.type, count: 0, on: true});
    const proseNodes = [...root.querySelectorAll("[data-prose]")];
    const proseById = new Map(proseNodes.map(p => [p.dataset.prose, p]));
    if (proseById.size !== proseNodes.length || root.querySelectorAll("[data-z22-row]").length) {
      throw new Error("Z22 ambiguous or already annotated prose");
    }
    for (const row of saved.head.document.activeDraft.blocks) {
      if (row.type !== "narration" || row.plainDirection || (inspectionRowId !== undefined && row.id !== inspectionRowId)) continue;
      const prose = proseById.get(row.id);
      if (!prose || prose.textContent !== row.text) throw new Error("Z22 saved prose mismatch");
      verifyWords(prose,row);
      const byId = new Map();
      const values = new Map(row.tokens.map(token => [token.id, token.value]));
      const brackets = bracketEndpoints(row);
      const joined = joinedBracketSlots(row);
      const ranges = [...commentRanges(row, saved.commentView, saved.head), ...draftRange(row, open)];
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
      let stretch = null;
      for (const run of runs) {
        const start = offset;
        offset += run.textContent.length;
        const matching = ranges.filter(range => start >= range.start && offset <= range.end && offset > start);
        if (!matching.length) { stretch = null; continue; }
        const ids = matching.map(range => range.threadId).join(" ");
        const marks = matching.map(range => threads.get(range.threadId));
        const begins = stretch?.ids !== ids;
        if (begins) stretch = {ids, marks, wrappers: []};
        const starts = matching.filter(range => !first.has(range.threadId));
        matching.forEach(range => first.add(range.threadId));
        const template = starts.length ? headTemplate : continuation;
        const wrapper = template.instantiate(document, size, {
          "0:data-w": run.dataset.w ?? "",
          "0:data-cmt-hl": ids,
          "0:aria-label": begins && clickable ? segmentLabel(row.text.slice(start, Math.max(...matching.map(range => range.end))), marks) : "Attached text comment",
        }, { shallow: true });
        wrapper.removeAttribute("data-w");
        // One control per marked stretch, not one per word.
        if (!begins || !clickable) {
          wrapper.removeAttribute("role");
          wrapper.removeAttribute("tabindex");
        }
        if (!begins && clickable) wrapper.removeAttribute("aria-label");
        if (clickable) wrapper.setAttribute("data-z22-opens", matching[0].threadId);
        wrapper.dataset.z22Highlight = "";
        run.before(wrapper);
        wrapper.append(run);
        if (run.dataset.w) anchors.set(run.dataset.w, wrapper);
        owned.push(wrapper);
        // An ordinary comment that is not open keeps r36's lifted look untouched.
        if (marks.some(mark => mark.on || mark.type !== "ordinary")) {
          Object.assign(wrapper.style, segmentStyle(marks));
          if (begins) stretches.push(stretch);
          stretch.wrappers.push(wrapper);
        }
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
          // Setting editability after insertion makes Chromium revisit the editable
          // document for every bracket. Match the writable gate of bracket drag.
          if (writable) node.setAttribute("contenteditable", "false");
          // r36 suppresses the opening glyph for derived in-word starts.
          // The saved contract has exact structural boundaries but no derived
          // start provenance. Viewer-only display fallback for primary clip
          // cutaways: retain the inert shell, true anchor and accessible label.
          // This is presentation policy, not an inferred timing estimate.
          if (isAuthoringReadOnly(scriptPageRole(saved)) && edge === "start" &&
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
    for (const { wrappers } of stretches) {
      // Rounded only where the stretch starts and ends, as one piece.
      wrappers.forEach((node, index) => {
        node.style.borderRadius = (index ? "0 " : "2px ") + (index === wrappers.length - 1 ? "2px 2px " : "0 0 ") + (index ? "0" : "2px");
      });
    }
    continuePatterns();
  } catch (error) { dispose(); throw error; }
  return {
    dispose,
    resize(viewport) { for (const node of owned) node.dataset.dfVariant = viewport; continuePatterns(); },
  };
}
