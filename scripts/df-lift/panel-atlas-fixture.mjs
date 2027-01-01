// Private #1877 saved fixture. No design seed changes or real media.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const longText = "The harbor crew checked the signal again after the morning tide. The notes must remain readable when a section contains a long explanation, including the next measurement and the details of the second inspection.";
const section = (title, orderKey) => ({ type: "section", id: randomUUID(), title, orderKey, version: 1 });
function row(text, orderKey) {
  return { type: "narration", id: randomUUID(), orderKey, text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
}

export function atlasDocument() {
  const first = section("First inspection", "section-1");
  const second = section("Second inspection", "section-2");
  const live1 = row("The crew began with the gauge.", "row-1");
  const live2 = row("The crew returned to the pier.", "row-2");
  const note = row(longText, "row-3");
  const extra1 = row("Saved from the first inspection. " + longText, "row-4");
  const extra2 = row("Saved from the second inspection.", "row-5");
  const bundle = (saved, anchor, heading) => ({ id: randomUUID(), rows: [saved], supportingItems: [],
    ...(anchor ? { originalGap: { sectionId: heading.id, afterRowId: anchor.id, beforeRowId: null } } : {}) });
  return {
    schemaVersion: "script-document/v2", id: randomUUID(), projectId: randomUUID(),
    title: "Synthetic panel atlas 1877",
    activeDraft: { blocks: [first, live1, second, live2], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64),
    stash: [bundle(note), bundle(extra1, live1, first), bundle(extra2, live2, second)],
    stashOutline: [note, extra1, extra2].map((saved, index) => ({ rowId: saved.id, kind: index === 0 ? "note" : "row",
      sectionId: null, parentRowId: null })),
    stashGroups: [],
  };
}

// Same enrolled fixture creation seam as the existing seeded checks; no
// intercepted responses, direct database writes, or session proof in evidence.
export async function provisionAtlasFixture(page) {
  const document = atlasDocument();
  const request = async (pathname, method = "GET", body) => {
    const result = await page.evaluate(async ({ pathname, method, body }) => {
      const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, { pathname, method, body });
    assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
    return result.body;
  };
  const created = await request("/authoring/projects", "POST", { projectId: document.projectId, title: document.title,
    clientRequestId: randomUUID(), document });
  const readSaved = () => request("/authoring/projects/" + document.projectId + "/document");
  const saved = await readSaved();
  assert.equal(created.project?.projectId, document.projectId);
  assert.equal(saved.projectId, document.projectId);
  assert.deepEqual(saved.document, document);
  assert.equal(saved.revision, 0);
  assert.equal(saved.digest, created.documentDigest);
  return { projectId: document.projectId, saved, readSaved };
}
