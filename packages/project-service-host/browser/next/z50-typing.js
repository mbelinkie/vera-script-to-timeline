import { libraryTrimForIntent, warnLibraryPlacement } from "./z41-library-selection.js";
import { textRanges } from "../spellcheck-controller.js";
// DF-50 (#1157): typing and Undo on the rebuilt script, as S03 r29 (carried in r36) does it.
// The browser edits the focused narration natively; each input becomes one
// `edit_narration_text` through the writer's queue. The other regions are not
// touched while a row has focus. When focus leaves the script's text, or on
// Undo outside the mounted text snapshot, redraw from the writer’s document.
import { matchesPresentationProjection } from "./youtube-presentation-model.js";
import { row2Markers } from "./sidebar-navigation.js";
import { paintText } from "./row-text-paint.js";
import { pasteBlocks, textEditAt, undoTitle } from "./z50-script-writer.js";
import { wallControl, wallFocus } from "./z32-wall-of-text.js";

export const focusHint = "Return: paragraph · Tab: split row · Esc: leave text";
// The transient selected-words controls have their own blur deferral.
export const selectionControl = target => target?.closest?.("[data-cmt-selbar], [data-z51-selection-menu], [data-z51-reselect-panel]");
const historyControl = target => target?.closest?.("[data-z62-history]");
// Row 2's controls, beside History, that open another view: a press must finish on the control it began on.
const viewControls = "[data-z11-tab], [data-z56-sort], [data-oback], [data-prompter-btn], [data-takesbtn], [data-z30-card] [data-frame], [data-z35-return] [data-frame]";
const navigationKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

const editableProse = (target) => {
  const prose = target?.closest?.("[data-prose]");
  return prose?.isContentEditable ? prose : null;
};

// The control the writer is on, found again after a redraw: in the script by its place among
// its row's controls and its name, in the toolbar (History, once closed) by its marker.
function sameControl(document) {
  const active = document.activeElement;
  const wall = wallFocus(active);
  if (wall) return { ifActive: active, find: () => document.querySelector(wall) };
  const marker = active?.closest?.("#next-z11-row2") && row2Markers.find(name => active.hasAttribute(name));
  if (marker) return { ifActive: active, find: () => document.querySelector(`#next-z11-row2 [${marker}]`) };
  const id = active?.closest?.("[data-z20-block]")?.getAttribute("data-z20-block");
  if (!id) return null;
  const controls = () => [...document.querySelectorAll(`[data-z20-block="${CSS.escape(id)}"] :is(button, [tabindex="0"])`)];
  const index = controls().indexOf(active), name = active.getAttribute("aria-label");
  return { ifActive: active, find: () => {
    const next = controls()[index];
    return next?.getAttribute("aria-label") === name ? next : null;
  } };
}

/** The caret's offset in the row's saved text. Caps and other non-text marks have no text. */
export function caretOffset(prose, selection) {
  return selection?.rangeCount ? textOffset(prose, selection.focusNode, selection.focusOffset) : null;
}

function textOffset(prose, node, offset) {
  if (!prose.contains(node)) return null;
  const range = prose.ownerDocument.createRange();
  range.selectNodeContents(prose);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The selection's start and end offsets in the row's saved text. */
function rangeOffsets(prose, range) {
  if (!range || !prose.contains(range.startContainer) || !prose.contains(range.endContainer)) return null;
  const offset = (node, at) => {
    const before = prose.ownerDocument.createRange();
    before.selectNodeContents(prose);
    before.setEnd(node, at);
    return before.toString().length;
  };
  try {
    const start = offset(range.startContainer, range.startOffset), end = offset(range.endContainer, range.endOffset);
    return start <= end ? { start, end } : null;
  } catch { return null; }
}
function selectionOffsets(prose, selection) {
  return selection?.rangeCount === 1 ? rangeOffsets(prose, selection.getRangeAt(0)) : null;
}
// A supplied but invalid range is not permission to replace the live selection.
function inputDOMRange(prose, event) {
  try {
    const ranges = event.getTargetRanges?.() ?? [];
    const selection = prose.ownerDocument.getSelection();
    const target = ranges.length === 1 ? ranges[0]
      : !ranges.length && selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    if (!rangeOffsets(prose, target)) return null;
    const range = prose.ownerDocument.createRange();
    range.setStart(target.startContainer, target.startOffset);
    range.setEnd(target.endContainer, target.endOffset);
    return range;
  } catch { return null; }
}
export function inputRange(prose, event) {
  return rangeOffsets(prose, inputDOMRange(prose, event));
}
function plainData(event) {
  return typeof event.data === "string" ? event.data : event.dataTransfer?.getData("text/plain");
}
export function writingIntent(event) {
  const type = event.inputType;
  if (type === "insertText" || type === "insertReplacementText" || type === "insertFromPaste" || type === "insertFromDrop") {
    const text = plainData(event);
    return typeof text === "string" ? { kind: type === "insertFromPaste" || type === "insertFromDrop" ? "paste" : "text", text } : null;
  }
  if (type === "insertParagraph" || type === "insertLineBreak") return { kind: "paragraph" };
  if (type === "deleteContentBackward") return { kind: "backspace" };
  if (type === "deleteContentForward") return { kind: "delete" };
  return null;
}
// Offsets are UTF-16, but a queued deletion must not bisect a scalar.
export function replayText(text, offset, input) {
  let start = offset, end = offset, inserted = input.text ?? "";
  if (input.kind === "backspace") start -= Array.from(text.slice(0, start)).at(-1)?.length ?? 0;
  else if (input.kind === "delete") end += Array.from(text.slice(end))[0]?.length ?? 0;
  else if (input.kind === "paragraph") inserted = "\n";
  else if (input.kind === "paste") inserted = pasteBlocks(inserted).join("\n\n");
  return { text: text.slice(0, start) + inserted + text.slice(end), offset: start + inserted.length };
}

function textPoint(prose, offset) {
  const walker = prose.ownerDocument.createTreeWalker(prose, 4 /* NodeFilter.SHOW_TEXT */);
  let last = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (offset <= node.data.length) return [node, offset];
    offset -= node.data.length;
    last = node;
  }
  return last ? [last, last.data.length] : [prose, 0];
}

