// DF-43 (#1221): Library-wide status from the authorized Research catalog.
// Only positive catalog evidence produces a status. A failed, partial or
// unknown read is "no status", never an empty Library.
const validId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const key = value => value.toLowerCase();

/** The first quote page, or null when it is not a well-formed page of this project. */
export function quotePage(body, projectId) {
  const quotes = body?.quotes;
  const next = body?.nextOffset;
  if (!validId(projectId) || !Array.isArray(quotes) ||
      !(next === null || (Number.isSafeInteger(next) && next > 0))) return null;
  const seen = new Set();
  for (const quote of quotes) {
    if (!validId(quote?.itemId) || !validId(quote.researchProjectId) ||
        key(quote.researchProjectId) !== key(projectId) ||
        !Number.isSafeInteger(quote.itemVersion) || quote.itemVersion < 1 || seen.has(key(quote.itemId))) return null;
    seen.add(key(quote.itemId));
  }
  return { quotes, nextOffset: next };
}

/**
 * footage: the Z41 clip catalog projection; quotes: quotePage(); pictureStatus:
 * the HTTP status of one listed quote's picture read, or null when none was made.
 * "empty": the clip list and the whole quote list are both empty.
 * "media": quotes are readable, but the picture read reports the service is
 * unavailable (503). A 404 only means that one quote has no picture.
 */
export function libraryStatus({ footage, quotes, pictureStatus = null } = {}) {
  if (footage?.status !== "available" || !Array.isArray(footage.cards)) return null;
  if (!quotes || !Array.isArray(quotes.quotes)) return null;
  if (footage.cards.length === 0 && quotes.quotes.length === 0 && quotes.nextOffset === null) return "empty";
  if (quotes.quotes.length > 0 && pictureStatus === 503) return "media";
  return null;
}

/** Independent Z42 reads may disagree with the earlier Z43 evidence.
 * Never hide the live Library until its settled lists also confirm empty. */
export function confirmedEmptyLibrary(status, quoteList, footageList) {
  return status === "empty" && quoteList?.getAttribute("data-z42-state") === "available" &&
    Boolean(footageList) && !quoteList.querySelector("[data-z42-card]") &&
    !footageList.querySelector("[data-z41-card]");
}

/** Uses readProject's authorized GET closure; never writes or retries. */
export async function readLibraryStatus(get, timelineId, footage) {
  if (!validId(timelineId) || footage?.status !== "available" || !validId(footage.projectId)) return null;
  const base = "/authoring/research/" + key(timelineId) + "/projects/" + key(footage.projectId) + "/quotes";
  try {
    const response = await get(base);
    if (!response.ok) return null;
    const quotes = quotePage(await response.json(), footage.projectId);
    if (!quotes) return null;
    let pictureStatus = null;
    // Z42 currently makes no thumbnail requests. Probe just the first listed
    // quote; do not claim to have checked every picture in the catalog.
    const first = quotes.quotes[0];
    if (first) {
      const picture = await get(base + "/" + key(first.itemId) + "/thumbnail?version=" + first.itemVersion);
      pictureStatus = picture.status;
      // Only the status is evidence; do not keep the picture bytes.
      try { await picture.body?.cancel(); } catch { /* The status is already read. */ }
    }
    return libraryStatus({ footage, quotes, pictureStatus });
  } catch { return null; }
}
