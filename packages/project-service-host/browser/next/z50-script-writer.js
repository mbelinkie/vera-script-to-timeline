// DF-50 (#1157): typing and Undo on /next/. The same local-mode write path the
// classic editor uses (browser/app.js applyBrowserCommand, saveDocument, undo):
// each edit is an `edit_narration_text` command applied by POST /authoring/command,
// then one save queue PUTs the whole document with its expected revision. Undo
// is a stack of exact earlier documents, saved again the same way. Consecutive
// typing in one row joins one Undo step, as the classic editor groups it.
// Slice 2: Tab splits, Backspace at a row's start joins, a pasted blank line
// starts a new row (split_row, join_rows, create_row), and Redo and Undo through
// an older action follow r36's undoThrough and redo.

import { planCardMove, resolveMoveCard, resolveLibraryCard, resolveWordDrop, resolveUnattachedDrop } from "./z53-card-drag-model.js";
import { captureSelection, selectionAction } from "./z51-selection-model.js";

const typingWindowMs = 1000;
// Tokens must not collide even if a different writer is attached in this page.
let historyEpoch = 0;
const failedSave = "Couldn’t save the script. Your unsaved changes are still here.";
const conflictSave = "A newer script was saved elsewhere. Your unsaved changes are still here. Reload to see it.";

// Diff two texts, widened to whole UTF-16 scalars (classic narration-editor changedRange).
export function textEdit(before, after) {
  if (before === after) return null;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  const split = (text, offset) => offset > 0 && offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]);
  if (split(before, start) || split(after, start)) start -= 1;
  if (split(before, oldEnd)) oldEnd += 1;
  if (split(after, newEnd)) newEnd += 1;
  return { startOffset: start, endOffset: oldEnd, insertedText: after.slice(start, newEnd) };
}

// r36's Undo title (undoTitle in S03 Integrated Authoring r36).
export function undoTitle(state) {
  const top = state.undo.at(-1);
  return top ? "Undo " + top.label + " (Cmd/Ctrl+Z)" : "Nothing to undo in this session";
}

/** r36 r12Paste: plain text, blank lines start rows, one line break is a paragraph break. */
export function pasteBlocks(text) {
  return text.replace(/\r\n?|[\u2028\u2029]/gu, "\n").replace(/[ \t]+$/gmu, "").trim().split(/\n[ \t]*\n+/u)
    .map(block => block.split("\n").map(line => line.replace(/\s+/gu, " ").trim()).filter(Boolean).join("\n"))
    .filter(Boolean);
}

