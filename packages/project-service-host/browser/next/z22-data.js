import { spokenBoundary } from "./narration-data.js";
import { isFootage } from "./z20-card-order.js";
import { TYPE_ORDER } from "./comment-types.js";

const isId = value => typeof value === "string" && value.trim().length > 0;
const entityId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;

function validTokens(row) {
  if (typeof row?.text !== "string" || !Array.isArray(row.tokens)) return false;
  const ids = new Set();
  let end = 0;
  for (const token of row.tokens) {
    if (!isId(token?.id) || ids.has(token.id) ||
        !Number.isSafeInteger(token.startOffset) || !Number.isSafeInteger(token.endOffset) ||
        token.startOffset < end || token.endOffset <= token.startOffset ||
        token.endOffset > row.text.length ||
        row.text.slice(token.startOffset, token.endOffset) !== token.value) return false;
    ids.add(token.id);
    end = token.endOffset;
  }
  return true;
}

function validAnchor(anchor) {
  if (anchor?.kind === "text") return isId(anchor.blockId) &&
    isId(anchor.startTokenId) && isId(anchor.endTokenId);
  if (anchor?.kind === "card") return isId(anchor.blockId) && isId(anchor.cardId);
  if (anchor?.kind === "block") return isId(anchor.blockId);
  return anchor?.kind === "between_blocks" && isId(anchor.afterBlockId) && isId(anchor.beforeBlockId);
}

// Both comment owners share a single response within the runtime's temporary read scope.
const commentReply = Symbol("comment reply");
export function readCommentReply(get, head, mode, scope) {
  if (mode !== "account") return Promise.resolve(null);
  if (!scope.has(commentReply)) {
    scope.set(commentReply, (async () => {
      try {
        const response = await get(`/authoring/projects/${head.projectId}/comments`);
        return response.ok ? await response.json() : null;
      } catch { return null; }
    })());
  }
  return scope.get(commentReply);
}

export async function readCommentEvidence(get, head, mode, scope) {
  return matchingCommentView(await readCommentReply(get, head, mode, scope), head);
}

/** Only accept the display evidence from the exact frozen saved revision.
 * Keep message bodies, history and any replay/private evidence out of /next/. */
export function matchingCommentView(view, head) {
  if (!isId(head?.projectId) || view?.projectId !== head.projectId ||
      !revision(view.documentRevision) || view.documentRevision !== head.revision ||
      !revision(view.commentRevision) || !Array.isArray(view.threads)) return null;
  const ids = new Set();
  const threads = [];
  for (const thread of view.threads) {
    const attachment = thread?.attachment;
    if (!isId(thread?.id) || ids.has(thread.id) || typeof thread.resolved !== "boolean" ||
        !["attached", "stale"].includes(attachment?.status) || !validAnchor(attachment.anchor) ||
        !Array.isArray(attachment.tokens) ||
        attachment.tokens.some(token => !isId(token?.id) || typeof token.value !== "string") ||
        new Set(attachment.tokens.map(token => token.id)).size !== attachment.tokens.length) return null;
    ids.add(thread.id);
    if (attachment.anchor.kind !== "text") continue;
    const { blockId, startTokenId, endTokenId } = attachment.anchor;
    threads.push({ id: thread.id, resolved: thread.resolved,
      ...(TYPE_ORDER.includes(thread.type) && { type: thread.type }),
      // How many messages, never their words.
      ...(Array.isArray(thread.messages) && { count: thread.messages.filter(message => !message?.deleted).length }), attachment: {
      status: attachment.status, anchor: { kind: "text", blockId, startTokenId, endTokenId },
      tokens: attachment.tokens.map(({ id, value }) => ({ id, value })),
    } });
  }
  return { projectId: view.projectId, documentRevision: view.documentRevision,
    commentRevision: view.commentRevision, threads };
}

