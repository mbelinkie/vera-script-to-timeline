// #1979: the shared script behind a signed-in session on /next/.
//
// One live connection (browser/live-authoring.js, the old editor's client) owns
// the document, the merge, the saves and this person's Undo. The existing writer
// (z50-script-writer.js) still prepares every command; `port` is where it hands
// over the result. This module's own job is the screen: showing a collaborator's
// change without disturbing what the person here is in the middle of doing.
import { textEdit } from "./z50-script-writer.js";
import { paintText } from "./row-text-paint.js";
import { wallControl, wallEditing, wallFocus } from "./z32-wall-of-text.js";
import { overlayOpen } from "./z64-overlays.js";
import { matchingCommentView } from "./z22-data.js";
import { commentPanelView } from "./z45-comments-model.js";
import { readDiscussions } from "./z58-discussion-state.js";
import { row2Selected, row2Tab, sidebarPanel } from "./z11-row2-data.js";
import footage from "./81-z31-footage.region.js";
import { keepRefusedInput, waitingEdits } from "./waiting-edits.js";
import { createAccountNotices, demotedNotice, otherAccountNotice, savedNotice, unappliedNotice } from "./account-notices.js";

const firstHeadMs = 2_500;
const savedHeadMs = 6_000;
const acknowledgeMs = 12_000;
// Text is painted at once. A full redraw also moves brackets, cards and counts;
// it waits for a short pause in someone's typing, but not for long.
const quietMs = 400;
const longestQuietMs = 1_500;
const retryMs = 150;
const renewMs = 5_000;
// Room to type between the redraws of someone else's row edits.
const betweenRedrawsMs = 700;

const unsent = "Couldn’t save the script. Your unsaved changes are still here.";
const unstorable = "Live changes cannot be saved yet";
const accessEnded = "Your access to this script changed. Copy anything you want to keep, then reload the page.";
// While words are held for comparison a reload would lose them, so it does not ask for one.
const accessHeld = "Your access to this script changed. Copy anything you want to keep.";
const draftReadMessage = "Saved Restore drafts could not be loaded.";
const keptDraft = "A checkpoint was restored while you were offline. Your edits were kept as a draft.";
// #2046. In the person's own words where it can be: "saved" is only ever said of what was.
const lockedFirst = "The script was locked before your last change was saved.";
const lockedKept = "The script was locked before this was saved. Copy it here: ";
const updateRefused = "The last change couldn’t be saved. The script will continue from the saved version.";
const updateKept = "This change wasn’t saved. Copy it here: ";
const lockedRefusal = "The script is locked, so that change was not made.";
const unsettled = "Finish saving the script, then try again.";
const stillMoving = "The script kept changing while that was being saved. Try again.";
const unknownOutcome = "The answer was lost. Check whether the change is in the script before trying again.";
// Long enough to find a gap between the keys of someone who types without a pause.
const savingMs = 12_000;
// The host waits two seconds for this page before it locks the script (hub.ts).
const finishingMs = 2_000;
const deliveries = 4;
const redeliverMs = 700;
// #1184: a reconnection sooner than this interrupts nobody with a notice; the save status says enough.
const briefMs = 3_000;
const keepEveryMs = 200;
// Asking again cannot help with these. Sent again on every visit, such an edit would stop all later saving.
const neverStored = new Set(["update_refused", "update_too_large", "client_identity_conflict"]);
const editors = new Set(["editor", "producer"]);

/** The receipt names the exact mutation and its next durable revision. */
export function matchesExtrasReceipt(receipt, projectId, mutationId, revision) {
  return receipt?.projectId === projectId && receipt.clientMutationId === mutationId &&
    receipt.revision === revision + 1 && typeof receipt.digest === "string" &&
    /^sha256:[0-9a-f]{64}$/u.test(receipt.digest);
}

/** A later acknowledged head includes the change; at the exact revision verify its digest. */
export function extrasReceiptArrived(head, receipt) {
  return !!head && (head.revision > receipt.revision ||
    head.revision === receipt.revision && head.digest === receipt.digest);
}

// ---- what changed between two documents ---------------------------------------

const bookkeeping = new Set(["rowEditRevision", "liveHeadSequence", "liveStateVector", "liveContentHash"]);
// An anchor's own copy of its word follows the text; nothing is drawn from it.
const followsText = (key, value) => key === "version" || key === "quotedWord" ? undefined : value;
function withoutText(document) {
  const { activeDraft, ...rest } = document;
  for (const key of bookkeeping) delete rest[key];
  return JSON.stringify([rest, { ...activeDraft, blocks: activeDraft.blocks.map(row => {
    if (row.type !== "narration") return row;
    const { text: _text, tokens: _tokens, ...shape } = row;
    return shape;
  }) }], followsText);
}
const rowOf = (doc, id) => doc?.activeDraft.blocks.find(row => row.id === id);
const allRows = doc => [...doc.activeDraft.blocks, ...(doc.stash ?? []).flatMap(bundle => bundle.rows)];

/** Undo of Add/Split and Redo of deletion must not take someone else's row. */
export function replayWriterStep(binding, direction, action, entry, peerRows) {
  const removing = direction === "undo" ? entry?.created : entry?.removed;
  const before = binding.readDocument();
  // Stash is itself a saved move, even if nobody typed in the row.
  // Removing it here would also leave its outline pointing at nothing.
  const theirs = removing?.some(id => {
    const stashed = before.stash?.some(bundle => bundle.rows.some(row => row.id === id));
    return (!entry.stashed?.has(id) && (stashed || before.stashOutline?.some(item => item.rowId === id))) ||
      (peerRows.has(id) && (stashed || before.activeDraft.blocks.some(row => row.id === id)));
  });
  // Undo would restore only the original paragraph, leaving later words behind.
  const joined = direction === "undo" && entry?.joined;
  const changedJoin = joined && peerRows.has(joined.id) &&
    before.activeDraft.blocks.find(row => row.id === joined.id)?.text !== joined.text;
  if (!theirs && !changedJoin && binding[direction](joined)) return true;
  // A refused step must not block every earlier one behind it.
  binding.dropHistory(direction, action);
  return false;
}

/** The narration rows whose words differ, or null when anything else differs too. */
export function changedTextRows(before, after) {
  if (before === after) return [];
  if (withoutText(before) !== withoutText(after)) return null;
  return after.activeDraft.blocks.filter((row, i) => row.text !== before.activeDraft.blocks[i].text).map(row => row.id);
}

/**
 * Move an edit made on `before` onto `now`, the same row since changed elsewhere.
 * As the shared document merges a late save: typed words are always kept, and words
 * that are no longer where they were are never removed on a guess.
 */
export function moveEdit(before, now, edit) {
  const peer = textEdit(before, now);
  if (!peer) return edit;
  const shift = peer.insertedText.length - (peer.endOffset - peer.startOffset);
  if (edit.endOffset <= peer.startOffset) return edit;
  if (edit.startOffset >= peer.endOffset)
    return { ...edit, startOffset: edit.startOffset + shift, endOffset: edit.endOffset + shift };
  if (!edit.insertedText) return null;
  const at = peer.startOffset + peer.insertedText.length;
  return { ...edit, startOffset: at, endOffset: at };
}
/**
 * Where a caret goes when someone else splits or joins the row it is in: to the row
 * that now holds the same words. Null while its own row still does.
 */
export function wordsMovedTo(shown, next, rowId, text, offset) {
  const rows = next.activeDraft.blocks.filter(row => row.type === "narration" && row.text);
  if (!text) return null;
  const own = rows.find(row => row.id === rowId);
  if (!own) {
    // A whole-row join retains the moved token IDs and shifts their saved-text
    // offsets. Equal text alone cannot identify the moved words.
    const source = shown.activeDraft.blocks.find(row => row.id === rowId);
    if (source?.type !== "narration" || source.text !== text || !source.tokens?.length ||
        !Number.isInteger(offset) || offset < 0 || offset > text.length ||
        next.activeDraft.blocks.some(row => row.id === rowId)) return null;
    const known = new Set(shown.activeDraft.blocks.filter(row => row.type === "narration").map(row => row.id));
    const first = source.tokens[0];
    const joined = [];
    for (const row of rows) {
      if (!known.has(row.id) || row.state !== "active" || row.plainDirection === true) continue;
      const tokens = row.tokens ?? [];
      const start = tokens.findIndex(token => token.id === first.id);
      if (start < 0) continue;
      const shift = tokens[start].startOffset - first.startOffset;
      if (!Number.isInteger(shift) || shift < 0 || shift + text.length > row.text.length ||
          row.text.slice(shift, shift + text.length) !== text) continue;
      if (source.tokens.every((token, i) => {
        const moved = tokens[start + i];
        return moved?.id === token.id && moved.value === token.value &&
          moved.startOffset === token.startOffset + shift && moved.endOffset === token.endOffset + shift;
      })) joined.push({ rowId: row.id, offset: shift + offset });
    }
    return joined.length === 1 ? joined[0] : null;
  }
  const known = new Set(shown.activeDraft.blocks.map(row => row.id));
  if (offset <= own.text.length || !text.startsWith(own.text)) return null;
  for (const row of rows) {
    const at = known.has(row.id) ? -1 : text.indexOf(row.text, own.text.length);
    if (at >= 0 && offset >= at && offset <= at + row.text.length) return { rowId: row.id, offset: offset - at };
  }
  return null;
}

// ---- text in the page ------------------------------------------------------------

const proseOf = (document, rowId) => document.querySelector(`[data-prose="${CSS.escape(rowId)}"]`);
const proseAt = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.("[data-prose]") ?? null;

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
/** A caret or a selection inside one row, by saved-text offsets in the direction it was made. */
function selectionIn(document) {
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  const prose = proseAt(selection.anchorNode);
  if (!prose || proseAt(selection.focusNode) !== prose) return null;
  return { rowId: prose.getAttribute("data-prose"), focused: document.activeElement === prose,
    anchor: textOffset(prose, selection.anchorNode, selection.anchorOffset),
    focus: textOffset(prose, selection.focusNode, selection.focusOffset) };
}
function select(prose, anchor, focus) {
  const from = textPoint(prose, anchor), to = anchor === focus ? from : textPoint(prose, focus);
  const selection = prose.ownerDocument.getSelection();
  if (selection.anchorNode === from[0] && selection.anchorOffset === from[1] &&
      selection.focusNode === to[0] && selection.focusOffset === to[1]) return;
  selection.setBaseAndExtent(...from, ...to);
}
// ---- the person's place in the page ------------------------------------------------

