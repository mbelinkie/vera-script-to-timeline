// DF-58 (#1165): one saved discussion in r36's discussion view (S03 Comment
// Discussion r32, `cmPanel`), from the saved comment view only.
import { z20Blocks, rowCommentAnchor } from "./z20-model.js";
import { sameCommentAnchor } from "../comment-model.js";
import { cardAnchorPayload, cardDiscussionTitle, commentTargets, firstLast } from "./z45-comments-model.js";
import { canEditAuthoring, isAuthoringRole } from "./authoring-role.js";
import { textAttachmentRange } from "./z22-data.js";
import { COMMENT_TYPES, TYPE_ORDER, commentTime, typeName, typeOf } from "./comment-types.js";
import { displayAuthor } from "./author-presentation.js";
import { footageOccurrences, footageFrameRequest } from "./z31-footage-model.js";

const quote = text => "“" + text + "”";
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);
// The comment service's own limit on a message body (comments-composer.js).
const MAX_BODY_BYTES = 20000;

function threadsOf(view, head) {
  return new Map((commentTargets(view, head) ?? []).map(facts => [facts.thread.id, facts]));
}

export function openableThreads(view, head) {
  return new Set(threadsOf(view, head).keys());
}

/** Navigation reads the current saved projection, not a historical display basis.
 * Stash is not a Viewer/Researcher panel. No command here changes the document. */
export function commentDestination(view, head, threadId, role) {
  if (!isAuthoringRole(role) || view?.waiting) return null;
  const target = threadsOf(view, head).get(threadId)?.destination;
  if (!target || target.kind === "stash" && !canEditAuthoring(role)) return null;
  return { ...target, projectId: head.projectId, documentRevision: head.revision, threadId };
}