/** Exact UTF-16 offsets and ordered token evidence, never a text search. */
export function textAttachmentRange(row, thread) {
  const attachment = thread?.attachment, anchor = attachment?.anchor;
  if (!isId(thread?.id) || thread.resolved !== false || attachment?.status !== "attached" ||
      anchor?.kind !== "text" || row?.type !== "narration" || anchor.blockId !== row.id ||
      !validTokens(row) || !Array.isArray(attachment.tokens)) return null;
  const first = row.tokens.findIndex(token => token.id === anchor.startTokenId);
  const last = row.tokens.findIndex(token => token.id === anchor.endTokenId);
  if (first < 0 || last < first) return null;
  const tokens = row.tokens.slice(first, last + 1);
  if (tokens.length !== attachment.tokens.length ||
      tokens.some((token, i) => token.id !== attachment.tokens[i]?.id ||
        token.value !== attachment.tokens[i]?.value)) return null;
  return { threadId: thread.id, start: tokens[0].startOffset,
    end: tokens.at(-1).endOffset, tokenIds: tokens.map(token => token.id) };
}

export function commentRanges(row, view, head) {
  const matching = matchingCommentView(view, head);
  return matching ? matching.threads.flatMap(thread => {
    const range = textAttachmentRange(row, thread);
    return range ? [range] : [];
  }) : [];
}

function edgeOrder(row, anchor) {
  const offset = spokenBoundary(row, anchor);
  return offset === null ? null : offset - (anchor.affinity === "after" ? 0.5 : 0);
}
function boundaryOrder(row, boundary) {
  if (boundary?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(boundary?.kind)
    && boundary.anchor?.affinity === (boundary.kind === "spoken_word" ? "before" : "after")
    ? edgeOrder(row, boundary.anchor) : null;
}

function sameSavedJson(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameSavedJson(left[key], right[key]));
}

// Research insertion saves unresolved media until a verified frame binding
// exists. Exact structural word anchors do not depend on media resolution.
function researchPlacementMatches(payload) {
  if (!payload.researchClip) return true;
  if (payload.pictureKind === "clip") return !!payload.frameBinding;
  return payload.pictureKind === "unresolved_visual" &&
    payload.source?.kind === "unresolved_visual" && isFootage(payload) &&
    payload.frameBinding === undefined && payload.selectedSourceRange === undefined;
}

