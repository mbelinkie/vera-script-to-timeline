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

export function narrationTemplate(query) {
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
  } else {
    paragraph.setAttribute("aria-readonly", "true");
  }
  const part = (path, values) => template.instantiate(document, viewport, values, { path, shallow: true });
  const runs = options.runs ?? narrationRuns(row);
  const tokens = runs.filter(run => run.tokenId);
  const pieces = [];
  const make = (kind, start, end, token, gapEnd = end) => {
    const path = paths[kind][2];
    const wrapper = part(paths[kind][1], {});
    const leaf = part(path, token ? { [path + ":data-w"]: token.id } : { [path + ":data-w"]: "" });
    if (!token) leaf.removeAttribute("data-w");
    const node = document.createTextNode(row.text.slice(start,end));
    leaf.append(node);
    wrapper.append(leaf);
    if (gapEnd > end) {
      const gap = part(path + ".0", {});
      gap.append(document.createTextNode(row.text.slice(end,gapEnd)));
      wrapper.append(gap);
    }
    return { kind, start, end, wrapper, node, leaf, token };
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
  rendered.set(paragraph,{ pieces, make, snapshot, byId, text:row.text });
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

export function locateWord(prose,id) {
  const state = rendered.get(prose);
  const token = state?.byId.get(id);
  if (!token) return null;
  const piece = state.pieces.find(p => p.start <= token.startOffset && p.end >= token.endOffset);
  if (!piece) return null;
  return {node:piece.node, offset:token.startOffset-piece.start};
}

// Split only the affected style run. Keep the trailing space with the word
// so a closing cap can follow it without changing the paragraph text.
export function wordElement(prose,id,undo) {
  const state = rendered.get(prose);
  const token = state?.byId.get(id);
  if (!token || prose.textContent !== state.text) return null;
  const {pieces,make,text} = state;
  const {startOffset:start,endOffset:end} = token;
  const i = pieces.findIndex(p => p.start <= start && p.end >= end);
  const old = pieces[i];
  if (!old) return null;
  if (old.token) return old.leaf;
  const gapEnd = end + /^\s*/u.exec(text.slice(end,old.end))[0].length;
  const word = make(old.kind,start,end,token,gapEnd);
  const parts = [word];
  if (old.start < start) parts.unshift(make(old.kind,old.start,start));
  if (gapEnd < old.end) parts.push(make(old.kind,gapEnd,old.end));
  for (const part of parts) old.wrapper.before(part.wrapper);
  old.wrapper.remove();
  pieces.splice(i,1,...parts);
  undo?.push(() => {
    parts[0].wrapper.before(old.wrapper);
    for (const part of parts) part.wrapper.remove();
    // Another owner may have split earlier pieces since; find ours by identity.
    pieces.splice(pieces.indexOf(parts[0]),parts.length,old);
  });
  return word.leaf;
}

export function tokenAtPoint(prose,x,y) {
  const doc = prose.ownerDocument;
  if (!prose.contains(doc.elementFromPoint(x,y))) return;
  const caret = doc.caretPositionFromPoint?.(x,y) ?? doc.caretRangeFromPoint?.(x,y);
  const node = caret?.offsetNode ?? caret?.startContainer;
  const state = rendered.get(prose);
  const piece = state?.pieces.find(part => part.node === node);
  if (!piece || prose.textContent !== state.text) return;
  const at = piece.start + (caret.offset ?? caret.startOffset);
  for (const token of state.byId.values()) {
    if (at < token.startOffset || at > token.endOffset) continue;
    const range = doc.createRange();
    range.setStart(node,token.startOffset-piece.start);
    range.setEnd(node,token.endOffset-piece.start);
    if ([...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return token.id;
  }
}
