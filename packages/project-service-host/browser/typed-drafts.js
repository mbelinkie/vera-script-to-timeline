// #2046: some fields in this editor have their own Save button, so what is typed there is not in the
// script yet. Before a lock takes hold it is saved the way that button would; whatever could not be
// saved is handed back, so the person can still copy it.
const fields = "textarea, input:not([type]), input[type=text], input[type=number]";
const wall = "[data-wall-copy]", quote = ".visual-card__quote-editor", savedRows = ".stash-row-editor";

// How many times the script holds exactly these words as one whole value.
const count = (text, script) => [...new Set([text, text.trim()])]
  .reduce((sum, words) => sum + script.split(JSON.stringify(words)).length - 1, 0);

function find(value, id) {
  if (!value || typeof value !== "object" || value.id === id) return value || undefined;
  for (const child of Object.values(value)) {
    const found = child && typeof child === "object" && find(child, id);
    if (found) return found;
  }
}

/** `script` reads the script as it is now, unsent edits included. */
export function trackTypedDrafts(roots, script, signal) {
  // Only the row or card a field belongs to. A new note has none yet, so for that it is the whole script.
  const places = new WeakMap();
  const now = field => {
    if (!places.has(field)) {
      const place = field.closest("[data-overlay-id], [data-row-id]");
      places.set(field, place?.dataset.overlayId ?? place?.dataset.rowId);
    }
    const id = places.get(field);
    return JSON.stringify(id ? find(script(), id) : script()) ?? "";
  };
  const typed = new Map(); // field -> what it held before the person typed
  const held = new Map(); // field -> its words, for one that a redraw may take away before they are saved
  const dialogs = new Set(); // saved rows being edited on their own, with one Save for them all
  const value = field => field.value;
  const changed = field => value(field) !== typed.get(field);
  // The script when each field was entered, and just before its words were saved for a lock. The same
  // words may already be elsewhere in it, so only one more of them shows that these were saved.
  const entered = new WeakMap();
  let before = new WeakMap();
  const landed = (field, text) => {
    const waiting = field.isConnected && typed.has(field) && changed(field);
    const earlier = before.get(field) ?? (waiting ? undefined : entered.get(field));
    return earlier !== undefined && count(text, now(field)) > count(text, earlier);
  };
  for (const root of roots) {
    const seen = event => {
      const field = event.target;
      if (!field.matches?.(fields)) return;
      if (!typed.has(field)) typed.set(field, field.dataset.savedValue ?? value(field));
      if (event.type === "focusin" && !changed(field) || !entered.has(field)) entered.set(field, now(field));
    };
    root.addEventListener("focusin", seen, { capture: true, signal });
    root.addEventListener("input", event => {
      seen(event);
      held.delete(event.target);
      before.delete(event.target);
      const dialog = event.target.closest?.(savedRows);
      if (dialog) dialogs.add(dialog);
    }, { capture: true, signal });
  }
  const open = () => {
    for (const field of typed.keys()) if (!field.isConnected) typed.delete(field);
    return [...typed.keys()].filter(changed);
  };
  const hold = () => { for (const field of open()) held.set(field, value(field)); };
  // Saving one half of a quote box redraws it, which would drop the other half.
  const quotePlace = field => {
    const box = field.closest(quote), overlay = box?.closest("[data-overlay-id]")?.dataset.overlayId;
    return overlay && { overlay, index: [...box.querySelectorAll("textarea")].indexOf(field), text: value(field) };
  };
  function saveQuote({ overlay, index, text }) {
    const field = roots.flatMap(root => [...root.querySelectorAll(`[data-overlay-id="${CSS.escape(overlay)}"] ${quote}`)])[0]
      ?.querySelectorAll("textarea")[index];
    if (!field) return;
    if (value(field) !== text) {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    field.closest("label").nextElementSibling.click();
  }
  function save(field) {
    if (field.closest(wall)) field.closest(wall).querySelector("[data-wall-copy-save]").click();
    else if (field.closest("form")) field.closest("form").requestSubmit();
    else if (!field.closest(savedRows)) field.blur();
  }
  return {
    /** Save each open field in turn. `settle` resolves once the change it caused is in the script. */
    async save(settle) {
      hold();
      // A section name goes first: any other save redraws the rows, which drops its form.
      const rank = field => field.closest("[data-section-title-form]") ? 0 : 1;
      const quotes = [], others = [];
      for (const field of open().sort((a, b) => rank(a) - rank(b))) (quotePlace(field) ? quotes : others).push(field);
      const saveOther = others.map(field => () => {
        if (!field.isConnected || !changed(field)) return;
        before.set(field, now(field));
        save(field);
      });
      const first = others.filter(field => rank(field) === 0).length;
      for (const step of [...saveOther.slice(0, first), ...quotes.map(field => [field, quotePlace(field)]).map(([field, place]) => () => { before.set(field, now(field)); saveQuote(place); }),
        ...saveOther.slice(first)]) {
        step();
        if (!await settle()) return;
      }
      for (const dialog of dialogs) {
        dialogs.delete(dialog);
        if (dialog.open) dialog.querySelector(".stash-row-editor__save").click();
        if (!await settle()) return;
      }
    },
    /** Remember what the open fields hold now, in case a redraw takes them away. */
    hold,
    /** The words that did not reach the script. A cleared field has none to copy. */
    unsaved() {
      hold();
      const words = ([field, text]) => field.type !== "number" && field.inputMode !== "decimal" && text.trim();
      return [...held].filter(draft => words(draft) && !landed(...draft))
        .map(([, text]) => text);
    },
    // A sync acknowledgement can arrive before the saved field is redrawn.
    release() { held.clear(); },
    forget() { typed.clear(); held.clear(); before = new WeakMap(); dialogs.clear(); },
  };
}