function attachedFootageMatches(row, slots) {
  if (!row.attachedFootage) return true;
  const clip = row.attachedFootage.clip;
  const payload = slots.length === 1 && slots[0]?.kind === "content" ? slots[0].payload : null;
  const selected = clip?.visualOnlyTiming?.selectedSourceRange;
  return payload?.kind === "visual" && clip?.payload &&
    payload.pictureKind === clip.payload.pictureKind && payload.framingPolicy === clip.payload.framingPolicy &&
    payload.audioPolicy === (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") &&
    sameSavedJson(payload.source, clip.payload.source) &&
    sameSavedJson(payload.researchClip, clip.researchClip) &&
    sameSavedJson(payload.frameBinding, clip.frameBinding) &&
    sameSavedJson(payload.selectedSourceRange, selected) &&
    sameSavedJson(payload.sourceUsage, selected ? { sourceInFrame: selected.startFrame } : null) &&
    researchPlacementMatches(payload);
}

/** Saved structural interval subset of projectPrimarySequenceV2.
 * Only word-resolved primary sequences are represented; no timing estimates,
 * editing state or overlay brackets. The saved API validates the full document;
 * this adapter additionally refuses ambiguous identity and structural evidence. */
export function bracketEndpoints(row) {
  return primaryBrackets(row).brackets;
}

/** Slot ids of brackets r36 sets 4px apart (sameTypeJoin): a visual that starts
 * straight after another visual of its type, neither On Camera nor a return. */
export function joinedBracketSlots(row) {
  return primaryBrackets(row).joined;
}

function primaryBrackets(row) {
  const none = { brackets: [], joined: new Set() };
  if (row?.type !== "narration" || row.state !== "active" || row.plainDirection ||
      !validTokens(row)) return none;
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const sequence = row.primaryVisualSequence;
  const slots = sequence?.slots;
  if (!spoken.length || !Array.isArray(slots) || !slots.length || !attachedFootageMatches(row, slots)) return none;
  const ids = new Set();
  const add = id => {
    if (!entityId(id) || ids.has(id)) return false;
    ids.add(id);
    return true;
  };
  if (!add(row.id) || !add(sequence.id) || row.tokens.some(token => !add(token.id))) return none;
  for (const slot of slots) {
    if (!add(slot?.id)) return none;
    if (slot.kind === "return") continue;
    if (slot.kind !== "content" || !["on_camera", "visual", "undefined"].includes(slot.payload?.kind) ||
        (slot.payload.kind !== "on_camera" && !add(slot.payload.payloadId)) ||
        !researchPlacementMatches(slot.payload) ||
        slot.playoutPolicy !== "match_structural_interval") return none;
  }
  for (const item of row.unattachedVisuals ?? []) {
    if (!add(item?.slotId) || !add(item.payload?.payloadId)) return none;
  }
  for (const event of row.overlayEvents ?? []) {
    if (!add(event?.id) || !add(event.payload?.payloadId)) return none;
  }

  // Strict ordering is by word edge, not rounded coverage index: "after"
  // one word and "before" the next can delimit a zero-word appearance.
  const groups = [];
  let prior = -1;
  const consume = order => {
    if (order === null || order <= prior) return false;
    prior = order;
    return true;
  };
  let cursor = 0;
  while (cursor < slots.length) {
    const root = slots[cursor++];
    const first = groups.length === 0;
    if (root.kind !== "content" || root.relation?.kind !== (first ? "base" : "sequential") ||
        (root.boundaryBefore?.kind === "row_start") !== first) return none;
    const order = boundaryOrder(row, root.boundaryBefore);
    if (!consume(order)) return none;
    const group = { root, start: Math.ceil(order), children: [], returned: null };
    while (slots[cursor]?.kind === "content" && slots[cursor].relation?.kind === "cutaway") {
      const child = slots[cursor++];
      const childOrder = boundaryOrder(row, child.boundaryBefore);
      if (child.relation.parentSlotId !== root.id || child.boundaryBefore?.kind === "row_start" ||
          !consume(childOrder)) return none;
      group.children.push({ slot: child, start: Math.ceil(childOrder) });
    }
    if (group.children.length) {
      const returned = slots[cursor++];
      if (returned?.kind !== "return" || returned.parentSlotId !== root.id ||
          !consume(edgeOrder(row, returned.inpoint))) return none;
      group.returned = Math.ceil(prior);
    }
    groups.push(group);
  }

  // One bracket per visible non-OC slot, spanning first appearance to last.
  // A cutaway may entirely cover a root's interval, so do not emit a bracket
  // merely because a slot exists. Never merge separate slots by media source.
  const result = new Map();
  const joined = new Set();
  const type = slot => isFootage(slot.payload) ? "clip" : slot.payload.kind === "visual" ? slot.payload.pictureKind : slot.payload.kind;
  let previous = null;
  const appearance = (slot, start, end, returned = false) => {
    if (start >= end) return;
    const before = previous;
    previous = { slot, returned };
    if (slot.payload.kind === "on_camera") return;
    const existing = result.get(slot.id);
    if (existing) {
      existing.endTokenIndexExclusive = end;
      existing.lastTokenId = spoken[end - 1].id;
      return;
    }
    result.set(slot.id, { slotId: slot.id, payloadId: slot.payload.payloadId,
      startTokenIndex: start, endTokenIndexExclusive: end,
      startTokenId: spoken[start].id, lastTokenId: spoken[end - 1].id });
    if (!returned && before && !before.returned && before.slot.payload.kind !== "on_camera" &&
        type(before.slot) === type(slot)) joined.add(slot.id);
  };
  for (const [i, group] of groups.entries()) {
    const end = groups[i + 1]?.start ?? spoken.length;
    appearance(group.root, group.start, group.children[0]?.start ?? end);
    for (const [j, child] of group.children.entries()) {
      appearance(child.slot, child.start, group.children[j + 1]?.start ?? group.returned);
    }
    if (group.returned !== null) appearance(group.root, group.returned, end, true);
  }
  return { brackets: [...result.values()], joined };
}
