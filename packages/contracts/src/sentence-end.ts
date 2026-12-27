/**
 * The one rule for where a sentence ends, shared by the prompter export,
 * presenter sentences and saved take choices. It imports nothing, so the row
 * model can use it without loading the prompter's schemas.
 */

/** The narration text and word offsets that decide where sentences end. */
export interface SentenceText {
  text: string;
  tokens: readonly { value: string; startOffset: number; endOffset: number }[];
}

// Frozen, token-aligned sentence rule: no locale/ICU/provider dependency.
// Punctuation may be inside or outside the spoken token. Tokens are atomic;
// explicit authored beats override this default segmentation.
// Callers pass the index of a word that has another word after it.
export function isSentenceEnd(block: SentenceText, index: number): boolean {
  const next = block.tokens[index + 1]!;
  const end = textStart(block, index + 1);
  const prefix = block.text.slice(0, end).trimEnd();
  if (!/[.!?。！？]["'”’\])}]*$/u.test(prefix)) return false;
  // A decimal point inside a number does not end a sentence even when a
  // tokenizer supplied its digits as separate spoken tokens.
  if (/\d\.$/u.test(prefix) && /^\d/u.test(next.value) && !/\s$/u.test(block.text.slice(0, end))) return false;
  if (/(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)|\b[A-Z]|\be\.g|\bi\.e)\.$/u.test(prefix)) return false;
  return true;
}

/** Where a word's text starts, including an opening quote or bracket written against it. */
export function textStart(block: SentenceText, tokenIndex: number): number {
  if (tokenIndex === 0) return 0;
  const offset = block.tokens[tokenIndex]!.startOffset;
  const gap = block.text.slice(block.tokens[tokenIndex - 1]!.endOffset, offset);
  const opening = /(?:^|\s)([“‘"([{]+)$/u.exec(gap)?.[1];
  return offset - (opening?.length ?? 0);
}
