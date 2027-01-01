import { validId, selectQuoteProject, projectQuoteCards, validQuotePage } from "./z42-quote-model.js";
import { catalogJson, catalogResponse, retryLibraryRead } from "./library-read-retry.js";

const unavailable = () => ({ status: "unavailable", cards: [] });

// Authorized same-origin host reads only. A later denied or malformed page
// invalidates the entire result; never publish a partially authorized catalog.
export async function readQuoteCatalog(get, timelineId, document, current = () => true) {
  return retryLibraryRead(() => quoteCatalogAttempt(get, timelineId, document, current), unavailable, current);
}

async function quoteCatalogAttempt(get, timelineId, document, current) {
  if (!validId(timelineId) || document?.projectId !== timelineId || !current()) return unavailable();
  const base = "/authoring/research/" + timelineId + "/projects";
  const response = await catalogResponse(get, base, current);
  if (!response.ok) return unavailable();
  const { projects } = await catalogJson(response, current);
  if (!current()) return unavailable();
  const projectId = selectQuoteProject(projects, document, timelineId);
  if (!projectId) return unavailable();
  const quotes = [], seen = new Set();
  let offset = 0;
  // Bound the read even if a malformed server keeps advancing offsets.
  for (let page = 0; page < 100; page++) {
    const result = await catalogResponse(get, base + "/" + projectId + "/quotes?offset=" + offset, current);
    if (!result.ok) return unavailable();
    const body = await catalogJson(result, current);
    if (!current() || !validQuotePage(body?.quotes, projectId, seen)) return unavailable();
    quotes.push(...body.quotes);
    if (body.nextOffset === null) {
      const cards = projectQuoteCards(quotes, document, projectId, projects.length === 1);
      return cards !== null && current() ? { status: "available", projectId, cards } : unavailable();
    }
    if (!Number.isSafeInteger(body.nextOffset) || body.nextOffset <= offset || !body.quotes.length) return unavailable();
    offset = body.nextOffset;
  }
  return unavailable();
}

// The host checks the live quote version and verifies kept image bytes. Never
// use an upstream URL or hand a session credential to an image element.
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const maxImageBytes = 20 * 1024 * 1024; // Research's existing kept-original limit.
const pictureUnavailable = () => ({ status: "unavailable" });

async function readPicture(get, path, current) {
  if (!current()) return pictureUnavailable();
  let reader, response;
  try {
    response = await get(path);
    if (!current() || response.redirected) return pictureUnavailable();
    if (response.status === 404) {
      const body = await response.json();
      return current() && body?.error === "research_quote_picture_unavailable" ? { status: "missing" } : pictureUnavailable();
    }
    const type = response.headers?.get("content-type");
    if (response.status !== 200 || !imageTypes.has(type)) return pictureUnavailable();
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/u.test(length) || Number(length) < 1 || Number(length) > maxImageBytes)) return pictureUnavailable();
    reader = response.body?.getReader();
    if (!reader) return pictureUnavailable();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (!current()) return pictureUnavailable();
      if (done) break;
      size += value.byteLength;
      if (size > maxImageBytes) return pictureUnavailable();
      chunks.push(value);
    }
    if (!size || (length !== null && size !== Number(length))) return pictureUnavailable();
    return { status: "available", blob: new Blob(chunks, { type }) };
  } catch { return pictureUnavailable(); }
  finally {
    if (reader) await reader.cancel().catch(() => undefined);
    else if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => undefined);
  }
}

// Match read-project's established account/local enrollment protocol without
// touching shared app/reader files or importing the mutating legacy app.
export async function authorizedQuoteCatalog(saved, request, proof, signal, current) {
  const live = () => !signal.aborted && current();
  const timelineId = saved?.project?.projectId;
  const document = saved?.head?.document;
  if (!validId(timelineId) || saved?.head?.projectId !== timelineId ||
      document?.projectId !== timelineId || !live()) return unavailable();
  // Each attempt re-verifies the account and starts at offset zero. The
  // inner catalog attempt must not independently retry.
  return retryLibraryRead(async () => {
    const headers = { "X-VERA-Authoring": "1" };
    const get = path => request(path, {
      method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    const account = await catalogResponse(get, "/authoring/account", live);
    if (!account.ok && account.status !== 404) return unavailable();
    const identity = await catalogJson(account, live);
    if (!live() || identity?.mode !== saved.headerContext?.mode) return unavailable();
    if (account.status === 404 && identity.mode === "local") {
      if (typeof proof !== "string" || !/^[0-9a-f]{64}$/u.test(proof)) return unavailable();
      headers["X-VERA-Session"] = proof;
    } else if (account.ok && identity.mode === "account" &&
        typeof identity.csrfToken === "string" && identity.csrfToken.length) {
      headers["X-VERA-CSRF"] = identity.csrfToken;
    } else return unavailable();
    const catalog = await quoteCatalogAttempt(get, timelineId, document, live);
    if (catalog.status !== "available" || !live()) return unavailable();
    // Capture exact authorized item/version paths, not caller-supplied IDs.
    // Phase 2 owns decoding, per-card display and object URL lifetime.
    const paths = new Map(catalog.cards.map(card => [card,
      `/authoring/research/${timelineId}/projects/${catalog.projectId}/quotes/${card.itemId}/thumbnail?version=${card.itemVersion}`]));
    return { ...catalog, readPicture: card => {
      const path = paths.get(card);
      return path ? readPicture(get, path, live) : Promise.resolve(pictureUnavailable());
    } };
  }, unavailable, live, signal);
}
