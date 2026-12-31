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
export function waitingEdits(projectId, actorId, storage = globalThis.localStorage) {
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
  const left = note("leftEdits"), told = note("othersEdits");
  let wroteExit = false;
  const exitKey = `vera.authoring.exit.${projectId}.${actorId}`;
  const save = record => next(() => inStore("readwrite", store => store.put({ ...record, stamp: crypto.randomUUID(), projectId, actorId })));
  return {
    save,
    // A reload cannot wait for IndexedDB. This tab carries the same Yjs IDs
    // across navigation, so a lost acknowledgement cannot duplicate typing.
    saveOnExit({ update, ...record }) {
      try {
        const bytes = btoa(Array.from(update, byte => String.fromCharCode(byte)).join(""));
        sessionStorage.setItem(exitKey, JSON.stringify({ ...record, bytes }));
        wroteExit = true;
      } catch { /* Browser storage unavailable. The last durable copy still stands. */ }
    },
    clearExit() {
      if (!wroteExit) return;
      try { sessionStorage.removeItem(exitKey); wroteExit = false; } catch { /* Replay is idempotent. */ }
    },
    /** Replace the replayable update only if another tab has not written a newer one. */
    markUnapplied(record, outcome) {
      const marker = { projectId, actorId, id: record.id, stamp: crypto.randomUUID(), items: [], counted: false, unapplied: outcome };
      return next(() => inStore("readwrite", store => {
        const request = store.get([projectId, actorId, record.id]);
        request.onsuccess = () => {
          if (request.result?.stamp === record.stamp) store.put(marker);
        };
      })).then(() => marker);
    },
    remove,
    /** This account's own, except what it has already chosen to leave behind. */
    async load() {
      try {
        const raw = sessionStorage.getItem(exitKey);
        if (raw) {
          const { bytes, ...record } = JSON.parse(raw);
          await save({ ...record, update: Uint8Array.from(atob(bytes), char => char.charCodeAt(0)) });
          if (sessionStorage.getItem(exitKey) === raw) sessionStorage.removeItem(exitKey);
        }
      } catch { /* Keep reading durable edits if tab storage is unavailable. */ }
      const gone = left.read();
      if (gone.length) { await remove(gone); left.write([]); }
      return next(() => inStore("readonly", store => store.getAll(startingWith([projectId, actorId]))));
    },
    /** The page is closing after its own warning. Nothing asynchronous would finish, so this is noted for `load`. */
    leaveBehind(ids) { if (ids.length) left.write([...new Set([...left.read(), ...ids])]); },
    /** Whether another account's edits wait here that this one has not been told about; `seen` is for once it has. */
    async others() {
      const keys = await next(() => inStore("readonly", store => store.getAllKeys(startingWith([projectId]))));
      const ids = keys.filter(([, owner]) => owner !== actorId).map(([, , id]) => id), known = told.read();
      return ids.every(id => known.includes(id)) ? null : { seen: () => told.write(ids) };
    },
  };
}
