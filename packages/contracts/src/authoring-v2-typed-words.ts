import type { NarrationBlockV2, RowAudioSpanIntentV2, SupportingItemV2 } from "./generated/contracts-v2.js";
import { isWordAnchorCurrentV2, wordAnchorForTokenV2 } from "./authoring-v2-validation.js";

/**
 * Keep saved word anchors on the words the writer typed over. An anchor names a
 * word by its token; the quoted word beside it is only evidence, so it follows
 * the surviving token (or the pieces of a split or joined one). A deleted word,
 * or an anchor that was already stale, is left as it was for validation to judge.
 * Returns false when an owner's version cannot advance.
 */
export function refreshTypedWordsV2(
  current: NarrationBlockV2,
  row: NarrationBlockV2,
  reshaped: ReadonlyMap<string, readonly string[]>,
  supportingItems: readonly SupportingItemV2[],
  audioSpans: readonly RowAudioSpanIntentV2[],
): boolean {
  const refresh = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (!("quotedWord" in value)) return Object.values(value).map(refresh).includes(true);
    const anchor = value as Parameters<typeof isWordAnchorCurrentV2>[0];
    if (!isWordAnchorCurrentV2(anchor, current)) return false;
    const pieces = reshaped.get(anchor.tokenId);
    const tokenId = (anchor.affinity === "after" ? pieces?.at(-1) : pieces?.[0]) ?? anchor.tokenId;
    const next = wordAnchorForTokenV2(row, tokenId, row.version, anchor.affinity);
    if (!next || next.tokenId === anchor.tokenId && next.quotedWord === anchor.quotedWord) return false;
    Object.assign(anchor, next);
    return true;
  };

  for (const span of audioSpans) refresh(span.timing);
  const changed = [
    ...row.overlayEvents.filter((event) => refresh([event.timing, event.table?.values.highlightWord])),
    ...supportingItems.filter((item) => refresh(item.placement)),
  ];
  for (const owner of changed) {
    if (!Number.isSafeInteger(owner.version) || owner.version === Number.MAX_SAFE_INTEGER) return false;
    owner.version += 1;
  }
  return true;
}
