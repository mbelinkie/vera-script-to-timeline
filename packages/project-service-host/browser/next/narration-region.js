import { narrationRuns } from "./narration-data.js";
import * as defaultTemplate from "./z21-prose-default.generated.js";
import * as smallTemplate from "./z21-prose-text-small.generated.js";
import * as thumbsOffTemplate from "./z21-prose-thumbs-off.generated.js";

// Lifted template paths: [chunk, word wrapper, word]. The word's text span is word + ".0".
const paths = {
  direction: ["0.0", "0.0.0", "0.0.0.0"],
  "on-camera": ["0.0", "0.0.1", "0.0.1.0"],
  narration: ["0.1", "0.1.1", "0.1.1.0"],
};

// Query endpoints are locked capture fixtures, not live scale selectors.
export function narrationTemplate(query, fixture = true) {
  if (!fixture) return defaultTemplate;
  if (query.get("text") === "small") return smallTemplate;
  if (query.get("thumbs") === "0") return thumbsOffTemplate;
  return defaultTemplate;
}

/**
 * r36 builds the prose as chunks (one per visual segment), each holding words, and
 * every word carries its trailing space in its own style. Here: a word is a saved
 * token plus the gap after it; a plain gap takes its word's style, while bracket
 * text stays a direction. A chunk changes only when camera coverage changes, so a
 * direction stays inside its chunk. Text before the first word opens the first word.
 * Only endpoints require a separate word wrapper.
 */
function narrationWords(runs) {
  const words = [];
  let lead = [];
  for (const run of runs) {
    if (run.tokenId) {
      words.push({ kind: run.kind, token: run, parts: [...lead.map(gap => ({ ...gap, style: gap.kind === "direction" ? "direction" : run.kind })), run] });
      lead = [];
    } else if (words.length) {
      const word = words.at(-1);
      word.parts.push({ ...run, style: run.kind === "direction" ? "direction" : word.kind });
    } else {
      lead.push(run);
    }
  }
  if (lead.length) words.push({ kind: lead[0].kind, parts: lead.map(gap => ({ ...gap, style: gap.kind })) });
  return words;
}

export function createNarrationRow(document, row, viewport, template = defaultTemplate, options = {}) {
  const direction = row.type === "direction" || row.plainDirection;
  // DF-50: a writable session types into active ordinary narration rows (r36 proseAria
  // "…, editable: "); edit_narration_text refuses plain-direction and inactive rows.
  const editable = !!options.editable && !options.viewer && row.type === "narration" &&
    row.state === "active" && row.plainDirection !== true;
  const kind = (direction ? "Stage direction" : "Narration") + (editable ? ", editable" : "");
  const paragraph = template.instantiate(document, viewport, {
    "0:aria-multiline": "true",
    "0:aria-label": options.name ? kind + ": " + options.name : kind,
    "0:data-prose": row.id,
  }, { shallow: true });
  if (options.viewer) {
    // r36's Viewer prose is a plain paragraph: no textbox role or label.
    for (const attribute of ["role", "aria-label", "aria-multiline"]) paragraph.removeAttribute(attribute);
  } else if (editable) {
    paragraph.setAttribute("contenteditable", "true");
    paragraph.spellcheck = false;
    paragraph.setAttribute("data-vera-spelling", "narration");
  } else {
    paragraph.setAttribute("aria-readonly", "true");
  }
  const part = (path, values) => template.instantiate(document, viewport, values, { path, shallow: true });
  const runs = options.runs ?? narrationRuns(row);
  const tokens = runs.filter(run => run.tokenId);
  const pieces = [];
  // start/end are saved offsets; texts is what the run shows now (typing may differ).
  const make = (kind, start, end, token, gapEnd = end, texts = [row.text.slice(start,end), row.text.slice(end,gapEnd)]) => {
    const path = paths[kind][2];
    const wrapper = part(paths[kind][1], {});
    const leaf = part(path, token ? { [path + ":data-w"]: token.id } : { [path + ":data-w"]: "" });
    if (!token) leaf.removeAttribute("data-w");
    // r36 holds a run's text one span below the word span (word > text span > text).
    const inner = part(path + ".0", {});
    const node = document.createTextNode(texts[0]);
    inner.append(node);
    leaf.append(inner);
    wrapper.append(leaf);
    let gapNode = null;
    if (texts[1]) {
      const gap = part(path + ".0", {});
      gapNode = document.createTextNode(texts[1]);
      gap.append(gapNode);
      wrapper.append(gap);
    }
    return { kind, start, end, wrapper, node, gapNode, leaf, inner, token };
  };
  let chunk, chunkKind, offset = 0;
  for (const word of narrationWords(runs)) {
    const segment = word.kind === "direction" ? chunkKind ?? "direction" : word.kind;
    if (!chunk || segment !== chunkKind) {
      chunk = part(paths[segment][0], {});
      paragraph.append(chunk);
      chunkKind = segment;
    }
    for (const run of word.parts) {
      const kind = run.style ?? run.kind;
      const previous = pieces.at(-1);
      if (previous?.chunk === chunk && previous.kind === kind) previous.end += run.text.length;
      else pieces.push({chunk, kind, start:offset, end:offset + run.text.length});
      offset += run.text.length;
    }
  }
  for (const piece of pieces) {
    Object.assign(piece, make(piece.kind,piece.start,piece.end));
    piece.chunk.append(piece.wrapper);
  }
  const snapshot = tokens.map(({tokenId:id,text:value}) => ({ id, value }));
  const byId = new Map((row.tokens ?? []).map(t => [t.id, {...t}]));
  const byNode = new WeakMap(pieces.map(piece => [piece.node,piece]));
  const byStart = [...byId.values()].sort((a,b) => a.startOffset - b.startOffset);
  rendered.set(paragraph,{ pieces, make, snapshot, byId, byNode, byStart, text:row.text });
  return paragraph;
}

