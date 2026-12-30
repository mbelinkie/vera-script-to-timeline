// Display only: never pass these values to the writer or project receipt.
export const viewDefaults = Object.freeze({ size: 100, thumbs: 22, stash: 100, hideCompleted: false });
export const viewRanges = Object.freeze({
  size: Object.freeze({ min: 80, max: 150, step: 5 }),
  // r36's default is 22%, which is not on a five-percent native range grid.
  // Use one-percent steps so the native thumb, label and actual size agree.
  thumbs: Object.freeze({ min: 0, max: 100, step: 1 }),
  stash: Object.freeze({ min: 80, max: 200, step: 5 }),
});

export function fixtureViewValues(params) {
  return {
    ...viewDefaults,
    size: params?.get("text") === "small" ? 80 : viewDefaults.size,
    thumbs: params?.get("thumbs") === "0" ? 0 : viewDefaults.thumbs,
  };
}

export function isViewFixture(params) {
  return params?.get("text") === "small" || params?.get("thumbs") === "0";
}

function valid(key, value) {
  if (key === "hideCompleted") return typeof value === "boolean";
  const range = Object.hasOwn(viewRanges, key) && viewRanges[key];
  return range && Number.isInteger(value) && value >= range.min &&
    value <= range.max && (value - range.min) % range.step === 0;
}

function storageKey(actorId) {
  return "vera.next.view-preferences.v1:" + encodeURIComponent(actorId);
}

/** One runtime owns anonymous memory; only a verified actor may persist. */
export function createViewPreferences({ params, storage = () => undefined } = {}) {
  const fixture = isViewFixture(params);
  const defaults = fixture ? fixtureViewValues(params) : viewDefaults;
  let actor = null, values = Object.freeze({ ...defaults });
  const listeners = new Set();
  function publish(next) {
    if (Object.keys(viewDefaults).every(key => next[key] === values[key])) return;
    values = Object.freeze(next);
    for (const listener of [...listeners]) listener(values);
  }
  function setActor(id) {
    const next = typeof id === "string" && id.trim() ? id : null;
    if (next === actor) return;
    actor = next;
    const restored = { ...defaults };
    if (actor && !fixture) {
      try {
        const saved = JSON.parse(storage()?.getItem(storageKey(actor)) ?? "null");
        for (const key of Object.keys(viewDefaults)) {
          if (valid(key, saved?.[key])) restored[key] = saved[key];
        }
      } catch { /* Storage can be unavailable or contain invalid JSON. */ }
    }
    publish(restored);
  }
  return {
    fixture,
    get: () => values,
    setActor,
    set(key, value) {
      if (!valid(key, value) || values[key] === value) return false;
      const next = { ...values, [key]: value };
      if (actor && !fixture) {
        try { storage()?.setItem(storageKey(actor), JSON.stringify(next)); }
        catch { /* The current view still works without persistent storage. */ }
      }
      publish(next);
      return true;
    },
    reset(key) { return this.set(key, viewDefaults[key]); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    clear() { actor = null; publish({ ...defaults }); },
  };
}

// r36 applies relative Stash zoom to the item tree only. The sidebar already
// inherits Authoring zoom; the toolbar must not scale a second time.
export function syncStashSize(root, { stash }) {
  const slider = root.querySelectorAll("[data-strel]")[0];
  const tree = root.querySelectorAll("[data-tree]")[0];
  const value = String(stash);
  if (slider.value !== value) slider.value = value;
  slider.setAttribute("value", value);
  const extras = root.hasAttribute("data-z68-extras");
  slider.setAttribute("aria-label", "Stash text size, " + value + (extras ? "% of the Authoring size" : " percent on top of the Authoring size"));
  // At the approved default the native range and its label already convey 100%.
  if (stash === viewDefaults.stash) slider.removeAttribute("aria-valuetext");
  else slider.setAttribute("aria-valuetext", value + "% of the Authoring size");
  tree.style.zoom = stash === 100 ? "" : String(stash / 100);
}

export function wireStashSize(root, preferences = createViewPreferences()) {
  const slider = root.querySelectorAll("[data-strel]")[0];
  slider.removeAttribute("disabled");
  slider.setAttribute("type", "range");
  for (const [key, value] of Object.entries(viewRanges.stash)) slider.setAttribute(key, String(value));
  const sync = () => syncStashSize(root, preferences.get());
  const input = () => { preferences.set("stash", Number(slider.value)); sync(); };
  slider.addEventListener("input", input);
  slider.addEventListener("change", input);
  slider.addEventListener("dblclick", () => { preferences.reset("stash"); sync(); });
  sync();
}
