import { matchingCommentView, readCommentReply, textAttachmentRange } from "./z22-data.js";
import { z20Blocks } from "./z20-model.js";
import { projectZ44 } from "./z44-stash-model.js";
import { commentTime, typeName, typeOf } from "./comment-types.js";

const groupNames = Object.freeze({active: "Active", orph: "Orphaned comments", res: "Resolved"});
const kindOrder = Object.freeze({text: 0, card: 1, block: 2, between_blocks: 3});
const nonempty = value => typeof value === "string" && !!value.trim();
const quote = text => "“" + text + "”";
// r36 cuts at 108 code units; never leave half a surrogate pair before the "…".
const cut = (text, length) => /[\uD800-\uDBFF]/u.test(text[length - 1] ?? "") ? text.slice(0, length - 1) : text.slice(0, length);
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);

/** r36's r24FirstLast: up to eight words whole, else the first three and the last five. */
export function firstLast(text) {
  const all = words(text);
  return all.length <= 8 ? all.join(" ") :
    all.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + all.slice(-5).join(" ");
}

// r36's cmVis: a card is one of the row's own saved visuals.
export function savedCard(row, cardId) {
  if (!row || !nonempty(cardId)) return undefined;
  let matches = [];
  if (row.type === "narration") {
    matches = [...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.id === cardId),
      ...(row.unattachedVisuals ?? []).filter(visual => visual.slotId === cardId)];
  } else if (row.type === "visual_only") {
    matches = [row, ...(row.additionalVisuals ?? [])].filter(item => item.payload?.payloadId === cardId);
  }
  return matches.length === 1 && matches[0].kind !== "return" && cardPayloadIdentity(matches[0].payload) ? matches[0].payload : undefined;
}

// Camera slots have no payload ID in the contract; their own slot is their identity.
export const cardPayloadIdentity = payload => payload?.kind === "on_camera" ? "on_camera" : nonempty(payload?.payloadId) ? payload.payloadId : null;

export function cardAnchorPayload(document, anchor) {
  if (anchor?.kind !== "card" || !nonempty(anchor.blockId) || !nonempty(anchor.cardId)) return undefined;
  const rows = document?.activeDraft?.blocks?.filter(row => row.id === anchor.blockId);
  return rows?.length === 1 ? savedCard(rows[0], anchor.cardId) : undefined;
}

// Display the same saved visual in both the new and posted discussion.
export function cardDiscussionTitle(document, anchor) {
  const card = cardAnchorPayload(document, anchor);
  if (!card) return null;
  const row = document.activeDraft.blocks.find(item => item.id === anchor.blockId);
  const owner = row.type === "visual_only" ? [row, ...(row.additionalVisuals ?? [])].find(item => item.payload === card) : null;
  const pin = owner?.researchClip ?? card.researchClip;
  const labels = {clip: "Footage", image: "Still Image", capture: "Web Capture", graphic: "Graphic", on_camera: "On Camera"};
  return [card.displayName, pin?.video?.title, card.researchStill?.title, card.source?.description,
    labels[card.pictureKind ?? card.kind]].find(nonempty)?.trim() ?? "Visual";
}

export function cardAnchorFor(document, rowId, occurrenceId, payloadId) {
  const rows = document?.activeDraft?.blocks?.filter(row => row.id === rowId);
  if (rows?.length !== 1 || !nonempty(payloadId)) return null;
  const row = rows[0];
  if (row.type === "visual_only" && occurrenceId !== payloadId &&
      !(occurrenceId === rowId && row.payload?.payloadId === payloadId)) return null;
  const anchor = {kind: "card", blockId: rowId, cardId: row.type === "visual_only" ? payloadId : occurrenceId};
  return cardPayloadIdentity(cardAnchorPayload(document, anchor)) === payloadId ? anchor : null;
}

// Redacted, exact-revision marker evidence, without message bodies.
export function cardCommentEvidence(view, head) {
  if (!matchingCommentView(view, head)) return null;
  const threads = new Map();
  for (const thread of view.threads) {
    const {anchor, status} = thread.attachment;
    if (thread.resolved || status !== "attached" || !cardAnchorPayload(head.document, anchor)) continue;
    const key = JSON.stringify([anchor.blockId, anchor.cardId]);
    const ids = threads.get(key) ?? [];
    ids.push(thread.id);
    threads.set(key, ids);
  }
  return {projectId: view.projectId, documentRevision: view.documentRevision, commentRevision: view.commentRevision, threads};
}

export function cardCommentThreads(evidence, head, anchor) {
  if (!evidence || evidence.projectId !== head?.projectId || evidence.documentRevision !== head.revision ||
      !cardAnchorPayload(head.document, anchor)) return [];
  return evidence.threads.get(JSON.stringify([anchor.blockId, anchor.cardId])) ?? [];
}