// Saved offsets and DOM text positions both count UTF-16 code units.
const rendered = new WeakMap();

export function verifyWords(prose,row) {
  const state = rendered.get(prose);
  if (!state || state.snapshot.length !== row.tokens.length || state.byId.size !== row.tokens.length ||
      row.tokens.some(({id,value,startOffset,endOffset},i) => {
        const token = state.byId.get(id);
        return state.snapshot[i].id !== id || state.snapshot[i].value !== value ||
          token?.startOffset !== startOffset || token.endOffset !== endOffset ||
          row.text.slice(startOffset,endOffset) !== value;
      })) throw new Error("Z22 saved token mismatch");
}

// Highlights may wrap a leaf inside its original word wrapper. Check the
// tracked node and both ancestor relationships, not merely saved offsets.
function ownsPiece(prose,piece) {
  const within = (node,ancestor) => {
    for (; node; node = node.parentElement) if (node === ancestor) return true;
    return false;
  };
  return piece.node.parentElement === piece.inner && piece.inner.parentElement === piece.leaf &&
    piece.leaf.textContent === piece.node.textContent &&
    within(piece.leaf,piece.wrapper) && within(piece.wrapper,prose) &&
    (!piece.token || piece.leaf.dataset.w === piece.token.id);
}

function singleWord(text) {
  return text.length > 0 && !/\s/u.test(text);
}

// Where saved offsets [a,b) of a piece sit in its text node now, as local
// offsets, or null if typing touched them or replaced the node. DF-50 edits a
// text node in place and redraws only when focus leaves the script, so one
// typed stretch sits between an unchanged head and tail: words in the head
// keep their place, words in the tail shift by the length change.
function spot(state,piece,a,b,editedWord = false, change) {
  if (piece.node.parentElement !== piece.inner || piece.inner.parentElement !== piece.leaf) return null;
  const saved = state.text.slice(piece.start,piece.end), now = piece.node.textContent;
  const local = [a - piece.start, b - piece.start];
  if (local[0] < 0 || local[1] > saved.length || local[0] >= local[1]) return null;
  // The split leaf already owns this exact token, even if its letters changed.
  if (editedWord && piece.token) {
    if (piece.token.startOffset !== a || piece.token.endOffset !== b) return null;
    if (singleWord(now)) return [0,now.length];
    // A new word typed beside it: the saved word is still whole at one end of
    // the node (which holds no gap). Not head/tail: "and alpha" shares "a".
    const word = state.text.slice(a,b), joins = /[\p{L}\p{N}]/u;
    if (now.startsWith(word) && !joins.test(now.charAt(word.length))) return [0,word.length];
    const from = now.length - word.length;
    return now.endsWith(word) && !joins.test(now.charAt(from - 1)) ? [from,now.length] : null;
  }
  if (saved === now) return local;
  const { head, tail } = change ?? changedStretch(saved,now);
  if (local[1] <= head) return local;
  const oldEnd = saved.length - tail, delta = now.length - saved.length;
  if (local[0] >= oldEnd) return local.map(at => at + delta);
  // Only a single changed stretch bounded by this saved word is recoverable.
  // Do not guess across word boundaries, deleted words or inserted whitespace.
  if (editedWord && local[0] <= head && oldEnd <= local[1]) {
    const end = local[1] + delta;
    if (end > local[0] && end <= now.length && singleWord(now.slice(local[0],end))) {
      return [local[0],end];
    }
  }
  return null;
}

