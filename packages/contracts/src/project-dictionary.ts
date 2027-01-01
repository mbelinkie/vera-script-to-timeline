import { simpleFoldCodePoint } from "./unicode-simple-fold.js";

export const PROJECT_DICTIONARY_LIMIT = 5_000;
export const PROJECT_DICTIONARY_WORD_LIMIT = 64;

const wordPattern = /^['’\-‐‑]*\p{L}[\p{L}\p{M}'’\-‐‑]*$/u;

/** Validate the original spelling by Unicode code point count, not UTF-16 units. */
export function isProjectDictionaryWord(value: unknown): value is string {
  return typeof value === "string" &&
    [...value].length <= PROJECT_DICTIONARY_WORD_LIMIT && wordPattern.test(value);
}

/** Canonical comparison key only; preserve the original display spelling separately. */
export function projectDictionaryWordKey(word: string): string {
  if (!isProjectDictionaryWord(word)) throw new TypeError("Invalid dictionary word");
  return [...word.normalize("NFC")].map(simpleFoldCodePoint).join("").normalize("NFC");
}
