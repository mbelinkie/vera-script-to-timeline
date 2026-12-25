import { spellingTokens, sessionWordKey } from "./spellcheck-core.js";
import { projectDictionaryWordKey, PROJECT_DICTIONARY_LIMIT } from "./spellcheck-dictionary-key.js";
import { getSpellcheckEnabled, subscribeSpellcheckPreference } from "./spellcheck-preference.js";
import { createInputMirror } from "./spellcheck-input.js";

const selector = "[data-vera-spelling]";
const name = "vera-spelling";
const key = word => { try { return projectDictionaryWordKey(word); } catch { return null; } };
export function dictionaryKeys(receipt, projectId) {
  if (receipt?.schemaVersion !== "authoring-project-dictionary/v1" || receipt.projectId !== projectId ||
      !Array.isArray(receipt.words) || receipt.words.length > PROJECT_DICTIONARY_LIMIT) return null;
  const keys = receipt.words.map(key);
  return keys.includes(null) ? null : new Set(keys);
}

// Map UTF-16 offsets across the real text nodes, including words split by styling.
export function textRanges(root) {
  const document = root.ownerDocument, walker = document.createTreeWalker(root, 4);
  const nodes = [];
  let text = "", node;
  while ((node = walker.nextNode())) {
    if (!node.length) continue;
    nodes.push({ node, start: text.length, end: text.length + node.length });
    text += node.data;
  }
  function at(offset, end) {
    let lo = 0, hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (nodes[mid].end < offset || (!end && nodes[mid].end === offset)) lo = mid + 1;
      else hi = mid;
    }
    return nodes[lo];
  }
  return { text, range(flag) {
    if (flag.start < 0 || flag.end <= flag.start || text.slice(flag.start, flag.end) !== flag.value) return null;
    const a = at(flag.start, false), b = at(flag.end, true);
    if (!a || !b) return null;
    const range = document.createRange();
    range.setStart(a.node, flag.start - a.start);
    range.setEnd(b.node, flag.end - b.start);
    return range.toString() === flag.value ? range : null;
  } };
}

export function containsCaret(flag, offset) {
  return Number.isInteger(offset) && flag.start <= offset && offset <= flag.end;
}
function caretOffset(field) {
  const document = field.ownerDocument;
  if (document.activeElement !== field) return null;
  if (field.matches("input")) return field.selectionStart === field.selectionEnd ? field.selectionStart : null;
  const selection = document.getSelection();
  if (!selection?.isCollapsed || !field.contains(selection.anchorNode)) return null;
  const range = document.createRange();
  range.selectNodeContents(field);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString().length;
}
function overlaps(a, b) {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}
function workerClient(view) {
  let worker, next = 0;
  const pending = new Map();
  function dispose() {
    worker?.terminate();
    worker = undefined;
    for (const finish of pending.values()) finish(null);
    pending.clear();
  }
  return { dispose, run(job) {
    try {
      if (!worker) {
        worker = new view.Worker(new URL("./spellcheck-worker.js", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }) => {
          const finish = pending.get(data.id);
          pending.delete(data.id);
          finish?.(data.error ? null : data);
        };
        worker.onerror = dispose;
        worker.onmessageerror = dispose;
      }
      return new Promise(resolve => {
        const id = ++next;
        pending.set(id, resolve);
        try { worker.postMessage({ ...job, id }); }
        catch { dispose(); }
      });
    } catch { dispose(); return Promise.resolve(null); }
  } };
}

