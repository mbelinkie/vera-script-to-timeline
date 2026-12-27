import { readFootageCatalog } from "./z41-library-data.js";
import { readQuoteCatalog } from "./z42-catalog.js";
import { validId } from "./z42-quote-model.js";
import { audioChoice } from "./z71-audio-placement.js";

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
      const record = field === "audio" ? audioChoice(item, target) : item;
      if (!validId(record?.itemId) || !Number.isSafeInteger(record.itemVersion) ||
          record.itemVersion < 1 || seen.has(record.itemId.toLowerCase())) return null;
      seen.add(record.itemId.toLowerCase());
      items.push(item);
    }
    if (body.nextOffset === null) return { status: "available", projectId: target, [field]: items };
    if (!Number.isSafeInteger(body.nextOffset) || body.nextOffset <= offset || !body[field].length) return null;
    offset = body.nextOffset;
  }
  return null;
}
