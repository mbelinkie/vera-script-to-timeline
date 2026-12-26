// UTF-16 offsets match DOM Text/Range offsets. Do not tokenize opaque addresses.
const word = /[\p{L}\p{M}\p{N}]+(?:['’\-‐‑][\p{L}\p{M}\p{N}]+)*/gu;
const opaque = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"']+|[\p{L}\p{N}._%+\-]+@[\p{L}\p{N}.\-]+\.[\p{L}]{2,}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}\-]*[\p{L}\p{N}])?\.)+(?:com|org|net|edu|gov|io|co|uk|us|info|dev)(?![\p{L}\p{N}])(?:\/[^\s<>"']*)?/giu;
const letter = /\p{L}/u;
const digit = /\p{N}/u;
const cased = /[\p{Lu}\p{Ll}\p{Lt}]/u;
export function spellingTokens(text) {
  const excluded = [...text.matchAll(opaque)].map(m => [m.index, m.index + m[0].length]);
  const tokens = [];
  let j = 0;
  for (const m of text.matchAll(word)) {
    const value = m[0], start = m.index, end = start + value.length;
    while (j < excluded.length && excluded[j][1] <= start) j++;
    if (j < excluded.length && excluded[j][0] < end) continue;
    if (digit.test(value) || [...value].filter(c => letter.test(c)).length <= 1) continue;
    if (cased.test(value) && value === value.toUpperCase()) continue;
    tokens.push({ value, start, end });
  }
  return tokens;
}

export function lookupForms(value) {
  const full = value.replaceAll("’", "'");
  const suffix = /('s|'re|'ve|'ll|'d|'m|n't)$/iu.exec(full);
  if (!suffix || suffix.index === 0 || /^(can't|won't|shan't)$/iu.test(full)) {
    return { full, base: null, suffix: "" };
  }
  return { full, base: full.slice(0, suffix.index), suffix: value.slice(suffix.index) };
}

export const sessionWordKey = value => "session:" + value.normalize("NFC").toLowerCase();

export function checkedToken(token, { correct, accepted, key }) {
  const forms = lookupForms(token.value);
  const known = s => {
    if (accepted.has(sessionWordKey(s))) return true;
    try { return accepted.has(key(s)); } catch { return false; }
  };
  const valid = s => correct(s.normalize("NFC"));
  if (known(token.value) || valid(forms.full)) return null;
  const baseOriginal = forms.base && token.value.slice(0, token.value.length - forms.suffix.length);
  if (baseOriginal && (known(baseOriginal) || valid(forms.base))) return null;
  const check = baseOriginal || token.value;
  const parts = check.split(/[-‐‑]/u);
  if (parts.length > 1 && parts.every(part => known(part) || valid(part))) return null;
  return { ...token, check, replaceEnd: token.end - (baseOriginal ? forms.suffix.length : 0) };
}

export function usableSuggestion(value) {
  return typeof value === "string" && value.trim().length > 0 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function spellingSuggestions(engine, value) {
  const suggestions = engine.suggest(value.replaceAll("’", "'").normalize("NFC"));
  return [...new Set(suggestions.filter(usableSuggestion))].slice(0, 5);
}

export function replaceExact(text, flag, suggestion) {
  if (!usableSuggestion(suggestion)) return null;
  const { start, end, replaceEnd, value } = flag;
  if (![start, end, replaceEnd].every(Number.isInteger) || start < 0 || end > text.length ||
      start >= replaceEnd || replaceEnd > end || text.slice(start, end) !== value) return null;
  return text.slice(0, start) + suggestion + text.slice(replaceEnd);
}