// The smallest valid empty row (classic rows-editor createBlankNarrationRow), and
// the gap after or before a row inside its section (rows-editor rowGaps).
function blankRow(id, newId) {
  return { type: "narration", id, orderKey: `row-${id}`, text: "", tokens: [],
    primaryVisualSequence: { id: newId(), version: 1, slots: [{ id: newId(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}
function gapBeside(blocks, rowId, after) {
  let sectionId = null, rows = [];
  for (const block of [...blocks, { type: "section" }]) {
    if (block.type !== "section") { rows.push(block); continue; }
    const at = rows.findIndex(item => item.id === rowId);
    if (at >= 0) {
      const index = after ? at + 1 : at;
      return { sectionId, afterRowId: rows[index - 1]?.id ?? null, beforeRowId: rows[index]?.id ?? null };
    }
    sectionId = block.id ?? null;
    rows = [];
  }
  return null;
}

export function createScriptWriter({ projectId, head, headers, request = fetch, onChange = () => {},
  now = () => Date.now(), newId = () => crypto.randomUUID(), libraryCatalog = () => null }) {
  let document = head.document, revision = head.revision, digest = head.digest;
  let queue = Promise.resolve(), pending, nonTypingGeneration = 0;
  const queuedEdits = new Map();
  let saving = null, dirty = false, failure = null, refusal = "";
  let group = null, undoEpoch = ++historyEpoch;
  const historyChanged = () => { undoEpoch = ++historyEpoch; };
  const undo = [], redo = [];
  const send = (path, method, body) => request(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  const read = () => ({
    document, revision, digest, undoEpoch, undo: undo.map(({ label }) => ({ label })), redo: redo.map(({ label }) => ({ label })),
    save: failure ?? (saving || dirty || pending ? "saving" : "saved"),
    message: failure === "conflict" ? conflictSave : failure === "failed" ? failedSave : refusal,
    writable: failure !== "conflict",
  });
  const changed = () => onChange(read());
  const applyDocument = async (path, body) => {
    const response = await send(path, "POST", body);
    const result = await response.json();
    if (!response.ok || !result?.ok || result.document?.projectId !== projectId) throw new Error(result?.diagnostics?.[0]?.message || result?.error);
    return result.document;
  };
  const apply = (current, command, extra = {}) => applyDocument("/authoring/command", { document: current, command, ...extra });
  const commit = (entry, next) => {
    undo.push(entry);
    historyChanged();
    redo.length = 0;
    document = next;
    dirty = true;
    void save();
  };
  // Undo and Redo both swap the current document for a saved one and push it the other way.
  const swap = (from, to, index) => {
    const entry = from[index];
    from.splice(index);
    historyChanged();
    to.push({ document, label: entry.label, focus: entry.focus });
    document = entry.document;
    group = null;
    dirty = true;
    void save();
    return { ok: true, document, focus: entry.focus };
  };
  const blockOf = (id) => document.activeDraft.blocks.find(block => block.id === id);

  function save() {
    if (saving || failure === "conflict" || (!dirty && !pending)) return saving ?? Promise.resolve();
    if (!pending) {
      pending = { expectedRevision: revision, clientMutationId: newId(), document };
      dirty = false;
    }
    saving = (async () => {
      try {
        const response = await send(`/authoring/projects/${projectId}/document`, "PUT", pending);
        if (response.status === 409) { failure = "conflict"; return; }
        const receipt = response.ok ? await response.json() : null;
        if (!Number.isSafeInteger(receipt?.revision) || typeof receipt.digest !== "string") { failure = "failed"; return; }
        revision = receipt.revision;
        digest = receipt.digest;
        pending = undefined;
        failure = null;
      } catch {
        failure = "failed";
      } finally {
        saving = null;
        changed();
      }
      if (dirty && !failure) await save();
    })();
    changed();
    return saving;
  }

  const run = (task, isEdit = false) => {
    if (!isEdit) nonTypingGeneration++;
    const result = queue.then(task);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    read,
    /** Typed text replaces `before` with `after` in one narration row. */
    edit(rowId, before, after, { typing = false } = {}) {
      const at = now();
      const result = run(async () => {
        refusal = "";
        const block = blockOf(rowId);
        const edit = textEdit(before, after);
        // edit_narration_text takes only active ordinary narration rows.
        const typable = block?.type === "narration" && block.state === "active" && block.plainDirection !== true;
        if (failure === "conflict" || !typable || block.text !== before || !edit) {
          return { ok: false, message: failure === "conflict" ? conflictSave : "This text changed before the edit was saved." };
        }
        const command = { kind: "edit_narration_text", rowId, ...edit, editId: newId() };
        let next;
        try {
          next = await apply(document, command);
        } catch (error) {
          group = null;
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        // Classic grouping: short inserts at the caret, or deletes at the same
        // point, within a second of the last one in the same row.
        const kind = typing && edit.startOffset === edit.endOffset && edit.insertedText.length <= 2 && !edit.insertedText.includes("\n") ? "insert"
          : typing && !edit.insertedText && edit.endOffset - edit.startOffset <= 2 ? "delete" : null;
        const adjacent = kind === "insert" ? group?.end === edit.startOffset
          : group?.start === edit.startOffset || group?.start === edit.endOffset;
        const merge = !!(kind && group && group.kind === kind && group.rowId === rowId && adjacent && at - group.at <= typingWindowMs);
        // r36's labels: a paragraph break on its own is named as one.
        const removed = before.slice(edit.startOffset, edit.endOffset);
        const label = edit.insertedText === "\n" && !removed ? "Paragraph break"
          : removed === "\n" && !edit.insertedText ? "Remove paragraph break" : "Edit narration";
        if (merge) { historyChanged(); document = next; dirty = true; void save(); }
        else commit({ document, label, focus: { rowId, offset: edit.startOffset } }, next);
        group = kind ? { kind, rowId, start: edit.startOffset, end: edit.startOffset + edit.insertedText.length, at } : null;
        const row = blockOf(rowId);
        return { ok: true, row, caret: Math.min(edit.startOffset + edit.insertedText.length, row.text?.length ?? 0) };
      }, true);
      const record = { after, result, generation: nonTypingGeneration };
      queuedEdits.set(rowId, record);
      const clear = () => { if (queuedEdits.get(rowId) === record) queuedEdits.delete(rowId); };
      void result.then(clear, clear);
      return result;
    },
    /**
     * Freeze authoritative selection identity now. For optimistic text, wait
     * only for the already queued matching narration edit, not arbitrary future
     * changes. Never form an actionable menu from uncommitted token identities.
     */
    captureSelection(target) {
      if (!target || failure === "conflict") return Promise.resolve(null);
      const copy = { rowId: target.rowId, text: target.text, selection: { ...target.selection } };
      const edit = queuedEdits.get(copy.rowId);
      if (!edit) return Promise.resolve(captureSelection(document, copy));
      if (edit.generation !== nonTypingGeneration || edit.after !== copy.text) {
        return Promise.resolve(null);
      }
      const documentId = document.id;
      return edit.result.then(result => result.ok && result.row === blockOf(copy.rowId) &&
        document.id === documentId && failure !== "conflict" && edit.generation === nonTypingGeneration &&
        !queuedEdits.has(copy.rowId) ? captureSelection(document, copy) : null, () => null);
    },
    /**
     * Tab (`split` at a caret offset), Backspace at a row's start (`join`), or a
     * paste of several blocks (`paste`). Resolves where the caret goes next.
     */
    structural(rowId, intent) {
      return run(async () => {
        group = null;
        refusal = "";
        const before = document, row = blockOf(rowId), top = undo.at(-1);
        if (failure === "conflict") return { ok: false, message: conflictSave };
        if (row?.type !== "narration") return { ok: false, message: "This row changed before the edit was saved." };
        // r36 decision 124: Backspace straight after a Tab split puts the row back exactly.
        if (intent.kind === "join" && top?.split?.rowId === rowId && top.split.after === document) {
          undo.pop();
          historyChanged();
          document = top.document;
          dirty = true;
          void save();
          changed();
          return { ok: true, focus: top.focus };
        }
        let next, label, focus, split;
        try {
          if (intent.kind === "split") {
            const index = row.tokens.findIndex(token => token.endOffset > intent.offset);
            const newRowId = newId();
            if (index > 0) {
              next = await apply(document, { kind: "split_row", rowId, newRowId, at: { beforeTokenId: row.tokens[index].id } });
              label = "Split into new row";
              split = { rowId: newRowId };
              focus = { rowId: newRowId, offset: 0 };
            } else {
              // No words on one side: that is Add row, as in r36 and the classic editor.
              const after = index < 0;
              next = await apply(document, { kind: "create_row", row: blankRow(newRowId, newId),
                destination: gapBeside(document.activeDraft.blocks, rowId, after) });
              label = "Add row";
              focus = after ? { rowId: newRowId, offset: 0 } : { rowId, offset: 0 };
            }
          } else if (intent.kind === "join") {
            const blocks = document.activeDraft.blocks, above = blocks[blocks.findIndex(block => block.id === rowId) - 1];
            next = await apply(document, { kind: "join_rows", rowId, direction: "previous", words: null });
            const joined = next.activeDraft.blocks.find(block => block.id === above?.id);
            label = "Join to previous row";
            focus = { rowId: joined?.id, offset: Math.max(0, (joined?.text.length ?? 0) - row.text.length) };
          } else {
            // Classic applyPlainPaste: one edit, then split at each blank line with the model's own tokens.
            const { startOffset, endOffset, blocks } = intent, inserted = blocks.join("\n\n");
            next = await apply(document, { kind: "edit_narration_text", rowId, startOffset, endOffset, insertedText: inserted, editId: newId() });
            let current = rowId, cut = startOffset, caret = startOffset + inserted.length, rows = 1;
            for (const block of blocks.slice(0, -1)) {
              cut += block.length;
              const source = next.activeDraft.blocks.find(item => item.id === current);
              const token = source?.tokens.find(item => item.startOffset >= cut + 2);
              if (!token || !source.tokens.some(item => item.endOffset <= cut)) { cut += 2; continue; }
              const newRowId = newId();
              next = await apply(next, { kind: "split_row", rowId: current, newRowId, at: { beforeTokenId: token.id } });
              const created = next.activeDraft.blocks.find(item => item.id === newRowId);
              const removed = source.text.length - created.text.length;
              cut -= removed - 2;
              caret -= removed;
              current = newRowId;
              rows += 1;
            }
            label = rows > 1 ? "Paste as " + rows + " rows" : "Edit narration";
            focus = { rowId: current, offset: caret };
          }
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        commit({ document: before, label, focus: intent.kind === "join" ? { rowId, offset: 0 } : { rowId, offset: intent.offset ?? intent.startOffset },
          ...(split ? { split: { ...split, after: next } } : {}) }, next);
        changed();
        return { ok: true, focus };
      });
    },
    /**
     * One whole-row action from a menu (DF-57's Stash): the model's own command,
     * saved as one Undo step named `label`. Undo returns focus to `focus`.
     */
    action(command, label, focus) {
      return run(async () => {
        group = null;
        refusal = "";
        if (failure === "conflict") return { ok: false, message: conflictSave };
        let next;
        try {
          next = await apply(document, command);
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        commit({ document, label, focus }, next);
        changed();
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /**
     * One visual command as one Undo step named `label`: DF-52's bracket drag
     * (set_visual_range) and DF-51's menus (change type, delete, add). The host
     * checks a visual command against its row's sequence version and a row command
     * (no blockId) against the script's row-edit revision (classic applyBrowserCommand).
     */
    visual(rowId, command, label, focus) {
      // The menu submits an immutable selection intent, not pre-resolved token
      // IDs. Copy its inputs before entering the queue, including the range.
      const selected = command?.kind === "selected_words_visual";
      const type = selected ? command.type : null;
      const snapshot = selected && command.snapshot ? { ...command.snapshot, selection: { ...command.snapshot.selection } } : null;
      return run(async () => {
        group = null;
        refusal = "";
        if (failure === "conflict") return { ok: false, message: conflictSave };
        if (selected || command?.kind === "add_visual_on_selection") {
          const picked = selected && snapshot?.rowId === rowId ? selectionAction(type, document, snapshot, newId) : null;
          if (!picked) {
            refusal = "These selected words changed before the edit was saved.";
            changed();
            return { ok: false, message: refusal };
          }
          ({ command, label } = picked);
        }
        const row = blockOf(rowId), rowCommand = command.blockId === undefined;
        if (!row || (!rowCommand && (row.type !== "narration" || !Number.isSafeInteger(row.primaryVisualSequence?.version)))) {
          return { ok: false, message: "This row changed before the edit was saved." };
        }
        let next;
        try {
          // As the classic editor sends it: the version the edit was made on.
          next = await apply(document, command, rowCommand ? { expectedRowEditRevision: document.rowEditRevision ?? 0 }
            : { expectedSequenceVersion: row.primaryVisualSequence.version });
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        commit({ document, label, focus }, next);
        changed();
        return { ok: true, focus, undoToken: undoEpoch };
      });
    },
    /**
     * DF-53: a released card gesture, not a renderer command. Resolve the frozen
     * source and destination against the latest queued model. Library sources
     * are copies; the host independently authorizes and pins the exact clip.
     */
    drag(intent, focus = null) {
      return run(async () => {
        group = null;
        refusal = "";
        // A previous PUT can discover a storage conflict while this drop waits.
        // Do not send another command until that outcome is known.
        while (saving) await saving;
        const refuse = (message) => {
          refusal = message;
          changed();
          return { ok: false, message };
        };
        if (failure === "conflict") return refuse(conflictSave);
        const before = document;
        let next, label;
        try {
          if (intent?.kind === "move") {
            const command = planCardMove(before, intent.source, intent.target,
              { beforePayloadId: intent.beforePayloadId ?? null, newId });
            if (!command) return refuse("The card drop is no longer valid or would not change the script.");
            const extra = command.blockId === undefined
              ? { expectedRowEditRevision: before.rowEditRevision ?? 0 }
              : { expectedSequenceVersion: intent.source.sequenceVersion };
            next = await apply(before, command, extra);
            label = command.kind === "reorder_visual_only" ? "Reorder cards" : "Move card";
          } else if (intent?.kind === "attach") {
            const row = resolveMoveCard(before, intent.source);
            const placement = resolveWordDrop(before, intent.target);
            if (!row || intent.source.occurrence !== "waiting" || placement?.rowId !== row.id) {
              return refuse("The visual or selected words changed. Choose them again.");
            }
            next = await apply(before, { kind: "attach_visual_to_words", blockId: row.id,
              slotId: intent.source.slotId, startTokenId: placement.startTokenId, endTokenId: placement.endTokenId },
              { expectedSequenceVersion: intent.source.sequenceVersion });
            label = "Attach visual to words";
          } else if (intent?.kind === "library-selected" || intent?.kind === "library-unattached") {
            const identity = resolveLibraryCard(before, libraryCatalog(), intent.source);
            const placement = intent.kind === "library-selected"
              ? resolveWordDrop(before, intent.target) : resolveUnattachedDrop(before, intent.target);
            if (!identity || !placement) return refuse("The footage or drop target changed. Choose it again.");
            next = await applyDocument("/authoring/research-insert", {
              timelineProjectId: projectId, document: before, expectedDocumentRevision: before.rowEditRevision ?? 0,
              ...identity, placement,
            });
            if (!resolveLibraryCard(before, libraryCatalog(), intent.source)) {
              return refuse("The footage changed before it was inserted. Choose it again.");
            }
            label = "Add footage";
          } else {
            return refuse("Card drop cancelled.");
          }
          if (next.id !== before.id || JSON.stringify(next) === JSON.stringify(before)) {
            return refuse("The drop did not change the open script.");
          }
        } catch (error) {
          return refuse(error.message || "Card drop could not be applied.");
        }
        commit({ document: before, label, focus }, next);
        changed();
        return { ok: true, focus };
      });
    },
    /** Undo the newest action, or (from the recent-actions menu) every action through the `steps`-th newest. */
    undo(steps = 1) {
      return run(async () => {
        const index = undo.length - steps;
        if (index < 0 || steps < 1 || failure === "conflict") return { ok: false };
        // r36 undoThrough: one Redo step returns to now, named for the action picked.
        return swap(undo, redo, index);
      });
    },
    // A receipt targets only the action that was newest when it was issued.
    undoAction(token) {
      return run(async () => {
        if (!Number.isSafeInteger(token) || token !== undoEpoch || !undo.length || failure === "conflict") return { ok: false };
        return swap(undo, redo, undo.length - 1);
      });
    },
    redo() {
      return run(async () => {
        if (!redo.length || failure === "conflict") return { ok: false };
        return swap(redo, undo, redo.length - 1);
      });
    },
    /** A typing boundary (focus left the row, or the caret moved by hand). */
    boundary() { group = null; },
    retry() {
      if (failure !== "failed") return Promise.resolve();
      failure = null;
      return save();
    },
    /** Resolves once every queued edit has run and no save is in flight. */
    async settled() {
      for (;;) {
        const tail = queue;
        await tail;
        if (saving) await saving;
        if (tail === queue && !saving) return;
      }
    },
  };
}
