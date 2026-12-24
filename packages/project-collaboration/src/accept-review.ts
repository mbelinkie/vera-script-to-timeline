import type { CollaborationClient } from "./client.js";
import { sameJson, type JsonObject } from "./tree.js";

/** Why nothing was written. The reviewer refreshes the review, or edits by hand. */
export class ReviewAcceptError extends Error {
  constructor(message: string, readonly rowIds: readonly string[]) {
    super(message);
    this.name = "ReviewAcceptError";
  }
}

type Item = JsonObject & { id: string };
const LISTS = ["rowTransitions", "rowAudioSpans", "rowReferences"] as const;
// The server keeps these for the live document. A review never decides them.
const SERVER_FIELDS = new Set(["liveHeadSequence", "liveStateVector", "liveContentHash", "rowEditRevision"]);

const items = (value: unknown): Item[] => Array.isArray(value) ? value as Item[] : [];
/** Order keys are rewritten whenever a review moves a row. The list order is what counts. */
const content = (item: Item | undefined) => {
  if (!item) return undefined;
  const rest: JsonObject = { ...item };
  delete rest.orderKey;
  return rest;
};

/**
 * What the review changed in one list, put onto what the list holds now. An
 * item somebody else changed since the review opened is reported, never merged:
 * the accepted words and frames were measured on the version that was reviewed.
 */
function carry(reviewed: Item[], accepted: Item[], live: Item[], stale: string[]): Item[] {
  const before = new Map(reviewed.map((item) => [item.id, item]));
  const after = new Map(accepted.map((item) => [item.id, item]));
  const now = new Map(live.map((item) => [item.id, item]));
  const changed = new Set([...before.keys(), ...after.keys()].filter((id) =>
    !sameJson(content(before.get(id)), content(after.get(id)))));
  for (const id of changed) if (!sameJson(content(before.get(id)), content(now.get(id)))) stale.push(id);

  const order = (list: Item[], keep: (id: string) => boolean) => list.map(({ id }) => id).filter(keep);
  const survives = (id: string) => before.has(id) && after.has(id);
  const reordered = !sameJson(order(reviewed, survives), order(accepted, survives));
  if (reordered && !sameJson(order(live, (id) => before.has(id)), order(reviewed, () => true))) {
    // Two people moved rows: no order can be called the reviewed one.
    stale.push(...order(live, (id) => before.has(id)).filter((id, index) => reviewed[index]?.id !== id));
  }
  const result = (reordered ? accepted : live).flatMap(({ id }) => {
    if (reordered && before.has(id) && !now.has(id)) return []; // Somebody else removed it.
    if (before.has(id) && !after.has(id)) return [];
    const item = changed.has(id) ? after.get(id)! : now.get(id);
    return item ? [{ ...item, ...(now.has(id) && now.get(id)!.orderKey !== undefined ? { orderKey: now.get(id)!.orderKey! } : {}) }] : [];
  });
  const place = (item: Item, neighbours: Item[]) => {
    const earlier = neighbours.slice(0, neighbours.findIndex(({ id }) => id === item.id)).reverse();
    const anchor = earlier.find(({ id }) => result.some((entry) => entry.id === id));
    result.splice(anchor ? result.findIndex(({ id }) => id === anchor.id) + 1 : 0, 0, item);
  };
  const missing = (item: Item) => !result.some(({ id }) => id === item.id);
  // New rows go after the row they followed, whoever added them.
  for (const item of accepted) if (!before.has(item.id) && missing(item)) place(item, accepted);
  for (const item of live) if (!before.has(item.id) && missing(item)) place(item, live);
  return result;
}

/**
 * Write an accepted Resolve review into the shared script as one change.
 *
 * `reviewed` is the script the review was made against and `accepted` what
 * `reconcile_script` returned for it. Everything a second person has done
 * elsewhere since then stays. If they touched something the review changes,
 * nothing is written and the rows are named. One Undo takes back all of it.
 */
export function acceptReviewedScript(client: CollaborationClient, reviewed: JsonObject, accepted: JsonObject): void {
  const live = client.read().document as JsonObject | undefined;
  if (!live || live.id !== reviewed.id || live.id !== accepted.id || live.projectId !== reviewed.projectId) {
    throw new ReviewAcceptError("This review belongs to another script.", []);
  }
  const draft = (document: JsonObject) => document.activeDraft as JsonObject;
  const known = new Set<string>([...LISTS, "activeDraft", ...SERVER_FIELDS]);
  const unexpected = [...new Set([...Object.keys(reviewed), ...Object.keys(accepted)])]
    .filter((key) => !known.has(key) && !sameJson(reviewed[key], accepted[key]));
  if (unexpected.length) throw new ReviewAcceptError(`The review changed something it can't: ${unexpected.join(", ")}.`, []);

  const stale: string[] = [];
  const blocks = carry(items(draft(reviewed).blocks), items(draft(accepted).blocks), items(draft(live).blocks), stale);
  const supporting = carry(items(draft(reviewed).supportingItems), items(draft(accepted).supportingItems),
    items(draft(live).supportingItems), stale);
  const lists = LISTS.map((key) => [key, carry(items(reviewed[key]), items(accepted[key]), items(live[key]), stale)] as const);
  if (stale.length) {
    throw new ReviewAcceptError("Someone changed this part of the script since the review opened. Refresh the review.", [...new Set(stale)]);
  }
  // Its own Undo step: never joined to typing just before or just after it.
  client.undoManager.stopCapturing();
  client.change((root) => {
    const document = root.document as JsonObject;
    draft(document).blocks = blocks;
    draft(document).supportingItems = supporting;
    for (const [key, value] of lists) {
      if (value.length) document[key] = value;
      else if (document[key] !== undefined && accepted[key] === undefined) delete document[key];
      else if (document[key] !== undefined) document[key] = value;
    }
  });
  client.undoManager.stopCapturing();
}
