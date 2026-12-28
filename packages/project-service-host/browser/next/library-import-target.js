import { readFootageCatalog } from "./z41-library-data.js";
import { readQuoteCatalog } from "./z42-catalog.js";
import { validId } from "./z42-quote-model.js";

// Library-owned projection and refresh. The page supplies its live receipt,
// authorized reader and redraw lifecycle, but does not read or project cards.
export function createLibraryImportCapability({ operations, project, receipt, session, state, access, redraw, redrawing = () => undefined }) {
  // A redraw under way makes its own copy current, so it must get the new catalog too.
  const publish = catalog => { for (const owner of [project(), receipt(), redrawing()]) if (owner) owner.libraryFootage = catalog; };
  return {
    operations,
    scope: () => ({ timelineProjectId: project()?.project.projectId, targetProjectId: project()?.libraryFootage?.projectId,
      ...access(), role: receipt()?.headerContext?.role, archived: receipt()?.headerContext?.archived }),
    async readTarget(kind, identity, current) {
      const doc = state()?.document;
      const get = session();
      if (!get || !current() || identity.projectId !== project()?.libraryFootage?.projectId) return null;
      const catalog = await readImportedTarget(get, doc, kind, identity, current);
      if (!current() || !catalog) return null;
      if (kind === "clip") {
        // The existing writer resolves the clip against the shared catalog.
        publish(catalog);
      }
      return catalog;
    },
    async refreshView(live) {
      const saved = project(), get = session();
      const current = () => live() && saved && project() === saved && get === session();
      if (!get || !saved) return;
      const doc = state()?.document ?? saved.head.document;
      const catalog = await readFootageCatalog(get, saved.project.projectId, doc, current);
      if (!current() || catalog.status !== "available" || catalog.projectId !== saved.libraryFootage?.projectId) return;
      publish(catalog);
      await redraw(doc);
    },
  };
}

export async function readImportedTarget(get, document, kind, identity, current) {
  const timelineId = document?.projectId;
  if (!validId(timelineId) || !validId(identity?.projectId) || !current()) return null;
  const target = identity.projectId;
  if (kind === "clip" || kind === "quote") {
    const read = kind === "clip" ? readFootageCatalog : readQuoteCatalog;
    const catalog = await read(get, timelineId, document, current);
    return current() && catalog.projectId === target ? catalog : null;
  }
  const field = kind === "still" ? "stills" : kind === "audio" ? "audio" : null;
  if (!field) return null;
  const items = [], seen = new Set();
  let offset = 0;
  for (let page = 0; page < 100 && current(); page++) {
    const response = await get("/authoring/research/" + timelineId + "/projects/" + target + "/" + field + "?offset=" + offset);
    if (!response.ok || response.redirected || !current()) return null;
    const body = await response.json();
    if (!current() || !Array.isArray(body?.[field])) return null;
    for (const item of body[field]) {
      // Sound that can't be placed yet is still a real row; the chosen one is checked when it is placed.
      const record = field === "audio" ? item?.selection : item;
      if (!validId(record?.itemId) || (field === "audio" && record.researchProjectId !== target) || !Number.isSafeInteger(record.itemVersion) ||
          record.itemVersion < 1 || seen.has(record.itemId.toLowerCase())) return null;
      seen.add(record.itemId.toLowerCase());
      items.push(item);
    }
    if (body.nextOffset === null) return { status: "available", projectId: target, [field]: items };
    if (!Number.isSafeInteger(body.nextOffset) || body.nextOffset <= offset) return null; // An empty page can have more after it.
    offset = body.nextOffset;
  }
  return null;
}