/** Put back a caret or a directed selection at saved-text offsets. */
export function placeCaret(prose, offset, anchor = offset) {
  const document = prose.ownerDocument, selection = document.getSelection();
  const to = textPoint(prose, offset);
  if (anchor !== offset) {
    selection.setBaseAndExtent(...textPoint(prose, anchor), ...to);
    return;
  }
  const range = document.createRange();
  range.setStart(...to);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * The page's one edit controller. `remount(document, restore)` redraws every
 * region from a document; `restore()` then returns focus where it belongs.
 */
export function createEdits({ document, status, remount }) {
  let sessionIdentity = {}, writer = null, typedSinceMount = false, remounting = Promise.resolve(), composing = false, redraws = 0;
  const listeners = new Set(), receiptListeners = new Set();
  let retainedInput = "", keepRefused;
  // Why the page is closing (Research #286), in front of any words still here to copy.
  let notice = () => "";
  let receiptSequence = 0;
  const publish = receipt => { for (const listener of receiptListeners) listener(receipt); };
  async function actionReceipt(owner, sequence, result, message, loggedClip = false, addNote) {
    await owner.settled();
    if (owner !== writer || sequence !== receiptSequence) return;
    const first = owner.read();
    if (loggedClip && result.ok && first.undoEpoch !== result.undoToken) return;
    // "Committed" with nothing to say is an edit still on its way when the writer stopped waiting for it.
    const applied = result.ok || result.committed && !result.message;
    const undoToken = result.undoToken ?? first.undoEpoch;
    const report = state => {
      if (!applied || !result.saved && state.save !== "saved") {
        // A clip acquisition refusal belongs to the action; the save strip still
        // retains its own unsaved/conflict warning independently.
        publish({ kind: "refusal", message: (loggedClip && result.clipAudioRefusal && result.message) ||
          state.message || result.message || "The action could not be completed." });
      } else {
        publish({ kind: "action", message, undoToken, ...(addNote && { addNote }) });
      }
    };
    if (applied) whenSaved(owner, sequence, report);
    else report(first);
  }
  // A shared script is often still saving once the writer's queue is empty. That is not a
  // refusal: report when the save ends, either way. The action's caller does not wait.
  function whenSaved(owner, sequence, report) {
    let stop;
    const check = () => {
      if (owner !== writer || sequence !== receiptSequence) { stop?.(); return true; }
      const state = owner.read();
      if (state.save === "saving") return false;
      stop?.();
      report(state);
      return true;
    };
    if (!check()) stop = edits.subscribe(check);
  }
  const notify = () => {
    const state = writer?.read();
    // Preserve pending input and the writer's explanation; invalidate an obsolete trim receipt.
    // One sentence for words a lock refused, so that the words themselves come into view.
    // Why the project closed comes before either (Research #286).
    const closed = notice();
    const instead = !closed && retainedInput && state?.kept?.instead === state?.message ? state?.kept?.label : undefined;
    // Words held to copy keep the one-line strip to themselves: a draft read warning gives way.
    // Re-announce failed write replays even when the status wording is unchanged.
    const hold = state?.recordingHold;
    const text = state && [!instead && (closed || state.message),
      hold?.phase === "invalid" && [hold.message, hold.draft.after && "Private draft: " + hold.draft.after].filter(Boolean).join(" "),
      !closed && !retainedInput && state.draftReadWarning,
      instead ? instead + retainedInput : retainedInput && "Input not applied; copy your pending text here: " + retainedInput].filter(Boolean).join(" ");
    // The writer attaches before the script is drawn: the loading message stays until app.js takes it down.
    if (state && status.textContent !== "Loading project…" && (!retainedInput || status.textContent !== text)) status.textContent = text;
    if (footage?.trimReceipt && !matchesTrimReceipt(state, footage.trimReceipt)) footage.trimReceipt = null;
    for (const listener of listeners) listener(state);
  };
  let restoreTyping, paintTyping;
  // Session-only selection survives the writer’s region remount.
  let footage = null, article = null;
  let audioCueId = null;
  // #1839: the one trim whose first save failed. Attaching a writer ends it.
  let unsavedTrim = null;
  const matchesTrimReceipt = (state, receipt) => !!state && state.undoEpoch === receipt.undoToken &&
    state.document === receipt.head.document && state.revision === receipt.head.revision &&
    state.digest === receipt.head.digest && state.undo.at(-1)?.label === "Trim footage";
  let pendingBlur = null;
  const blurHolds = new Set();
  // One writing handoff belongs to one source row, writer and operation.
  // Acquire before the first await; the old prose can receive input until
  // the authoritative focus is mounted. Region disposal does not own it.
  let writing = null;
  const retained = [], drafts = new Map();
  const refreshRetained = stored => {
    const words = entries => entries.map(entry => entry.text).filter(Boolean).join("\n");
    retainedInput = words(retained);
    // Loaded words already have their own records. Replace only this visit's copy.
    if (!stored) keepRefused?.(words(retained.filter(entry => !entry.stored)));
    notify();
  };
  const preserve = inputs => {
    const text = inputs.map(input => input.text ?? (input.kind === "paragraph" ? "\n" : "[" + input.kind + "]")).join("");
    if (!text) return;
    const tail = retained.at(-1);
    if (tail?.fragment) tail.text += text;
    else retained.push({ text, fragment: true });
    refreshRetained(false);
  };
  const replaceDraft = (draft, start, end, text, visible) => {
    draft.text = draft.text.slice(0, start) + text + draft.text.slice(end);
    draft.caret = start + text.length;
    draft.visible = visible;
    // A selection touching an insertion excludes it at either edge.
    const move = (at, edge) => at < start ? at : at <= end ? edge : at + draft.caret - end;
    for (const point of draft.positions) {
      point.before = move(point.before, start);
      point.after = move(point.after, draft.caret);
    }
    refreshRetained(false);
  };
  const preserveRow = (rowId, before, edit) => {
    let draft = drafts.get(rowId);
    if (draft?.before !== before) {
      draft = { before, text: before, positions: Array.from({ length: before.length + 1 }, (_, i) => ({ before: i, after: i })) };
      drafts.set(rowId, draft);
      retained.push(draft);
    }
    const { startOffset, endOffset, insertedText } = edit;
    const start = draft.positions[startOffset].after;
    replaceDraft(draft, start, Math.max(start, draft.positions[endOffset].before), insertedText, startOffset);
    return startOffset;
  };
  const stepDraft = (text, at, backward, word) => {
    const parts = new Intl.Segmenter(undefined, { granularity: word ? "word" : "grapheme" }).segment(text);
    for (let part = parts.containing(backward ? at - 1 : at); part; part = parts.containing(backward ? at - 1 : at)) {
      at = backward ? part.index : part.index + part.segment.length;
      if (!word || part.isWordLike) break;
    }
    return at;
  };
  // Only Shift navigation from the unmoved caret extends through refused text.
  // A pointer selection, even one with the same anchor, uses the visible row.
  let extension;
  const navigateDraft = (prose, event) => {
    const previous = extension;
    extension = null;
    if (!event?.shiftKey) return;
    const draft = drafts.get(prose.getAttribute("data-prose"));
    if (!draft || draft.before !== prose.textContent) return;
    const selection = document.getSelection();
    if (previous?.draft !== draft && (!selection?.isCollapsed || caretOffset(prose, selection) !== draft.visible)) return;
    const from = previous?.draft === draft ? previous.focus : draft.caret;
    const left = event.key === "ArrowLeft", right = event.key === "ArrowRight";
    let focus;
    if (from != null) {
      if (event.key === "Home" || (left && event.metaKey)) focus = draft.text.slice(0, from).lastIndexOf("\n") + 1;
      else if (event.key === "End" || (right && event.metaKey)) focus = from + draft.text.slice(from).split("\n")[0].length;
      else if (left || right) focus = stepDraft(draft.text, from, left, event.ctrlKey || event.altKey);
    }
    // Vertical movement depends on line wrapping we cannot see in the draft.
    extension = { draft, focus };
  };
  // The redraw leaves the original row on screen. Only consult its offsets
  // again when the writer moves the caret or selects a range.
  const editDraft = (prose, event) => {
    const draft = drafts.get(prose.getAttribute("data-prose"));
    if (!draft || draft.before !== prose.textContent || !writer?.read().unstorable) return false;
    const type = event.inputType, intent = writingIntent(event);
    const deletion = /^delete(Content|Word)(Backward|Forward)$/u.exec(type);
    if (!intent && !deletion) return false;
    const range = type === "insertReplacementText" || type === "insertFromDrop"
      ? inputRange(prose, event) : selectionOffsets(prose, document.getSelection());
    if (!range) return false;
    const extended = extension?.draft === draft && type !== "insertReplacementText" && type !== "insertFromDrop";
    const collapsed = range.start === range.end;
    const continuing = collapsed && range.start === draft.visible;
    let start = continuing ? draft.caret : draft.positions[range.start].after;
    let end = collapsed ? start : Math.max(start, draft.positions[range.end].before);
    if (extended) {
      const focus = extension.focus ?? draft.caret;
      start = Math.min(draft.caret, focus);
      end = Math.max(draft.caret, focus);
    } else if (deletion && collapsed) {
      const word = deletion[1] === "Word";
      if (deletion[2] === "Backward") start = stepDraft(draft.text, start, true, word);
      else end = stepDraft(draft.text, end, false, word);
    }
    extension = null;
    const text = deletion ? "" : intent.kind === "paragraph" ? "\n"
      : intent.kind === "paste" ? pasteBlocks(intent.text).join("\n\n") : intent.text;
    replaceDraft(draft, start, end, text, range.start);
    if (range.start !== range.end) placeCaret(prose, range.start);
    return true;
  };
  const validTarget = (handoff, focus) => {
    const prose = editableProse(document.activeElement);
    const row = handoff.owner.read().document?.activeDraft?.blocks.find(block => block.id === focus?.rowId);
    return !handoff.cancelled && writer === handoff.owner && handoff.owner.read().writable &&
      prose === handoff.target && prose?.getAttribute("data-prose") === focus?.rowId && row?.type === "narration" &&
      row.state === "active" && !row.plainDirection && prose.textContent === row.text &&
      Number.isInteger(focus.offset) && focus.offset >= 0 && focus.offset <= row.text.length ? row : null;
  };
  // A live edit lands in the shared row itself, so it needs no focused destination.
  const liveTarget = (owner, focus) => {
    const row = owner.read().writable && owner.read().document.activeDraft.blocks.find(block => block.id === focus?.rowId);
    return row?.type === "narration" && row.state === "active" && !row.plainDirection &&
      Number.isInteger(focus.offset) && focus.offset >= 0 && focus.offset <= row.text.length ? row : null;
  };
  const runWriting = async (rowId, operation) => {
    // Undo/Redo wait for an earlier handoff to finish instead of vanishing.
    if (writing?.finished) await writing.finished;
    if (writing) return { ok: false, message: "A writing transition is already in progress." };
    const owner = writer;
    const active = editableProse(document.activeElement);
    const source = active?.getAttribute("data-prose") === rowId ? active : null;
    let finish;
    const handoff = rowId == null ? null : { token: Object.freeze({ rowId }), owner, source, cancelled: !source, inputs: [],
      finished: new Promise(done => { finish = done; }) };
    writing = handoff;
    let consumed = 0;
    try {
      const result = await operation(owner);
      if (!handoff) return result;
      await handoff.composition?.promise;
      let focus = result.focus;
      // A noncancelable native composition may have modified the old DOM.
      // On refusal restore the saved model, but retain the queued intent.
      if (!result.ok && writing === handoff && !handoff.cancelled && writer === owner &&
          handoff.source === document.activeElement) {
        const sourceRow = owner.read().document?.activeDraft?.blocks.find(block => block.id === rowId);
        if (sourceRow && sourceRow.text !== handoff.source.textContent) await redraw({ rowId, offset: 0 });
      }
      // A result is not a destination until the authoritative row is actually mounted.
      while (result.ok && writing === handoff && consumed < handoff.inputs.length) {
        const held = owner.read().recordingHold;
        if (held?.phase === "invalid" || held?.draft.command) break;
        if (held && focus?.rowId === held.draft.rowId) focus = { rowId: held.draft.rowId, offset: held.draft.caret };
        const privateRow = held && focus?.rowId === held.draft.rowId && owner.read().writable &&
          writer === owner && !handoff.cancelled;
        const row = privateRow ? { id: held.draft.rowId, text: held.draft.after } :
          owner.live ? liveTarget(owner, focus) : validTarget(handoff, focus);
        if (!row) break;
        const input = handoff.inputs[consumed];
        if (input.kind === "unsupported") break;
        let next;
        if (privateRow && input.kind === "backspace" && focus.offset === 0) break;
        if (privateRow && input.kind === "split") {
          const offset = focus.offset, text = row.text.slice(0, offset) + "\n\n" + row.text.slice(offset);
          next = await owner.edit(row.id, row.text, text, { typing: true, caret: offset + 2, splitOffsets: [offset] });
          if (!next.ok) break;
          focus = { rowId: row.id, offset: next.caret };
        } else if (input.kind === "split" || input.kind === "backspace" && focus.offset === 0 ||
            input.kind === "paste" && pasteBlocks(input.text).length > 1) {
          const intent = input.kind === "split" ? { kind: "split", offset: focus.offset }
            : input.kind === "backspace" ? { kind: "join" }
            : { kind: "paste", startOffset: focus.offset, endOffset: focus.offset, blocks: pasteBlocks(input.text) };
          next = await owner.structural(row.id, intent);
          if (!next.ok) break;
          focus = next.held ? { rowId: row.id, offset: next.caret } : next.focus;
        } else {
          const applied = replayText(row.text, focus.offset, input);
          if (applied.text === row.text) { consumed += 1; continue; }
          // A live script paints each kept key into the row. A redraw per key would
          // never catch up with someone who goes on typing.
          next = await owner.edit(row.id, row.text, applied.text, { typing: true, paint: !!owner.live, caret: applied.offset });
          if (!next.ok) break;
          focus = { rowId: row.id, offset: next.caret };
          if (!next.held && owner.live && writing === handoff && writer === owner) { consumed += 1; continue; }
        }
        consumed += 1;
        if (writing !== handoff || writer !== owner) break;
        if (next.held) {
          const prose = editableProse(document.activeElement);
          if (prose?.getAttribute("data-prose") === row.id) {
            paintText(prose, next.row.text); edits.paintedText(row.id, next.row.text); placeCaret(prose, next.caret);
          }
          continue;
        }
        await redraw(owner.live && handoff.cancelled ? null : focus);
      }
      return { ...result, bufferedInputs: handoff.inputs.slice() };
    } finally {
      if (handoff) {
        preserve(handoff.inputs.slice(consumed));
        handoff.sink?.remove();
      }
      if (writing === handoff) writing = null;
      finish?.();
    }
  };
  const activeRow = () => editableProse(document.activeElement)?.getAttribute("data-prose");
  const redraw = (focus, focusOptions, owner = writer, wallAction) => {
    pendingBlur = null;
    blurHolds.clear();
    restoreTyping = undefined;
    redraws++;
    remounting = remounting.catch(() => undefined).then(async () => {
      if (writer !== owner) return;
      const handoff = writing;
      await handoff?.composition?.promise;
      if (writer !== owner) return;
      // They are already writing in another row: redraw around that row instead.
      if (owner.live && handoff?.cancelled && editableProse(document.activeElement)) { owner.redrawSoon(); return; }
      // Keep a real input target alive while the script DOM is absent.
      if (handoff && !handoff.cancelled && handoff.owner === writer && document.createElement &&
          (document.activeElement === handoff.source || document.activeElement === handoff.target)) {
        const sink = document.createElement("textarea");
        sink.setAttribute("aria-label", "Continue typing while the script updates");
        sink.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
        handoff.sink = sink;
        document.body.append(sink);
        sink.focus({ preventScroll: true });
      }
      if (handoff && !handoff.sink && document.activeElement !== handoff.source &&
          document.activeElement !== handoff.target) handoff.cancelled = true;
      // A redraw with no target of its own keeps the script control that has focus now.
      const target = focus ?? sameControl(document);
      await remount(owner.read().document, async () => {
        await handoff?.composition?.promise;
        if (writer !== owner) return;
        if (handoff && (handoff.cancelled || handoff.owner !== writer || !writer.read().writable ||
            handoff.sink && document.activeElement !== handoff.sink)) return;
        if (typeof focus === "function") {
          // Name the row before focusing it: any other focus cancels the handoff.
          focus(prose => { if (handoff) handoff.target = prose; });
          return;
        }
        if (focus?.rowId !== undefined) {
          const prose = document.querySelector(`[data-prose="${CSS.escape(focus.rowId)}"]`);
          if (prose?.isContentEditable) {
            if (handoff) handoff.target = prose;
            prose.focus(focusOptions); placeCaret(prose, focus.offset, focus.anchor); return;
          }
        }
        // A control taking focus back never takes it from where the writer has gone since.
        const active = document.activeElement;
        if (target?.ifActive && active && active !== target.ifActive && active !== document.body) return;
        if (target?.find) { target.find()?.focus?.({ preventScroll: true }); return; }
        if (focus?.selector) (document.querySelector(focus.selector) ??
          (focus.fallbackSelector && document.querySelector(focus.fallbackSelector)))?.focus?.(focus.options ?? focusOptions);
      }, wallAction);
      handoff?.sink?.remove();
      if (handoff) handoff.sink = null;
    }).finally(() => { redraws--; notify(); });
    typedSinceMount = false;
    // The newly mounted Footage controls must not accept a gesture until
    // every region has settled and the redraw has finished restoring focus.
    notify();
    return remounting;
  };
  const redrawWallCopy = async (owner, focus) => {
    // Narration typed while the copy was saving or reading back belongs in this redraw.
    await owner.settled();
    await writing?.finished;
    if (owner === writer) await redraw(null, undefined, owner, focus);
  };
  // Only the blur refresh waits for a menu gesture. Explicit model redraws
  // supersede it, including a refused edit, and invalidate old mount holds.
  const drainBlur = async () => {
    const pending = pendingBlur;
    if (!pending) return;
    await writer.settled();
    if (pending !== pendingBlur || writer.read().recordingHold || writing || blurHolds.size || footage || article || editableProse(document.activeElement) ||
        selectionControl(document.activeElement) || historyControl(document.activeElement) ||
        wallControl(document.activeElement) || writer.read().restoreLocked) return;
    pendingBlur = null;
    if (typedSinceMount) {
      const focus = pending.focus;
      await redraw(focus?.ifActive && focus.ifActive !== document.activeElement ? null : focus);
    }
  };
  // A second Undo/Redo waits for the first one's remount; otherwise it can hit the disposed writer and vanish.
  let tail = null;
  const serialHistory = (step) => {
    const result = tail ? tail.then(step) : step();
    const mine = Promise.resolve(result).catch(() => {});
    tail = mine;
    void mine.then(() => { if (tail === mine) tail = null; });
    return result;
  };
  function followGapBinding(owner, result) {
    if (!result.preparation || owner.live) return;
    void result.preparation.then(async prepared => {
      if (!prepared.ok || owner !== writer) return;
      if (editableProse(document.activeElement) || writing || composing) typedSinceMount = true;
      else await redraw(null, { preventScroll: true }, owner);
    }).catch(() => {});
  }
  const edits = {
    onTypingUndo(restore) { restoreTyping = restore; },
    // #1979: a collaborator's change (live-script.js). The words are painted into
    // the mounted row, so the row's next edit starts from them; other regions
    // catch up on the redraw that follows, as they do after typing here.
    get live() { return !!writer?.live; },
    get request() { return writer?.request; },
    settledHead: () => writer?.settledHead?.(),
    async refreshPresenterHead() {
      const owner = writer;
      const head = await owner?.refreshPresenterHead();
      if (head && owner === writer && !owner.live) await redraw();
      return owner === writer ? head : null;
    },
    async presenterChoice(basis, command, label, { message = label + " saved.", addNote } = {}) {
      const owner = writer;
      if (!owner?.read().writable) return { ok: false };
      const sequence = ++receiptSequence;
      const result = await owner.presenterChoice(basis, command, label);
      if (result.ok && owner === writer) await redraw();
      await actionReceipt(owner, sequence, result, message, false, addNote);
      return result;
    },
    setScriptLock: on => writer?.setScriptLock?.(on) ?? Promise.resolve(false),
    get openPresence() { return writer?.openPresence; },
    onPaintedText(paint) { paintTyping = paint; },
    paintedText(rowId, text) { typedSinceMount = true; paintTyping?.(rowId, text); },
    /** A whole row's words, on a line of their own. */
    retain(text, stored = false) { retained.push({ text, stored }); refreshRetained(stored); },
    editDraft, navigateDraft,
    onRefused(keep) { keepRefused = keep; },
    /** Redraw every region; `restore` puts the caret back. Keys pressed meanwhile are kept and applied. */
    async refresh(restore) {
      if (!writer || writing || composing || redraws || edits.holdingStillCredit) return;
      // Nothing typed into a script that takes no edits is kept for later, as before the redraw.
      const rowId = edits.writable ? activeRow() : null;
      await runWriting(rowId ?? null, async () => {
        let place = null;
        await redraw(taking => { place = restore(taking); });
        // A click elsewhere meanwhile: the kept keys still belong where they were typed.
        place ??= restore(null);
        return { ok: true, focus: place };
      });
    },
    /** Redraw for another view (#1982). False: something is being written or redrawn, so ask again. */
    async show() {
      if (!writer || writing || composing || redraws) return false;
      // As in refresh(): a locked script keeps nothing typed for later.
      const prose = edits.writable ? editableProse(document.activeElement) : null;
      const selection = prose && document.getSelection();
      const offset = prose && caretOffset(prose, selection);
      const anchor = offset == null ? null : textOffset(prose, selection.anchorNode, selection.anchorOffset);
      const focus = prose ? { rowId: activeRow(), offset: offset ?? 0, anchor: anchor ?? offset ?? 0 } : null;
      await runWriting(focus?.rowId ?? null, async () => {
        await redraw(focus, { preventScroll: true });
        return { ok: true, focus };
      });
      return true;
    },
    attach(next) { if (writing) { writing.cancelled = true; writing.composition?.resolve(); } writing = null; pendingBlur = null; blurHolds.clear(); receiptSequence += 1; if (footage) footage.trimReceipt = null; unsavedTrim = null; audioCueId = null; writer = next; sessionIdentity = {}; notify(); },
    setNotice(text) { notice = text; notify(); },
    /** The words held to copy, and letting go of them once they are kept elsewhere. */
    retainedText: () => retainedInput,
    dropRetained() { drafts.clear(); retained.length = 0; retainedInput = ""; notify(); },
    hasRetainedInput: () => !!retainedInput || !!writing?.inputs.length || !!writer?.read().recordingHold,
    recordingRequired: rowId => writer?.recordingRequired?.(rowId) ?? false,
    async cancelRecording() {
      if (composing) return { ok: false };
      const owner = writer, item = owner?.cancelRecording?.();
      if (!item) return { ok: false };
      const focus = item.originalFocus;
      await redraw(focus, { preventScroll: true }, owner);
      return { ok: true };
    },
    async continueRecording(id, version) {
      const owner = writer;
      if (composing || !owner) return { ok: false };
      const rowId = activeRow();
      return runWriting(rowId ?? null, async current => {
        if (current !== owner || composing) return { ok: false };
        const result = owner.continueRecording?.(id, version);
        if (result?.ok && owner === writer) await redraw(result.focus, { preventScroll: true }, owner);
        return result ?? { ok: false };
      });
    },
    recordingApplied(result) {
      if (result.redraw && writer) {
        const rowId = activeRow();
        void runWriting(rowId ?? null, async owner => {
          await redraw(result.focus, { preventScroll: true }, owner);
          return result;
        });
      }
    },
    writingTarget(target) {
      return writing && (target === writing.sink ||
        editableProse(target) && [writing.source, writing.target].includes(editableProse(target))) ? writing.token : null;
    },
    cancelWriting() { if (writing) { writing.cancelled = true; writing.composition?.resolve(); } },
    beginWritingComposition(token) {
      if (writing?.token !== token || writing.composition) return;
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      writing.composition = { promise, resolve };
    },
    endWritingComposition(token, text) {
      if (writing?.token !== token || !writing.composition) return;
      if (text) writing.inputs.push({ kind: "text", text });
      writing.composition.resolve();
      writing.composition = null;
    },
    captureWritingInput(token, input) {
      if (writing?.token !== token) return;
      writing.inputs.push(input);
    },
    pendingWriting: () => writing?.token ?? null,
    queueWritingInput(token, rowId, input) {
      if (!writing || writing.token !== token || token.rowId !== rowId ||
          writing.owner !== writer || !writer.read().writable) return false;
      writing.inputs.push({ ...input });
      return true;
    },
    get sessionIdentity() { return sessionIdentity; },
    get writable() { return !!writer && writer.read().writable; },
    get redrawing() { return redraws > 0; },
    // A credit label must survive its native activation and exact saved-head wait,
    // including a collaboration refresh independent of the typing-blur refresh.
    get holdingStillCredit() { return [...blurHolds].some(token => token.stillCredit); },
    state: () => writer?.read(),
    async retrySave(kind = "write") {
      const owner = writer;
      const state = owner?.read();
      if (kind === "draft-read") {
        if (!state?.draftReadRetry || state.refused || !["saved", "saving"].includes(state.save)) return Promise.resolve();
        return owner.retryRestoreDraftLoad();
      }
      if (state?.save !== "failed" || state.writable !== true) return Promise.resolve();
      const result = await owner.retry();
      if (owner === writer && result?.redraw) await redraw();
    },
    resetCardTypeTyping: () => writer?.resetCardTypeTyping(),
    cardTypeBasis: (...args) => writer?.cardTypeBasis(...args) ?? null,
    async stillCreditBasis(mounted, basis, show) {
      const owner = writer;
      if (!edits.writable || composing || writing) return null;
      const current = await owner.stillCreditBasis(mounted, basis, show);
      return owner === writer && edits.writable ? current : null;
    },
    captureSelection: target => writer?.captureSelection(target) ?? Promise.resolve(null),
    captureReselect: (rowId, slotId) => writer?.captureReselect(rowId, slotId) ?? null,
    previewReselect: (basis, snapshot, signal) => writer?.previewReselect(basis, snapshot, signal) ??
      Promise.resolve({ ok: false, reason: "The script editor has closed." }),
    cancelReselect: basis => writer?.cancelReselect(basis),

    captureQuoteTarget: target => writer?.captureQuoteTarget(target) ?? Promise.resolve(null),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    subscribeReceipt(listener) { receiptListeners.add(listener); return () => receiptListeners.delete(listener); },
    refuseAction(message) {
      receiptSequence++;
      publish({ kind: "refusal", message });
    },
    changed: notify,
    composition(active) { composing = active; writer?.recordingComposition?.(active); },
    beginRestore(basis, token) {
      return !composing && !redraws && !!writer?.beginRestore(basis, token);
    },
    releaseRestore(token) { return writer?.releaseRestore(token) ?? false; },
    completeRestore(token) { return writer?.completeRestore(token) ?? false; },
    get audioCueId() { return audioCueId; },
    async openAudio(cueId) {
      const owner = writer;
      if (!edits.writable || !owner.read().document.rowAudioSpans?.some(cue => cue.id === cueId)) return;
      audioCueId = cueId;
      await owner.settled();
      if (owner === writer && audioCueId === cueId) await redraw(null);
    },
    async closeAudio() {
      const closed = audioCueId;
      audioCueId = null;
      if (!writer) return;
      await redraw(null);
      if (closed && !audioCueId) document.querySelector(`[data-bed-face="${CSS.escape(closed)}"]`)?.focus({ preventScroll: true });
    },
    async removeAudio(cue) {
      const owner = writer, sequence = ++receiptSequence;
      if (!edits.writable || audioCueId !== cue.id) return { ok: false };
      const result = await owner.removeAudio(cue, () => owner === writer && audioCueId === cue.id);
      if (owner !== writer) return result;
      if (result.ok || result.committed) { audioCueId = null; await redraw(null); }
      await actionReceipt(owner, sequence, result, "Audio cue removed.");
      return result;
    },
    async readAudioWaveform(cue, signal) {
      const owner = writer;
      if (!owner || !edits.writable || audioCueId !== cue.id) return null;
      return owner.readAudioWaveform(cue, signal, () => owner === writer && audioCueId === cue.id);
    },
    async setAudioLevel(cue, level) {
      const owner = writer, sequence = ++receiptSequence;
      if (!edits.writable || audioCueId !== cue.id) return { ok: false };
      const result = await owner.setAudioLevel(cue, level, () => owner === writer && audioCueId === cue.id);
      if (owner !== writer) return result;
      if (result.ok || result.committed) await redraw(null);
      await actionReceipt(owner, sequence, result, "Audio level changed.");
      return result;
    },
    async readAudioGeometry(cue) {
      const owner = writer;
      if (!owner || !edits.writable || audioCueId !== cue.id) return null;
      return owner.readAudioGeometry(cue, () => owner === writer && audioCueId === cue.id);
    },
    async previewAudioRange(cue, signal, scope = "range") {
      const owner = writer;
      if (!owner || !edits.writable || audioCueId !== cue.id) return null;
      return owner.previewAudioRange(cue, signal, () => owner === writer && audioCueId === cue.id, scope);
    },
    async setAudioSettings(cue, edit) {
      const owner = writer, sequence = ++receiptSequence;
      if (!owner || !edits.writable || audioCueId !== cue.id) return { ok: false };
      const result = await owner.setAudioSettings(cue, edit, () => owner === writer && audioCueId === cue.id);
      if (owner !== writer) return result;
      if (result.ok || result.committed) await redraw(null);
      await actionReceipt(owner, sequence, result, "Audio settings changed.");
      return result;
    },
    get article() { return article; },
    beginArticle() {
      if (!writer || !edits.writable || article || footage) return null;
      article = { owner: writer };
      return article;
    },
    endArticle(token, changed = false) {
      if (article !== token) return;
      article = null;
      if (changed && token.owner === writer) void redraw(null);
      else if (writer?.live) writer.redrawSoon();
    },
    get footage() { return footage; },
    closeFootage() { footage = null; },
    async openFootage(card, trim = false) {
      if (!writer || !edits.writable || article) return;
      footage = { card, trim, editor: false };
      await writer.settled();
      if (footage?.card === card) await redraw();
    },
    presentation: (card, signal) => writer?.presentation(card, signal),
    async togglePresentation(card, projection, enabled, focus, options) {
      const owner = writer, selection = footage;
      if (!owner || !selection) return { ok: false };
      const result = await owner.togglePresentation(card, projection, enabled, focus, {
        ...options, current: () => owner === writer && selection === footage
      });
      if (result.ok && owner === writer) {
        if (footage === selection && selection) selection.trimReceipt = null;
        await redraw();
      }
      return result;
    },
    async setAuthoredPresentation(card, projection, frames, groups, label, focus) {
      const owner = writer;
      if (!owner) return { ok: false };
      const result = await owner.setAuthoredPresentation(card, projection, frames, groups, label, focus);
      // The mounted editor owns the refresh and must not be remounted during
      // its transaction. A replacement writer cannot adopt this response.
      return owner === writer ? result : { ok: false, message: "The script changed. Reopen this footage." };
    },
    presentationHistoryAvailable(card, direction) {
      return !!writer?.presentationHistoryAvailable(card, direction);
    },
    async presentationHistory(card, projection, direction) {
      const owner = writer;
      if (!owner || (direction !== "undo" && direction !== "redo")) return { ok: false };
      receiptSequence += 1;
      const result = await owner.presentationHistory(card, projection, direction, owner.read().undoEpoch);
      return owner === writer ? result : { ok: false, message: "The script changed. Reopen this footage." };
    },
    articlePresentation: (card, signal) => writer?.articlePresentation(card, signal),
    async setArticlePresentation(card, projection, frames, groups, label, focus) {
      const owner = writer;
      if (!owner) return { ok: false };
      const result = await owner.setArticlePresentation(card, projection, frames, groups, label, focus);
      return owner === writer ? result : { ok: false, message: "The script changed. Reopen Page presentation." };
    },
    articleHistoryAvailable(card, direction) {
      return !!writer?.articleHistoryAvailable(card, direction);
    },
    async articleHistory(card, projection, direction) {
      const owner = writer;
      if (!owner || !["undo", "redo"].includes(direction)) return { ok: false };
      const result = await owner.articleHistory(card, projection, direction, owner.read().undoEpoch);
      return owner === writer ? result : { ok: false, message: "The script changed. Reopen Page presentation." };
    },
    pageCapture(occurrenceId, command, expectedPayload) {
      return writer?.read().writable ? writer.pageCapture(occurrenceId, command, expectedPayload) : Promise.resolve({ ok: false });
    },
    async pagePlace(occurrenceId, command, focus, expectedPayload) {
      const owner = writer;
      if (!owner?.read().writable) return { ok: false };
      const result = await owner.pagePlace(occurrenceId, command, focus, expectedPayload);
      if (result.ok && owner === writer) await redraw();
      return result;
    },
    /** #84: Keep or Use one changed Research range; only an accepted Use redraws. */
    async rangeChoice(choice, view, focus) {
      const owner = writer;
      if (!owner?.read().writable) return { ok: false, failure: "unconfirmed" };
      const result = await owner.rangeChoice(choice, view, focus);
      if (result.ok && choice === "update" && owner === writer) await redraw();
      return result;
    },
    /** Background timing updates wait for the footage panel to close. An explicit
     * confirmation from Compare skips that wait and keeps the other writer guards. */
    canTakeUpTimed(confirmed = false) {
      return (confirmed || !footage) && !!writer?.canTakeUpTimed && (!!writer?.live || !editableProse(document.activeElement));
    },
    async takeUpTimed(use) {
      const owner = writer;
      if (!owner?.read().writable || !edits.canTakeUpTimed(!!use.confirmation)) return { ok: false };
      const result = await owner.takeUpTimed(use);
      // A shared script draws the save when it arrives, around whatever is being typed.
      if (result.ok && owner === writer && !owner.live) {
        // They may have clicked into a row while this was saving.
        const prose = editableProse(document.activeElement);
        await redraw(prose ? { rowId: prose.getAttribute("data-prose"), offset: caretOffset(prose, document.getSelection()) ?? 0 } : null);
      }
      return result;
    },
    async bindFootage(basis, owner, focus) {
      const result = await writer.bindFootage(basis, owner, focus);
      if (result.ok) await redraw();
      return result.ok;
    },
    async trimFootage(basis, command, focus, before) {
      const owner = writer, selection = footage;
      const card = selection?.card;
      const ownsCommand = card && (card.kind === "visual_only"
        ? command.clipRowId === card.rowId && command.payloadId === undefined
        : command.payloadId === card.payloadId && command.clipRowId === undefined);
      const exactBefore = ownsCommand && matchesPresentationProjection(basis, card, before) ? before : null;
      const receiptFor = result => exactBefore?.saved?.enabled && result.head && matchesTrimReceipt(owner.read(), result)
        ? { before: exactBefore, head: result.head, undoToken: result.undoToken, command } : null;
      const attempt = unsavedTrim = {};
      const result = await owner.trim(basis, command, focus, saved => {
        if (unsavedTrim !== attempt) return;
        unsavedTrim = null;
        // Only the panel that made this trim, never one reopened since. It reads the
        // saved projection itself, so a background retry does not redraw the script.
        if (owner !== writer || !selection || footage !== selection) return;
        selection.trimReceipt = receiptFor(saved);
        if (selection.trimReceipt) notify();
      });
      if (owner !== writer) return false;
      if (result.ok) {
        // Keep the acknowledged basis across the redraw. The new panel reads
        // the actual saved projection instead of trusting the predicted one.
        if (selection && footage === selection) selection.trimReceipt = receiptFor(result);
        await redraw();
      }
      return result.ok;
    },
    dismissTrimReceipt(receipt) {
      if (footage?.trimReceipt === receipt) { footage.trimReceipt = null; notify(); }
    },
    async undoTrim(receipt) {
      if (!receipt || footage?.trimReceipt !== receipt || !matchesTrimReceipt(writer?.read(), receipt) ||
          (!writer.read().writable || writer.read().save !== "saved")) return { ok: false };
      return edits.undoAction(receipt.undoToken);
    },
    /** Run one typed change of a row's text through the queue. */
    async type(rowId, before, after, caret, { typing = true, originalFocus, splitOffsets = [] } = {}) {
      if (!writer || writer.read().restoreLocked) return { ok: false };
      typedSinceMount = true;
      const owner = writer;
      const result = await owner.edit(rowId, before, after, { typing, caret, originalFocus, splitOffsets });
      if (writer !== owner) {
        if (!result.ok) preserve([{ kind: "text", text: after }]);
        return result;
      }
      if (result.held) return result;
      const prose = document.querySelector(`[data-prose="${CSS.escape(rowId)}"]`);
      // A refused edit, or one the model saved differently from what the row shows
      // (with nothing typed since), redraws the row from the writer's document.
      const resultText = result.ok && result.row?.type === "visual_only" && result.row.clearedNarration ? "" : result.row?.text;
      const stale = result.ok && prose?.textContent === after && resultText !== after;
      // Refusal is not a saved edit. Keep the attempted text available to copy
      // before restoring the authoritative row, including a model timing refusal.
      const refused = !result.ok && result.unsaved == null && textEditAt(before, after, caret);
      const refusedOffset = refused ? preserveRow(rowId, before, refused) : undefined;
      if (!result.ok && !refused) preserve([{ kind: "text", text: result.unsaved ?? after }]);
      if (result.ok) drafts.delete(rowId);
      if (!result.ok || stale) {
        await owner.settled();
        if (writer !== owner) return result;
        const stillFocused = prose && document.activeElement === prose;
        const offset = stillFocused ? caretOffset(prose, document.getSelection()) : null;
        await redraw(stillFocused ? { rowId, offset: stale ? result.caret : refusedOffset ?? offset ?? 0 } : null);
      }
      return result;
    },
    boundary() { writer?.boundary(); },
    settled: () => writer?.settled(),
    /** A mount-owned gesture token; releasing an obsolete token is harmless. */
    holdBlurRefresh({ stillCredit = false } = {}) {
      const token = { stillCredit };
      blurHolds.add(token);
      return async (focus) => {
        if (!blurHolds.delete(token)) return;
        if (pendingBlur && focus) pendingBlur.focus = focus;
        await drainBlur();
        // leave() may have claimed this same blur first; its redraw is still
        // running then, and would destroy whatever the caller opens next.
        await remounting;
      };
    },
    /** Retry an existing blur when the History dialog loses focus or closes. */
    drainBlur,
    /** Focus left the script's text: once the queue settles, redraw the other regions. */
    async leave(focus) {
      if (!writer || writing || !typedSinceMount) return;
      pendingBlur = { focus };
      await drainBlur();
    },
    /** Tab, Backspace at a row's start, or a paste of several rows: redraw and put the caret where r36 does. */
    structural(rowId, intent) {
      if (!writer || writer.read().restoreLocked) return Promise.resolve({ ok: false });
      return runWriting(rowId, async owner => {
        typedSinceMount = true;
        const result = await owner.structural(rowId, intent);
        if (result.ok && writer === owner) {
          if (!result.held) await redraw(result.focus);
          else {
            const prose = editableProse(document.activeElement);
            if (prose?.getAttribute("data-prose") === rowId) {
              paintText(prose, result.row.text); edits.paintedText(rowId, result.row.text); placeCaret(prose, result.caret);
            }
          }
        }
        return result.held ? { ...result, focus: { rowId, offset: result.caret } } : result;
      });
    },
    async selectedRowTransform(intent) {
      if (!edits.writable) return { ok: false };
      pendingBlur = null;
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.selectedRowTransform(intent);
      if (owner !== writer) return result;
      if (result.ok || result.committed) await redraw(result.focus);
      await actionReceipt(owner, sequence, result, (result.label ?? "Move selected words") + " completed.");
      return result;
    },
    /** A whole-row action (DF-57): redraw every region, then focus `after`. `message`
     * words the receipt. `beforeRedraw` (#1854) lets a press that began elsewhere finish on the old
     * page; false means the writer is now in a row's text, so the redraw waits until they leave it. */
    async action(command, label, { undoFocus = null, after = null, rowIntent, beforeRedraw, message: done } = {}) {
      if (!writer || writer.read().restoreLocked) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.action(command, label, undoFocus, after, rowIntent);
      if (owner !== writer || result.held) return result;
      const wait = result.ok && await beforeRedraw?.() === false;
      if (owner !== writer) return result;
      if (wait) typedSinceMount = true;
      else if (result.ok) await redraw(after);
      const message = done ?? (command.kind === "stash_rows" && label.startsWith("Stash ")
        ? "Stashed " + label.slice(6) + (owner.read().document.stash?.some(bundle =>
          bundle.id === command.bundleId && bundle.rows?.some(row => command.rowIds.includes(row.id))) ? " as a row." : ".")
        : label + " completed.");
      await actionReceipt(owner, sequence, result, message);
      return result;
    },
    async captureResearch(source, confirmed, { current = () => true } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.captureResearch(source, { confirmed, current: () => writer === owner && current() });
      if (writer !== owner) return result;
      if (result.ok || result.committed) await redraw(result.focus);
      await actionReceipt(owner, sequence, result, "Research item added to Stash.");
      return result;
    },
    async placeStashedResearch(item, target, { current = () => true } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.placeStashedResearch(item, target, { current: () => writer === owner && current() });
      if (writer !== owner) return result;
      if (result.ok || result.committed) await redraw(result.focus);
      await actionReceipt(owner, sequence, result, "Research item placed from Stash.");
      return result;
    },
    async placeAudio(source, target, confirmed, { current = () => true } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.placeAudio(source, target, { confirmed, current: () => writer === owner && current() });
      if (writer !== owner) return result;
      // S17 r11: a placed sound opens in Trim and timing.
      if (result.ok) audioCueId = result.cueId;
      if (result.ok || result.committed) await redraw(result.ok ? null : result.focus);
      const loggedClip = source?.kind === "clip";
      await actionReceipt(owner, sequence, result, "Audio placed.", loggedClip);
      return loggedClip && result.ok && owner.read().undoEpoch !== result.undoToken
        ? { ...result, superseded: true } : result;
    },
    /** The quote controller supplies a mount-owned authorization/lifetime guard. */
    async placeQuote(card, target, options = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.placeQuote(card, target, { ...options,
        current: () => writer === owner && (options.current?.() ?? true) });
      if (writer !== owner) return result;
      if (result.ok || result.committed) await redraw(result.focus);
      await actionReceipt(owner, sequence, result, target?.kind === "selected_words" ? "Quote attached." : "Quote inserted.");
      return result;
    },
    /** #1853: mount-owned exact divider actions; blur must not remount the
     * old rows before the queued command has a chance to resolve. */
    transitionContext(capture, current = () => true) {
      const owner = writer;
      return owner?.transitionContext(capture, () => writer === owner && current()) ?? Promise.resolve(null);
    },
    async gapAction(capture, kind, options = {}) {
      const owner = writer, sequence = ++receiptSequence;
      const current = () => writer === owner && (options.current?.() ?? true);
      if (!edits.writable || composing || writing || !current()) {
        const message = "Finish editing the current script before using this divider.";
        publish({ kind: "refusal", message });
        return { ok: false, message };
      }
      const release = edits.holdBlurRefresh();
      try {
        const result = await owner.gapAction(capture, kind, { ...options, current });
        if (writer !== owner) return result;
        if ((result.ok || result.committed) && current()) await redraw(result.focus, undefined, owner);
        if (writer === owner) await actionReceipt(owner, sequence, result,
          kind === "create_row" ? "Row added." : kind === "add_row_transition" ? "Transition added." :
            kind === "edit_row_transition" ? "Transition edited." : "Transition removed.");
        return result;
      } finally {
        if (writer === owner) await release();
      }
    },
    stageStash: (...args) => writer?.stageStash(...args),
    stashProjection: current => writer?.stashProjection(current),
    stashClip: pin => writer?.stashClip(pin),
    standaloneSoundEvidence: (...args) => writer?.standaloneSoundEvidence(...args),
    stashSourcePreview: (...args) => writer?.stashSourcePreview(...args),
    stashTrimBinding: (...args) => writer?.stashTrimBinding(...args),
    stashCatalog: (...args) => writer?.stashCatalog(...args),
    stashStillCatalog: (...args) => writer?.stashStillCatalog(...args),
    /** `beforeRedraw` runs once the edit is in the script. It names where focus goes instead of `after`,
     * or returns false to leave the page as it is until the writer leaves what they are typing in. */
    async stashCommand(resolve, label, focus, basis, research = false, after = focus, beforeRedraw) {
      if (!edits.writable) return { ok: false, committed: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.stashCommand(resolve, label, focus, basis, research, after);
      if (writer !== owner) return result;
      const saved = result.ok || result.committed;
      const next = saved ? await beforeRedraw?.() : undefined;
      if (writer !== owner) return result;
      if (next === false) typedSinceMount = true;
      else if (saved) await redraw(next ?? result.focus);
      await actionReceipt(owner, sequence, result, label + " completed.");
      return result;
    },
    /** DF-57: one verified saved placement, with separate Undo and Redo focus. */
    async placement(intent, label, { undoFocus = null, after = null } = {}) {
      if (!edits.writable) return { ok: false };
      const result = await writer.placement(intent, label, { undoFocus, redoFocus: after });
      if (result.ok) await redraw(result.focus);
      return result;
    },
    async restoreQuoteCue(intent, source, label, { undoFocus = null, after = null } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer;
      const result = await owner.restoreQuoteCue(intent, source, label, { undoFocus, redoFocus: after });
      if (writer === owner && (result.ok || result.committed)) await redraw(result.focus);
      return result;
    },
    async restoreCue(intent, updates, label, { undoFocus = null, after = null } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer;
      const result = await owner.restoreCue(intent, updates, label, { undoFocus, redoFocus: after });
      if (writer === owner && (result.ok || result.committed)) await redraw(result.focus);
      return result;
    },
    /** #2229: the same, with the Research ranges the writer chose for the item, saved as one step. */
    async rangePlacement(views, intent, label, { undoFocus = null, after = null } = {}) {
      if (!edits.writable) return { ok: false };
      const result = await writer.rangePlacement(views, intent, label, { undoFocus, redoFocus: after });
      if (result.ok) await redraw(result.focus);
      return result;
    },
    /** Cancel the draft and read the writer's current copy before restoring focus. */
    async refreshWallCopy(rowId, focus) {
      const owner = writer, target = { ...focus, rowId, ifActive: document.activeElement };
      if (!owner) return;
      await owner.cancelWallCopy(rowId);
      await redrawWallCopy(owner, target);
    },
    /**
     * DF-52: a dropped or arrow-key bracket move, or DF-51: a visual menu pick, one Undo step named `label`.
     * The page redraws from the writer's document either way, so a refused move
     * puts the bracket back where it was saved.
     */
    async visual(rowId, command, label, focus, expectedCopy, onSaved) {
      if (!writer || writer.read().restoreLocked) return { ok: false };
      // A menu pick is already queued for its own authoritative redraw.
      pendingBlur = null;
      const owner = writer, sequence = ++receiptSequence;
      const wallCopy = command.kind === "set_wall_of_text_copy";
      const wallAction = wallCopy ? { ...focus, rowId, ifActive: document.activeElement } : undefined;
      const result = await owner.visual(rowId, command, label, focus, expectedCopy);
      if (owner !== writer) return result;
      if (result.ok) onSaved?.();
      if (result.ok && wallAction) await redrawWallCopy(owner, wallAction);
      else if (!wallCopy) await redraw(focus);
      await actionReceipt(owner, sequence, result, label + " completed.");
      return result;
    },
    /**
     * A change made in a graphic's open panel (#1176). It never takes focus from where the person has
     * gone since: someone now writing in the script keeps their page until they leave its text.
     */
    async panel(rowId, command, label, focus, done) {
      if (!writer || writer.read().restoreLocked) return { ok: false };
      pendingBlur = null;
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.visual(rowId, command, label, focus);
      if (owner !== writer) return result;
      if (editableProse(document.activeElement)) typedSinceMount = true;
      else await redraw(() => {
        const active = document.activeElement;
        if (!active || active === document.body) document.querySelector(focus.selector)?.focus({ preventScroll: true });
      });
      await actionReceipt(owner, sequence, result, done ?? label + " completed.");
      return result;
    },
    async editLibraryLabel(card, action, label, { current = () => true, focus = null } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.editLibraryLabel(card, action, label, focus, () => writer === owner && current());
      if (owner !== writer) return result;
      if (result.refreshCatalog) {
        // Research can take a while, and the writer may be elsewhere by now: never take their place.
        const active = document.activeElement;
        if (editableProse(active)) {
          if (owner.live) owner.redrawSoon(true);
          else typedSinceMount = true;
        } else await redraw(!active || active === document.body || active.closest?.("#next-side-panel") ? focus : null);
      }
      await actionReceipt(owner, sequence, result, action === "add" ? "Label added." : "Label removed.");
      return result;
    },
    /** Library picker shares the canonical drag queue and its single Undo. */
    async placeFootage(intent, { current = () => true, undoFocus = null, after = null } = {}) {
      if (!edits.writable) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const choice = await libraryTrimForIntent(document, owner.read().document, intent);
      if (!choice.ok) return { ok: false, trimRefused: true, message: "The Library trim could not be saved. Reopen the clip and set its point again." };
      if (writer !== owner || !current()) return { ok: false, message: "The card or selected words changed. Select them again." };
      const result = await owner.drag(choice.trim ? { ...intent, trim: choice.trim } : intent, undoFocus, { current: () => writer === owner && current() });
      if (writer !== owner) return result;
      if (result.ok || result.committed) await redraw(after);
      followGapBinding(owner, result);
      if (writer === owner && result.ok && result.use) document.dispatchEvent(new document.defaultView.CustomEvent("vera:footage-jump", { detail: { use: result.use } }));
      await actionReceipt(owner, sequence, result, "Footage added to script.");
      return result;
    },
    /** DF-53: one released gesture, then restore the saved view on success or refusal. */
    async drag(intent, { undoFocus = null, after = null, current = () => true } = {}) {
      if (!writer) return { ok: false };
      const owner = writer, picker = intent?.kind === "library-picker";
      const sequence = picker ? ++receiptSequence : null;
      const choice = await libraryTrimForIntent(document, owner.read().document, intent);
      if (!choice.ok) {
        const source = intent?.source;
        if (writer === owner && source) {
          for (const card of document.querySelectorAll("[data-z41-card]")) {
            if (card.getAttribute("data-z41-project") === source.projectId && card.getAttribute("data-z41-card") === source.clipId &&
                card.getAttribute("data-z41-version") === String(source.clipVersion)) {
              warnLibraryPlacement(card.querySelector("[data-fplace]"), "The Library trim could not be saved. Reopen the clip and set its point again.", "⚠ Trim not saved");
            }
          }
        }
        return { ok: false, trimRefused: true, message: "The Library trim could not be saved. Reopen the clip and set its point again." };
      }
      if (writer !== owner || !current()) return { ok: false };
      const result = await owner.drag(choice.trim ? { ...intent, trim: choice.trim } : intent, undoFocus, { current: () => writer === owner && current() });
      if (owner !== writer) return result;
      await redraw(result.ok || result.committed ? after : null);
      followGapBinding(owner, result);
      if (picker) await actionReceipt(owner, sequence, result, "Visual added.");
      return result;
    },
    /** `steps` from the recent-actions menu undoes every action through that one. */
    undo: (from, steps = 1) => serialHistory(async () => {
      if (writer?.read().recordingHold) return edits.cancelRecording();
      if (!writer || writer.read().undo.length < steps) return;
      receiptSequence += 1;
      return runWriting(from === "keyboard" ? activeRow() : null, async owner => {
        const result = await owner.undo(steps);
        if ((result.ok || result.partial || result.refreshCatalog) && writer === owner) {
          if (!result.refreshCatalog && result.ok && from === "keyboard" && typedSinceMount && !writing?.composition && !writing?.cancelled && restoreTyping?.(result)) {
            if (writing) writing.target = document.activeElement;
            typedSinceMount = false;
            pendingBlur = null;
            return result;
          }
          await redraw(from === "keyboard" ? result.focus
            : { selector: "#next-z11-row2 " + (from === "menu" ? "[data-undomenu]" : "[data-undo]") });
        }
        return result;
      });
    }),
    async undoAction(token) {
      if (!writer) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.undoAction(token);
      if (owner !== writer) return result;
      // Toast Undo restores the action target without pulling the page back to it.
      if (result.ok || result.refreshCatalog) await redraw(result.focus, { preventScroll: true });
      await owner.settled();
      if (owner === writer && sequence === receiptSequence) {
        const report = state => publish(result.ok && state.save === "saved"
          ? { kind: "ordinary", message: "Action undone." }
          : { kind: "refusal", message: state.message || "This action is no longer the latest action." });
        if (result.ok) whenSaved(owner, sequence, report);
        else report(owner.read());
      }
      return result;
    },
    redo: () => serialHistory(async () => {
      if (!writer || writer.read().recordingHold || !writer.read().redo.length) return;
      receiptSequence += 1;
      return runWriting(activeRow(), async owner => {
        const result = await owner.redo();
        if ((result.ok || result.partial || result.refreshCatalog) && writer === owner) await redraw(result.focus);
        return result;
      });
    }),
  };
  return edits;
}

/** r36's Undo button: real title, enabled state and click. Re-applied after every row 2 render. */
export function decorateUndo(root, edits) {
  const button = root.querySelector("[data-undo]");
  if (!button || !edits.state()) return;
  const state = edits.state();
  const title = undoTitle(state);
  button.setAttribute("data-audit-controller", "true");
  button.removeAttribute("data-z11-unwired");
  button.setAttribute("aria-disabled", state.undo.length && (state.writable || state.commentUndo === true) ? "false" : "true");
  button.setAttribute("title", title);
  button.setAttribute("aria-label", title);
}

// r36 r11ProseKey (decision 140): Escape leaves the narration for the row's first
// visual, or its ⋯, so Tab continues through that row. The page may redraw once
// the typing settles; the same control in the new page then takes focus.
function leaveForVisual(prose, edits) {
  const row = `[data-z20-block="${CSS.escape(prose.getAttribute("data-prose"))}"]`;
  const selector = row + " [data-slot]", fallbackSelector = row + " [data-rowmenu]";
  const document = prose.ownerDocument;
  const release = edits.holdBlurRefresh();
  prose.blur();
  const target = document.querySelector(selector) ?? document.querySelector(fallbackSelector);
  target?.focus({ preventScroll: true });
  void release(target && { selector, fallbackSelector, ifActive: target, options: { preventScroll: true } });
}

/** Native typing in the script's narration rows. */
export function mountTyping(root, edits, footer, { spelling = false } = {}) {
  const document = root.ownerDocument;
  const typed = new Map();
  // Native edits leave every other region showing the mounted snapshot.
  // Only reverse text mutations when Undo returns that very object, with
  // one dirty row and its original DOM structure. Keep live anchor nodes.
  const mounted = edits.state().document;
  let snapshot;
  edits.onTypingUndo(({ document: target, focus }) => {
    if (!snapshot || target !== mounted || typed.size !== 1 || composing) return false;
    const { prose, tree, texts } = snapshot;
    const id = prose.getAttribute("data-prose");
    if (id !== focus?.rowId || document.activeElement !== prose ||
        typed.get(id) !== prose.textContent || !texts.every(([node]) => prose.contains(node))) return false;
    for (const [node, value] of texts) if (node.data !== value) node.data = value;
    if (!prose.isEqualNode(tree)) return false;
    typed.clear();
    snapshot = undefined;
    placeCaret(prose, focus.offset);
    return true;
  });
  let composing = false;
  edits.onPaintedText((rowId, text) => {
    typed.set(rowId, text);
    snapshot = undefined;
  });
  const note = document.createElement("span");
  note.className = "z50-foot-note";
  // r36 draws each foot note as a styled span around its text's own span.
  note.append(document.createElement("span"));
  note.firstChild.textContent = focusHint;

  let originalFocus;
  const hold = edits.state().recordingHold;
  if (hold && hold.phase !== "invalid" && !hold.draft.command) {
    const prose = [...root.querySelectorAll("[data-prose]")].find(node => node.getAttribute("data-prose") === hold.draft.rowId);
    if (prose) {
      paintText(prose, hold.draft.after);
      typed.set(hold.draft.rowId, hold.draft.after);
    }
  }
  const flush = (prose, typing = true, splitOffsets = []) => {
    const rowId = prose.getAttribute("data-prose");
    const before = typed.get(rowId) ?? prose.getAttribute("data-z50-basis");
    const after = prose.textContent;
    if (before === after) return;
    typed.set(rowId, after);
    void edits.type(rowId, before, after, caretOffset(prose, document.getSelection()) ?? undefined,
      { typing, originalFocus, splitOffsets });
  };
  // Insert plain text at the selection ourselves: Chromium ignores execCommand inside beforeinput.
  const insertPlain = (prose, text, range, typing = true, splitPaste = false) => {
    const selection = document.getSelection();
    if (!range) return;
    const at = rangeOffsets(prose, range)?.start;
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    // A break at the very end has no line box of its own in pre-wrap text;
    // a <br> (no text) gives the caret somewhere to stand on the new line.
    if (prose.textContent.endsWith("\n") && prose.lastChild?.nodeName !== "BR") prose.append(document.createElement("br"));
    range.setStart(node, node.length);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    flush(prose, typing, splitPaste && Number.isInteger(at) ? [...text.matchAll(/\n\n/gu)].map(match => at + match.index) : []);
  };
  const beforeinput = (event) => {
    const prose = editableProse(event.target);
    if (!prose) return;
    if (!edits.writable || root.hasAttribute("data-z51-reselect-active")) { event.preventDefault(); return; }
    if (!composing && !event.isComposing) {
      const range = inputRange(prose, event);
      originalFocus = { rowId: prose.getAttribute("data-prose"), offset: range?.start ?? caretOffset(prose, document.getSelection()) ?? 0 };
    }
    const pending = edits.state()?.recordingHold;
    if (pending && (pending.phase === "invalid" || pending.draft.command || pending.draft.rowId !== prose.getAttribute("data-prose"))) {
      event.preventDefault(); return;
    }
    if (!typed.size && !composing) {
      const walker = document.createTreeWalker(prose, 4 /* SHOW_TEXT */);
      const texts = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push([node, node.data]);
      snapshot = { prose, tree: prose.cloneNode(true), texts };
    }
    if (composing || event.isComposing) return;
    const type = event.inputType;
    if (edits.editDraft(prose, event)) { event.preventDefault(); return; }
    if (type === "historyUndo" || type === "historyRedo" || type.startsWith("format")) {
      event.preventDefault();
    } else if (type === "insertParagraph" || type === "insertLineBreak") {
      // Return is a paragraph break inside the row: saved text, not a new element.
      event.preventDefault();
      edits.boundary();
      insertPlain(prose, "\n", inputDOMRange(prose, event));
    } else if (!composing && !event.isComposing && (type === "insertFromPaste" || type === "insertFromDrop" || type === "insertReplacementText")) {
      // Plain text only; rich formatting is never pasted into the script.
      // A blank line starts a new row (r36 decision 119).
      event.preventDefault();
      edits.boundary();
      const domRange = inputDOMRange(prose, event);
      const range = rangeOffsets(prose, domRange);
      const text = plainData(event);
      if (!range || typeof text !== "string") return;
      if (type === "insertReplacementText") { insertPlain(prose, text, domRange); return; }
      const blocks = pasteBlocks(text);
      if (blocks.length > 1 && range) {
        if (edits.recordingRequired(prose.getAttribute("data-prose"))) insertPlain(prose, blocks.join("\n\n"), domRange, false, true);
        else void edits.structural(prose.getAttribute("data-prose"), { kind: "paste", startOffset: range.start, endOffset: range.end, blocks });
      } else if (blocks.length) insertPlain(prose, blocks[0], domRange);
    }
  };
  const input = (event) => {
    const prose = editableProse(event.target);
    if (prose && !composing && !event.isComposing && edits.writable && !root.hasAttribute("data-z51-reselect-active")) flush(prose);
  };
  const compositionstart = event => {
    if (root.hasAttribute("data-z51-reselect-active")) return;
    const prose = editableProse(event.target);
    if (prose) originalFocus = { rowId: prose.getAttribute("data-prose"), offset: caretOffset(prose, document.getSelection()) ?? 0 };
    composing = true; edits.composition(true);
  };
  const compositionend = (event) => {
    composing = false;
    const prose = editableProse(event.target);
    if (prose && edits.writable) {
      if (!root.hasAttribute("data-z51-reselect-active")) flush(prose);
    }
    // The script stopped taking edits while this was being composed: keep it to copy.
    else if (prose && event.data) edits.retain(event.data);
    edits.composition(false);
  };
  const keydown = (event) => {
    const prose = editableProse(event.target);
    if (event.defaultPrevented || event.isComposing || composing || root.hasAttribute("data-z51-reselect-active")) return;
    if (prose && event.key === "Escape") {
      event.preventDefault();
      if (edits.state()?.recordingHold) void edits.cancelRecording();
      else leaveForVisual(prose, edits);
      return;
    }
    if (prose && !edits.writable && ["Tab", "Backspace", "Delete", "Enter"].includes(event.key)) { event.preventDefault(); return; }
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && !event.isComposing && !composing;
    const range = prose && plain && (event.key === "Tab" || event.key === "Backspace") ? selectionOffsets(prose, document.getSelection()) : null;
    if (range && event.key === "Tab") {
      if (range.start !== range.end) {
        const button = document.querySelector("[data-cmt-selbar] [data-cmt-selbtn]");
        if (button) { event.preventDefault(); button.focus(); }
        return;
      }
      // Tab: the words from the caret on start a new row below (r36 r11ProseKey).
      event.preventDefault();
      if (edits.state()?.recordingHold) {
        insertPlain(prose, "\n\n", inputDOMRange(prose, event), false, true);
      } else void edits.structural(prose.getAttribute("data-prose"), { kind: "split", offset: range.start });
      return;
    }
    if (range && event.key === "Backspace" && range.end === 0) {
      // Backspace at the row's start joins it to the row above as a new paragraph.
      event.preventDefault();
      if (edits.state()?.recordingHold) return;
      if (edits.editDraft(prose, { inputType: "deleteContentBackward" })) return;
      void edits.structural(prose.getAttribute("data-prose"), { kind: "join" });
      return;
    }
    if (prose && navigationKeys.has(event.key)) {
      edits.navigateDraft(prose, event);
      edits.boundary();
    }
  };
  const pointerdown = (event) => {
    edits.navigateDraft(null);
    if (editableProse(event.target)) edits.boundary();
  };
  const focusin = (event) => {
    const prose = editableProse(event.target);
    if (!prose) return;
    if (!prose.hasAttribute("data-z50-basis")) prose.setAttribute("data-z50-basis", prose.textContent);
    footer()?.append(note);
  };
  const focusout = (event) => {
    if (!editableProse(event.target)) return;
    edits.navigateDraft(null);
    if (!edits.pendingWriting()) edits.boundary();
    if (editableProse(event.relatedTarget)) return;
    note.remove();
    if (!selectionControl(event.relatedTarget)) void edits.leave(null);
  };
  const prepareSpelling = (event) => {
    const prose = editableProse(event.target), hit = event.detail?.hit;
    if (!prose || hit?.field !== prose || event.detail.adapter) return;
    const rowId = prose.getAttribute("data-prose");
    const valid = () => root.contains(prose) && prose.isConnected && prose.isContentEditable &&
      edits.writable && !edits.state()?.restoreLocked && !edits.pendingWriting() && !edits.redrawing &&
      !composing && prose.textContent === hit.text &&
      (!edits.live || edits.state()?.document?.activeDraft.blocks.some(row =>
        row.id === rowId && row.type === "narration" && row.state === "active" &&
        row.plainDirection !== true && row.text === hit.text)) &&
      (typed.get(rowId) ?? prose.getAttribute("data-z50-basis") ?? prose.textContent) === hit.text;
    if (!valid()) return;
    const release = edits.holdBlurRefresh();
    event.detail.adapter = { valid, release, replace(edit) {
      if (!valid()) return false;
      const range = textRanges(prose).range({ start: edit.start, end: edit.end, value: hit.text.slice(edit.start, edit.end) });
      if (!range) return false;
      // Use the same DOM insertion and writer queue as beforeinput. A non-typing
      // edit is a distinct history entry even if earlier typing is still queued.
      if (!prose.hasAttribute("data-z50-basis")) prose.setAttribute("data-z50-basis", hit.text);
      edits.boundary();
      insertPlain(prose, edit.text, range, false);
      edits.boundary();
      return true;
    } };
  };
  const listeners = { beforeinput, input, compositionstart, compositionend, keydown, pointerdown, focusin, focusout,
    ...(spelling && { "vera-spelling-prepare": prepareSpelling }) };
  for (const [name, listener] of Object.entries(listeners)) root.addEventListener(name, listener);
  return () => {
    edits.onTypingUndo(undefined);
    edits.onPaintedText(undefined);
    edits.composition(false);
    for (const [name, listener] of Object.entries(listeners)) root.removeEventListener(name, listener);
    note.remove();
  };
}

// Page-owned: a native press can move focus out of prose before the browser
// delivers its click. Hold gestures into or out of History and Wall of Text,
// and presses on the view and framing controls, side panel, page capture and still credit, whose
// rows, labels, threads and buttons are drawn again too. Let blur
// reconciliation run when the gesture finishes and focus has moved away.
export function mountHistoryBlur(document, edits) {
  const view = document.defaultView;
  let gesture = null, focusTimer;
  const release = (held) => {
    if (!held || gesture !== held) return;
    gesture = null;
    view.clearTimeout(held.timer);
    void held.release();
  };
  const afterGesture = held => {
    if (!held || gesture !== held) return;
    view.clearTimeout(held.timer);
    // Native click normally follows pointerup in the same dispatch. A task
    // also releases a gesture that ends without a click (e.g. a scrollbar drag).
    held.timer = view.setTimeout(() => release(held), 0);
  };
  const pointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    release(gesture);
    // The Stash preview controller holds this exact native gesture itself and
    // awaits the blur redraw before opening its player on the new mount. A
    // second page hold would defer that redraw until after the player opens.
    if (edits.writable && event.target?.closest?.('[data-cmt-stash] button:is([data-clipopen], [data-footthumb], [data-foottitle])[data-z44-preview-row][data-z44-preview-identity]:not(:disabled):not([data-z44-unwired]):not([data-z44-readonly-content])')) return;
    const stillCredit = !!event.target?.closest?.(".z32-still-credit");
    if (!historyControl(event.target) && !historyControl(document.activeElement) &&
        !wallControl(event.target) && !wallControl(document.activeElement) &&
        !event.target?.closest?.("[data-r32hist-btn]") && !event.target?.closest?.(viewControls) && !event.target?.closest?.("#next-side-panel") &&
        !event.target?.closest?.(".z32-page-capture") && !stillCredit) return;
    gesture = { id: event.pointerId, release: edits.holdBlurRefresh({ stillCredit }) };
  };
  const pointerup = event => {
    if (gesture?.id === event.pointerId) afterGesture(gesture);
  };
  const pointercancel = event => {
    if (gesture?.id === event.pointerId) release(gesture);
  };
  const click = event => {
    if (gesture && (event.pointerId === undefined || event.pointerId === gesture.id)) afterGesture(gesture);
  };
  const focusout = event => {
    if (!(historyControl(event.target) || wallControl(event.target)) ||
        historyControl(event.relatedTarget) || wallControl(event.relatedTarget)) return;
    view.clearTimeout(focusTimer);
    // History can replace its focused control synchronously during render.
    // Check the actual focus after that transfer, not the intermediate body.
    focusTimer = view.setTimeout(() => { void edits.drainBlur(); }, 0);
  };
  const blur = () => release(gesture);
  const listeners = { pointerdown, pointerup, pointercancel, click, focusout };
  for (const [name, listener] of Object.entries(listeners)) document.addEventListener(name, listener, true);
  view.addEventListener("blur", blur);
  return () => {
    for (const [name, listener] of Object.entries(listeners)) document.removeEventListener(name, listener, true);
    view.removeEventListener("blur", blur);
    view.clearTimeout(focusTimer);
    release(gesture);
  };
}

/** Cmd/Ctrl+Z anywhere outside another text field is the script's Undo (r36). */
export function mountUndoKeys(document, edits) {
  const keydown = (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !/^[zZyY]$/u.test(event.key)) return;
    if (document.querySelector?.("#next-presenter-takes") && !edits.writable) return;
    if (!edits.writable && !(event.shiftKey ? edits.state()?.commentRedo : edits.state()?.commentUndo)) return;
    const target = event.target;
    if (target?.closest?.(".yt-editor, .yt-comment-card, [data-acct-settings]") ||
        document.querySelector?.(".yt-personal-settings[open]")) return;
    // The shortlist checkbox saves to script history, just like a sentence button.
    const field = target?.closest?.("input:not(.takes-tick[type=checkbox]), textarea, select") ||
      (target?.isContentEditable && !editableProse(target));
    // The hidden input that holds typing during a remount is the controller's own, not another field.
    if (field && !edits.writingTarget(target)) return;
    event.preventDefault();
    if (document.querySelector?.("[data-z51-reselect-active]")) return;
    // r36: Cmd/Ctrl+Shift+Z is Redo. Ctrl+Y is swallowed so the browser's own redo can't desynchronise a row.
    if (/^[yY]$/u.test(event.key)) return;
    void (event.shiftKey ? edits.redo() : edits.undo("keyboard"));
  };
  // Keep prose focus on a click of Undo: the focus-out remount would replace the button between press and click.
  const pointerdown = (event) => {
    if (edits.writable && editableProse(document.activeElement) && event.target?.closest?.("[data-undo], [data-undomenu]")) event.preventDefault();
  };
  document.addEventListener("keydown", keydown, true);
  document.addEventListener("pointerdown", pointerdown, true);
  return () => {
    document.removeEventListener("keydown", keydown, true);
    document.removeEventListener("pointerdown", pointerdown, true);
  };
}