/** Keep what is being read where it is while content above it changes height. */
function holdScroll(document, preferredRow) {
  const scroller = () => document.getElementById("next-page-scroller");
  const now = scroller();
  if (!now) return () => {};
  const { top, bottom } = now.getBoundingClientRect();
  const seen = [...now.querySelectorAll("[data-z20-block]")]
    .map(block => ({ id: block.getAttribute("data-z20-block"), box: block.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > top && box.top < bottom);
  const active = document.activeElement;
  const activeRow = preferredRow ?? proseAt(active)?.getAttribute("data-prose") ?? wallControl(active)?.dataset.z32Row;
  seen.sort((a, b) => (b.id === activeRow) - (a.id === activeRow));
  return () => {
    const next = scroller();
    if (!next) return;
    for (const { id, box } of seen) {
      const block = next.querySelector(`[data-z20-block="${CSS.escape(id)}"]`);
      // Sorting may have opened meanwhile: a row that is not showing holds no place in its list.
      if (!block?.getClientRects().length) continue;
      const moved = block.getBoundingClientRect().top - box.top;
      if (Math.abs(moved) >= 1) next.scrollTop += moved;
      return;
    }
  };
}
/** The same control after a redraw: its place among the controls of the same row or panel. */
function holdControl(document) {
  const active = document.activeElement;
  if (!active || active === document.body || proseAt(active)) return null;
  const control = "button, a, input, select, textarea, [tabindex]";
  const block = active.closest("[data-z20-block]");
  const owner = block ? `[data-z20-block="${CSS.escape(block.getAttribute("data-z20-block"))}"]`
    : active.closest("[id]") ? "#" + CSS.escape(active.closest("[id]").id) : null;
  const at = owner ? [...document.querySelector(owner).querySelectorAll(control)].indexOf(active) : -1;
  const own = wallFocus(active) ?? (active.id && !block ? "#" + CSS.escape(active.id) : null);
  return () => {
    if (active.isConnected) return active;
    // Never from where they have gone since: their next keys belong there.
    const now = document.activeElement;
    if (now && now !== document.body) return now;
    const next = own ? document.querySelector(own) : at < 0 ? null
      : document.querySelector(owner)?.querySelectorAll(control)[at];
    next?.focus({ preventScroll: true });
    return next;
  };
}

/** Restore the read-only copy disclosures before handing focus back. */
export function holdWallReaders(document) {
  const readers = [...document.querySelectorAll('[data-wall-copy=""][open]')].map(details => {
    const field = details.querySelector("textarea");
    return { selector: wallFocus(field), start: field.selectionStart, end: field.selectionEnd,
      direction: field.selectionDirection, scrollTop: field.scrollTop };
  });
  return () => {
    for (const reader of readers) {
      const field = document.querySelector(reader.selector);
      if (!field?.readOnly) continue;
      field.closest("details").open = true;
      field.setSelectionRange(reader.start, reader.end, reader.direction);
      field.scrollTop = reader.scrollTop;
    }
  };
}

/** Save and Cancel can include a queued peer edit in their own redraw. */
export function holdWallActionPlace(document, target) {
  const active = document.activeElement;
  const returning = active === target.ifActive || active === document.body;
  const place = returning ? null : selectionIn(document);
  const control = returning || place?.focused ? null : holdControl(document);
  const restoreScroll = holdScroll(document, returning ? target.rowId : undefined);
  return () => {
    if (document.activeElement === document.body) {
      if (returning) document.querySelector(target.selector)?.focus(target.options);
      else if (place?.focused) {
        const prose = proseOf(document, place.rowId);
        if (prose?.isContentEditable) {
          prose.focus({ preventScroll: true });
          select(prose, place.anchor, place.focus);
        }
      } else control?.();
    }
    restoreScroll();
  };
}

/**
 * Connect a signed-in session to its shared script. `mounted()` is the saved
 * project the regions were last drawn from; `opening()` is true while the page
 * replaces its regions for another reason, and `drawn()` once it has first been drawn.
 */
export async function openLiveScript({ document, frame, edits, access, project, headers, get, params,
  mounted, opening = () => false, drawn = () => frame.dataset.state === "ready", createWriter, request = fetch }) {
  const { openLiveAuthoring } = await import("/live-authoring.js");
  const view = document.defaultView;
  const lifetime = new AbortController(), { signal } = lifetime;
  let binding, writer, ended = false, lease = null, presenceEnded = null, endedForGood = false, renewing = false, renewTimer;
  // A clean demotion is temporary; denial and held unsent work still require reload.
  let demoted = false;
  let head = { revision: project.head.revision, digest: project.head.digest };
  let applying = false, connected = false;
  // What the page shows, which can be ahead of the document it was drawn from.
  let shown = project.head.document, drawnFrom = shown, drawing = false;
  // `behind`: someone else's change still needs a redraw. `drawnWritable`: a page
  // drawn before the shared script arrived has no editable rows yet.
  // `movedTo`: the row that took the caret's words in someone else's split or join.
  // `known` and `peerRows`: rows someone else has worked in, which this person's
  // Undo or Redo must not remove. Yjs re-creates undone words under the undoer's
  // own ID, so the authors in the shared tree cannot answer this later.
  const peerRows = new Set();
  let unprovenByLock = false;
  let known = shown;
  // A renewed connection reads the same script as a new object; that is not a change.
  let sameAsDrawn = null;
  let besideChanged = false;
  let movedTo = null, behind = false, restoring = false, drawnWritable = false;
  // `drawnLocked`: the page shows the locked script. Keep separate copy-only
  // receipts for lock refusals and permanently refused updates.
  let drawnLocked = false, takenRefusals = 0, takenWords = 0, lastRefusal;
  let takenUpdateRefusals = 0, takenUpdateWords = 0;
  let pointer = false, composing = false, timer, dueAt = 0, quietSince = 0, waitingSince = 0, redrawn = 0;
  const entries = new WeakMap(), batches = new WeakMap(), follows = new Map(), typedRows = new Set(), unproven = new Map();
  // Rows changed here that the host has not stored yet: what each read before, its shared text,
  // and which of this person's changes was the last in it. `sent`: the host may hold it as it reads now.
  // `without`: a text since `before` that the host may hold and that lacks words `before` has (#2604).
  const unsentRows = new Map();
  let lastCommit = null, recordingAccessEpoch = 0, recordingWritable;
  // #1184. `waiting`: this person's edits while the host cannot confirm them, also kept in this
  // browser. `earlier`: what an earlier visit left there. `lostAccess`: unsaved edits of someone who
  // may only read now, offered in the notice. `copyIds`: kept records whose words the page offers to copy.
  const kept = waitingEdits(access.projectId, access.actorId, project.head.document.id);
  const notices = createAccountNotices({ document, frame, ready: () => connected && drawn(), drawing: () => drawing || edits.redrawing });
  let waiting = null, earlier = [], lostAccess = null, keepTimer, handedOver = false, unprovenIds = [];
  let checkingAccount = false, checkAccountAgain = false;
  const copyIds = new Set();
  const refusedInput = keepRefusedInput(document, edits, kept, copyIds);
  const unapplied = { failed: new Map(), unconfirmed: new Map() };

  // ---- connection ------------------------------------------------------------

  // One connection per page. The header's presence owns its lifetime and the
  // verified access behind it (z10-presence.js); the script owns the document.
  async function connect() {
    const own = await openLiveAuthoring(access, 0, { signal, beforeLock: finishTyping, onAccessEnded: terminal => {
      if (own !== binding && binding !== undefined) return;
      endedForGood = terminal;
      if (terminal) void checkAccount();
      // Nobody listens while a connection is still being handed over; openPresence reports it then.
      if (presenceEnded) reportEnded();
      else writer?.refresh();
    } });
    binding = own;
    binding.subscribe(changed);
    binding.subscribe(() => trackWaiting());
  }
  // The host is about to lock the script. Everything typed here reaches the shared script
  // first: a section name still in its field, a command on its way, a composed character.
  async function finishTyping() {
    const field = document.activeElement;
    if (field?.matches?.("[data-secedit]")) field.blur();
    const stopAt = view.performance.now() + finishingMs;
    do { await new Promise(resolve => view.setTimeout(resolve, 0)); }
    while (!signal.aborted && view.performance.now() < stopAt && (composing || writer?.busy() || edits.pendingWriting()));
  }
  // The header re-reads the membership and hands it back; only if it cannot is the session over.
  function reportEnded() {
    renewing = !endedForGood;
    view.clearTimeout(renewTimer);
    if (renewing) renewTimer = view.setTimeout(() => { renewing = false; if (!signal.aborted) writer?.refresh(); }, renewMs);
    writer?.refresh();
    presenceEnded(endedForGood);
  }
  async function openPresence(fresh, _generation, { signal: presenceSignal, onAccessEnded }) {
    if (binding.readState().held || fresh.membershipVersion !== access.membershipVersion ||
        fresh.admissionGeneration !== access.admissionGeneration) await renew(fresh);
    else binding.resume();
    presenceSignal.throwIfAborted();
    const own = binding;
    presenceEnded = onAccessEnded;
    presenceSignal.addEventListener("abort", () => {
      if (presenceEnded !== onAccessEnded) return;
      presenceEnded = null;
      own.pause();
    }, { once: true });
    // The membership changed again before this connection was ready.
    if (own.readState().held) reportEnded();
    return { readPresence: () => own.readPresence(), subscribe: listener => own.subscribe(listener),
      setPresence: presence => own.setPresence(presence) };
  }
  // Signed out, or no longer a member: nothing typed from here on could be saved.
  openPresence.denied = () => { ended = true; writer?.refresh(); void checkAccount(); };
  // A changed membership ends the old client for good. What it never sent is kept to copy.
  async function renew(fresh) {
    recordingAccessEpoch++;
    const previous = binding, unsentEdits = previous.readState().hasUnsyncedChanges;
    const before = previous.readDocument();
    if (unsentEdits) ended = true;
    if (editors.has(access.role) && !editors.has(fresh.role)) demoted = true;
    // An archived project makes everyone a reader; that is not a change of role, and the page closes.
    const nowReads = fresh.role !== access.role && !editors.has(fresh.role) && !fresh.archived && !access.archived;
    access = { ...access, roleChangedBy: undefined, archived: undefined, ...fresh };
    const left = unsentEdits ? { ids: waiting?.ids ?? [], ...describeUnsent() } : null;
    view.clearTimeout(keepTimer);
    keepTimer = undefined;
    waiting = null;
    if (nowReads) {
      lostAccess = { ids: [...lostAccess?.ids ?? [], ...left?.ids ?? []], items: [...lostAccess?.items ?? [], ...left?.items ?? []], counted: (lostAccess?.counted ?? true) && (left?.counted ?? true) };
      if (left) lostAccess.ids = keepToCopy(lostAccess.items, lostAccess.ids, lostAccess.counted);
      // Offered in the notice, so not a second time in the line above the script.
      typedRows.clear();
    } else if (left) unprovenIds.push(...left.ids);
    if (editors.has(fresh.role) && !lostAccess?.items.length) {
      if (lostAccess?.ids.length) void kept.remove(lostAccess.ids).catch(() => {});
      lostAccess = null;
      notices.withdraw("demoted");
    }
    headers = { ...headers, "X-VERA-CSRF": fresh.csrfToken };
    lease = null;
    releaseFollows();
    movedTo = null;
    peerRows.clear();
    connected = false;
    // Held before the new connection takes over: it knows nothing of these words and reads as saved.
    if (unsentEdits && before && !nowReads) for (const row of before.activeDraft.blocks) {
      const held = unsentRows.get(row.id), words = wordsOf(row);
      if (words && unstoredSince(held, words) !== undefined) unproven.set(row.id, words);
    }
    await connect();
    previous.close();
    await until(() => binding.readState().held || ready() && binding.readState().status, firstHeadMs);
    connected = true;
    forgetUnsent();
    takenRefusals = takenWords = 0;
    takenUpdateRefusals = takenUpdateWords = 0;
    known = binding.readDocument() ?? known;
    if (shown === mounted()?.head.document && JSON.stringify(shown) === JSON.stringify(known)) shown = sameAsDrawn = known;
    behind = true;
    changed();
    later(0);
    if (nowReads) showLostAccess();
  }

  // ---- edits waiting for the host (#1184) --------------------------------------------

  const wordsOf = row => row.text ?? row.title ?? "";
  const everyRow = doc => [...new Map([...allRows(doc), ...(doc.extras ?? []).flatMap(bundle => bundle.rows ?? [])].map(row => [row.id, row])).values()];
  const showsWordlessEdit = (doc, record) => {
    if (!doc || !record.wordlessRows?.length) return false;
    const rows = new Map(everyRow(doc).map(row => [row.id, wordsOf(row)]));
    return record.wordlessRows.every(({ id, removed }) => removed ? !rows.has(id) : rows.get(id) === "");
  };
  /** The rows whose words the host has not stored, in script order, and whether they are all there is. */
  function describeUnsent() {
    const now = binding.readDocument(), was = binding.unsentBasis();
    if (!now || !was) return { items: [], wordlessRows: [], counted: false };
    const before = new Map(everyRow(was).map(row => [row.id, row]));
    const after = everyRow(now), present = new Set(after.map(row => row.id));
    const wordlessRows = [...before.keys()].filter(id => !present.has(id)).map(id => ({ id, removed: true }));
    const numbers = new Map(now.activeDraft.blocks.filter(row => row.type !== "section").map((row, i) => [row.id, i + 1]));
    const items = [];
    for (const row of after) {
      const text = wordsOf(row), old = before.has(row.id) ? wordsOf(before.get(row.id)) : null;
      // Back at its old words, which the host may have stored a change away from.
      const since = text === old ? unstoredSince(unsentRows.get(row.id), text) : undefined;
      // A collaborator's change can have arrived after this person's first unsent one.
      if (text === old ? !addsWords(since, text) : peerRows.has(row.id) && !unsentRows.has(row.id)) continue;
      if (!text) wordlessRows.push({ id: row.id, removed: false });
      else items.push({ rowId: row.id, text, before: since ?? old ?? "", ...(numbers.has(row.id) && { label: "Row " + numbers.get(row.id) }) });
    }
    return { items, wordlessRows, counted: !wordlessRows.length && items.length > 0 };
  }
  /** `typed`: this person just changed the script, and `holdUnsent` has the rows of it. */
  function trackWaiting(typed = false) {
    if (signal.aborted) return;
    const live = binding.readState();
    if (!live.hasUnsyncedChanges) {
      // They cancelled the leave warning and the host caught up.
      kept.clearExit();
      if (waiting && connected) {
        settleWaiting(live);
        // Kept words that storage gave late stood back for these.
        if (!waiting && earlier.length) changed();
      }
      return;
    }
    if (!["offline", "sync failed"].includes(live.state)) for (const held of unsentRows.values()) held.sent = true;
    const away = live.held || live.failure !== undefined || ["offline", "sync failed"].includes(live.state);
    if (!waiting && away) waiting = { ids: [view.crypto.randomUUID()], since: view.performance.now(), reconnected: true,
      binding, documents: live.documentsReplaced, lost: [], items: [], counted: false };
    if (!waiting) return;
    // Counted while nobody else's changes can arrive.
    if (away) Object.assign(waiting, describeUnsent());
    else if (typed) describeTyped();
    keepTimer ??= view.setTimeout(keepWaiting, keepEveryMs);
  }
  /** Connected again, but this person goes on typing before the host has answered (#2604). Other people's
   * changes arrive too by now, so only the rows typed in here are looked at again. */
  function describeTyped() {
    const doc = binding.readDocument();
    if (!doc) return;
    const typed = new Map(describeUnsent().items.filter(({ rowId }) => unsentRows.has(rowId)).map(item => [item.rowId, item]));
    const now = new Map(everyRow(doc).map(row => [row.id, wordsOf(row)]));
    // A row that is gone keeps its words here. One put back as it was, or cleared, has none waiting.
    waiting.items = [...waiting.items.filter(({ rowId, before }) => !typed.has(rowId) && !["", before].includes(now.get(rowId))), ...typed.values()];
  }
  /** Resolves to whether this browser now holds everything unsent. */
  function keepWaiting() {
    view.clearTimeout(keepTimer);
    keepTimer = undefined;
    const update = waiting && binding.unsentUpdate();
    if (!update) return Promise.resolve(!waiting);
    const { failure, changeCount } = binding.readState();
    const own = waiting, refused = neverStored.has(failure);
    return kept.save({ id: own.ids[0], items: own.items, counted: own.counted, wordlessRows: own.wordlessRows,
      ...update, ...(refused && { copyOnly: true }) }).then(async () => {
      own.savedChange = changeCount;
      if (waiting === own && binding.readState().changeCount === changeCount) kept.clearExit();
      // The copies it was taken from would be sent again.
      if (refused) await kept.remove(own.ids.splice(1));
      return true;
    }).catch(() => false);
  }
  /** Nothing is unsent any more. The host stored it all, unless a lock or a Restore began a new document. */
  function settleWaiting(live) {
    const done = waiting;
    const wordless = done.wordless ?? [];
    const saved = wordless.length ? savedHead()?.document : undefined;
    if (wordless.length && !saved && (!ready() || live.status?.materialization !== "unstorable")) return;
    waiting = null;
    view.clearTimeout(keepTimer);
    keepTimer = undefined;
    const stored = binding === done.binding && live.documentsReplaced === done.documents;
    // Visual edits have no row deletion or emptying to check. Use the acknowledged save unless the document was replaced.
    const unverified = wordless.filter(record => record.wordlessRows?.length === 0
      ? !stored || !saved : !showsWordlessEdit(saved, record));
    for (const record of unverified) warnUnapplied(record, saved && record.wordlessRows?.length ? "failed" : "unconfirmed");
    const cleared = done.ids.filter(id => !unverified.includes(id));
    if (done.lost.length) for (const id of keepToCopy(done.lost, cleared)) copyIds.add(id);
    else void kept.remove(cleared).catch(() => {});
    if (stored && !done.partly && !done.lost.length && !unverified.length && !unproven.size &&
        live.status?.materialization !== "unstorable" && (!done.reconnected || view.performance.now() - done.since >= briefMs))
      notices.show(savedNotice({ name: access.displayName, reconnected: done.reconnected, locked: locked(), items: done.items, counted: done.counted }));
  }
  function warnUnapplied(record, outcome) {
    void (async () => {
      const marker = record.unapplied ? record : await kept.markUnapplied(record, outcome).catch(() => record);
      if (signal.aborted) return;
      const pending = unapplied[outcome];
      pending.set(marker.id, marker);
      notices.show(unappliedNotice(outcome), () => {
        void kept.remove([...pending.values()]).catch(() => {});
        pending.clear();
      });
    })();
  }
  /** Words that may now only be copied, never sent: one record in place of `ids`. */
  function keepToCopy(items, ids = [], counted = true) {
    const id = view.crypto.randomUUID();
    // Saved before the other is removed, so there is no moment without them.
    void kept.save({ id, items, counted, copyOnly: true }).then(() => ids.length && kept.remove(ids)).catch(() => {});
    return [id];
  }
  /** Offer words in the line above the script, and keep them until copied. */
  function offerToCopy(items, ids) {
    if (!items.length) { if (ids?.length) void kept.remove(ids).catch(() => {}); return; }
    for (const id of keepToCopy(items, ids)) copyIds.add(id);
    for (const { text } of items) edits.retain(text, true);
  }
  function showLostAccess() {
    if (!lostAccess) return;
    if (ready() && lostAccess.items.length) {
      // As in keepUnproven: an answer can be lost after the host stored the words.
      const now = new Map(everyRow(binding.readDocument()).map(row => [row.id, wordsOf(row)]));
      const items = lostAccess.items.filter(({ rowId, text }) => now.get(rowId) !== text);
      if (items.length !== lostAccess.items.length) lostAccess.ids = items.length ? keepToCopy(items, lostAccess.ids, lostAccess.counted) : lostAccess.ids;
      if (!items.length) void kept.remove(lostAccess.ids).catch(() => {});
      lostAccess.items = items;
    }
    const own = lostAccess;
    own.checked = ready();
    notices.show(demotedNotice({ by: access.roleChangedBy, role: access.role, items: own.items, counted: own.counted }), () => {
      if (own.ids.length) void kept.remove(own.ids).catch(() => {});
      if (lostAccess === own) lostAccess = null;
      writer?.refresh();
    });
    writer?.refresh();
  }
  /** What an earlier visit left here, now that this account and what it may do are known. */
  function takeEarlier() {
    // An archived project makes everyone a reader for now: what waits goes on waiting.
    // So does what storage gave late, until the edits waiting here by then are through.
    if (!earlier.length || waiting || access.archived || !ready()) return;
    const live = binding.readState();
    if (!live.status || live.held) return;
    const saved = savedHead()?.document;
    // A lock can arrive before the status for the last saved edit. Wait for that head before ruling it out.
    if (!saved && !writable() && live.status.materialization !== "unstorable" &&
        earlier.some(record => !record.items.length && record.wordlessRows?.length)) return;
    refusedInput.show(earlier);
    const records = earlier.filter(record => !record.unapplied && !record.refused);
    for (const record of earlier) if (record.unapplied) warnUnapplied(record, record.unapplied);
    earlier = [];
    if (!records.length) return;
    if (!editors.has(access.role)) {
      lostAccess = { ids: records, items: records.flatMap(({ items }) => items), counted: records.every(({ counted }) => counted) };
      // Said not to have been saved, so never sent later.
      lostAccess.ids = keepToCopy(lostAccess.items, lostAccess.ids, lostAccess.counted);
      showLostAccess();
      return;
    }
    const sent = [], lost = [], wordless = [], start = binding.readDocument();
    for (const record of records) {
      if (!record.items.length && showsWordlessEdit(saved, record)) {
        // The host may have stored it before the browser lost the confirmation.
        sent.push(record);
        wordless.push(record);
        continue;
      }
      const was = new Map(everyRow(binding.readDocument()).map(row => [row.id, wordsOf(row)]));
      let taken = false;
      applying = true;
      try { taken = !record.copyOnly && writable() && binding.adopt(record); } catch { /* Offered to copy instead. */ } finally { applying = false; }
      if (!taken) {
        if (record.items.length) offerToCopy(record.items, [record]);
        else warnUnapplied(record, saved && record.wordlessRows?.length ? "failed" : "unconfirmed");
        continue;
      }
      sent.push(record);
      if (!record.items.length) wordless.push(record);
      // Words with no place left: their row was joined, deleted or made again meanwhile (#2273).
      const now = new Map(everyRow(binding.readDocument()).map(row => [row.id, wordsOf(row)]));
      for (const item of record.items) {
        const text = now.get(item.rowId), typed = textEdit(item.before, item.text)?.insertedText;
        if (text === undefined || typed && text === was.get(item.rowId) && !text.includes(item.text)) lost.push(item);
      }
    }
    if (!sent.length) return;
    known = binding.readDocument();
    holdUnsent(start, known);
    for (const { text } of lost) edits.retain(text, true);
    // Under an ID of its own: the page that kept them may still be open and writing.
    waiting = { ids: [view.crypto.randomUUID(), ...sent], partly: sent.length < records.length, since: 0, reconnected: false, binding, documents: binding.readState().documentsReplaced,
      lost, wordless, items: sent.flatMap(({ items }) => items), counted: sent.every(({ counted }) => counted) };
    writer?.refresh();
    behind = true;
    later(0);
    trackWaiting();
  }
  async function readEarlier() {
    // Browser storage that never answers must not hold back the script.
    const read = (async () => {
      const own = await kept.load(), others = await kept.others();
      return { own, others };
    })().catch(() => null);
    const take = found => {
      if (signal.aborted || !found) return;
      earlier = found.own;
      if (found.others) notices.show(otherAccountNotice({ name: access.displayName }), found.others.seen);
    };
    let late = false;
    await Promise.race([read.then(found => { take(found); if (late) changed(); }),
      new Promise(resolve => { view.setTimeout(resolve, firstHeadMs); })]);
    late = true;
  }
  /**
   * This page can send nothing any more. Its writer may have signed in again in another tab: open it
   * again, and what waits goes through. If it is somebody else, take the words off the screen first.
   */
  async function checkAccount() {
    if (handedOver || signal.aborted || !(ended || endedForGood)) return;
    if (!waiting && !lostAccess?.items.length && !edits.hasRetainedInput()) return;
    if (checkingAccount) {
      // Returning after sign-in can race an account response from the ended session.
      checkAccountAgain = true;
      return;
    }
    checkingAccount = true;
    try {
      const ask = async (path, more) => {
        const response = await request(path, { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { "X-VERA-Authoring": "1", ...more }, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
        return response.ok ? response.json() : null;
      };
      const identity = await ask("/authoring/account");
      if (identity?.mode !== "account" || typeof identity.actorId !== "string") return;
      const same = identity.actorId === access.actorId;
      document.body.style.display = same ? "" : "none";
      if (same) {
        // Someone who may no longer edit keeps this page, which still has their words to copy.
        if (!waiting || edits.hasRetainedInput()) return;
        const member = await ask(`/authoring/projects/${access.projectId}/access`, { "X-VERA-CSRF": identity.csrfToken });
        if (member?.actorId !== access.actorId || !editors.has(member.role) || !await keepWaiting()) return;
      } else {
        if (!await keepWaiting()) return;
        if (edits.hasRetainedInput()) {
          const text = refusedInput.words().join("\n");
          // Consolidate both replay refusals and typed words under the original account.
          await kept.save({ id: view.crypto.randomUUID(), items: [{ text }], counted: true, copyOnly: true, refused: true });
          await kept.remove(refusedInput.ids());
          copyIds.clear();
          edits.dropRetained();
        }
      }
      handedOver = true;
      writer?.refresh();
      view.location.reload();
    } catch { /* Asked again when the page is next looked at. */ } finally {
      checkingAccount = false;
      if (checkAccountAgain) {
        checkAccountAgain = false;
        void checkAccount();
      }
    }
  }

  // A lock got there first (#2046), or the host refused an update (#2274).
  // The client starts again from the shared script, so
  // what it could not store is held here before the page is redrawn without it.
  function takeRefusedWords() {
    const { lockRefusals, refusedWords, updateRefusals = 0, updateRefusedWords = [] } = binding.readState();
    if (lockRefusals === takenRefusals && updateRefusals === takenUpdateRefusals) return;
    if (lockRefusals !== takenRefusals) {
      takenRefusals = lockRefusals;
      lastRefusal = "script_locked";
      for (const { rowId, text } of refusedWords.slice(takenWords)) { unproven.set(rowId, text); unprovenByLock = true; }
      takenWords = refusedWords.length;
    }
    if (updateRefusals !== takenUpdateRefusals) {
      takenUpdateRefusals = updateRefusals;
      lastRefusal = "update_refused";
      for (const { rowId, text } of updateRefusedWords.slice(takenUpdateWords)) unproven.set(rowId, text);
      takenUpdateWords = updateRefusedWords.length;
    }
    for (const row of known.activeDraft.blocks) {
      const words = wordsOf(row), held = unsentRows.get(row.id);
      if (words && words === held?.before && held.without !== undefined) unproven.set(row.id, words);
    }
    releaseFollows();
    forgetUnsent();
    movedTo = null;
  }

  // Only the shared script shows which of those words were saved, and it can arrive
  // after another renewal. Ask before anything here is redrawn from it. Held words are
  // offered to copy unless the shared row is exactly the same: a longer row that already
  // has them still offers a copy nobody needed, which loses nothing.
  function keepUnproven() {
    if (!unproven.size && !unprovenIds.length) return;
    const now = new Map(binding.readDocument().activeDraft.blocks.map(row => [row.id, wordsOf(row)]));
    const held = [...unproven];
    unproven.clear();
    unprovenByLock = false;
    offerToCopy(held.filter(([id, words]) => now.get(id) !== words).map(([rowId, text]) => ({ rowId, text })), unprovenIds.splice(0));
    writer?.refresh();
  }

  // A command is prepared by the host under this person's own write session.
  async function openLease() {
    const response = await request(`/authoring/projects/${access.projectId}/write-session`, { method: "POST",
      credentials: "same-origin", cache: "no-store", redirect: "error", body: "{}",
      headers: { ...headers, "Content-Type": "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
    if (!response.ok) throw new Error("Edit could not be applied.");
    return (await response.json()).writeSessionId;
  }
  async function send(path, options) {
    const attempt = async () => {
      lease ??= openLease();
      const own = lease;
      let writeSession;
      // A lost answer keeps the write session: the same request must be repeatable, and
      // the host lets only the session that made a Stash edit undo it.
      try { writeSession = await own; } catch (error) { if (lease === own) lease = null; throw error; }
      return request(path, { ...options, headers: { ...options.headers, "X-VERA-CSRF": headers["X-VERA-CSRF"],
        "X-VERA-Write-Session": writeSession } });
    };
    const response = await attempt();
    // The gateway checks the write session before anything runs, so an ended one may be renewed
    // once. Any other refusal keeps it: a new one could no longer undo this one's Stash edits.
    if (response.status !== 403 && response.status !== 429) return response;
    const refusal = await response.clone().json().catch(() => null);
    // Every command shows a refusal's own words, so these are put into words here. The front
    // door says itself why it refused a save over the usage limits, and for how long (Research #890).
    const words = refusal?.error === "script_locked" ? lockedRefusal : response.status === 429 && refusal?.error?.message;
    if (typeof words === "string") return new Response(
      JSON.stringify({ error: words, diagnostics: [{ message: words }] }), { status: response.status });
    if (refusal?.error !== "action_not_allowed") return response;
    lease = null;
    return attempt();
  }

  // ---- the writer's side ---------------------------------------------------------

  const ready = () => !!binding?.readState().ready;
  let handoffGuarded = false, drawnHandoffGuarded = false;
  const canEditBesideScript = () => !handoffGuarded && ready() && !ended && !demoted &&
    !binding.readState().held && editors.has(access.role);
  const writable = () => canEditBesideScript() && !binding.readState().lockedOut;
  // Only a receipt-backed comment inverse is allowed beside a locked script.
  // No label-based inference, other external actions, Yjs step or batch.
  const lockedCommentStep = (direction, chosen) => {
    if (!canEditBesideScript() || !locked()) return false;
    const action = chosen ?? binding.history(direction).at(-1);
    return !!action?.extras && entries.get(action)?.commentHistory === true &&
      (direction !== "redo" || (batches.get(action) ?? 1) === 1);
  };
  /** The script is locked and this person may not change it. False while a lock is only on its way. */
  const locked = () => { const { scriptLock, lockedOut } = binding.readState(); return !!scriptLock && lockedOut; };
  /** What the strip above the script shows (z59-script-lock.js), or null while it isn't known. */
  function lockState() {
    const live = binding.readState();
    if (!live.status || ended || demoted || live.held) return null;
    return { on: !!live.scriptLock, by: live.scriptLock?.lockedByName ?? null, role: access.role };
  }
  /** The saved revision that is exactly the shared script, or null while anything is newer. */
  function savedHead() {
    const { status, acknowledged, failure } = binding.readState();
    if (!ready() || !acknowledged || failure !== undefined || status?.materialization !== "current" ||
        typeof status.documentDigest !== "string") return null;
    return { document: binding.readDocument(), revision: status.documentRevision, digest: status.documentDigest,
      liveSequence: status.liveSequence };
  }
  // Use the document frozen by beginRestore, even if another edit has since
  // arrived. The host checks that same live sequence before replacing it.
  async function keepRecoveryWords(live, saved, id) {
    const before = new Map(everyRow(saved).map(row => [row.id, wordsOf(row)]));
    const items = everyRow(live).map(row => ({ rowId: row.id, text: wordsOf(row) }))
      .filter(({ rowId, text }) => text && text !== before.get(rowId));
    if (items.length) await kept.save({ id, items, counted: true, copyOnly: true, refused: true });
  }
  function state() {
    const live = binding.readState(), at = savedHead();
    const status = { ...head, writable: writable(), lock: lockState(), save: "saved", message: "",
      commentUndo: lockedCommentStep("undo"), commentRedo: lockedCommentStep("redo"),
      settled: at?.revision === head.revision && at.digest === head.digest,
      restoreDraftReadState: live.restoreDraftReadState,
      draftReadWarning: live.restoreDraftReadState === "failed" ? draftReadMessage : "",
      draftReadRetry: false };
    if (live.keptOfflineRestoreDraft) status.message = keptDraft;
    if (lastRefusal === "script_locked") Object.assign(status, { message: lockedFirst, kept: { instead: lockedFirst, label: lockedKept }, refused: locked() });
    if (lastRefusal === "update_refused") Object.assign(status, { message: updateRefused, kept: { instead: updateRefused, label: updateKept } });
    // These edits are kept for the next time this page opens, which is now.
    if (handedOver) return status;
    if (lostAccess?.items.length) return { ...status, save: "failed", message: accessHeld };
    if (unproven.size) return { ...status, save: "failed", message: unprovenByLock ? lockedFirst :
      lastRefusal === "update_refused" ? updateRefused : accessHeld };
    if (ended || demoted || live.held && !renewing) return { ...status, save: live.hasUnsyncedChanges ? "failed" : "saved", message: accessEnded };
    if (live.failure !== undefined || live.hasUnsyncedChanges && ["offline", "sync failed"].includes(live.state))
      return { ...status, save: "failed", message: unsent };
    if (live.status?.materialization === "unstorable") {
      const at = live.status;
      // The host acknowledged these live bytes but could not save a revision.
      // Only History can use the last good revision, pinned to this exact merge.
      if (status.writable && access.role === "producer" && live.acknowledged && !live.hasUnsyncedChanges &&
          typeof at.documentDigest === "string") {
        status.recoveryHead = { revision: at.documentRevision, digest: at.documentDigest, liveSequence: at.liveSequence, keepRecoveryWords };
      }
      return { ...status, save: "failed", message: unstorable, unstorable: true };
    }
    if (live.hasUnsyncedChanges) status.save = "saving";
    status.draftReadRetry = !signal.aborted && !ended && !demoted && !live.held &&
      live.canRetryRestoreDraftLoad === true;
    return status;
  }
  const until = (done, ms) => new Promise(resolve => {
    let stop = () => {};
    const finish = value => { stop(); view.clearTimeout(limit); signal.removeEventListener("abort", aborted); resolve(value); };
    const aborted = () => finish(false);
    const limit = view.setTimeout(() => finish(false), ms);
    signal.addEventListener("abort", aborted, { once: true });
    const check = () => { if (done()) finish(true); };
    stop = binding.subscribe(check);
    check();
  });
  // ---- edits the host saves itself -------------------------------------------------
  // Stash placement, footage binding, presentation and Restore are saved by the host
  // against one exact revision. It folds the result into the shared script, which
  // brings it here and to everyone else like any other person's change.

  async function settledHead() {
    if (!savedHead()) {
      if (!await port.acknowledged()) return null;
      // Reading the script makes the host write what was typed instead of waiting for a pause.
      await get(`/authoring/projects/${access.projectId}/document`).catch(() => null);
      await until(savedHead, savedHeadMs);
    }
    return savedHead();
  }
  /** The same, once the page itself names that revision and has its comments. */
  async function shownHead() {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!await settledHead()) return null;
      takeSavedHead();
      await taking;
      const at = savedHead();
      if (at?.revision === head.revision && at.digest === head.digest) return at;
    }
    return null;
  }
  /** Until the shared script here includes what the host saved as `revision`. */
  const arrived = revision => until(() => ready() && binding.readState().acknowledged &&
    binding.readState().status.documentRevision >= revision, savedHeadMs);
  /**
   * Save `operation(document)` as one Stash change. Someone else's save can get in
   * first: nothing was written then, and it is prepared again on the newer script.
   * A lost answer is asked for again with the same ID, which can never save it twice.
   */
  async function saveExtras(operation, more = {}, verify) {
    for (const stopAt = view.performance.now() + savingMs; view.performance.now() < stopAt && !signal.aborted;) {
      const at = await settledHead();
      if (!at) return { ok: false, message: unsettled };
      const command = operation(at.document, at);
      const body = JSON.stringify({ expectedRevision: at.revision, clientMutationId: view.crypto.randomUUID(),
        operation: command, ...more, liveHead: { digest: at.digest, liveSequence: at.liveSequence } });
      const deliveryTimeout = command.kind === "trim_stash_clip" && command.binding ? 125_000 : acknowledgeMs;
      let response;
      for (let delivery = 0; delivery < deliveries && !signal.aborted; delivery++) {
        if (delivery) await new Promise(resolve => view.setTimeout(resolve, redeliverMs * delivery));
        response = await send(`/authoring/projects/${access.projectId}/document/extras-operations`, { method: "POST",
          credentials: "same-origin", cache: "no-store", redirect: "error", headers: { ...headers, "Content-Type": "application/json" },
          body, signal: AbortSignal.any([signal, AbortSignal.timeout(deliveryTimeout)]) }).catch(() => undefined);
        if (response && response.status < 500) break;
      }
      if (!response || response.status >= 500) return { ok: false, message: unknownOutcome };
      const reply = await response.json().catch(() => null), sent = JSON.parse(body);
      if (response.ok) {
        if (!matchesExtrasReceipt(reply, access.projectId, sent.clientMutationId, at.revision))
          return { ok: false, message: unknownOutcome };
        // The durable receipt alone does not prove this editor has incorporated
        // the edit. Never enroll an Undo step against an unobserved revision.
        if (!await until(() => {
          const head = savedHead();
          return extrasReceiptArrived(head, reply) && (!verify || verify(head.document));
        }, savedHeadMs))
          return { ok: false, committed: true, message: "The Stash action was saved, but this editor has not caught up. Reload before editing again." };
        return { ok: true, clientMutationId: sent.clientMutationId, operation: sent.operation, warnings: reply.warnings };
      }
      if (response.status === 409 && sent.operation.kind === "trim_stash_clip") {
        return { ok: false, message: "The saved clip or script changed. Reopen the clip player." };
      }
      if (response.status === 409 && reply?.operationCode !== "EXTRAS_HISTORY_INCOMPATIBLE") {
        if (reply?.error !== "version_conflict") return { ok: false, message: unknownOutcome };
        continue;
      }
      if (response.status === 429 && typeof reply?.error === "string") return { ok: false, message: reply.error };
      return { ok: false, incompatible: response.status === 409, message: "The saved Stash action was refused" +
        (reply?.operationCode ? " (" + reply.operationCode + ")" : "") + ". Choose again." };
    }
    return { ok: false, message: stillMoving };
  }

  const addsWords = (from, to) => from !== undefined && !!textEdit(from, to)?.insertedText;
  /** An earlier text of an unsent row that the host may still hold instead of `words`. The words can be
   * the same as before the first unsent change, as after Undo and Redo, and still not be stored (#2604). */
  const unstoredSince = (held, words) => held && words === held.before ? held.without : held?.before;
  // Hold the rows whose words this person's change altered, with the text each has now: their
  // own Undo can bring a row back with a new one.
  function holdUnsent(before, after, onlyRow) {
    const rows = onlyRow === undefined ? after.activeDraft.blocks : [rowOf(after, onlyRow)].filter(Boolean);
    const was = onlyRow === undefined ? new Map(before.activeDraft.blocks.map(row => [row.id, wordsOf(row)]))
      : new Map([[onlyRow, wordsOf(rowOf(before, onlyRow) ?? {})]]);
    const change = binding.readState().changeCount;
    for (const row of rows) {
      const { id } = row, text = was.get(id) ?? "", words = wordsOf(row);
      const held = unsentRows.get(id);
      if (!held && words === text) continue;
      held?.watch?.close();
      // Once it may have reached the host, what this change replaces is what others may be looking at.
      const without = held?.sent && addsWords(text, held.before) ? text : held?.without;
      const section = row.type === "section";
      unsentRows.set(id, { before: held ? held.before : text, without, sent: held && words === text ? held.sent : false,
        watch: binding.watchRowText(id, words, section ? "title" : "text"),
        // Renaming a section also writes a new row version, even if only letters were deleted.
        storedTitle: words === text ? held?.storedTitle : section ? binding.watchStoredChange() : undefined,
        change: held && words === text ? held.change : change });
    }
  }
  /** Forget the rows the host has stored: all of them, or up to one of this person's changes. */
  function forgetUnsent(stored = Infinity) {
    for (const [id, { watch, change }] of unsentRows) if (change <= stored) { watch?.close(); unsentRows.delete(id); }
  }
  // #2273: someone else joined or deleted a row whose words the host had not stored yet. Edits to a
  // removed row land nowhere, even if the row has since come back, so its words are offered to copy.
  function keepLostWords(next) {
    // As whole lines, which a join keeps: "yes" has not arrived because somebody wrote "yesterday".
    const times = (doc, words) => allRows(doc).reduce((sum, row) => {
      const lines = "\n" + (row.text ?? "") + "\n";
      for (let at = lines.indexOf("\n" + words + "\n"); at >= 0; at = lines.indexOf("\n" + words + "\n", at + 1)) sum++;
      return sum;
    }, 0);
    const lost = new Map();
    for (const [id, { before, without, watch, storedTitle }] of unsentRows) {
      if (!watch) continue;
      const gone = watch.gone;
      if (gone && next === known) continue;
      // The stored live head can still confirm this title if its save receipt was lost.
      if (!gone && !(storedTitle?.() && rowOf(next, id)?.title === watch.basis)) continue;
      watch.close();
      unsentRows.delete(id);
      if (!gone) continue;
      const row = allRows(known).find(row => row.id === id);
      const words = row && wordsOf(row);
      if (!words || unstoredSince({ before, without }, words) === undefined) continue;
      // The same line can stand in another row too: it arrived only if none of them went missing.
      // Section names have no join destination: only this break can retain its title.
      const missing = row.type === "section" ? rowOf(next, id)?.title !== words :
        times(next, words) < times(known, words);
      if (missing) lost.set(id, words);
    }
    // In script order, as other held words are.
    if (lost.size) for (const { id } of allRows(known)) if (lost.has(id)) {
      typedRows.delete(id);
      waiting?.lost.push({ rowId: id, text: lost.get(id) });
      edits.retain(lost.get(id), !!waiting);
    }
  }

  // Follow the exact words of a row from what it reads now.
  function follow(rowId, basis) {
    const watch = basis === undefined ? null : binding.watchRowText(rowId, basis);
    if (watch) follows.set(rowId, watch);
    return watch;
  }
  function releaseFollows(rowId) {
    for (const [id, watch] of follows) if (rowId === undefined || id === rowId) { watch.close(); follows.delete(id); }
  }
  // The rows holding the caret or selection, whenever the page and script agree on them.
  function followPlace() {
    const place = selectionIn(document);
    for (const id of follows.keys()) if (id !== place?.rowId) releaseFollows(id);
    if (!place || !ready()) return;
    const text = rowOf(binding.readDocument(), place.rowId)?.text;
    const watch = follows.get(place.rowId);
    if (watch && watch.basis === text && !watch.changed) return;
    if (proseOf(document, place.rowId)?.textContent !== text) return;
    releaseFollows(place.rowId);
    follow(place.rowId, text);
  }

  function labelled(direction) {
    return binding ? binding.history(direction).map(({ label }) => ({ label })) : [];
  }
  const port = {
    document: () => binding.readDocument(),
    state,
    labels: labelled,
    unchangedSinceLast: () => lastCommit !== null && binding.readDocument() === lastCommit,
    sameSpoken: (before, after) => binding.sameSpoken(before, after),
    recordingHead: savedHead,
    accessEpoch() {
      const current = JSON.stringify([writable(), access.role, binding.readState().scriptLock ?? null]);
      if (recordingWritable !== current) { recordingWritable = current; recordingAccessEpoch++; }
      return recordingAccessEpoch;
    },
    applyRow: (document, command) => binding.editRow(document, document.rowEditRevision ?? 0, command),
    rebase(rowId, before, edit) {
      const watch = follows.get(rowId);
      const range = watch?.basis === before ? watch.map(edit.startOffset, edit.endOffset, true) : null;
      if (range) return { ...edit, startOffset: range.start, endOffset: range.end };
      return moveEdit(before, rowOf(binding.readDocument(), rowId)?.text ?? "", edit);
    },
    /** A key typed into a row someone else has just joined into another: the row that has its words. */
    relocate(rowId, before, edit) {
      const next = binding.readDocument();
      const to = edit.startOffset === edit.endOffset && !rowOf(next, rowId)
        ? wordsMovedTo(shown, next, rowId, before, edit.startOffset) : null;
      return to && { rowId: to.rowId, edit: { ...edit, startOffset: to.offset, endOffset: to.offset } };
    },
    /** Map a chosen caret or range to the same words when its command finally runs. */
    follow(rowId) {
      const watch = binding.watchRowText(rowId, rowOf(binding.readDocument(), rowId)?.text);
      const words = chosen => {
        if (!watch?.changed || chosen.kind === "join") return chosen;
        const range = chosen.kind === "split" ? watch.map(chosen.offset, chosen.offset, false)
          : watch.map(chosen.startOffset, chosen.endOffset, true);
        return range && (chosen.kind === "split" ? { ...chosen, offset: range.start }
          : { ...chosen, startOffset: range.start, endOffset: range.end });
      };
      words.close = () => watch?.close();
      return words;
    },
    commit(basis, next, entry, typing = {}) {
      const previous = binding.history("undo").at(-1);
      applying = true;
      try {
        if (!binding.change(basis, next, { label: entry.label, draftEdit: typing.draftEdit,
          continueUndo: typing.continueUndo, groupTyping: typing.groupTyping })) return false;
      } finally { applying = false; }
      known = lastCommit = binding.readDocument();
      const action = binding.history("undo").at(-1);
      if (action && action !== previous) {
        const kinds = doc => new Map(allRows(doc).map(row => [row.id, row.type]));
        const had = kinds(basis), has = kinds(next);
        // A Stash edit can create or remove the outline entry along with its row.
        const changedRows = (from, to) => [...from.keys()].filter(id => from.get(id) !== to.get(id));
        const removed = changedRows(had, has), created = changedRows(has, had);
        const stashed = new Set([...removed.filter(id => basis.stashOutline?.some(item => item.rowId === id)),
          ...created.filter(id => next.stashOutline?.some(item => item.rowId === id))]);
        // A whole-row join moves the source tokens into an existing row.
        const source = removed.length === 1 && rowOf(basis, removed[0]);
        const moved = source && wordsMovedTo(basis, next, source.id, source.text, 0);
        const joined = moved && rowOf(next, moved.rowId);
        entries.set(action, { focus: entry.focus, reverseFocus: entry.reverseFocus, split: entry.split,
          joined: joined && { id: joined.id, text: joined.text }, removed,
          // Also a cleared row typed into again: its words are new even if the row is not.
          created, stashed });
      }
      const rowId = typing.rowId;
      // A join or a paste also puts words into a row that was already there.
      holdUnsent(basis, known, rowId);
      trackWaiting(true);
      if (rowId !== undefined) {
        typedRows.add(rowId);
        // A page still missing someone else's row must not count as shown because of this key.
        if (typing.shown && shown === basis) { shown = lastCommit; followPlace(); }
        else paint(typing.shown ? undefined : { rowId, offset: typing.caret });
      }
      return true;
    },
    /** This person's own last steps. Yjs keeps everyone else's words out of them. */
    async step(direction, steps = 1) {
      const undoing = direction === "undo", name = undoing ? "Undo" : "Redo";
      const first = binding.history(direction).at(-1);
      const count = undoing ? steps : batches.get(first) ?? 1;
      if (!first || (!writable() && (count !== 1 || !lockedCommentStep(direction, first)))) return { ok: false };
      const start = binding.readDocument();
      let focus = null, done = 0, message, notice;
      for (const action of binding.history(direction).slice(-count).reverse()) {
        const entry = entries.get(action), before = binding.readDocument();
        const refused = `${name} ${action.label} could not be applied because the affected edit changed.`;
        // Typing here while the host answered for the step before is newer, and was not asked for.
        if (binding.history(direction).at(-1) !== action || (!writable() && (count !== 1 || !lockedCommentStep(direction, action)))) { message = refused; break; }
        if (action.extras) {
          const result = await entry.replay(direction);
          if (!result.ok) {
            message = result.incompatible ? refused : result.message;
            if (result.incompatible) binding.dropHistory(direction, action);
            break;
          }
          binding.completeExtrasHistory(direction, action);
          notice = result.notice ?? notice;
        } else {
          const joined = undoing && entry?.joined;
          applying = true;
          try {
            const generation = binding.readState().documentsReplaced;
            if (!replayWriterStep(binding, direction, action, entry, peerRows)) {
              message = refused;
              break;
            }
            if (joined && binding.readState().state !== "offline") {
              await until(() => !binding.readState().hasUnsyncedChanges || binding.readState().state === "offline", acknowledgeMs);
              if (binding.readState().documentsReplaced !== generation) {
                await until(ready, acknowledgeMs);
                message = refused;
                break;
              }
            }
          } finally { applying = false; if (message && joined) changed(); }
        }
        done++;
        batches.delete(action);
        const after = known = binding.readDocument();
        holdUnsent(before, after);
        trackWaiting(true);
        focus = (undoing ? entry?.focus : entry?.reverseFocus ?? entry?.focus) ?? null;
        if (focus?.rowId !== undefined) {
          const row = rowOf(after, focus.rowId);
          const edit = row && textEdit(rowOf(before, focus.rowId)?.text ?? row.text ?? "", row.text ?? "");
          focus = row ? { rowId: row.id, offset: edit ? edit.startOffset + edit.insertedText.length
            : Math.min(focus.offset ?? 0, row.text?.length ?? 0) } : null;
        }
      }
      if (undoing && done > 1) batches.set(binding.history("redo").at(-1), done);
      lastCommit = null;
      return { ok: done > 0 && message === undefined, partial: done > 0 && message !== undefined, message, notice,
        document: start && binding.readDocument(), focus };
    },
    async acknowledged() {
      const settledState = () => { const live = binding.readState(); return !live.hasUnsyncedChanges || live.failure !== undefined; };
      return await until(settledState, acknowledgeMs) && state().save !== "failed";
    },
    settledHead, shownHead, arrived, saveExtras, send,
    /** One Undo step for something the host saved itself; `entry.replay(direction)` reverses or repeats it. */
    recordSaved(label, entry) {
      binding.recordSaved(label, {});
      entries.set(binding.history("undo").at(-1), entry);
      lastCommit = null;
    },
    top: direction => { const action = binding.history(direction).at(-1); return action && entries.get(action); },
    retry: () => binding.retry(),
    retryRestoreDraftLoad() {
      if (state().draftReadRetry) binding.retryRestoreDraftLoad();
    },
    /** A Producer's switch. Resolves once the host has done it and this page has been told. */
    async setScriptLock(on) {
      const response = await request(`/authoring/projects/${access.projectId}/script-lock`, { method: "PUT",
        credentials: "same-origin", cache: "no-store", redirect: "error", body: JSON.stringify({ locked: on }),
        headers: { ...headers, "Content-Type": "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(acknowledgeMs)]) })
        .catch(() => null);
      return !!response?.ok && await until(() => !!binding.readState().scriptLock === on, savedHeadMs);
    },
    /** `beside`: what changed is beside the script (the Library), so an unchanged script is no reason to skip it. */
    redrawSoon(beside = false) { behind = true; besideChanged ||= beside; later(0); },
    openPresence,
    close,
  };

  // ---- comments drawn on the script -----------------------------------------------

  // Comment evidence counts only for the exact saved revision it was read at, so a
  // newer revision and its comments are taken together.
  let comments = null, taking = null;
  const commentsPath = `/authoring/projects/${access.projectId}/comments`;
  const reading = async (path, options) => {
    const response = await get(path, options);
    if (path === commentsPath) {
      const fresh = response.ok ? await response.clone().json().catch(() => null) : null;
      if (fresh) keepComments(fresh);
      else comments = null;
    }
    return response;
  };
  /** Reads can be answered out of order, and other regions make their own: the newest one counts. */
  function keepComments(fresh) {
    const newer = fresh.commentRevision - (comments?.commentRevision ?? -1);
    if (newer > 0 || newer === 0 && fresh.documentRevision >= comments.documentRevision) comments = fresh;
  }
  /** Whether `document` is, word for word, what is saved as `revision`. */
  function savedAs(revision, document) {
    const { status, acknowledged } = binding.readState();
    return ready() && acknowledged && status?.materialization === "current" && status.documentRevision === revision &&
      [document, document === mounted()?.head.document ? sameAsDrawn : null].includes(binding.readDocument());
  }
  function takeSavedHead() {
    const { status } = binding.readState();
    if (taking || !connected || status?.materialization !== "current" || typeof status.documentDigest !== "string" ||
        status.documentRevision === head.revision && status.documentDigest === head.digest) return;
    taking = (async () => {
      await reading(commentsPath).catch(() => null);
      head = { revision: status.documentRevision, digest: status.documentDigest };
    })().finally(() => {
      taking = null;
      if (signal.aborted) return;
      writer?.refresh();
      changed();
    });
  }
  /**
   * Fill a project about to be drawn with the comments read at its revision, as the
   * comment regions' own reads do. Nothing here may wait on the network or a module:
   * the old rows are removed next, and a click into one meanwhile would be lost.
   */
  async function withComments(next) {
    // The page can be drawn from a script that has since been saved, unchanged, under a newer revision.
    const read = comments !== null && savedAs(comments.documentRevision, next.head.document)
      ? { ...comments, documentRevision: next.head.revision } : comments;
    const kept = () => Promise.resolve({ ok: read !== null, json: () => Promise.resolve(read) });
    next.scriptLocked = locked();
    // Every redraw comes through here, also one this module did not start (leaving a row after
    // typing). Drawn without editable rows, the page needs another redraw once they are allowed.
    if (!writable()) drawnWritable = false;
    const mode = next.headerContext?.mode, scope = new Map();
    const showing = row2Tab(row2Selected(next.headerContext?.role, sidebarPanel(params))) === "comments";
    next.commentView = matchingCommentView(read, next.head);
    next.commentPanelView = commentPanelView(read, next.head, showing);
    if (showing) next.commentDiscussions = await readDiscussions(kept, next.head, mode, scope);
    await footage.read({ savedProject: next, params }, kept, scope);
  }
  async function refreshComments() {
    await reading(commentsPath).catch(() => null);
  }

  // ---- showing a collaborator's change ------------------------------------------------

  /** Put the words on screen now, in place, with this person's caret on the same words. */
  function paint(ownCaret) {
    const next = binding.readDocument();
    if (!next || composing || drawing || edits.redrawing && !restoring) return;
    const drawn = mounted()?.head.document;
    if (drawn && drawn !== drawnFrom) { drawnFrom = drawn; shown = drawn; }
    const rows = changedTextRows(shown, next);
    // Rows whose words changed can be painted even when the rest needs a redraw.
    const known = new Set(shown.activeDraft.blocks.map(row => row.id));
    const ids = rows ?? next.activeDraft.blocks.filter(row => row.type === "narration" && known.has(row.id) &&
      rowOf(shown, row.id).type === "narration" && rowOf(shown, row.id).text !== row.text).map(row => row.id);
    if (ownCaret && !ids.includes(ownCaret.rowId)) ids.push(ownCaret.rowId);
    const place = selectionIn(document);
    if (!rows && !ownCaret && place?.focused && place.anchor === place.focus)
    {
      const to = wordsMovedTo(shown, next, place.rowId, proseOf(document, place.rowId).textContent, place.focus);
      if (to) movedTo = { ...to, from: place.rowId };
    }
    let restoreScroll;
    for (const id of ids) {
      // The private draft is only in this client's prose; do not replace it
      // with an unrelated paint. A changed basis invalidates it before paint.
      const hold = writer?.read().recordingHold;
      if (hold && hold.phase !== "invalid" && hold.draft.rowId === id && !hold.draft.command) continue;
      const prose = proseOf(document, id), text = rowOf(next, id).text ?? "";
      if (!prose || prose.textContent === text) continue;
      restoreScroll ??= holdScroll(document);
      const mine = place?.rowId === id ? place : null;
      const watch = follows.get(id);
      const at = !mine ? null : ownCaret?.rowId === id ? { start: ownCaret.offset, end: ownCaret.offset }
        : watch?.basis === prose.textContent ? watch.map(Math.min(mine.anchor, mine.focus), Math.max(mine.anchor, mine.focus), false) : null;
      paintText(prose, text);
      edits.paintedText(id, text);
      if (at) select(prose, ...(mine.anchor <= mine.focus ? [at.start, at.end] : [at.end, at.start]));
    }
    restoreScroll?.();
    if (rows) shown = next;
    followPlace();
  }

  // What a script redraw leaves mounted, with its focus and everything typed in it. None of
  // it may hold back someone else's edit: it can stay open for as long as its reader likes.
  const staysOpen = "#next-z10-header, #next-side-panel, [data-z62-history], .z55-player";
  // Never redraw under a gesture, an open menu or dialog, or a field being filled in.
  function inTheMiddle() {
    // The Sorting list stands in for the script and follows it by itself. A pending
    // Restore reloads this page once it is confirmed.
    const { sorting, restoreLocked } = writer.read();
    if (sorting || restoreLocked) return true;
    if (pointer || composing || drawing || opening() || edits.redrawing || edits.pendingWriting() || edits.holdingStillCredit || edits.footage || edits.article ||
        !drawn() || overlayOpen(document)) return true;
    const active = document.activeElement;
    if (wallEditing(document)) return true;
    if (active?.matches?.("input, textarea, select") && frame.contains(active) &&
        !wallControl(active) && !active.closest(staysOpen)) return true;
    if (document.querySelector("[data-cmt-selbar], [data-z54-dragging]")) return true;
    return [...frame.querySelectorAll('[role="dialog"], [role="menu"], dialog[open]')]
      .some(node => !node.closest(staysOpen + ', [data-f="float"]') && node.getClientRects().length > 0);
  }
  // A row someone else removed while words were being typed into it here.
  function keepRemovedWords() {
    const active = proseAt(document.activeElement), id = active?.getAttribute("data-prose");
    if (id === undefined || !typedRows.has(id)) return;
    const next = binding.readDocument(), words = active.textContent;
    const elsewhere = [...next.activeDraft.blocks, ...(next.stash ?? []).flatMap(bundle => bundle.rows)]
      .some(row => (row.text ?? "").includes(words));
    if (elsewhere) return;
    waiting?.lost.push({ rowId: id, text: words });
    edits.retain(words, !!waiting);
  }
  async function redraw() {
    drawing = true;
    const wasWritable = writable(), wasGuarded = handoffGuarded;
    if (movedTo && movedTo.from !== selectionIn(document)?.rowId) movedTo = null;
    const place = selectionIn(document), holdPlace = place && follows.get(place.rowId);
    const basis = place && proseOf(document, place.rowId)?.textContent;
    // Followed separately: painting moves on from the current one.
    const watch = holdPlace?.basis === basis && !holdPlace.changed ? binding.watchRowText(place.rowId, basis) : null;
    const wall = wallFocus(document.activeElement);
    const control = holdControl(document), restoreScroll = holdScroll(document);
    if (place?.focused && !movedTo) keepRemovedWords();
    const moved = movedTo;
    movedTo = null;
    try {
      await edits.refresh(taking => {
        drawing = false;
        restoring = true;
        try { paint(); } finally { restoring = false; }
        const goes = place && moved ? { ...place, rowId: moved.rowId, anchor: moved.offset, focus: moved.offset } : place;
        const row = goes && rowOf(binding.readDocument(), goes.rowId);
        const prose = row && proseOf(document, row.id);
        if (!prose) {
          if (!taking) return null;
          if (!control && proseAt(document.activeElement) === null && document.activeElement !== document.body &&
              !document.activeElement?.closest?.("textarea")) document.activeElement.blur?.();
          control?.();
          return null;
        }
        const low = Math.min(goes.anchor, goes.focus), high = Math.max(goes.anchor, goes.focus);
        const held = writer.read().recordingHold;
        const privateText = held && held.phase !== "invalid" && !held.draft.command && held.draft.rowId === row.id;
        const length = privateText ? held.draft.after.length : row.text.length;
        const at = !privateText && !moved && watch?.map(low, high, false) || { start: Math.min(low, length), end: Math.min(high, length) };
        const writing = goes.focused && prose.isContentEditable;
        // They have since gone elsewhere on the page: only say where their keys belong.
        if (!taking) return writing ? { rowId: row.id, offset: at.end } : null;
        if (writing) { taking(prose); prose.focus({ preventScroll: true }); }
        if (wall && !writing) { control?.(); return null; }
        // A selection left in the script must not take focus out of a field beside it.
        if (!writing && document.activeElement?.matches("input, textarea, select")) return null;
        select(prose, ...(place.anchor <= place.focus ? [at.start, at.end] : [at.end, at.start]));
        return writing ? { rowId: row.id, offset: at.end } : null;
      });
    } finally {
      drawing = false;
      watch?.close();
    }
    if (signal.aborted) return;
    // Access that came back while the page was being drawn may have missed its rows.
    drawnWritable = wasWritable && writable();
    drawnHandoffGuarded = wasGuarded;
    drawnLocked = mounted()?.scriptLocked === true;
    restoreScroll();
    paint();
  }
  // Someone who may now write needs editable rows. Someone who no longer may keeps
  // the page as it is, and the writer refuses their keys. A lock is drawn both ways.
  const drawnFor = () => drawnHandoffGuarded === handoffGuarded && drawnLocked === locked() && (drawnWritable || !writable());
  const upToDate = () => [mounted()?.head.document, sameAsDrawn].includes(binding.readDocument()) && drawnFor();
  // The earliest request stands: steady typing must not keep putting a redraw off.
  function later(ms) {
    const at = view.performance.now() + ms;
    if (timer !== undefined && dueAt <= at) return;
    view.clearTimeout(timer);
    dueAt = at;
    timer = view.setTimeout(() => { timer = undefined; void settle(); }, ms);
  }
  async function settle() {
    if (signal.aborted || !connected || !ready() || !behind) return;
    if (!mounted() || writer.busy() || inTheMiddle()) { later(retryMs); return; }
    paint();
    if (upToDate() && !besideChanged) { behind = false; waitingSince = 0; movedTo = null; return; }
    const now = view.performance.now();
    const wordsOnly = !besideChanged && drawnFor() && changedTextRows(shown, binding.readDocument()) !== null;
    waitingSince ||= now;
    if (!movedTo && selectionIn(document)?.focused && now - redrawn < betweenRedrawsMs) { later(betweenRedrawsMs - (now - redrawn)); return; }
    if (wordsOnly) {
      // The words are already on screen. Someone writing or selecting here is left alone;
      // leaving the script's text redraws, as after their own typing.
      const place = selectionIn(document);
      if (place?.focused || place && place.anchor !== place.focus) return;
      const quiet = now - quietSince;
      if (quiet < quietMs && now - waitingSince < longestQuietMs) { later(quietMs - quiet); return; }
    }
    waitingSince = 0;
    besideChanged = false;
    await redraw();
    redrawn = view.performance.now();
    if (signal.aborted) return;
    behind = !upToDate();
    if (behind) later(retryMs);
  }
  function changed() {
    if (signal.aborted || applying) return;
    if (!connected) return;
    // Only the current replacement binding can restore clean editability.
    if (demoted && ready() && !binding.readState().held && editors.has(access.role)) demoted = false;
    takeRefusedWords();
    writer?.refresh();
    if (!ready()) return;
    keepUnproven();
    takeEarlier();
    if (lostAccess?.checked === false) showLostAccess();
    const next = binding.readDocument();
    keepLostWords(next);
    const { hasUnsyncedChanges, storedChangeCount } = binding.readState();
    forgetUnsent(hasUnsyncedChanges ? storedChangeCount : Infinity);
    takeSavedHead();
    if (next !== known) {
      const was = new Map(allRows(known).map(row => [row.id, JSON.stringify(row, followsText)]));
      for (const row of allRows(next))
        if (was.has(row.id) && was.get(row.id) !== JSON.stringify(row, followsText)) peerRows.add(row.id);
      known = next;
    }
    if (next === shown && drawnFor()) return;
    behind = true;
    quietSince = view.performance.now();
    paint();
    later(0);
  }

  // ---- lifetime ------------------------------------------------------------------------

  function close() {
    if (signal.aborted) return;
    view.clearTimeout(timer);
    view.clearTimeout(renewTimer);
    view.clearTimeout(keepTimer);
    notices.dispose();
    unsubscribe();
    releaseFollows();
    lifetime.abort();
    binding?.close();
  }
  const listen = (target, type, listener) => target.addEventListener(type, listener, { signal, capture: true });
  // Capture at the leave warning. By pagehide the new page may already have
  // its tab storage. The socket can still look healthy despite the drop.
  listen(view, "beforeunload", () => {
    if (!binding) return;
    const { hasUnsyncedChanges, changeCount, failure } = binding.readState();
    if (!hasUnsyncedChanges || waiting?.savedChange === changeCount) return;
    const pending = binding.unsentUpdate();
    // Someone else can have removed a row whose words wait here: the script no longer has those.
    if (pending) kept.saveOnExit({ id: waiting?.ids[0] ?? view.crypto.randomUUID(),
      ...describeUnsent(), ...(waiting && { items: waiting.items, counted: waiting.counted }), ...pending, ...(neverStored.has(failure) && { copyOnly: true }) });
  });
  listen(document, "pointerdown", () => { pointer = true; });
  for (const type of ["pointerup", "pointercancel", "dragend"]) listen(document, type, () => { pointer = false; });
  listen(view, "blur", () => { pointer = false; });
  listen(view, "focus", () => { void checkAccount(); });
  listen(document, "visibilitychange", () => { if (!document.hidden) void checkAccount(); });
  listen(document, "compositionstart", () => { followPlace(); composing = true; });
  listen(document, "compositionend", () => { composing = false; if (connected) later(0); });
  listen(document, "selectionchange", () => {
    if (composing || drawing || !connected) return;
    followPlace();
    if (behind) later(retryMs);
  });
  listen(document, "focusout", event => {
    const id = proseAt(event.target)?.getAttribute("data-prose");
    if (id && !drawing) typedRows.delete(id);
    if (behind) later(retryMs);
  });
  // A redraw for this person's own command can finish after someone else's change arrived.
  const unsubscribe = edits.subscribe(() => {
    const hold = writer?.read().recordingHold;
    refusedInput.hold(hold && !hold.draft.command && hold.draft.after !== hold.draft.before ? hold.draft.after : "");
    if (behind && !edits.redrawing) later(0);
  });
  frame.addEventListener("vera-comments-changed", () => { void refreshComments(); }, { signal });

  const earlierRead = readEarlier();
  await connect();
  writer = createWriter({ live: port, request: send });
  await until(() => ready() && binding.readState().status, firstHeadMs);
  connected = true;
  // The page has not been drawn yet: draw it from the shared script, at its saved revision.
  const first = binding.readState();
  if (first.ready) {
    shown = drawnFrom = known = binding.readDocument();
    if (first.status?.materialization === "current" && typeof first.status.documentDigest === "string")
      head = { revision: first.status.documentRevision, digest: first.status.documentDigest };
    project.head = { ...project.head, document: shown, ...head };
  }
  drawnWritable = writable();
  drawnLocked = project.scriptLocked = locked();
  await earlierRead;
  takeEarlier();
  const page = {
    writer, reading, withComments, keepComments, shownHead,
    /** The shared script as it is here now, or null while it is not connected. */
    scriptDocument: () => ready() ? binding.readDocument() : null,
    clipBreakerHead() {
      const live = binding.readState();
      return ended || live.held || live.hasUnsyncedChanges ? null : savedHead();
    },
    guardHandoff(on) {
      if (handoffGuarded === on) return;
      handoffGuarded = on;
      writer.refresh();
      port.redrawSoon();
    },
    showsRevision: revision => savedAs(revision, mounted()?.head.document),
    /** The same chosen words in the script as it is saved now, or null if they have changed. */
    async freshComment(capture, account) {
      const { blockId, startTokenId, endTokenId } = capture.anchor;
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          await page.current();
          const { head } = mounted();
          if (head.revision === capture.documentRevision) return capture;
          if (capture.anchor.kind === "card") return await account.recaptureCard(head, capture);
          if (capture.anchor.kind === "block") return await account.capture(head, capture.anchor);
          const row = rowOf(head.document, blockId);
          const [from, to] = [startTokenId, endTokenId].map(id => row?.tokens?.find(token => token.id === id));
          if (!from || !to || row.text.slice(from.startOffset, to.endOffset) !== capture.liveText.quote) return null;
          const fresh = await account.capture(head, capture.anchor);
          if (fresh) return fresh.liveText?.quote === capture.liveText.quote ? fresh : null;
        }
      } catch { /* Not known here: the service checks the words it was given. */ }
      return capture.anchor.kind === "card" || capture.anchor.kind === "block" ? null : capture;
    },
    /** The page as saved, drawn and with its comments: what a new comment is captured against. */
    async current() {
      const saved = () => {
        const { status, acknowledged } = binding.readState();
        return acknowledged && status?.materialization === "current" && status;
      };
      // Someone else can go on typing meanwhile: take whichever saved revision holds still.
      for (let attempt = 0; ; attempt++) {
        if (attempt === 3 || !ready() || !await until(saved, savedHeadMs)) throw new Error("The script is not saved yet.");
        takeSavedHead();
        await taking;
        const status = saved();
        if (status && status.documentRevision === head.revision && status.documentDigest === head.digest) break;
      }
      const drawn = mounted();
      if (drawn.head.revision === head.revision && drawn.head.document === binding.readDocument()) return;
      await redraw();
    },
  };
  return page;
}
