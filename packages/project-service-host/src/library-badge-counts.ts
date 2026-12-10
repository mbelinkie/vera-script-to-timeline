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
    const visible = await catalog.projects();
    const footageId = selectLibraryProject(visible, active);
    const quoteId = selectQuoteProject(visible, head.document);
    if (!footageId || !quoteId) return unavailable();

    // Match the old catalog reads' fresh access checks, and refuse a changed
    // selection (e.g. a newly ambiguous visible project list) rather than
    // combining catalogs that no longer describe the same saved project.
    const requireCurrentSelection = async (): Promise<Response | null> => {
      request.signal.throwIfAborted();
      await research.authorizeTimelineProject(timelineProjectId);
      const current = await catalog.projects();
      const ids = new Set(current.map(({ id }) => id.toLowerCase()));
      if (!ids.has(footageId) || !ids.has(quoteId)) return forbidden();
      if (selectLibraryProject(current, active) !== footageId ||
          selectQuoteProject(current, head.document) !== quoteId) return unavailable();
      return null;
    };

    const beforeClips = await requireCurrentSelection();
    if (beforeClips) return beforeClips;
    const clips = footageCatalogCards(footageId, (await catalog.clips(footageId)).map(projectClip), uses);
    if (clips === null) return unavailable();
    const quotes: ReturnType<typeof publicResearchQuote>[] = [];
    let offset = 0;
    for (let page = 0; page < 100; page++) {
      const beforePage = await requireCurrentSelection();
      if (beforePage) return beforePage;
      const result = await catalog.quotes(quoteId, offset);
      if (!Array.isArray(result.quotes)) return unavailable();
      quotes.push(...result.quotes.map(publicResearchQuote));
      if (result.nextOffset === null) {
        const cards = projectQuoteCards(quotes, head.document, quoteId, visible.length === 1);
        if (cards === null || !Number.isSafeInteger(cards.length + clips.length)) return unavailable();
        const finalSelection = await requireCurrentSelection();
        if (finalSelection) return finalSelection;
        // A final authorized saved-head read is the last awaited step. A save
        // or permission change while Research was pending invalidates the read.
        await research.authorizeTimelineProject(timelineProjectId);
        const latest = await readHead();
        if (latest instanceof Response) return latest;
        if (latest.revision !== head.revision || latest.digest !== head.digest ||
            latest.document.id !== head.document.id ||
            (latest.document.rowEditRevision ?? 0) !== (head.document.rowEditRevision ?? 0)) return stale();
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
