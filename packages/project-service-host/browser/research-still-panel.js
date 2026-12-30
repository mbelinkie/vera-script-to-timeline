const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

/**
 * A small pure boundary for browser and Zodex-style tests.  The host owns the
 * authoritative shape; malformed entries are ignored rather than rendered as
 * arbitrary DOM text.
 */
export function normalizeResearchStillPage(value) {
  const stills = Array.isArray(value?.stills) ? value.stills.filter((still) =>
    still && typeof still.itemId === "string" && uuid.test(still.itemId) &&
    Number.isSafeInteger(still.itemVersion) && still.itemVersion > 0 &&
    typeof still.title === "string" && still.title.length > 0) : [];
  const nextOffset = value?.nextOffset === null ||
    Number.isSafeInteger(value?.nextOffset) && value.nextOffset >= 0 ? value.nextOffset : null;
  return { stills, nextOffset };
}
