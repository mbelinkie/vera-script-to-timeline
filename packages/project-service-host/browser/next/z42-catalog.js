import { validId, selectQuoteProject, projectQuoteCards } from "./z42-quote-model.js";

const unavailable = () => ({ status: "unavailable", cards: [] });

// Authorized same-origin host reads only. A later denied or malformed page
// invalidates the entire result; never publish a partially authorized catalog.
export async function readQuoteCatalog(get, timelineId, document, current = () => true) {
  if (!validId(timelineId) || document?.projectId !== timelineId || !current()) return unavailable();
  const base = "/authoring/research/" + timelineId + "/projects";
  try {
    const response = await get(base);
    if (!response.ok || !current()) return unavailable();
    const { projects } = await response.json();
    if (!current()) return unavailable();
    const projectId = selectQuoteProject(projects, document);
    if (!projectId) return unavailable();
    const quotes = [];
    let offset = 0;
    // Bound the read even if a malformed server keeps advancing offsets.
    for (let page = 0; page < 100; page++) {
      const result = await get(base + "/" + projectId + "/quotes?offset=" + offset);
      if (!result.ok || !current()) return unavailable();
      const body = await result.json();
      if (!current() || !Array.isArray(body?.quotes)) return unavailable();
      quotes.push(...body.quotes);
      if (body.nextOffset === null) {
        const cards = projectQuoteCards(quotes, document, projectId, projects.length === 1);
        return cards !== null && current() ? { status: "available", projectId, cards } : unavailable();
      }
      if (!Number.isSafeInteger(body.nextOffset) || body.nextOffset <= offset || !body.quotes.length) return unavailable();
      offset = body.nextOffset;
    }
  } catch { /* No failed response body, credentials or partial records escape. */ }
  return unavailable();
}

// Match read-project's established account/local enrollment protocol without
// touching shared app/reader files or importing the mutating legacy app.
export async function authorizedQuoteCatalog(saved, request, proof, signal, current) {
  const timelineId = saved?.project?.projectId;
  const document = saved?.head?.document;
  if (!validId(timelineId) || saved?.head?.projectId !== timelineId ||
      document?.projectId !== timelineId || !current()) return unavailable();
  const headers = { "X-VERA-Authoring": "1" };
  const get = path => request(path, {
    method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  try {
    const account = await get("/authoring/account");
    const identity = await account.json();
    if (!current() || identity?.mode !== saved.headerContext?.mode) return unavailable();
    if (account.status === 404 && identity.mode === "local") {
      if (typeof proof !== "string" || !/^[0-9a-f]{64}$/u.test(proof)) return unavailable();
      headers["X-VERA-Session"] = proof;
    } else if (account.ok && identity.mode === "account" &&
        typeof identity.csrfToken === "string" && identity.csrfToken.length) {
      headers["X-VERA-CSRF"] = identity.csrfToken;
    } else return unavailable();
    return await readQuoteCatalog(get, timelineId, document, current);
  } catch { return unavailable(); }
}
