import type { NarrationBlockV2, RowAudioSpanIntentV2, SupportingItemV2, TextAnchorRange } from "./generated/contracts-v2.js";
import { isWordAnchorCurrentV2, wordAnchorForTokenV2 } from "./authoring-v2-validation.js";

type WordAnchor = Parameters<typeof isWordAnchorCurrentV2>[0];

function rangeText(range: TextAnchorRange, row: NarrationBlockV2): string | null {
  const start = row.tokens.find((token) => token.id === range.startTokenId);
  const end = row.tokens.find((token) => token.id === range.endTokenId);
  if (!start || !end) return null;
  const from = range.startAffinity === "before" ? start.startOffset : start.endOffset;
  const to = range.endAffinity === "before" ? end.startOffset : end.endOffset;
  return from < to ? row.text.slice(from, to) : null;
}

/**
 * Keep saved words on the words the writer typed over. Anchors identify a word
 * by its token; the quoted text beside it is only evidence, so it follows the
 * surviving token (or the pieces of a split or joined one). A deleted word, or
 * an anchor that was already stale, is left as it was for validation to judge.
 * Returns false when an owner's version cannot advance.
 */
export function refreshTypedWordsV2(
  current: NarrationBlockV2,
  row: NarrationBlockV2,
  reshaped: ReadonlyMap<string, readonly string[]>,
  supportingItems: readonly SupportingItemV2[],
  audioSpans: readonly RowAudioSpanIntentV2[],
): boolean {
  const survivor = (tokenId: string, affinity: "before" | "after") => {
    const pieces = reshaped.get(tokenId);
    return (affinity === "after" ? pieces?.at(-1) : pieces?.[0]) ?? tokenId;
  };
  const refresh = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if ("quotedWord" in value) {
      const anchor = value as WordAnchor;
      if (!isWordAnchorCurrentV2(anchor, current)) return false;
      const next = wordAnchorForTokenV2(row, survivor(anchor.tokenId, anchor.affinity), row.version, anchor.affinity);
      if (!next || next.tokenId === anchor.tokenId && next.quotedWord === anchor.quotedWord) return false;
      Object.assign(anchor, next);
      return true;
    }
    if ("quotedText" in value) {
      const range = value as TextAnchorRange;
      if (range.blockId !== row.id || rangeText(range, current) !== range.quotedText) return false;
      const next = { ...range, startTokenId: survivor(range.startTokenId, range.startAffinity),
        endTokenId: survivor(range.endTokenId, range.endAffinity), anchorVersion: row.version };
      const text = rangeText(next, row);
      if (text === null || text === range.quotedText && next.startTokenId === range.startTokenId &&
        next.endTokenId === range.endTokenId) return false;
      Object.assign(range, next, { quotedText: text });
      return true;
    }
    return Object.values(value).map(refresh).includes(true);
  };

  for (const span of audioSpans) refresh(span.timing);
  const owners: [{ version: number }, unknown][] = [
    ...row.overlayEvents.map((event): [{ version: number }, unknown] => [event, [event.timing, event.table?.values.highlightWord]]),
    ...[...row.annotations ?? [], ...row.performanceBeats ?? []].map((item): [{ version: number }, unknown] => [item, item.range]),
    ...supportingItems.map((item): [{ version: number }, unknown] => [item, item.placement]),
  ];
  for (const [owner, anchors] of owners) {
    if (!refresh(anchors)) continue;
    if (!Number.isSafeInteger(owner.version) || owner.version === Number.MAX_SAFE_INTEGER) return false;
    owner.version += 1;
  }
  return true;
}
