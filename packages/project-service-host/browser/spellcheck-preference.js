export const SPELLCHECK_KEY = "vera.spellcheck.enabled";
export const SPELLCHECK_CHANGED = "vera-spellcheck-changed";

export function createSpellcheckPreference({ storage, events }) {
  let enabled = true;
  function read() {
    try {
      const area = storage();
      return area ? area.getItem(SPELLCHECK_KEY) !== "false" : enabled;
    } catch { return enabled; }
  }
  enabled = read();
  function publish(next) {
    if (next === enabled) return;
    enabled = next;
    events.dispatchEvent(new Event(SPELLCHECK_CHANGED));
  }
  const onStorage = event => {
    if (event.key !== SPELLCHECK_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== storage()) return;
    } catch { return; }
    publish(read());
  };
  events.addEventListener("storage", onStorage);
  return {
    getEnabled: () => enabled,
    setEnabled(next) {
      next = Boolean(next);
      try { storage()?.setItem(SPELLCHECK_KEY, String(next)); } catch { /* browser policy */ }
      publish(next);
    },
    subscribe(listener) {
      const changed = () => listener(enabled);
      events.addEventListener(SPELLCHECK_CHANGED, changed);
      return () => events.removeEventListener(SPELLCHECK_CHANGED, changed);
    },
    dispose() { events.removeEventListener("storage", onStorage); },
  };
}

let pagePreference;
function page() {
  return pagePreference ??= createSpellcheckPreference({ storage: () => window.localStorage, events: window });
}
export const getSpellcheckEnabled = () => page().getEnabled();
export const setSpellcheckEnabled = enabled => page().setEnabled(enabled);
export const subscribeSpellcheckPreference = listener => page().subscribe(listener);
