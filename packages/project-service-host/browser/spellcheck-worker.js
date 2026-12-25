// Dedicated module worker. The caller owns visibility, job identity and stale-result rejection.
// No networking; only candidate tokens and accepted canonical keys cross this boundary.
import { checkedToken, spellingSuggestions } from "./spellcheck-core.js";
import { projectDictionaryWordKey } from "./spellcheck-dictionary-key.js";
import { createEnglishChecker } from "./spellcheck-vendor.js";

export function createSpellcheckJobHandler(makeEngine = createEnglishChecker) {
  let engine;
  return message => {
    const { id, type } = message;
    try {
      engine ??= makeEngine();
      if (type === "check") {
        const accepted = new Set(message.accepted);
        const flags = message.tokens.map(token => checkedToken(token, {
          correct: word => engine.correct(word), accepted, key: projectDictionaryWordKey,
        })).filter(Boolean);
        return { id, type, flags };
      }
      if (type === "suggest") {
        return { id, type, suggestions: spellingSuggestions(engine, message.value) };
      }
      return { id, type, error: "Unknown spelling job" };
    } catch {
      return { id, type, error: "Spelling check unavailable" };
    }
  };
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const handle = createSpellcheckJobHandler();
  globalThis.addEventListener("message", event => globalThis.postMessage(handle(event.data)));
}