// A single, validated target projection for the Comments list and discussion.
// A stale target remains a real discussion, never a guessed new attachment.
// Only callers that explicitly read comments use this; Z22 stays redacted.
export function commentTargets(view, head) {
  if (!matchingCommentView(view, head)) return null;
  const rows = head.document?.activeDraft?.blocks;
  if (!Array.isArray(rows) || rows.some(row => !nonempty(row?.id))) return null;
  const byId = new Map(rows.map((row, index) => [row.id, {row, index}]));
  if (byId.size !== rows.length) return null;
  const names = new Map(z20Blocks(head.document).map(block => [block.id, block.name ?? block.title]));
  const stashed = new Map((Array.isArray(head.document.stash) ? head.document.stash : [])
    .flatMap(bundle => Array.isArray(bundle?.rows) ? bundle.rows.map(row => [row?.id, row]) : []));
  // The canonical Stash projection rejects duplicate and malformed item identities.
  // An ID that exists in both places is ambiguous, even if the labels agree.
  let stashItems;
  const stashContains = id => (stashItems ??= new Set((projectZ44(head.document)?.sections ?? [])
    .flatMap(section => section.entries.map(entry => entry.rowId)))).has(id);
  const rowName = id => names.get(id) ?? "Removed row";
  const rowLabel = id => firstLast(byId.get(id)?.row.text ?? stashed.get(id)?.text) || rowName(id);
  const messageIds = new Set();
  const targets = [];
  for (const thread of view.threads) {
    const {attachment, messages} = thread;
    const {anchor, quotedText} = attachment;
    if (!(quotedText === null || typeof quotedText === "string") || !Array.isArray(messages) || !messages.length) return null;
    for (const message of messages) {
      if (!nonempty(message?.id) || messageIds.has(message.id) || !nonempty(message.actorId) ||
          typeof message.body !== "string") return null;
      messageIds.add(message.id);
    }
    const rowId = anchor.kind === "between_blocks" ? anchor.afterBlockId : anchor.blockId;
    const position = byId.get(rowId);
    const next = anchor.kind === "between_blocks" ? byId.get(anchor.beforeBlockId) : undefined;
    const rowState = position ? "active" : stashed.has(rowId) ? "stash" : "deleted";
    let attached = attachment.status === "attached" && !!position;
    let card;
    if (anchor.kind === "text" && attached) {
      // textAttachmentRange only represents unresolved threads; the same exact
      // saved token check is valid for resolved threads' display targets.
      attached = !!textAttachmentRange(position.row, {...thread, resolved: false});
    }
    if (anchor.kind === "card" && position) {
      card = savedCard(position.row, anchor.cardId);
      attached &&= !!card;
    }
    if (anchor.kind === "between_blocks" && attached) {
      attached = next?.index === position.index + 1;
    }
    const key = thread.resolved ? "res" : attached ? "active" : "orph";
    const why = attached ? "" : rowState === "stash" ? "Row in Stash" : rowState === "deleted" ? "Row deleted" :
      {text: "Words edited", card: attachment.replacedShotPayloadId ? "Shot replaced" : card ? "Visual no longer attached" : "Visual removed",
        between_blocks: next?.index === position.index + 1 ? "Gap no longer attached" : "Rows moved apart",
        block: "Row no longer attached"}[anchor.kind];
    const target = anchor.kind === "text" ? "Words in " + quote(rowLabel(rowId)) :
      anchor.kind === "card" ? "Visual · " + (attached ? cardDiscussionTitle(head.document, anchor) : "Removed visual") :
      anchor.kind === "between_blocks" ? "Gap before " + quote(rowLabel(anchor.beforeBlockId)) :
      "Whole row · " + quote(rowName(rowId));
    const destination = !attached && !view.waiting && rowId && (position && names.has(rowId) && !stashed.has(rowId)
      ? {kind: "row", rowId}
      : !position && stashed.has(rowId) && stashContains(rowId) ? {kind: "stash", rowId} : null);
    targets.push({thread, key, target, attached, why, rowState, rowId, destination: destination || null, position, next,
      card: attached ? card : undefined, rowName: position ? rowName(rowId) : firstLast(stashed.get(rowId)?.text),
      nextName: next ? rowName(anchor.beforeBlockId) : ""});
  }
  return targets;
}

// Threads on the same row follow their first word, as r2's rail does.
function textStart(row, anchor) {
  return anchor.kind === "text" && row?.tokens?.find(token => token.id === anchor.startTokenId)?.startOffset || 0;
}

// A separate, explicitly requested projection: Z22's evidence-only receipt
// never gains message bodies or history. A denied/stale response is not empty.
// Saved messages carry no author name, so the meta line is the count, or a citation's time.
export function commentPanelView(view, head, includeItems = true) {
  const targets = commentTargets(view, head);
  if (!targets) return null;
  const threads = [];
  for (const {thread, key, target, why, position} of targets) {
    if (!includeItems) { threads.push({ key }); continue; }
    const {attachment: {anchor, quotedText}, messages} = thread;
    const status = key === "active" ? "" : why;
    const written = messages.filter(message => !message.deleted), last = written.at(-1) ?? messages.at(-1);
    const full = anchor.kind === "text" && quotedText ? quote(quotedText) : last.body;
    const type = typeOf(thread);
    // r2: a citation takes no replies, so its line says when it was posted instead of a count.
    const count = type === "citation" && commentTime(messages[0].postedAt) ||
      written.length + (written.length === 1 ? " comment" : " comments");
    threads.push({id: thread.id, key, target, status,
      snippet: full.length > 110 ? cut(full, 108) + "…" : full, meta: count, ...(type !== "ordinary" && {type}),
      aria: (type === "ordinary" ? "" : typeName(type) + ". ") + target + ". " + (status ? status + ". " : "") + count + ".",
      order: [position?.index ?? Number.MAX_SAFE_INTEGER, kindOrder[anchor.kind], textStart(position?.row, anchor)]});
  }
  const groups = Object.entries(groupNames).map(([key, title]) => {
    const items = threads.filter(thread => thread.key === key);
    if (includeItems) items.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2]);
    return {key, title, count: items.length,
      items: includeItems ? items.map(({order: _order, key: _key, ...item}) => item) : []};
  }).filter(group => group.key === "active" || group.count);
  return {projectId: view.projectId, documentRevision: view.documentRevision,
    commentRevision: view.commentRevision, groups};
}

export async function readCommentPanel(get, head, mode, scope, includeItems) {
  return commentPanelView(await readCommentReply(get, head, mode, scope), head, includeItems);
}
