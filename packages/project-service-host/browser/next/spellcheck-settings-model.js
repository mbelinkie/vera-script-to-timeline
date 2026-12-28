import { isProjectDictionaryWord, projectDictionaryWordKey, PROJECT_DICTIONARY_LIMIT } from "../spellcheck-dictionary-key.js";

const alphabetical = new Intl.Collator("en-US", { sensitivity: "base" });
export function dictionaryWords(receipt, projectId) {
  if (receipt?.schemaVersion !== "authoring-project-dictionary/v1" ||
      receipt.projectId !== projectId || !Array.isArray(receipt.words) ||
      receipt.words.length > PROJECT_DICTIONARY_LIMIT || !receipt.words.every(isProjectDictionaryWord)) {
    throw new Error("Invalid dictionary receipt");
  }
  const seen = new Set();
  return receipt.words.filter(word => {
    const key = projectDictionaryWordKey(word);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => alphabetical.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
}

export function dictionaryPath(projectId, word) {
  const base = "/authoring/projects/" + encodeURIComponent(projectId) + "/dictionary";
  if (word === undefined) return base;
  if (!isProjectDictionaryWord(word)) throw new TypeError("Invalid dictionary word");
  return base + "/words/" + encodeURIComponent(word);
}

export function confirmedRemoval(receipt, projectId, requested) {
  return receipt?.projectId === projectId && typeof receipt.changed === "boolean" &&
    isProjectDictionaryWord(receipt.word) && isProjectDictionaryWord(requested) &&
    projectDictionaryWordKey(receipt.word) === projectDictionaryWordKey(requested);
}

const sameHeaders = (a, b) => Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);

/** Page-scoped dictionary, independent of revisioned settings and the editor's checker cache. */
export function createSpellcheckSettings(options, onChanged) {
  const { projectId, request = fetch } = options;
  let role = options.role, archived = options.archived === true, headers = { ...options.headers };
  const lifetime = new AbortController(), listeners = new Set();
  const uncertainRemovals = new Set();
  let generation = 0, pending = false, refreshAfter = false;
  let view = { open: false, phase: "idle", words: [], removing: null, message: "" };
  const writable = () => role === "producer" && !archived && !lifetime.signal.aborted;
  const state = () => ({ ...view, writable: writable() });
  const emit = patch => {
    if (lifetime.signal.aborted) return;
    view = { ...view, ...patch };
    for (const listener of listeners) listener(state());
  };
  const send = async (method, word) => {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]);
    const response = await request(dictionaryPath(projectId, word), {
      method, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { ...headers }, signal,
    });
    if (!response.ok) throw new Error("Dictionary unavailable");
    const receipt = await response.json();
    signal.throwIfAborted();
    return receipt;
  };
  async function reload() {
    if (!view.open || lifetime.signal.aborted) return;
    if (pending) { refreshAfter = true; return; }
    const turn = ++generation;
    emit({ phase: "loading", words: [], message: "", removing: null });
    try {
      const words = dictionaryWords(await send("GET"), projectId);
      if (turn !== generation || !view.open) return;
      if (uncertainRemovals.size) {
        for (const word of words) uncertainRemovals.delete(projectDictionaryWordKey(word));
        const confirmed = uncertainRemovals.size > 0;
        uncertainRemovals.clear();
        if (confirmed) onChanged?.(projectId);
      }
      emit({ phase: "ready", words });
    } catch {
      if (turn === generation && view.open) emit({ phase: "unavailable", message: "Could not load the project dictionary." });
    }
  }
  async function remove(word) {
    if (!writable() || !view.open ||
        pending || view.phase !== "ready" || !isProjectDictionaryWord(word)) return false;
    const key = projectDictionaryWordKey(word);
    const original = view.words.find(value => projectDictionaryWordKey(value) === key);
    if (original === undefined) return false;
    pending = true;
    const turn = ++generation;
    emit({ phase: "saving", removing: original, message: "" });
    let accepted = false;
    try {
      const receipt = await send("DELETE", original);
      accepted = confirmedRemoval(receipt, projectId, original);
    } catch {
      // An ambiguous or failed request cannot justify an optimistic deletion.
    }
    pending = false;
    if (lifetime.signal.aborted) return false;
    const refresh = refreshAfter || turn !== generation;
    refreshAfter = false;
    if (accepted) {
      uncertainRemovals.delete(key);
      onChanged?.(projectId);
    } else {
      // The host may have saved the deletion even if we could not verify the reply.
      uncertainRemovals.add(key);
      if (!refresh && view.open) emit({ phase: "ready", removing: null, message: "Could not confirm removal. Try again." });
    }
    if (accepted || refresh) await reload();
    return accepted;
  }
  return {
    state,
    subscribe(listener) {
      if (lifetime.signal.aborted) return () => {};
      listeners.add(listener); listener(state());
      return () => listeners.delete(listener);
    },
    open() {
      if (lifetime.signal.aborted) return;
      if (view.open) return;
      emit({ open: true });
      return reload();
    },
    close() {
      if (!view.open || lifetime.signal.aborted) return;
      ++generation;
      emit({ open: false, phase: "idle", words: [], removing: null, message: "" });
    },
    reload, remove,
    setAccess(next) {
      const nextArchived = next.archived === true;
      if (lifetime.signal.aborted || (role === next.role && archived === nextArchived && sameHeaders(headers, next.headers))) return;
      role = next.role; archived = nextArchived; headers = { ...next.headers };
      ++generation;
      emit({ phase: view.open ? "loading" : "idle", words: [], removing: null, message: "" });
      return reload();
    },
    dispose() {
      ++generation;
      lifetime.abort();
      listeners.clear();
    },
  };
}
