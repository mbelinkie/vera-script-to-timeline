// DF-50 (#1157): typing and Undo on the rebuilt script, as S03 r29 (carried in r36) does it.
// The browser edits the focused narration natively; each input becomes one
// `edit_narration_text` through the writer's queue. The other regions are not
// touched while a row has focus. When focus leaves the script's text, or on
// Undo outside the mounted text snapshot, redraw from the writer’s document.
import { pasteBlocks, undoTitle } from "./z50-script-writer.js";

export const focusHint = "Return: paragraph · Tab: split row · Esc: leave text";
// Only the transient selected-words controls may defer a typing redraw.
export const selectionControl = target => target?.closest?.("[data-cmt-selbar], [data-z51-selection-menu]");
const navigationKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

const editableProse = (target) => {
  const prose = target?.closest?.("[data-prose]");
  return prose?.isContentEditable ? prose : null;
};

/** The caret's offset in the row's saved text. Caps and other non-text marks have no text. */
export function caretOffset(prose, selection) {
  if (!selection?.rangeCount || !prose.contains(selection.focusNode)) return null;
  const range = prose.ownerDocument.createRange();
  range.selectNodeContents(prose);
  range.setEnd(selection.focusNode, selection.focusOffset);
  return range.toString().length;
}

/** The selection's start and end offsets in the row's saved text. */
function selectionOffsets(prose, selection) {
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!prose.contains(range.commonAncestorContainer)) return null;
  const offset = (node, at) => {
    const before = prose.ownerDocument.createRange();
    before.selectNodeContents(prose);
    before.setEnd(node, at);
    return before.toString().length;
  };
  return { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) };
}

