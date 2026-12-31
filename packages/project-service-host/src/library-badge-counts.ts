import { deserializeAuthoringDocumentV2 } from "@vera/contracts/authoring-v2";
import { publicResearchQuote } from "@vera/contracts/research-clip-client";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";
import { savedLibraryUses, selectLibraryProject, footageCatalogCards } from "../browser/next/z41-library-data.js";
import { selectQuoteProject, projectQuoteCards } from "../browser/next/z42-quote-model.js";
import type { AuthoringResearchAccess, AuthoringResearchCatalog } from "./authoring.js";

type Head = { revision: number; digest: string; document: ScriptDocumentV2 };
type CatalogClip = Awaited<ReturnType<AuthoringResearchCatalog["clip"]>>;
const reply = (status: number, body: unknown) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff" },
});
const unavailable = () => reply(503, { error: "library_counts_unavailable" });
const stale = () => reply(409, { error: "library_counts_stale" });
const forbidden = () => reply(403, { error: "research_project_forbidden" });

/** A count-only projection of the existing Library card catalogs. No content,
 * client-selected Research project, live-edit flush or partial count escapes. */
export async function handleLibraryBadgeCounts(
  request: Request, timelineProjectId: string, research: AuthoringResearchAccess,
  readSavedHead: (request: Request) => Promise<Response>, authorization: string,
  projectClip: (clip: CatalogClip) => unknown,
): Promise<Response> {
  const projectId = timelineProjectId.toLowerCase();
  const url = new URL(`/v1/projects/${projectId}/document`, request.url);
  const { catalog } = research;
  const readHead = async (): Promise<Head | Response> => {
    const result = await readSavedHead(new Request(url, { headers: { authorization }, signal: request.signal }));
    if (!result.ok) return reply([401, 403, 404].includes(result.status) ? result.status : 503,
      { error: "saved_script_unavailable" });
    const head: unknown = await result.json().catch(() => null);
    if (!head || typeof head !== "object" || Array.isArray(head)) return unavailable();
    const value = head as Record<string, unknown>;
    if (typeof value.projectId !== "string" || value.projectId.toLowerCase() !== projectId ||
        typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
        typeof value.digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(value.digest)) return unavailable();
    const decoded = deserializeAuthoringDocumentV2(JSON.stringify(value.document ?? null));
    if (!decoded.ok || decoded.document.projectId.toLowerCase() !== projectId) return unavailable();
    return { revision: value.revision, digest: value.digest, document: decoded.document };
  };

  try {
    // The dispatch has already checked Timeline authorization; the saved head
    // port independently enforces view permission and never flushes live edits.
    const head = await readHead();
    if (head instanceof Response) return head;
    if (!catalog.quotes) return unavailable();
    const uses = savedLibraryUses(head.document);
    const active = uses.filter(use => use.surface === "script").map(use => use.projectId);
    request.signal.throwIfAborted();
    const visible = await catalog.projects();
    request.signal.throwIfAborted();
    const footageId = selectLibraryProject(visible, active, projectId);
    const quoteId = selectQuoteProject(visible, head.document, projectId);
    if (!footageId || !quoteId) return unavailable();

    // The route dispatch already checked Timeline membership. Keep Research
    // authorization and project selection bounded to the start/end of this
    // request, not every quote page in a potentially large catalog.
    const visibleIds = visible.map(({ id }) => id.toLowerCase()).sort();
    const listed = catalog.placementCatalog ? await catalog.placementCatalog(footageId, request.signal)
      : { clips: await catalog.clips(footageId, request.signal), plainClips: [] };
    const clips = footageCatalogCards(footageId, listed.clips.map(clip => projectClip(clip)), uses, listed.plainClips);
    if (clips === null) return unavailable();
    const quotes: ReturnType<typeof publicResearchQuote>[] = [];
    let offset = 0;
    for (let page = 0; page < 100; page++) {
      request.signal.throwIfAborted();
      const result = await catalog.quotes(quoteId, offset);
      request.signal.throwIfAborted();
      if (!Array.isArray(result.quotes)) return unavailable();
      quotes.push(...result.quotes.map(publicResearchQuote));
      if (result.nextOffset === null) {
        const cards = projectQuoteCards(quotes, head.document, quoteId, visible.length === 1);
        if (cards === null || !Number.isSafeInteger(cards.length + clips.length)) return unavailable();
        // Recheck permission and visibility once after pagination. A catalog
        // change invalidates the projection; unrelated saved Stash/metadata
        // changes do not, because they cannot change either selected project.
        request.signal.throwIfAborted();
        await research.authorizeTimelineProject(timelineProjectId);
        const latestVisible = await catalog.projects();
        request.signal.throwIfAborted();
        const latestVisibleIds = latestVisible.map(({ id }) => id.toLowerCase()).sort();
        const visibleIdsStillMatch = visibleIds.length === latestVisibleIds.length &&
          visibleIds.every((id, index) => id === latestVisibleIds[index]);
        const latestIds = new Set(latestVisibleIds);
        if (!latestIds.has(footageId) || !latestIds.has(quoteId)) return forbidden();
        const latest = await readHead();
        if (latest instanceof Response) return latest;
        request.signal.throwIfAborted();
        const latestUses = savedLibraryUses(latest.document);
        const latestActive = latestUses.filter(use => use.surface === "script").map(use => use.projectId);
        if (selectLibraryProject(latestVisible, latestActive, projectId) !== footageId ||
            selectQuoteProject(latestVisible, latest.document, projectId) !== quoteId) {
          return visibleIdsStillMatch ? stale() : unavailable();
        }
        request.signal.throwIfAborted();
        return reply(200, { quotes: cards.length, clips: clips.length });
      }
      if (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset || !result.quotes.length) return unavailable();
      offset = result.nextOffset;
    }
    return unavailable();
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof ProjectAuthError) return reply(error.status, { error: error.code });
    // Never forward upstream error text, headers, catalog IDs or partial data.
    return unavailable();
  }
}
