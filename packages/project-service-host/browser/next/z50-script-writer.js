// DF-50 (#1157): typing and Undo on /next/. The same local-mode write path the
// classic editor uses (browser/app.js applyBrowserCommand, saveDocument, undo):
// each edit is an `edit_narration_text` command applied by POST /authoring/command,
// then one save queue PUTs the whole document with its expected revision. Undo
// is a stack of exact earlier documents, saved again the same way. Consecutive
// typing in one row joins one Undo step, as the classic editor groups it.

const typingWindowMs = 1000;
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

export function createScriptWriter({ projectId, head, headers, request = fetch, onChange = () => {},
  now = () => Date.now(), newId = () => crypto.randomUUID() }) {
  let document = head.document, revision = head.revision, digest = head.digest;
  let queue = Promise.resolve(), pending;
  let saving = null, dirty = false, failure = null, refusal = "";
  let group = null;
  const undo = [];
  const send = (path, method, body) => request(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  const read = () => ({
    document, revision, digest, undo: undo.map(({ label }) => ({ label })),
    save: failure ?? (saving || dirty || pending ? "saving" : "saved"),
    message: failure === "conflict" ? conflictSave : failure === "failed" ? failedSave : refusal,
    writable: failure !== "conflict",
  });
  const changed = () => onChange(read());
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

  const run = (task) => {
    const result = queue.then(task);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    read,
    /** Typed text replaces `before` with `after` in one narration row. */
    edit(rowId, before, after, { typing = false } = {}) {
      const at = now();
      return run(async () => {
        refusal = "";
        const block = blockOf(rowId);
        const edit = textEdit(before, after);
        // edit_narration_text takes only active ordinary narration rows.
        const typable = block?.type === "narration" && block.state === "active" && block.plainDirection !== true;
        if (failure === "conflict" || !typable || block.text !== before || !edit) {
          return { ok: false, message: failure === "conflict" ? conflictSave : "This text changed before the edit was saved." };
        }
        const command = { kind: "edit_narration_text", rowId, ...edit, editId: newId() };
        let result;
        try {
          const response = await send("/authoring/command", "POST", { document, command });
          result = await response.json();
          if (!response.ok || !result?.ok || result.document?.projectId !== projectId) throw new Error(result?.diagnostics?.[0]?.message);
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
        if (!merge) undo.push({ document, label, focus: { rowId, offset: edit.startOffset } });
        group = kind ? { kind, rowId, start: edit.startOffset, end: edit.startOffset + edit.insertedText.length, at } : null;
        document = result.document;
        dirty = true;
        void save();
        const row = blockOf(rowId);
        return { ok: true, row, caret: Math.min(edit.startOffset + edit.insertedText.length, row.text?.length ?? 0) };
      });
    },
    undo() {
      return run(async () => {
        group = null;
        const entry = undo.at(-1);
        if (!entry || failure === "conflict") return { ok: false };
        undo.pop();
        document = entry.document;
        dirty = true;
        void save();
        return { ok: true, document, focus: entry.focus };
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
