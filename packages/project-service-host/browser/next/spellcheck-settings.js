import { getSpellcheckEnabled, setSpellcheckEnabled, subscribeSpellcheckPreference } from "../spellcheck-preference.js";
import { builder, button, card, cardHead, note } from "./settings-dom.js";

/** Personal preference and the independently authorized project dictionary. */
export function mountSpellcheckSettings(parent, dictionary) {
  const doc = parent.ownerDocument, h = builder(doc);
  const toggle = h("input", "", { type: "checkbox", role: "switch", "aria-label": "Spell check",
    "aria-describedby": "ps-spellcheck-personal" });
  toggle.checked = getSpellcheckEnabled();
  const change = () => setSpellcheckEnabled(toggle.checked);
  toggle.addEventListener("change", change);
  const stopPreference = subscribeSpellcheckPreference(enabled => { toggle.checked = enabled; });
  const count = note(h, "");
  const status = h("div", "ps-note", { role: "status" });
  const list = h("ul", "ps-dictionary-list", { "aria-label": "Project dictionary" });
  const failureText = h("span", "", { role: "alert" });
  const retry = button(h, "Retry", " ps-btn-small ps-start");
  const failure = h("div", "ps-failed", null, failureText, retry);
  const row = card(h, "spellcheck",
    h("label", "ps-choice ps-title", null, toggle, "Spell check"),
    h("span", "ps-note", { id: "ps-spellcheck-personal" }, "Only affects you, on this browser."),
    h("div", "ps-dictionary-heading", null, cardHead(h, "Project dictionary", count)),
    status, list, failure);
  parent.append(row);
  let focusIndex = null;
  const read = () => { void dictionary.reload(); };
  retry.addEventListener("click", read);
  const stopDictionary = dictionary.subscribe(s => {
    const active = doc.activeElement;
    const previous = [...list.querySelectorAll("button")].indexOf(active);
    if (previous >= 0) focusIndex = previous;
    const restore = previous >= 0 || active === row || active === retry;
    const scroll = list.scrollTop;
    const known = s.phase === "ready" || s.phase === "saving";
    const saving = s.phase === "saving";
    const words = known ? s.words : [];
    count.textContent = words.length ? words.length + (words.length === 1 ? " word" : " words") : "";
    status.textContent = saving ? "Removing " + s.removing + "…" :
      known ? (words.length ? "" : "No words yet. Right-click a flagged word in the script to add it.") :
      s.phase === "loading" ? "Loading project dictionary…" : "";
    list.hidden = !words.length;
    list.replaceChildren(...words.map(word => {
      const remove = s.writable && button(h, "Remove", " ps-btn-small", { "aria-label": "Remove " + word, disabled: saving });
      if (remove) remove.addEventListener("click", () => { void dictionary.remove(word); });
      return h("li", "ps-dictionary-word", null, h("span", "", null, word), remove);
    }));
    list.scrollTop = scroll;
    failureText.textContent = s.message;
    failure.hidden = !s.message;
    // A failed removal keeps the confirmed list; reread or explicitly retry the word.
    retry.hidden = !s.message;
    if (restore && (previous >= 0 || active === retry || focusIndex !== null)) {
      const buttons = [...list.querySelectorAll("button:not(:disabled)")];
      if (saving || s.phase === "loading") row.focus({ preventScroll: true });
      else {
        const next = focusIndex !== null && buttons[Math.min(focusIndex, buttons.length - 1)];
        (next || (s.message ? retry : row)).focus({ preventScroll: true });
        focusIndex = null;
      }
    } else if (!restore) focusIndex = null;
  });
  void dictionary.open();
  return () => {
    toggle.removeEventListener("change", change);
    retry.removeEventListener("click", read);
    stopPreference();
    stopDictionary();
    dictionary.close();
  };
}
