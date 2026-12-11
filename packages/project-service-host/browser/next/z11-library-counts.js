import { validId } from "./z42-quote-model.js";

export const LIBRARY_BADGE_COUNTS_TIMEOUT_MS = 60_000;

/** Parse only the two public badge totals; malformed or extended bodies stay unknown. */
export function parseLibraryBadgeCounts(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "clips" || keys[1] !== "quotes") return null;
  const { quotes, clips } = value;
  if (!Number.isSafeInteger(quotes) || quotes < 0 || !Number.isSafeInteger(clips) || clips < 0 ||
      !Number.isSafeInteger(quotes + clips)) return null;
  return { quotes, clips };
}

/** Use read-project's already-authorized GET closure; never fetch either catalog in the browser. */
export async function readLibraryBadgeCounts(get, timelineProjectId, current = () => true) {
  if (typeof get !== "function" || !validId(timelineProjectId) || !current()) return null;
  try {
    const response = await get(`/authoring/research/${timelineProjectId.toLowerCase()}/library-counts`,
      { timeoutMs: LIBRARY_BADGE_COUNTS_TIMEOUT_MS });
    if (!response?.ok || !current()) return null;
    const counts = parseLibraryBadgeCounts(await response.json());
    return current() ? counts : null;
  } catch {
    return null;
  }
}
