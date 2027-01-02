// #1184: edits the host has not confirmed, kept in this browser for the account that made them.
// They outlive the page, so they can go through after signing in again. Another account signed in
// here learns only that some exist: its page asks for their keys and never reads their words.
const database = "vera-authoring-waiting-edits";

async function inStore(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("edits", { keyPath: ["projectId", "actorId", "id"] }); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("edits", mode, { durability: "strict" });
      const request = operation(transaction.objectStore("edits"));
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve(request?.result);
    });
  } finally { db.close(); }
}
// Every key that starts with these parts: an array sorts after any string.
const startingWith = parts => IDBKeyRange.bound(parts, [...parts, []]);

/**
 * A record holds a replayable update, words to copy, or an unapplied notice awaiting dismissal.
 */
export function waitingEdits(projectId, actorId, documentId, storage = globalThis.localStorage) {
  // One at a time, so that a save cannot land after the removal that follows it.
  let last = Promise.resolve();
  const next = work => { const done = last.then(work); last = done.catch(() => {}); return done; };
  /** Each is an ID, or a loaded record: that one goes only while it is as it was loaded, since the
   * page that wrote it may still be open and have added to it. */
  const remove = ids => next(() => inStore("readwrite", store => {
    for (const each of ids) {
      if (typeof each === "string") { store.delete([projectId, actorId, each]); continue; }
      const key = [projectId, actorId, each.id], now = store.get(key);
      now.onsuccess = () => { if (now.result?.stamp === each.stamp) store.delete(key); };
    }
  }));
  const note = name => {
    const key = `vera.authoring.${name}.${projectId}.${actorId}`;
    return {
      read() { try { return JSON.parse(storage.getItem(key)) ?? []; } catch { return []; } },
      write(ids) { try { if (ids.length) storage.setItem(key, JSON.stringify(ids)); else storage.removeItem(key); } catch { /* Said again next time. */ } },
    };
  };
  // Older leftEdits markers also included uncopied words on navigation.
  const copied = note("copiedEdits"), told = note("othersEdits");
  let wroteExit = false;
  const exitKey = `vera.authoring.exit.${projectId}.${actorId}`;
  const refusedKey = exitKey + "." + documentId;

  const save = record => next(() => inStore("readwrite", store => store.put({ ...record, documentId, stamp: crypto.randomUUID(), projectId, actorId })));
  return {
    save,
    // Refused input has no Yjs update. Mirror the latest version synchronously
    // until its IndexedDB transaction commits, even on an immediate reload.
    saveRefused(record) {
      const raw = JSON.stringify(record);
      try { sessionStorage.setItem(refusedKey, raw); } catch { /* Still try IndexedDB. */ }
      return save(record).then(() => {
        if (sessionStorage.getItem(refusedKey) === raw) sessionStorage.removeItem(refusedKey);
      });
    },
    /** These words are in the script now, or given up. */
    dropRefused(id) {
      try { sessionStorage.removeItem(refusedKey); } catch { /* Offered once more at worst. */ }
      return remove([id]);
    },
    // A reload cannot wait for IndexedDB. This tab carries the same Yjs IDs
    // across navigation, so a lost acknowledgement cannot duplicate typing.
    saveOnExit({ update, ...record }) {
      try {
        const bytes = btoa(Array.from(update, byte => String.fromCharCode(byte)).join(""));
        sessionStorage.setItem(exitKey, JSON.stringify({ ...record, documentId, bytes }));
        wroteExit = true;
      } catch { /* Browser storage unavailable. The last durable copy still stands. */ }
    },
    clearExit() {
      if (!wroteExit) return;
      try { sessionStorage.removeItem(exitKey); wroteExit = false; } catch { /* Replay is idempotent. */ }
    },
    /** Replace the replayable update only if another tab has not written a newer one. */
    markUnapplied(record, outcome) {
      const marker = { projectId, actorId, documentId, id: record.id, stamp: crypto.randomUUID(), items: [], counted: false, unapplied: outcome };
      return next(() => inStore("readwrite", store => {
        const request = store.get([projectId, actorId, record.id]);
        request.onsuccess = () => {
          if (request.result?.stamp === record.stamp) store.put(marker);
        };
      })).then(() => marker);
    },
    remove,
    /** This account's own, except what it has already copied. */
    async load() {
      try {
        const raw = sessionStorage.getItem(refusedKey);
        if (raw) await this.saveRefused(JSON.parse(raw));
      } catch { /* Keep reading durable edits if tab storage is unavailable. */ }
      try {
        const raw = sessionStorage.getItem(exitKey);
        if (raw) {
          const { bytes, ...record } = JSON.parse(raw);
          if (!record.documentId || record.documentId === documentId) {
            await save({ ...record, update: Uint8Array.from(atob(bytes), char => char.charCodeAt(0)) });
            if (sessionStorage.getItem(exitKey) === raw) sessionStorage.removeItem(exitKey);
          }
        }
      } catch { /* Keep reading durable edits if tab storage is unavailable. */ }
      const gone = copied.read();
      if (gone.length) { await remove(gone); copied.write([]); }
      const records = await next(() => inStore("readonly", store => store.getAll(startingWith([projectId, actorId]))));
      return records.filter(record => !record.documentId || record.documentId === documentId);
    },
    /** A reload can interrupt the IndexedDB deletion after a full copy. */
    markCopied(ids) { if (ids.length) copied.write([...new Set([...copied.read(), ...ids])]); },
    /** Whether another account's edits wait here that this one has not been told about; `seen` is for once it has. */
    async others() {
      const keys = await next(() => inStore("readonly", store => store.getAllKeys(startingWith([projectId]))));
      const ids = keys.filter(([, owner]) => owner !== actorId).map(([, , id]) => id), known = told.read();
      return ids.every(id => known.includes(id)) ? null : { seen: () => told.write(ids) };
    },
  };
}

