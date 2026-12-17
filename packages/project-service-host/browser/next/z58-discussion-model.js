// DF-58 (#1165): one saved discussion in r36's discussion view (S03 Comment
// Discussion r32, `cmPanel`), from the saved comment view only.
import { commentTargets, firstLast } from "./z45-comments-model.js";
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

// Display labels, when supplied, belong to the saved message itself. The
// current wire DTO has no such labels; never substitute actor IDs or times.
function displayLabel(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function personEntry(message) {
  const authorLabel = displayLabel(message.authorLabel);
  const timeLabel = displayLabel(message.timeLabel);
  return {system: false, body: message.body,
    ...(authorLabel === undefined ? {} : {authorLabel}),
    ...(timeLabel === undefined ? {} : {timeLabel})};
}

// r36 adds a system line when a thread is resolved or reopened (cmResolve). The
// saved history gives that order; if it does not account for every message, the
// messages are shown alone. Reattachment lines need the target's name, which
// the history does not keep, so they are left out.
function entries(thread) {
  const messages = thread.messages.map(personEntry);
  const history = Array.isArray(thread.history) ? thread.history : [];
  const result = [];
  let next = 0;
  for (const step of history) {
    if (step?.kind === "create" || step?.kind === "reply") {
      if (next >= messages.length) return messages;
      result.push(messages[next++]);
    } else if (step?.kind === "resolve") result.push({system: true, body: "Resolved."});
    else if (step?.kind === "reopen") result.push({system: true, body: "Reopened."});
  }
  return next === messages.length ? result : messages;
}

// The service keeps the original quote for text anchors, but no historical
// card title or row excerpt for other kinds. Never label current text as saved.
const explanations = {
  "Words edited": "The selected words were edited, so the discussion isn’t attached to anything.",
  "Visual removed": "The visual is no longer in its row.",
  "Visual no longer attached": "The discussion is no longer attached to this visual.",
  "Rows moved apart": "These rows are no longer next to each other.",
  "Gap no longer attached": "The discussion is no longer attached to this gap.",
  "Row no longer attached": "The discussion is no longer attached to its row.",
  "Row in Stash": "Its row was stashed.",
  "Row deleted": "Its row was deleted.",
};
const visualTypes = {clip: "Footage", image: "Still Image", capture: "Web Capture", graphic: "Graphic", on_camera: "On Camera"};
const locationKeys = {"Words edited": "edited", "Visual removed": "removed", "Rows moved apart": "moved",
  "Row in Stash": "stash", "Row deleted": "deleted"};

export function discussionView(view, head, threadId) {
  const found = threadsOf(view, head).get(threadId);
  if (!found) return null;
  const {thread, target, attached, why, rowState, position, next, card, rowName, nextName} = found;
  const {anchor, quotedText} = thread.attachment;
  const rowWords = words(position?.row.text);
  let context = "", contextLines;
  if (anchor.kind === "text" && typeof quotedText === "string") context = quote(quotedText);
  else if (attached && anchor.kind === "card") {
    const type = visualTypes[card.pictureKind ?? card.kind] ?? "Visual";
    const title = typeof card.displayName === "string" && card.displayName.trim();
    context = title ? type + " · " + title : type;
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
    entries: entries(thread), placeholder: thread.messages.length ? "Reply…" : "Start the discussion…",
    resolveLabel: thread.resolved ? "Reopen" : "Resolve",
  };
  if (contextLines) result.contextLines = contextLines;
  if (card) result.cardAnchor = {blockId: anchor.blockId, cardId: anchor.cardId};
  if (!attached) {
    result.location = {reason: why, key: locationKeys[why] ?? "detached", rowState, rowName,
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

/** An explicit action on the observed thread, never an implicit toggle. */
export function statusRequest(view, threadId, kind, makeId = () => crypto.randomUUID()) {
  if (!Number.isSafeInteger(view?.commentRevision) || view.commentRevision < 0 ||
      view.commentRevision >= Number.MAX_SAFE_INTEGER || !Array.isArray(view.threads) || !["resolve", "reopen"].includes(kind)) return null;
  const thread = view.threads.find(t => t?.id === threadId);
  if (!thread || thread.resolved !== (kind === "reopen")) return null;
  return Object.freeze({expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: Object.freeze({kind, threadId})});
}


export function createRequest(view, capture, draft, makeId = () => crypto.randomUUID()) {
  const body = String(draft ?? "").trim(), a = capture?.anchor, live = capture?.liveText;
  if (!body || new TextEncoder().encode(body).length > MAX_BODY_BYTES ||
      !Number.isSafeInteger(view?.commentRevision) || view.commentRevision < 0 || view.commentRevision >= Number.MAX_SAFE_INTEGER ||
      !view.projectId || capture?.projectId !== view.projectId || capture.documentRevision !== view.documentRevision ||
      !Number.isSafeInteger(capture.liveSequence) || capture.liveSequence < 0 || a?.kind !== "text" ||
      ![a.blockId,a.startTokenId,a.endTokenId,live?.startRelative,live?.endRelative,live?.quote].every(x=>typeof x==="string" && x.length) ||
      !/^[a-f0-9]{64}$/u.test(live?.characterDigest)) return null;
  const anchorCapture = structuredClone(capture);
  Object.freeze(anchorCapture.anchor); Object.freeze(anchorCapture.liveText); Object.freeze(anchorCapture);
  return Object.freeze({expectedCommentRevision:view.commentRevision, clientMutationId:makeId(),
    operation:Object.freeze({kind:"create",threadId:makeId(),messageId:makeId(),body,
      mentionActorIds:Object.freeze([]),anchor:anchorCapture.anchor,anchorCapture})});
}

export function newDiscussionView(capture, head) {
  const row = head.document.activeDraft.blocks.find(block => block.id === capture.anchor.blockId);
  const kindLabel = "Words in " + quote(firstLast(row?.text));
  return {id:"new", aria:"New discussion · " + kindLabel, kindLabel, resolved:false,
    statusLabel:"", context:quote(capture.liveText.quote), entries:[], placeholder:"Start the discussion…",
    resolveLabel:"Resolve", creating:true};
}

// Only deliberate opening chooses a default; redraws restore the reader's place.
export function initialDiscussionFocus(view, draft = "", canReopen = false) {
  if (!view) return null;
  return view.resolved && !view.creating && !draft.trim() && canReopen
    ? "data-cmt-resolve" : "data-cmt-composer";
}