// Page-owned: the exact source/restore target or temporary input target, never
// unrelated fields. Region teardown does not remove these listeners.
export function mountWritingInput(document, edits) {
  let compositionToken = null, compositionTarget = null, finishedComposition = null;
  const beforeinput = event => {
    const token = edits.writingTarget(event.target);
    if (!token) return;
    event.stopImmediatePropagation();
    if (event.isComposing || compositionToken === token) return;
    event.preventDefault();
    if (finishedComposition?.token === token && event.target === finishedComposition.target &&
        (event.inputType === "insertFromComposition" ||
          event.inputType === "insertText" && event.data === finishedComposition.text)) {
      finishedComposition = null;
      return;
    }
    finishedComposition = null;
    const intent = writingIntent(event);
    if (!intent) return;
    const prose = editableProse(event.target);
    if (prose && event.inputType === "insertReplacementText") {
      const range = inputRange(prose, event);
      const selection = selectionOffsets(prose, document.getSelection());
      if (!range || !selection || range.start !== selection.start || range.end !== selection.end ||
          range.start !== range.end) {
        edits.captureWritingInput(token, { ...intent, kind: "unsupported" });
        return;
      }
    }
    edits.captureWritingInput(token, intent);
  };
  const input = event => {
    if (edits.writingTarget(event.target)) event.stopImmediatePropagation();
  };
  const compositionstart = event => {
    const token = edits.writingTarget(event.target);
    if (!token) return;
    compositionToken = token;
    compositionTarget = event.target;
    finishedComposition = null;
    edits.beginWritingComposition(token);
    event.stopImmediatePropagation();
  };
  const compositionend = event => {
    if (!compositionToken || event.target !== compositionTarget) return;
    const token = compositionToken;
    compositionToken = null;
    compositionTarget = null;
    const committed = { token, target: event.target, text: event.data };
    finishedComposition = committed;
    queueMicrotask(() => { if (finishedComposition === committed) finishedComposition = null; });
    edits.endWritingComposition(token, event.data);
    event.stopImmediatePropagation();
  };
  const keydown = event => {
    const token = edits.writingTarget(event.target);
    if (!token) return;
    if (event.isComposing || compositionToken === token) return;
    finishedComposition = null;
    if (event.key === "Escape" || navigationKeys.has(event.key)) { edits.cancelWriting(); return; }
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const kind = { Tab: "split", Backspace: "backspace", Delete: "delete", Enter: "paragraph" }[event.key];
    if (kind) {
      event.preventDefault(); event.stopImmediatePropagation();
      edits.captureWritingInput(token, { kind });
    }
  };
  const focusin = event => {
    if (edits.pendingWriting() && !edits.writingTarget(event.target)) edits.cancelWriting();
  };
  const pointerdown = () => { if (edits.pendingWriting()) edits.cancelWriting(); };
  const listeners = { beforeinput, input, compositionstart, compositionend, keydown, focusin, pointerdown };
  for (const [name, listener] of Object.entries(listeners)) document.addEventListener(name, listener, true);
  return () => { for (const [name, listener] of Object.entries(listeners)) document.removeEventListener(name, listener, true); };
}