// #2503: words refused before they became an edit cannot be replayed. Keep
// each visit separate so another tab can add to its own copy independently.
export function keepRefusedInput(document, edits, kept, copyIds = new Set()) {
  const earlier = [];
  let current, refused = "", draft = "";
  const words = () => [refused, draft].filter(Boolean);
  const keep = () => {
    if (!words().length) {
      if (current) void kept.dropRefused(current.id).catch(() => {});
      current = null;
      return;
    }
    current = { id: current?.id ?? crypto.randomUUID(), refused: true, copyOnly: true, counted: true,
      items: words().map(text => ({ text })) };
    void kept.saveRefused(current).catch(() => {});
  };
  edits.onRefused?.(text => { refused = text; keep(); });
  const ids = () => [...copyIds, ...earlier, ...(current ? [current.id] : [])];
  document.addEventListener("copy", event => {
    const words = edits.retainedText(), selection = document.getSelection();
    const strip = document.getElementById("next-status");
    if (!event.isTrusted || !words || !selection?.rangeCount || !strip?.contains(selection.anchorNode) ||
        !strip.contains(selection.focusNode) || !selection.toString().endsWith(words)) return;
    const range = selection.getRangeAt(0);
    if (range.endContainer !== strip.lastChild || range.endOffset !== strip.lastChild.length) {
      if (range.endContainer !== strip || range.endOffset !== strip.childNodes.length) return;
    }
    // Let native copy finish. A partial selection must leave the draft alone.
    setTimeout(() => {
      if (event.defaultPrevented || words !== edits.retainedText()) return;
      const copied = ids();
      kept.markCopied(copied);
      void kept.remove(copied).catch(() => {});
      copyIds.clear();
      earlier.length = 0;
      current = null;
      edits.dropRetained();
      refused = "";
      // Not in the line they copied.
      if (draft) keep();
    }, 0);
  });
  return {
    ids,
    /** #2604: a row's words held for the recorded-sentence question are only on this page. */
    hold(text) {
      if (text === draft) return;
      draft = text;
      keep();
    },
    /** Everything here that is in no script, for a page about to be given up. */
    words: () => [edits.retainedText(), draft].filter(Boolean),
    show(records) {
      for (const record of records) if (record.refused) {
        earlier.push({ id: record.id, stamp: record.stamp });
        for (const { text } of record.items) edits.retain(text, true);
      }
    },
  };
}