function changedStretch(saved,now) {
  let head = 0;
  while (head < saved.length && head < now.length && saved[head] === now[head]) head++;
  let tail = 0;
  while (tail < saved.length - head && tail < now.length - head &&
    saved[saved.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { head, tail };
}

// Saved tokens are non-overlapping UTF-16 ranges. Lower-bound the start
// offsets, rather than visiting every token on every pointer sample.
function lowerStart(tokens,offset) {
  let lo = 0, hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tokens[mid].startOffset < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function locateWord(prose,id) {
  const state = rendered.get(prose);
  const token = state?.byId.get(id);
  if (!token) return null;
  const piece = state.pieces.find(p => p.start <= token.startOffset && p.end >= token.endOffset);
  const at = piece && ownsPiece(prose,piece) && spot(state,piece,token.startOffset,token.endOffset);
  return at ? {node:piece.node, offset:at[0]} : null;
}

// Contribution ranges are tied to the saved token and the projected current
// interval. Do not split the editor DOM, move selection, or guess an offset
// after a local edit. A moved/rekeyed or ambiguous token may have no mark.
export function contributionWordRange(prose, id, interval) {
  const state = rendered.get(prose);
  const token = state?.byId.get(id);
  if (!token || token.startOffset !== interval?.startOffset ||
      token.endOffset !== interval?.endOffset) return null;
  const piece = state.pieces.find(p => p.start <= token.startOffset && p.end >= token.endOffset);
  const at = piece && ownsPiece(prose, piece) && spot(state, piece, token.startOffset, token.endOffset);
  if (!at) return null;
  const range = prose.ownerDocument.createRange();
  range.setStart(piece.node, at[0]);
  range.setEnd(piece.node, at[1]);
  return range;
}

// Split only the affected style run, from the text it shows now. Keep the
// trailing space with the word so a closing cap can follow it without
// changing the paragraph text, and keep a caret that sat in the run.
export function wordElement(prose,id,undo) {
  const state = rendered.get(prose);
  const token = state?.byId.get(id);
  if (!token) return null;
  const {pieces,make,text} = state;
  const {startOffset:start,endOffset:end} = token;
  const old = pieces.find(p => p.start <= start && p.end >= end);
  if (!old || !ownsPiece(prose,old)) return null;
  if (old.token) return old.token.id === id && spot(state,old,start,end,true) ? old.leaf : null;
  const at = spot(state,old,start,end,true);
  if (!at) return null;
  const now = old.node.textContent;
  // The word keeps the spaces after it that are both saved and still shown;
  // letters typed right after the word stay with the next part, whose own
  // saved and shown text then differ by just that one typed stretch.
  const gap = Math.min(/^\s*/u.exec(now.slice(at[1]))[0].length, /^\s*/u.exec(text.slice(end,old.end))[0].length);
  const gapEnd = end + gap;
  const word = make(old.kind,start,end,token,gapEnd,[now.slice(at[0],at[1]),now.slice(at[1],at[1]+gap)]);
  const parts = [word], spans = [[word.node,at[0]],[word.gapNode,at[1]]];
  if (old.start < start || at[0] > 0) {
    parts.unshift(make(old.kind,old.start,start,undefined,start,[now.slice(0,at[0]),""]));
    spans.unshift([parts[0].node,0]);
  }
  if (gapEnd < old.end || at[1] + gap < now.length) {
    parts.push(make(old.kind,gapEnd,old.end,undefined,old.end,[now.slice(at[1]+gap),""]));
    spans.push([parts.at(-1).node,at[1]+gap]);
  }
  const caret = moveCaret(prose, node => node === old.node ? 0 : null,
    (offset) => spans.filter(([node,from]) => node && from <= offset).at(-1));
  for (const part of parts) old.wrapper.before(part.wrapper);
  old.wrapper.remove();
  caret?.();
  pieces.splice(pieces.indexOf(old),1,...parts);
  state.byNode.delete(old.node);
  for (const part of parts) state.byNode.set(part.node,part);
  undo?.push(() => {
    // Keep anything typed into the parts since the split.
    const shown = parts.map(part => part.node.textContent + (part.gapNode?.textContent ?? "")).join("");
    const starts = [];
    for (const part of parts) for (const own of [part.node,part.gapNode]) {
      if (own) starts.push([own,starts.length ? starts.at(-1)[1] + starts.at(-1)[0].textContent.length : 0]);
    }
    const back = moveCaret(prose, node => starts.find(([own]) => own === node)?.[1] ?? null, () => [old.node,0]);
    if (old.node.textContent !== shown) old.node.textContent = shown;
    parts[0].wrapper.before(old.wrapper);
    for (const part of parts) part.wrapper.remove();
    back?.();
    // Another owner may have split earlier pieces since; find ours by identity.
    pieces.splice(pieces.indexOf(parts[0]),parts.length,old);
    for (const part of parts) state.byNode.delete(part.node);
    state.byNode.set(old.node,old);
  });
  return word.leaf;
}

// With nothing selected (after any menu click), every Selection getter makes
// Chromium restyle the page, once per split word: 10 s of a 33-row redraw,
// during which no save receipt can be read (#1876). One pass splits and rejoins
// words synchronously, so remember the empty answer until it ends. Focus in this
// prose may have just placed a caret, so that always reads again.
let emptySelection = null;
function nothingSelected(selection,prose) {
  if (emptySelection === selection) {
    const active = prose.ownerDocument.activeElement;
    if (!active || !prose.contains(active)) return true;
  }
  if (selection.rangeCount !== 0) return false;
  emptySelection = selection;
  queueMicrotask(() => { emptySelection = null; });
  return true;
}

// A collapsed caret inside a node about to be replaced: base(node) gives the
// node's start within the run (null if not ours), target(offset) the new node
// and its start. Returns a function that puts the caret back after the swap.
function moveCaret(prose,base,target) {
  const selection = prose.ownerDocument.getSelection?.();
  if (!selection || nothingSelected(selection,prose)) return null;
  // Selection.isCollapsed forces Chromium to lay out dirty editable prose.
  // The live DOM range carries the same collapsed caret without flushing
  // layout for each bracket endpoint materialized during a script remount.
  if (selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed) return null;
  const from = base(range.startContainer);
  if (from === null) return null;
  const offset = from + range.startOffset;
  const [node,start] = target(offset) ?? [];
  if (!node) return null;
  return () => selection.collapse(node,Math.min(offset - start,node.textContent.length));
}

export function tokenAtPoint(prose,x,y) {
  const doc = prose.ownerDocument;
  if (!prose.contains(doc.elementFromPoint(x,y))) return;
  const caret = doc.caretPositionFromPoint?.(x,y) ?? doc.caretRangeFromPoint?.(x,y);
  const node = caret?.offsetNode ?? caret?.startContainer;
  const state = rendered.get(prose);
  const piece = state?.byNode.get(node);
  if (!piece || !ownsPiece(prose,piece)) return;
  const at = caret.offset ?? caret.startOffset;
  const saved = state.text.slice(piece.start,piece.end), now = node.textContent;
  let candidates, change;
  if (piece.token) candidates = [piece.token];
  else if (saved === now) {
    const i = lowerStart(state.byStart,piece.start + at);
    candidates = state.byStart.slice(Math.max(0,i - 1),i + 1);
  } else {
    // Native typing can shift saved offsets. Confine the fallback to this
    // live piece and calculate its changed stretch once, not once per word.
    candidates = state.byStart.slice(lowerStart(state.byStart,piece.start),lowerStart(state.byStart,piece.end));
    change = changedStretch(saved,now);
  }
  for (const token of candidates) {
    if (token.startOffset < piece.start || token.endOffset > piece.end) continue;
    const local = spot(state,piece,token.startOffset,token.endOffset,true,change);
    if (!local || at < local[0] || at > local[1]) continue;
    const range = doc.createRange();
    range.setStart(node,local[0]);
    range.setEnd(node,local[1]);
    if ([...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return token.id;
  }
}