/** Put a collapsed caret at a saved-text offset. */
export function placeCaret(prose, offset) {
  const document = prose.ownerDocument;
  const walker = document.createTreeWalker(prose, 4 /* NodeFilter.SHOW_TEXT */);
  let node, rest = offset, last = null;
  while ((node = walker.nextNode())) {
    last = node;
    if (rest <= node.data.length) break;
    rest -= node.data.length;
  }
  const range = document.createRange();
  if (node) range.setStart(node, rest);
  else if (last) range.setStart(last, last.data.length);
  else range.setStart(prose, 0);
  range.collapse(true);
  const selection = document.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * The page's one edit controller. `remount(document, restore)` redraws every
 * region from a document; `restore()` then returns focus where it belongs.
 */
export function createEdits({ document, status, remount }) {
  let writer = null, typedSinceMount = false, remounting = Promise.resolve();
  const listeners = new Set(), receiptListeners = new Set();
  let receiptSequence = 0;
  const publish = receipt => { for (const listener of receiptListeners) listener(receipt); };
  async function actionReceipt(owner, sequence, result, message) {
    await owner.settled();
    if (owner !== writer || sequence !== receiptSequence) return;
    const state = owner.read();
    if (!result.ok || state.save !== "saved") {
      publish({ kind: "refusal", message: state.message || result.message || "The action could not be completed." });
    } else {
      publish({ kind: "action", message, undoToken: result.undoToken });
    }
  }
  const notify = () => {
    const state = writer?.read();
    // The failed-save look belongs to DF-61; until then the page's live status says it.
    if (state) status.textContent = state.message;
    for (const listener of listeners) listener(state);
  };
  let restoreTyping;
  // Session-only selection survives the writer’s region remount.
  let footage = null, presentationMount = null, presentationOperation = null, presentationDirty = false;
  const sameCard = (a, b) => !!a && !!b && ["kind", "rowId", "placementId", "payloadId"].every(key => a[key] === b[key]);
  const mountedPresentation = () => presentationMount?.selection === footage && footage?.editor
    ? presentationMount : null;
  async function flushPresentation() {
    if (!presentationDirty || presentationOperation) return;
    const owner = writer;
    await owner.settled();
    if (owner === writer && presentationDirty && !presentationOperation && !mountedPresentation())
      return redraw();
  }
  // Keep the actual editor (and its viewport/timeline navigation) mounted for
  // its own trusted saves. The underlying script redraw is owed on close.
  async function ownPresentation(mount, action, desired) {
    if (presentationOperation || !mount || mountedPresentation() !== mount || !mount.begin())
      return { ok: false, message: "Finish the current presentation change first." };
    const owner = writer;
    const operation = { mount };
    presentationOperation = operation;
    let result, retained = false;
    try {
      try { result = await action(owner); }
      catch { result = { ok: false, message: "Presentation change could not be confirmed." }; }
      if (owner !== writer) return result;
      if ((result.ok && result.changed !== false) || result.partial) presentationDirty = true;
      if (mountedPresentation() === mount) retained = await mount.finish(result, desired);
      return result;
    } finally {
      if (presentationOperation === operation) presentationOperation = null;
      if (owner === writer && presentationDirty && (!retained || mountedPresentation() !== mount)) await redraw();
    }
  }
  let pendingBlur = null;
  const blurHolds = new Set();
  const redraw = (focus) => {
    presentationDirty = false;
    pendingBlur = null;
    blurHolds.clear();
    restoreTyping = undefined;
    remounting = remounting.catch(() => undefined).then(() => remount(writer.read().document, () => {
      if (focus?.rowId !== undefined) {
        const prose = document.querySelector(`[data-prose="${CSS.escape(focus.rowId)}"]`);
        if (prose?.isContentEditable) { prose.focus(); placeCaret(prose, focus.offset); return; }
      }
      if (focus?.selector) document.querySelector(focus.selector)?.focus();
    }));
    typedSinceMount = false;
    return remounting;
  };
  // Only the blur refresh waits for a menu gesture. Explicit model redraws
  // supersede it, including a refused edit, and invalidate old mount holds.
  const drainBlur = async () => {
    const pending = pendingBlur;
    if (!pending) return;
    await writer.settled();
    if (pending !== pendingBlur || blurHolds.size || footage || editableProse(document.activeElement) ||
        selectionControl(document.activeElement)) return;
    pendingBlur = null;
    if (typedSinceMount) {
      const focus = pending.focus;
      await redraw(focus?.ifActive && focus.ifActive !== document.activeElement ? null : focus);
    }
  };
  const edits = {
    onTypingUndo(restore) { restoreTyping = restore; },
    attach(next) { receiptSequence += 1; writer = next; notify(); },
    get writable() { return !!writer && writer.read().writable; },
    state: () => writer?.read(),
    captureSelection: target => writer?.captureSelection(target) ?? Promise.resolve(null),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    subscribeReceipt(listener) { receiptListeners.add(listener); return () => receiptListeners.delete(listener); },
    changed: notify,
    get footage() { return footage; },
    closeFootage() {
      footage = null;
      void flushPresentation();
    },
    registerPresentation(selection, lifecycle) {
      const mount = { selection, ...lifecycle };
      presentationMount = mount;
      return () => {
        if (presentationMount !== mount) return;
        presentationMount = null;
        return flushPresentation();
      };
    },
    authoredPresentation(card, projection, authored, label, focus, desired) {
      const mount = mountedPresentation();
      if (!mount || !sameCard(card, mount.selection.card)) return Promise.resolve({ ok: false });
      return ownPresentation(mount, owner => owner.setAuthoredPresentation(card, projection, authored, label, focus), desired);
    },
    async openFootage(card, trim = false) {
      if (!writer || !edits.writable) return;
      footage = { card, trim, editor: false };
      await writer.settled();
      if (footage?.card === card) await redraw();
    },
    presentation: (card, signal) => writer?.presentation(card, signal),
    async togglePresentation(card, projection, enabled, focus) {
      const result = await writer.togglePresentation(card, projection, enabled, focus);
      if (result.ok) await redraw();
      return result;
    },
    async bindFootage(basis, owner, focus) {
      const result = await writer.bindFootage(basis, owner, focus);
      if (result.ok) await redraw();
      return result.ok;
    },
    async trimFootage(basis, command, focus) {
      const result = await writer.trim(basis, command, focus);
      if (result.ok) await redraw();
      return result.ok;
    },
    /** Run one typed change of a row's text through the queue. */
    async type(rowId, before, after) {
      typedSinceMount = true;
      const result = await writer.edit(rowId, before, after, { typing: true });
      const prose = document.querySelector(`[data-prose="${CSS.escape(rowId)}"]`);
      // A refused edit, or one the model saved differently from what the row shows
      // (with nothing typed since), redraws the row from the writer's document.
      const stale = result.ok && prose?.textContent === after && result.row.text !== after;
      if (!result.ok || stale) {
        await writer.settled();
        const offset = prose ? caretOffset(prose, document.getSelection()) : null;
        await redraw({ rowId, offset: stale ? result.caret : offset ?? 0 });
      }
      return result;
    },
    boundary() { writer?.boundary(); },
    settled: () => writer?.settled(),
    /** A mount-owned gesture token; releasing an obsolete token is harmless. */
    holdBlurRefresh() {
      const token = {};
      blurHolds.add(token);
      return (focus) => {
        if (!blurHolds.delete(token)) return;
        if (pendingBlur && focus) pendingBlur.focus = focus;
        return drainBlur();
      };
    },
    /** Focus left the script's text: once the queue settles, redraw the other regions. */
    async leave(focus) {
      if (!writer || !typedSinceMount) return;
      pendingBlur = { focus };
      await drainBlur();
    },
    /** Tab, Backspace at a row's start, or a paste of several rows: redraw and put the caret where r36 does. */
    async structural(rowId, intent) {
      typedSinceMount = true;
      const result = await writer.structural(rowId, intent);
      if (result.ok) await redraw(result.focus);
      return result;
    },
    /** A whole-row action (DF-57): redraw every region, then focus `after`. */
    async action(command, label, { undoFocus = null, after = null } = {}) {
      if (!writer) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.action(command, label, undoFocus);
      if (owner !== writer) return result;
      if (result.ok) await redraw(after);
      const message = command.kind === "stash_rows" && label.startsWith("Stash ")
        ? "Stashed " + label.slice(6) + (owner.read().document.stash?.some(bundle =>
          bundle.id === command.bundleId && bundle.rows?.some(row => command.rowIds.includes(row.id))) ? " as a row." : ".")
        : label + " completed.";
      await actionReceipt(owner, sequence, result, message);
      return result;
    },
    /**
     * DF-52: a dropped or arrow-key bracket move, or DF-51: a visual menu pick, one Undo step named `label`.
     * The page redraws from the writer's document either way, so a refused move
     * puts the bracket back where it was saved.
     */
    async visual(rowId, command, label, focus) {
      if (!writer) return { ok: false };
      // A menu pick is already queued for its own authoritative redraw.
      pendingBlur = null;
      const owner = writer, sequence = ++receiptSequence;
      const result = await owner.visual(rowId, command, label, focus);
      if (owner !== writer) return result;
      await redraw(focus);
      await actionReceipt(owner, sequence, result, label + " completed.");
      return result;
    },
    /** `steps` from the recent-actions menu undoes every action through that one. */
    async undo(from, steps = 1) {
      if (!writer || writer.read().undo.length < steps || presentationOperation) return;
      receiptSequence += 1;
      const mount = mountedPresentation();
      if (mount && writer.presentationHistoryFor?.(mount.selection.card, "undo", steps))
        return ownPresentation(mount, owner => owner.undo(steps, mount.selection.card));
      const result = await writer.undo(steps);
      if (result.ok || result.partial) {
        if (result.ok && from === "keyboard" && typedSinceMount && restoreTyping?.(result)) {
          typedSinceMount = false;
          pendingBlur = null;
          return;
        }
        await redraw(from === "keyboard" ? result.focus
          : { selector: "#next-z11-row2 " + (from === "menu" ? "[data-undomenu]" : "[data-undo]") });
      }
    },
    async undoAction(token) {
      if (!writer || presentationOperation) return { ok: false };
      const owner = writer, sequence = ++receiptSequence;
      const mount = mountedPresentation();
      const owned = mount && owner.presentationHistoryFor?.(mount.selection.card, "undo");
      const result = owned ? await ownPresentation(mount, current => current.undoAction(token))
        : await owner.undoAction(token);
      if (owner !== writer) return result;
      if (result.ok && !owned) await redraw(result.focus);
      await owner.settled();
      if (owner === writer && sequence === receiptSequence) {
        const state = owner.read();
        publish(result.ok && state.save === "saved"
          ? { kind: "ordinary", message: "Action undone." }
          : { kind: "refusal", message: state.message || "This action is no longer the latest action." });
      }
      return result;
    },
    async redo() {
      if (!writer || !writer.read().redo.length || presentationOperation) return;
      receiptSequence += 1;
      const mount = mountedPresentation();
      if (mount && writer.presentationHistoryFor?.(mount.selection.card, "redo"))
        return ownPresentation(mount, owner => owner.redo(mount.selection.card));
      const result = await writer.redo();
      if (result.ok || result.partial) await redraw(result.focus);
    },
  };
  return edits;
}

/** r36's Undo button: real title, enabled state and click. Re-applied after every row 2 render. */
export function decorateUndo(root, edits) {
  const button = root.querySelector("[data-undo]");
  if (!button || !edits.state()) return;
  const state = edits.state();
  const title = undoTitle(state);
  button.removeAttribute("data-z11-unwired");
  button.setAttribute("aria-disabled", state.undo.length && state.writable ? "false" : "true");
  button.setAttribute("title", title);
  button.setAttribute("aria-label", title);
}

/** Native typing in the script's narration rows. */
export function mountTyping(root, edits, footer) {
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
  const note = document.createElement("span");
  note.className = "z50-foot-note";
  // r36 draws each foot note as a styled span around its text's own span.
  note.append(document.createElement("span"));
  note.firstChild.textContent = focusHint;

  const flush = (prose) => {
    const rowId = prose.getAttribute("data-prose");
    const before = typed.get(rowId) ?? prose.getAttribute("data-z50-basis");
    const after = prose.textContent;
    if (before === after) return;
    typed.set(rowId, after);
    void edits.type(rowId, before, after);
  };
  // Insert plain text at the selection ourselves: Chromium ignores execCommand inside beforeinput.
  const insertPlain = (prose, text) => {
    const selection = document.getSelection();
    if (!selection.rangeCount || !prose.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    const range = selection.getRangeAt(0);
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
    flush(prose);
  };
  const beforeinput = (event) => {
    const prose = editableProse(event.target);
    if (!prose) return;
    if (!typed.size && !composing) {
      const walker = document.createTreeWalker(prose, 4 /* SHOW_TEXT */);
      const texts = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push([node, node.data]);
      snapshot = { prose, tree: prose.cloneNode(true), texts };
    }
    const type = event.inputType;
    if (type === "historyUndo" || type === "historyRedo" || type.startsWith("format")) {
      event.preventDefault();
    } else if (type === "insertParagraph" || type === "insertLineBreak") {
      // Return is a paragraph break inside the row: saved text, not a new element.
      event.preventDefault();
      edits.boundary();
      insertPlain(prose, "\n");
    } else if (event.dataTransfer && (type === "insertFromPaste" || type === "insertFromDrop" || type === "insertReplacementText")) {
      // Plain text only; rich formatting is never pasted into the script.
      // A blank line starts a new row (r36 decision 119).
      event.preventDefault();
      edits.boundary();
      const blocks = pasteBlocks(event.dataTransfer.getData("text/plain"));
      const range = selectionOffsets(prose, document.getSelection());
      if (blocks.length > 1 && range) {
        void edits.structural(prose.getAttribute("data-prose"), { kind: "paste", startOffset: range.start, endOffset: range.end, blocks });
      } else if (blocks.length) insertPlain(prose, blocks[0]);
    }
  };
  const input = (event) => {
    const prose = editableProse(event.target);
    if (prose && !composing) flush(prose);
  };
  const compositionstart = () => { composing = true; };
  const compositionend = (event) => {
    composing = false;
    const prose = editableProse(event.target);
    if (prose) flush(prose);
  };
  const keydown = (event) => {
    const prose = editableProse(event.target);
    if (event.defaultPrevented || event.isComposing || composing) return;
    if (prose && event.key === "Escape") { event.preventDefault(); prose.blur(); return; }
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
      void edits.structural(prose.getAttribute("data-prose"), { kind: "split", offset: range.start });
      return;
    }
    if (range && event.key === "Backspace" && range.end === 0) {
      // Backspace at the row's start joins it to the row above as a new paragraph.
      event.preventDefault();
      void edits.structural(prose.getAttribute("data-prose"), { kind: "join" });
      return;
    }
    if (prose && navigationKeys.has(event.key)) edits.boundary();
  };
  const pointerdown = (event) => { if (editableProse(event.target)) edits.boundary(); };
  const focusin = (event) => {
    const prose = editableProse(event.target);
    if (!prose) return;
    if (!prose.hasAttribute("data-z50-basis")) prose.setAttribute("data-z50-basis", prose.textContent);
    footer()?.append(note);
  };
  const focusout = (event) => {
    if (!editableProse(event.target)) return;
    edits.boundary();
    if (editableProse(event.relatedTarget)) return;
    note.remove();
    if (!selectionControl(event.relatedTarget)) void edits.leave(null);
  };
  const listeners = { beforeinput, input, compositionstart, compositionend, keydown, pointerdown, focusin, focusout };
  for (const [name, listener] of Object.entries(listeners)) root.addEventListener(name, listener);
  return () => {
    edits.onTypingUndo(undefined);
    for (const [name, listener] of Object.entries(listeners)) root.removeEventListener(name, listener);
    note.remove();
  };
}

/** Cmd/Ctrl+Z anywhere outside another text field is the script's Undo (r36). */
export function mountUndoKeys(document, edits) {
  const keydown = (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !/^[zZyY]$/u.test(event.key)) return;
    const target = event.target;
    const field = target?.closest?.("input, textarea, select") || (target?.isContentEditable && !editableProse(target));
    if (field) return;
    event.preventDefault();
    // r36: Cmd/Ctrl+Shift+Z is Redo. Ctrl+Y is swallowed so the browser's own redo can't desynchronise a row.
    if (/^[yY]$/u.test(event.key)) return;
    void (event.shiftKey ? edits.redo() : edits.undo("keyboard"));
  };
  document.addEventListener("keydown", keydown, true);
  return () => document.removeEventListener("keydown", keydown, true);
}