// The controller owns one verified project/access generation at a time. The
// explicit field marker is registered by the editor, not guessed from prose.
export function createSpellcheckController({
  document, request, checker, preference, debounce = 300,
  makeObserver, makeMutationObserver, now = Date.now,
} = {}) {
  const view = document.defaultView;
  const registry = view.CSS?.highlights;
  if (!registry || !view.Highlight || (!makeObserver && !view.IntersectionObserver)) {
    return { setAccess() {}, refreshDictionary() {}, hits: () => [], ignore: () => false,
      add: async () => false, suggest: async () => null, capture: () => null, valid: () => false, subscribeInvalidation: () => () => {}, dispose() {} };
  }
  checker ??= workerClient(view);
  preference ??= { getEnabled: getSpellcheckEnabled, subscribe: subscribeSpellcheckPreference };
  const fields = new Map(), visible = new Set(), sessionIgnores = new Map(), invalidations = new Set();
  const notifyInvalidation = () => { for (const fn of invalidations) fn(); };
  let context = null, generation = 0, dictionaryGeneration = 0, dictionary = null,
    ignored = new Set(), read = null, retryAt = 0, timer, disposed = false,
    typing = false, failures = 0;
  // Only a word still being typed is spared. Clicking or stepping into a
  // finished word must keep its underline and its menu.
  const beingTyped = (flag, caret) => typing && containsCaret(flag, caret);
  const enabled = () => !disposed && !!context?.writable && preference.getEnabled();
  const eligible = field => enabled() && field.isConnected && field.matches(selector) &&
    (field.matches("input") ? !field.disabled && !field.readOnly : field.isContentEditable);
  const currentText = field => field.matches("input") ? field.value : field.textContent;
  const paint = () => {
    const ranges = [];
    if (enabled()) for (const field of visible) {
      const state = fields.get(field);
      if (!state || !eligible(field) || state.composing || state.text !== currentText(field)) continue;
      const caret = caretOffset(field);
      for (const item of state.hits) if (!beingTyped(item.flag, caret)) ranges.push(item.range);
    }
    if (ranges.length) registry.set(name, new view.Highlight(...ranges));
    else registry.delete(name);
  };
  function invalidate(field, state, removeMirror = true) {
    state.sequence++;
    state.hits = [];
    state.text = null;
    if (removeMirror) { state.mirror?.dispose(); state.mirror = null; }
  }
  function clear() {
    view.clearTimeout(timer);
    for (const [field, state] of fields) invalidate(field, state);
    registry.delete(name);
    notifyInvalidation();
  }
  function schedule() {
    view.clearTimeout(timer);
    if (enabled() && visible.size) timer = view.setTimeout(scan, debounce);
  }
  function refreshDictionary() {
    dictionaryGeneration++;
    dictionary = null;
    read = null;
    retryAt = 0;
    clear();
    schedule();
  }
  function setAccess(next) {
    const projectChanged = context?.projectId !== next?.projectId;
    const changed = projectChanged || context?.accessId !== next?.accessId || context?.writable !== next?.writable;
    context = next;
    if (!changed) return;
    generation++;
    if (projectChanged) {
      ignored = sessionIgnores.get(next?.projectId) ?? new Set();
      if (next?.projectId) sessionIgnores.set(next.projectId, ignored);
    }
    checker.dispose?.();
    refreshDictionary();
  }
  const unsubscribe = preference.subscribe(() => {
    generation++;
    checker.dispose?.();
    refreshDictionary();
  });
  async function ensureDictionary() {
    if (dictionary || read || now() < retryAt || !enabled()) return read;
    const own = generation, version = dictionaryGeneration, projectId = context.projectId;
    const task = Promise.resolve().then(() => {
      if (own !== generation || version !== dictionaryGeneration || !enabled()) return null;
      return request(projectId, "GET");
    }).then(receipt => {
      if (own !== generation || version !== dictionaryGeneration || !enabled()) return;
      const keys = dictionaryKeys(receipt, projectId);
      if (!keys) throw Error("Invalid dictionary receipt");
      dictionary = keys;
      failures = 0;
    }).catch(() => {
      if (own === generation && version === dictionaryGeneration) retryAt = now() + Math.min(60_000, 3000 * 2 ** failures++);
    })
      .finally(() => { if (read === task) read = null; });
    read = task;
    return task;
  }
  /** The part of a field on screen now. An intersection rectangle goes stale when
   * anything above the field grows, since that crosses no threshold. */
  function clip(field) {
    const rect = field.getBoundingClientRect();
    const clipped = { left: Math.max(0, rect.left), top: Math.max(0, rect.top),
      right: Math.min(view.innerWidth, rect.right), bottom: Math.min(view.innerHeight, rect.bottom) };
    for (let parent = field.parentElement; parent; parent = parent.parentElement) {
      const style = view.getComputedStyle(parent), bounds = parent.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
        clipped.left = Math.max(clipped.left, bounds.left); clipped.right = Math.min(clipped.right, bounds.right);
      }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        clipped.top = Math.max(clipped.top, bounds.top); clipped.bottom = Math.min(clipped.bottom, bounds.bottom);
      }
    }
    return clipped;
  }
  async function scan() {
    if (!enabled()) return;
    const own = generation;
    await ensureDictionary();
    if (own !== generation || !enabled()) return;
    // A failed dictionary read must not pretend project names are misspelled.
    // Ask again by itself, less often each time, even if nobody types.
    if (!dictionary) {
      view.clearTimeout(timer);
      timer = view.setTimeout(scan, Math.max(debounce, retryAt - now()));
      return;
    }
    const version = dictionaryGeneration;
    const accepted = [...new Set([...dictionary, ...ignored])];
    for (const field of visible) {
      const state = fields.get(field);
      if (!state || !eligible(field) || state.composing) continue;
      const sequence = ++state.sequence, text = currentText(field);
      state.rect = clip(field);
      let root = field;
      if (field.matches("input")) {
        state.mirror ??= createInputMirror(field);
        root = state.mirror.sync(state.rect);
      }
      const mapped = textRanges(root);
      if (mapped.text !== text) continue;
      const rect = state.rect;
      const tokens = spellingTokens(text).filter(flag => {
        const range = mapped.range(flag);
        return range && [...range.getClientRects()].some(r => overlaps(r, rect));
      });
      const signature = JSON.stringify(tokens);
      if (state.text === text && state.signature === signature && state.version === version &&
          state.hits.every(item => item.range.toString() === item.flag.value)) continue;
      // The same words after a scroll or a field's change event: keep what is
      // shown, and any open menu, until the new answer arrives.
      if (state.text !== text || state.version !== version) {
        state.hits = [];
        state.text = null;
        notifyInvalidation();
      }
      if (!tokens.length) { state.hits = []; state.text = text; state.signature = signature; state.version = version; continue; }
      const job = { type: "check", tokens, accepted };
      void checker.run(job).then(reply => {
        if (own !== generation || version !== dictionaryGeneration || !eligible(field) ||
            !visible.has(field) || fields.get(field) !== state || sequence !== state.sequence ||
            state.composing || currentText(field) !== text) return;
        if (!Array.isArray(reply?.flags)) return;
        const fresh = textRanges(field.matches("input") ? state.mirror.sync(state.rect) : field);
        if (fresh.text !== text) return;
        const shown = state.hits;
        state.hits = reply.flags.flatMap(flag => {
          const same = shown.find(({ flag: old, range }) => old.start === flag.start && old.end === flag.end &&
            old.value === flag.value && range.toString() === flag.value);
          if (same) return [same];
          const range = fresh.range(flag);
          return range && [...range.getClientRects()].some(r => overlaps(r, state.rect)) ? [{ flag, range }] : [];
        });
        state.text = text; state.signature = signature; state.version = version;
        paint(); notifyInvalidation();
      }).catch(() => {});
    }
    paint();
  }
  const observer = (makeObserver ?? (fn => new view.IntersectionObserver(fn)))(entries => {
    for (const entry of entries) {
      const field = entry.target, state = fields.get(field);
      if (!state) continue;
      if (entry.isIntersecting && entry.intersectionRect.width && entry.intersectionRect.height) {
        visible.add(field);
        state.rect = entry.intersectionRect;
        state.hits = state.hits.filter(item => [...item.range.getClientRects()].some(r => overlaps(r, state.rect)));
        state.signature = null;
      } else {
        visible.delete(field);
        invalidate(field, state);
      }
    }
    paint(); schedule(); notifyInvalidation();
  });
  function register(field) {
    if (fields.has(field)) return;
    fields.set(field, { sequence: 0, hits: [], composing: false });
    observer.observe(field);
  }
  function unregister(field) {
    const state = fields.get(field);
    if (!state) return;
    invalidate(field, state);
    observer.unobserve(field);
    fields.delete(field); visible.delete(field); notifyInvalidation();
  }
  function visit(node, fn) {
    if (node.nodeType !== 1) return;
    if (node.matches(selector)) fn(node);
    node.querySelectorAll(selector).forEach(fn);
  }
  function changed(field) {
    const state = fields.get(field);
    if (!state) return;
    invalidate(field, state, !eligible(field)); paint(); schedule(); notifyInvalidation();
  }
  const mutations = (makeMutationObserver ?? (fn => new view.MutationObserver(fn)))(records => {
    let affected = false;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (target?.closest(".vera-spelling-mirror")) continue;
      const field = target?.closest(selector);
      if (field) { changed(field); affected = true; }
      if (record.type === "childList") {
        record.removedNodes.forEach(node => visit(node, field => { if (!field.isConnected) { unregister(field); affected = true; } }));
        record.addedNodes.forEach(node => visit(node, field => { register(field); affected = true; }));
      }
    }
    if (affected) { paint(); schedule(); }
  });
  mutations.observe(document.body, { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["contenteditable", "disabled", "readonly", "hidden", "open"] });
  document.querySelectorAll(selector).forEach(register);
  // The classic editor cancels beforeinput and draws the text itself, so either event counts.
  function onBeforeInput(event) {
    if (event.target.closest?.(selector)) typing = !/^(?:history|insertReplacement)/u.test(event.inputType ?? "");
  }
  function onInput(event) { onBeforeInput(event); changed(event.target.closest?.(selector)); }
  function doneTyping(event) {
    if (!typing || event.type === "keydown" && !/^(?:Arrow|Home$|End$|Page)/u.test(event.key) &&
        !((event.ctrlKey || event.metaKey) && /^[zy]$/iu.test(event.key))) return;
    typing = false;
    paint();
  }
  function onComposition(event) {
    const field = event.target.closest?.(selector), state = fields.get(field);
    if (!state) return;
    state.composing = event.type === "compositionstart";
    changed(field);
  }
  function onSelection() { paint(); }
  function onViewport() {
    // IntersectionObserver updates clipping at threshold crossings; scrolling
    // within a tall row also changes which tokens lie in the visible portion.
    for (const field of visible) {
      const state = fields.get(field);
      const clipped = clip(field);
      state.rect = clipped;
      state.mirror?.sync(clipped);
      state.hits = state.hits.filter(item => [...item.range.getClientRects()].some(r => overlaps(r, clipped)));
      state.signature = null;
    }
    paint(); schedule();
  }
  // #1889: dispatch after a confirmed dictionary mutation, never on a failed receipt.
  function dictionaryChanged(event) {
    if (event.detail?.projectId === context?.projectId) refreshDictionary();
  }
  const listeners = [["vera-project-dictionary-changed", dictionaryChanged], ["beforeinput", onBeforeInput], ["input", onInput], ["pointerdown", doneTyping], ["keydown", doneTyping], ["compositionstart", onComposition], ["compositionend", onComposition],
    ["selectionchange", onSelection], ["focusin", onSelection], ["focusout", onSelection], ["scroll", onViewport], ["change", onViewport]];
  for (const [event, listener] of listeners) document.addEventListener(event, listener, true);
  view.addEventListener("resize", onViewport);
  function valid(hit) {
    if (!hit) return false;
    const { field, item, text } = hit, state = fields.get(field);
    return hit.generation === generation && hit.dictionaryGeneration === dictionaryGeneration &&
      eligible(field) && visible.has(field) && !state?.composing && state?.text === text &&
      currentText(field) === text && state.hits.includes(item) && item.range.toString() === item.flag.value;
  }
  return { setAccess, refreshDictionary, valid,
    subscribeInvalidation(fn) { invalidations.add(fn); return () => invalidations.delete(fn); },
    capture(field, x, y) {
      const state = fields.get(field);
      if (!eligible(field) || !visible.has(field) || state?.composing || state?.text !== currentText(field)) return null;
      state.rect = clip(field);
      const inside = rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
      if (!inside(state.rect)) return null;
      const item = state.hits.find(item => !beingTyped(item.flag, caretOffset(field)) &&
        [...item.range.getClientRects()].some(inside));
      return item ? { field, item, text: state.text, generation, dictionaryGeneration } : null;
    },
    // Phase three can consume these exact, current flags without touching the editor DOM.
    hits(field) {
      const state = fields.get(field);
      return eligible(field) && visible.has(field) && !state?.composing && state?.text === currentText(field)
        ? state.hits.filter(item => !beingTyped(item.flag, caretOffset(field))) : [];
    },
    ignore(word) {
      if (!enabled() || typeof word !== "string" || !word) return false;
      ignored.add(key(word) ?? sessionWordKey(word));
      dictionaryGeneration++; clear(); schedule();
      return true;
    },
    async add(word) {
      const canonical = key(word), own = generation, projectId = context?.projectId;
      if (!enabled() || !canonical || !dictionary) return false;
      try {
        const receipt = await request(projectId, "POST", { word });
        if (own !== generation || !enabled() || receipt?.projectId !== projectId ||
            key(receipt.word) !== canonical || typeof receipt.changed !== "boolean") return false;
        if (dictionary) dictionary.add(canonical);
        dictionaryGeneration++; read = null; retryAt = 0; clear(); schedule();
        return true;
      } catch { return false; }
    },
    suggest: value => checker.run({ type: "suggest", value }),
    dispose() {
      disposed = true; generation++; clear(); checker.dispose?.(); unsubscribe();
      mutations.disconnect(); observer.disconnect(); fields.clear(); visible.clear(); invalidations.clear();
      for (const [event, listener] of listeners) document.removeEventListener(event, listener, true);
      view.removeEventListener("resize", onViewport);
    },
  };
}