function displayLabel(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function discussionAuthor(name, actorId) {
  const label = displayAuthor(name, actorId);
  return label === "Unknown author" ? label : "@" + label;
}

// What deleting this message leaves: the server applies the same rule.
function leavesBehind(thread, index) {
  if (!thread.messages.some((other, i) => i !== index && !other.deleted)) return "nothing";
  return index ? "thread" : "replies";
}

function personEntry(message) {
  if (message.deleted) return {system: false, body: message.body, deleted: true};
  const authorLabel = discussionAuthor(message.authorLabel, message.actorId);
  const timeLabel = displayLabel(message.timeLabel) ?? commentTime(message.postedAt);
  return {system: false, body: message.body, authorLabel, ...(timeLabel === undefined ? {} : {timeLabel})};
}

// r2: what the reader can do with a message, and its earlier versions, newest first.
function messageFacts(message, index, type, actorId) {
  if (message.deleted) return {id: message.id, deleted: true};
  const facts = {id: message.id, mine: message.actorId === actorId, noun: index ? "reply" : typeName(type).toLowerCase(),
    time: displayLabel(message.timeLabel) ?? commentTime(message.postedAt) ?? ""};
  if (!message.versions?.length) return facts;
  const count = message.versions.length;
  return {...facts, edited: commentTime(message.editedAt) ?? "", versions: message.versions.map(({body, postedAt}, i) => ({
    number: count - i, body, label: ["Version " + (count - i), commentTime(postedAt)].filter(Boolean).join(" · ") + (i === count - 1 ? " (posted)" : ""),
  }))};
}

// r36 adds a system line for resolution changes and explicit reattachments. The
// saved history gives that order; if it does not account for every message, the
// messages are shown alone.
function entries(thread, history, actorId) {
  const messages = thread.messages.map((message, index) => ({...personEntry(message),
    ...(actorId !== undefined && {message: {...messageFacts(message, index, typeOf(thread), actorId),
      ...(!message.deleted && {leaves: leavesBehind(thread, index)})}})}));
  const result = [];
  let next = 0;
  for (const step of history) {
    if (step?.kind === "create" || step?.kind === "reply") {
      if (next >= messages.length) return messages;
      result.push(messages[next++]);
    } else if (step?.kind === "resolve" || step?.kind === "reopen") {
      const timeLabel = commentTime(step.actedAt);
      result.push({system: true, body: step.kind === "resolve" ? "Resolved." : "Reopened.",
        authorLabel: discussionAuthor(step.authorLabel, step.actorId), ...(timeLabel === undefined ? {} : {timeLabel})});
    } else if (step?.kind === "reattach") {
      const label = displayLabel(step.targetLabel);
      const authorLabel = discussionAuthor(step.authorLabel, step.actorId);
      const timeLabel = commentTime(step.actedAt);
      result.push({system: true, body: label ? "Reattached to " + label + "." : "Reattached.",
        ...(authorLabel !== "Unknown author" && {authorLabel}), ...(timeLabel !== undefined && {timeLabel})});
    }
  }
  return next === messages.length ? result : messages;
}

// The service keeps the original quote for text anchors, but no historical
// card title or row excerpt for other kinds. Never label current text as saved.
const explanations = {
  "Words edited": "The selected words were edited, so the discussion isn’t attached to anything.",
  "Visual removed": "The visual is no longer in its row.",
  "Shot replaced": "The shot this discussion was attached to was replaced.",
  "Visual no longer attached": "The discussion is no longer attached to this visual.",
  "Rows moved apart": "These rows are no longer next to each other.",
  "Gap no longer attached": "The discussion is no longer attached to this gap.",
  "Row no longer attached": "The discussion is no longer attached to its row.",
  "Row in Stash": "Its row was stashed.",
  "Row deleted": "Its row was deleted.",
};
const locationKeys = {"Words edited": "edited", "Visual removed": "removed", "Shot replaced": "replaced", "Rows moved apart": "moved",
  "Row in Stash": "stash", "Row deleted": "deleted"};

const activeText = ({thread, attached}) => attached && !thread.resolved && thread.attachment.anchor.kind === "text";

/** Types that already have an open thread on exactly these words: one per type (r2, decision 21). */
export function takenTypes(view, head, anchor) {
  const taken = new Set((commentTargets(view, head) ?? []).filter(facts => facts.attached && !facts.thread.resolved &&
    sameCommentAnchor(facts.thread.attachment.anchor, anchor)).map(({thread}) => typeOf(thread)));
  return TYPE_ORDER.filter(type => taken.has(type));
}

// Other open threads on some of the same words ("Also on these words", decision 22).
function alsoOn(view, head, range, blockId, exceptId) {
  if (!range) return [];
  return (commentTargets(view, head) ?? []).filter(facts => {
    if (facts.thread.id === exceptId || !activeText(facts) || facts.thread.attachment.anchor.blockId !== blockId) return false;
    const other = textAttachmentRange(facts.position.row, facts.thread);
    return other && other.start < range.end && other.end > range.start;
  }).map(({thread}) => {
    const author = displayLabel(thread.messages[0]?.authorLabel);
    return {id: thread.id, label: typeName(typeOf(thread)) + (author ? " · " + author : "")};
  });
}

/** `actorId` is the signed-in person; without one the messages are only read. */
export function discussionView(view, head, threadId, actorId) {
  const found = threadsOf(view, head).get(threadId);
  if (!found) return null;
  const {thread, target, attached, why, rowState, destination, position, next, card, rowName, nextName} = found;
  const {anchor, quotedText} = thread.attachment;
  const history = Array.isArray(thread.history) ? thread.history : [];
  const resolution = thread.resolved && history.findLast(step => step?.kind === "resolve");
  const rowWords = words(position?.row.text);
  let context = "", contextLines;
  if (anchor.kind === "text" && typeof quotedText === "string") context = quote(quotedText);
  else if (attached && anchor.kind === "card") {
    context = target;
    contextLines = [{text: context, kind: "card"}];
  } else if (attached && anchor.kind === "between_blocks") {
    const following = words(next.row.text);
    contextLines = [{text: "End of " + quote(rowName), kind: "cap"},
      {text: rowWords.length ? quote("…" + rowWords.slice(-8).join(" ")) : "Empty row", kind: "quote"},
      {text: "Start of " + quote(nextName), kind: "cap"},
      {text: following.length ? quote(following.slice(0, 8).join(" ") + "…") : "Empty row", kind: "quote"}];
    context = contextLines.map(line => line.text).join(" · ");
  } else if (attached) context = rowWords.length ? quote(rowWords.slice(0, 14).join(" ") + "…") : "Empty row";

  const result = {
    id: thread.id, aria: "Discussion · " + target, kindLabel: target,
    resolved: thread.resolved, statusLabel: thread.resolved ? "Resolved" : attached ? "" : "Orphaned", context,
    entries: entries(thread, history, actorId), placeholder: thread.messages.length ? "Reply…" : "Start the discussion…",
    resolveLabel: thread.resolved ? "Reopen" : "Resolve",
  };
  if (resolution) {
    result.statusLabel = "Resolved by " + discussionAuthor(resolution.authorLabel, resolution.actorId);
    result.statusTimeLabel = commentTime(resolution.actedAt);
  }
  const type = typeOf(thread);
  if (type !== "ordinary") Object.assign(result, {type, aria: typeName(type) + " · " + target});
  if (type === "citation") result.noReply = true;
  const also = activeText(found) ? alsoOn(view, head, textAttachmentRange(position.row, thread), anchor.blockId, thread.id) : [];
  if (also.length) result.also = also;
  if (contextLines) result.contextLines = contextLines;
  if (card) result.cardAnchor = {blockId: anchor.blockId, cardId: anchor.cardId};
  if (!attached) {
    result.location = {reason: why, key: locationKeys[why] ?? "detached", rowState, rowName, destination,
      title: thread.resolved ? "No longer in the script" : "Not attached to the script",
      explanation: explanations[why],
      row: rowState === "active" ? "Its row now begins " + quote(rowName) + "." :
        rowState === "stash" ? (rowName ? "Original row " + quote(rowName) + " is in Stash." : "Original row is in Stash.") :
        "Original row deleted."};
  }
  return result;
}

/** Use the same saved occurrence and host-authorized frame request as Z31.
 * An additional standalone visual or unsupported card has no verified frame route. */
export function discussionPictureRequest(view, head) {
  const anchor = view?.cardAnchor;
  if (!anchor) return null;
  try {
    const card = footageOccurrences(head.document).find(card => card.rowId === anchor.blockId &&
      (card.kind === "visual_only" ? card.payloadId === anchor.cardId :
        ["primary", "unattached"].includes(card.kind) && card.placementId === anchor.cardId));
    return footageFrameRequest(card, head.projectId, head);
  } catch { return null; }
}

/** The exact reply r36's Post sends (cmPost: the trimmed draft), against the saved comment revision. */
export function replyRequest(view, threadId, draft, makeId = () => crypto.randomUUID()) {
  const body = String(draft ?? "").trim();
  if (!body || new TextEncoder().encode(body).length > MAX_BODY_BYTES) return null;
  if (!Number.isSafeInteger(view?.commentRevision) || !view.threads?.some(thread => thread.id === threadId)) return null;
  return {expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: {kind: "reply", threadId, messageId: makeId(), body, mentionActorIds: []}};
}

/** A change to one of your own messages, against the saved comment revision. */
export function editRequest(view, threadId, messageId, draft, makeId = () => crypto.randomUUID()) {
  const body = String(draft ?? "").trim();
  const message = view?.threads?.find(thread => thread.id === threadId)?.messages.find(item => item.id === messageId);
  if (!message || !body || body === message.body || new TextEncoder().encode(body).length > MAX_BODY_BYTES) return null;
  // Mentions belong to the message; this page has no way to add or remove one yet.
  return Object.freeze({expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: Object.freeze({kind: "edit", threadId, messageId, body, mentionActorIds: [...message.mentionActorIds ?? []]})});
}

export function deleteRequest(view, threadId, messageId, makeId = () => crypto.randomUUID()) {
  const message = view?.threads?.find(thread => thread.id === threadId)?.messages.find(item => item.id === messageId);
  if (!message || message.deleted) return null;
  return Object.freeze({expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: Object.freeze({kind: "delete", threadId, messageId})});
}

/** An explicit action on the observed thread, never an implicit toggle. */
export function statusRequest(view, threadId, kind, makeId = () => crypto.randomUUID()) {
  if (!Number.isSafeInteger(view?.commentRevision) || view.commentRevision < 0 ||
      view.commentRevision >= Number.MAX_SAFE_INTEGER || !Array.isArray(view.threads) || !["resolve", "reopen"].includes(kind)) return null;
  const thread = view.threads.find(t => t?.id === threadId);
  if (!thread || thread.resolved !== (kind === "reopen")) return null;
  return Object.freeze({expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: Object.freeze({kind, threadId})});
}


export function createRequest(view, capture, draft, makeId = () => crypto.randomUUID(), type = "ordinary") {
  const body = String(draft ?? "").trim(), a = capture?.anchor, live = capture?.liveText;
  if (!body || !TYPE_ORDER.includes(type) || new TextEncoder().encode(body).length > MAX_BODY_BYTES ||
      !Number.isSafeInteger(view?.commentRevision) || view.commentRevision < 0 || view.commentRevision >= Number.MAX_SAFE_INTEGER ||
      !view.projectId || capture?.projectId !== view.projectId || capture.documentRevision !== view.documentRevision ||
      !Number.isSafeInteger(capture.liveSequence) || capture.liveSequence < 0) return null;
  const id = x => typeof x === "string" && x.length;
  if (a?.kind === "text") {
    if (![a.blockId,a.startTokenId,a.endTokenId,live?.startRelative,live?.endRelative,live?.quote].every(id) ||
        !/^[a-f0-9]{64}$/u.test(live?.characterDigest)) return null;
  } else if (a?.kind === "block") {
    if (!id(a.blockId) || Object.keys(a).length !== 2 || live !== undefined) return null;
  } else if (a?.kind !== "card" || !id(a.blockId) || !id(a.cardId) || live !== undefined) return null;
  const anchorCapture = structuredClone(capture);
  Object.freeze(anchorCapture.anchor); Object.freeze(anchorCapture.liveText); Object.freeze(anchorCapture);
  return Object.freeze({expectedCommentRevision:view.commentRevision, clientMutationId:makeId(),
    operation:Object.freeze({kind:"create",threadId:makeId(),messageId:makeId(),body,
      mentionActorIds:Object.freeze([]),...(type !== "ordinary" && {type}),anchor:anchorCapture.anchor,anchorCapture})});
}

/** A new thread before its first post: its type is still a choice. `basis` is the script the other comments were read with. */
export function newDiscussionView(capture, head, type = "ordinary", view = null, basis = head) {
  const row = head.document.activeDraft.blocks.find(block => block.id === capture.anchor.blockId);
  const card = cardAnchorPayload(head.document, capture.anchor);
  const wholeRow = capture.anchor.kind === "block";
  const rowName = wholeRow && rowCommentAnchor(head.document, capture.anchor.blockId) &&
    z20Blocks(head.document).find(block => block.id === capture.anchor.blockId)?.name;
  const kindLabel = capture.anchor.kind === "card" ? "Visual · " + (cardDiscussionTitle(head.document, capture.anchor) ?? "Visual") :
    wholeRow ? "Whole row · " + quote(rowName || "Removed row") : "Words in " + quote(firstLast(row?.text));
  const taken = takenTypes(view, basis, capture.anchor);
  const tokens = basis.document.activeDraft.blocks.find(block => block.id === capture.anchor.blockId)?.tokens ?? [];
  const first = tokens.find(token => token.id === capture.anchor.startTokenId);
  const last = tokens.find(token => token.id === capture.anchor.endTokenId);
  const also = alsoOn(view, basis, first && last && {start: first.startOffset, end: last.endOffset}, capture.anchor.blockId);
  return {id:"new", aria:"New thread · " + kindLabel, kindLabel, resolved:false,
    statusLabel:"", ...(card && {cardAnchor:{blockId:capture.anchor.blockId,cardId:capture.anchor.cardId}}), context:card ? kindLabel : wholeRow ? (row?.text ? quote(firstLast(row.text)) : "Empty row") : capture.liveText ? quote(capture.liveText.quote) : "", entries:[], placeholder:COMMENT_TYPES[type].placeholder,
    resolveLabel:"Resolve", creating:true, ...(also.length && {also}),
    choice: {type, taken, options: TYPE_ORDER.map(key => ({type: key, label: typeName(key), on: key === type, taken: taken.includes(key)})),
      help: "You can’t change the type after posting. Citations don’t take replies." +
        (taken.length ? (card ? " Already on this visual: " : wholeRow ? " Already on this row: " : " Already on these words: ") + taken.map(typeName).join(", ") + "." : "")}};
}

// Only deliberate opening chooses a default; redraws restore the reader's place.
export function initialDiscussionFocus(view, draft = "", canReopen = false) {
  if (!view) return null;
  if (view.noReply) return view.resolved && canReopen ? "data-cmt-resolve" : "data-cmt-close";
  return view.resolved && !view.creating && !draft.trim() && canReopen
    ? "data-cmt-resolve" : "data-cmt-composer";
}

/** Enumerate actual saved card occurrences; labels are presentation, never identity. */
export function reattachCards(head) {
  const rows = head?.document?.activeDraft?.blocks ?? [];
  return rows.flatMap(row => {
    if (rows.filter(other => other.id === row.id).length !== 1) return [];
    const cards = row.type === "narration" ? [
      ...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content").map(slot => [slot.id, slot.payload]),
      ...(row.unattachedVisuals ?? []).map(item => [item.slotId, item.payload]),
      ...(row.overlayEvents ?? []).map(event => [event.id, event.payload]),
    ] : row.type === "visual_only" ? [[row.payload.payloadId, row.payload],
      ...(row.additionalVisuals ?? []).map(item => [item.payload.payloadId, item.payload])] : [];
    return cards.filter(([id]) => id && cards.filter(([other]) => other === id).length === 1)
      .map(([cardId]) => ({kind: "card", blockId: row.id, cardId}))
      .filter(anchor => cardAnchorPayload(head.document, anchor))
      .map(anchor => ({anchor, label: (cardDiscussionTitle(head.document, anchor) ?? "Visual") +
        " · in " + quote(firstLast(row.text) || "visual row")}));
  });
}

export function beginReattach(view, head, threadId) {
  const facts = !view?.waiting && threadsOf(view, head).get(threadId);
  if (!facts || facts.attached || facts.thread.resolved || !Number.isSafeInteger(view.commentRevision) || view.commentRevision < 0 || view.commentRevision === Number.MAX_SAFE_INTEGER) return null;
  return {threadId, projectId: head.projectId, documentRevision: head.revision,
    expectedCommentRevision: view.commentRevision, mode: facts.thread.attachment.anchor.kind === "card" ? "card" : "text"};
}

export function reattachCurrent(intent, view, head) {
  const current = intent && beginReattach(view, head, intent.threadId);
  return !!current && current.projectId === intent.projectId && current.documentRevision === intent.documentRevision &&
    current.expectedCommentRevision === intent.expectedCommentRevision;
}

/** Frozen CAS, exact captured proof, no recapture or revision rebasing at confirmation. */
export function reattachRequest(intent, view, head, capture, makeId = () => crypto.randomUUID()) {
  if (!reattachCurrent(intent, view, head) || capture?.projectId !== intent.projectId ||
      capture.documentRevision !== intent.documentRevision || !Number.isSafeInteger(capture.liveSequence) ||
      capture.liveSequence <= 0 || capture.anchor?.kind !== intent.mode) return null;
  if (capture.anchor.kind === "text") {
    if (!createRequest(view, capture, "reattach", () => "validation")) return null;
  } else if (!reattachCards(head).some(card => sameCommentAnchor(card.anchor, capture.anchor))) return null;
  const anchorCapture = structuredClone(capture);
  Object.freeze(anchorCapture.anchor);
  if (anchorCapture.liveText) Object.freeze(anchorCapture.liveText);
  Object.freeze(anchorCapture);
  return Object.freeze({expectedCommentRevision: intent.expectedCommentRevision, clientMutationId: makeId(),
    operation: Object.freeze({kind: "reattach", threadId: intent.threadId, anchor: anchorCapture.anchor, anchorCapture})});
}
