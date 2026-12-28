// Authoring consumes only a confirmed, authenticated single-item import.
// The shared Research dialog owns search, confirmation and the POST/replay.
import { captureLibraryCard, captureStillCard, resolvePickerTarget } from "./z53-card-drag-model.js";
import { resolveQuoteTarget, quoteIdentity } from "./z54-quote-placement-model.js";
import { audioChoice } from "./z71-audio-placement.js";
import { selectedDropPlacement } from "../visual-selection.js";

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const same = (a, b) => uuid(a) && uuid(b) && a.toLowerCase() === b.toLowerCase();
const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const editable = role => role === "producer" || role === "editor";
const validRequest = r => [r?.targetProjectId, r?.originProjectId, r?.operationId, r?.itemId].every(uuid) &&
  !same(r.targetProjectId, r.originProjectId) && positive(r.version);

export function importedPlacementIdentity(request, receipt) {
  if (!validRequest(request) || !same(request.originProjectId, receipt?.originProjectId) ||
      !same(request.operationId, receipt?.operationId) || !Array.isArray(receipt.items) ||
      receipt.items.length !== 1) return null;
  const row = receipt.items[0];
  if (!same(row?.originItemId, request.itemId) || row.originVersion !== request.version ||
      !uuid(row.targetItemId) || !positive(row.targetVersion) || same(row.targetItemId, request.itemId) ||
      !["imported", "skipped"].includes(row.status) ||
      receipt.imported !== Number(row.status === "imported") ||
      receipt.skipped !== Number(row.status === "skipped")) return null;
  return Object.freeze({ projectId: request.targetProjectId.toLowerCase(),
    itemId: row.targetItemId.toLowerCase(), version: row.targetVersion });
}

export function resolveImportDestination(document, kind, destination) {
  // A script row without words can't hold a Research still (WORDLESS_RESEARCH_STILL_UNSUPPORTED).
  if (kind === "still" && destination?.mode === "gap") return null;
  if (kind === "clip" || kind === "still") return resolvePickerTarget(document, destination);
  if (kind === "quote") return resolveQuoteTarget(document, destination);
  if (kind === "audio") return selectedDropPlacement(document, destination);
  return null;
}

// The refresh port returns the actual authorized target catalog, never a
// search result or an origin card reconstructed with a different ID.
export function importedPlacementSource(document, kind, identity, catalog) {
  if (catalog?.status !== "available" || !same(catalog.projectId, identity.projectId)) return null;
  const { projectId, itemId, version } = identity;
  if (kind === "clip") return captureLibraryCard(document, catalog, { projectId, clipId: itemId, clipVersion: version });
  if (kind === "still") return captureStillCard(document, catalog, { researchProjectId: projectId, itemId, itemVersion: version });
  if (kind === "quote") {
    const found = catalog.cards?.filter(card => same(card.itemId, itemId));
    if (found?.length !== 1) return null;
    const id = quoteIdentity(found[0]);
    return id && same(id.projectId, projectId) && id.itemVersion === version ? found[0] : null;
  }
  if (kind === "audio") {
    const found = catalog.audio?.filter(item => same(item.selection?.itemId, itemId));
    if (found?.length !== 1) return null;
    const choice = audioChoice(found[0], projectId);
    return choice?.itemVersion === version ? choice : null;
  }
  return null;
}

const scopeKey = scope => JSON.stringify([scope?.timelineProjectId, scope?.targetProjectId, scope?.actorId,
  scope?.role, scope?.membershipVersion, scope?.admissionGeneration, scope?.archived]);
const retained = message => ({ status: "imported-not-placed", message });

// One mount-owned placement intent per operation. The only retry is an
// explicit Check again with the same request and destination after ambiguity.
// No rollback of a confirmed copy, even when the writer refuses placement.
export function createImportPlacement({ edits, scope, current, readTarget, refreshView = async () => {}, operations = new Map(), destinationCurrent = () => true }) {
  const initial = { ...scope() }, key = scopeKey(initial), owner = {};
  const editSession = edits?.sessionIdentity;
  let closed = false;
  const live = () => !closed && current() && scopeKey(scope()) === key;
  const model = () => edits?.state()?.document;
  const writable = () => live() && editable(initial?.role) && !initial?.archived &&
    uuid(initial?.actorId) && uuid(initial?.targetProjectId) &&
    edits?.writable && edits.sessionIdentity === editSession && same(model()?.projectId, initial.timelineProjectId);
  const finishRefresh = async () => { if (live()) try { await refreshView(live); } catch { /* Copy is still retained. */ } };
  async function confirm(input, submit, { checkAgain = false } = {}) {
    const { request, kind, destination } = input ?? {};
    if (!validRequest(request) || !same(request.targetProjectId, initial?.targetProjectId) ||
        !writable() || !destinationCurrent(kind, destination) || !resolveImportDestination(model(), kind, destination) || typeof submit !== "function")
      return { status: "refused" };
    const operation = request.operationId.toLowerCase();
    const frozen = structuredClone({ request: { targetProjectId: request.targetProjectId.toLowerCase(),
      originProjectId: request.originProjectId.toLowerCase(), operationId: request.operationId.toLowerCase(),
      itemId: request.itemId.toLowerCase(), version: request.version }, kind, destination });
    const signature = JSON.stringify(frozen);
    const prior = operations.get(operation);
    if (prior && (!checkAgain || prior.owner !== owner || prior.status !== "unknown" || prior.signature !== signature) || !prior && checkAgain)
      return { status: "duplicate" };
    const state = { status: "pending", signature, owner };
    operations.set(operation, state);
    const placementCurrent = () => writable() && destinationCurrent(kind, frozen.destination) && !!resolveImportDestination(model(), kind, frozen.destination);
    let result;
    try {
      // submit is the dialog's authenticated transport, bound to the target
      // path. The receipt itself has no targetProjectId field.
      result = await submit(structuredClone(frozen.request));
    } catch { result = { status: "unknown" }; }
    if (result?.status === "denied") {
      state.status = "denied";
      return { status: "denied" };
    }
    const identity = result?.status === "confirmed" && same(result.targetProjectId, frozen.request.targetProjectId) &&
      importedPlacementIdentity(frozen.request, result.receipt);
    if (!identity) {
      state.status = live() ? "unknown" : "cancelled";
      return { status: "unknown" };
    }
    state.status = "confirmed"; // Consume before any refresh or writer await.
    try {
      if (!live()) return retained("The copy was confirmed; placement was cancelled.");
      const catalog = await readTarget(kind, identity, live);
      if (!placementCurrent()) return retained("Imported; choose a current script destination.");
      const source = importedPlacementSource(model(), kind, identity, catalog);
      if (!source) return retained("Imported; the exact target item is not available for placement.");
      let placed;
      if (kind === "quote") placed = await edits.placeQuote(source, frozen.destination, { current: placementCurrent });
      else if (kind === "audio") placed = await edits.placeAudio(source, frozen.destination, false, { current: placementCurrent });
      else placed = await edits.drag({ kind: "library-picker", media: kind,
        destination: frozen.destination, source, ...(kind === "still" ? { catalog } : {}) }, { current: placementCurrent });
      return placed?.ok ? { status: "placed" } :
        retained("Imported; placement could not be confirmed. The Library copy remains.");
    } catch { return retained("Imported; placement could not be confirmed. The Library copy remains."); }
    finally { await finishRefresh(); }
  }
  return { confirm, cancel() { closed = true; } };
}
