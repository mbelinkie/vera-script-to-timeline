// Isolated saved-script fixtures for DF-77; never modify the shared seed.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const entity = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const heading = (n, title) => ({ type: "section", id: entity(n), orderKey: `section-${n}`, title, version: 1 });
function narration(n, text) {
  return { type: "narration", id: entity(n), orderKey: `row-${n}`, text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map((match, i) => ({ id: entity(n * 100 + i + 1),
      value: match[0], startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: entity(n * 100 + 90), version: 1, slots: [{
      id: entity(n * 100 + 91), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
}

export function z77FixtureDocument({ missing = false, projectId = randomUUID(), documentId = randomUUID() } = {}) {
  const first = narration(101, "The harbor crew checked the gauge.");
  const second = narration(102, "The next tide turned.");
  if (missing) second.primaryVisualSequence.slots = [];
  return {
    schemaVersion: "script-document/v2", id: documentId, projectId,
    title: missing ? "Synthetic Prompter missing camera" : "Synthetic Prompter base",
    activeDraft: { blocks: [heading(10, "The harbor"), first,
      { type: "direction", id: entity(20), orderKey: "direction-20", text: "PAUSE", buildBehavior: "none", version: 1 },
      second], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64),
  };
}

async function provision(page, { baseProjectId } = {}, document) {
  assert.notEqual(document.projectId, baseProjectId);
  const request = async (pathname, method = "GET", body) => {
    const result = await page.evaluate(async ({ pathname, method, body }) => {
      const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, { pathname, method, body });
    assert.ok(result.status >= 200 && result.status < 300, `${method} ${pathname}: ${result.status}`);
    return result.body;
  };
  const created = await request("/authoring/projects", "POST", { projectId: document.projectId, title: document.title,
    clientRequestId: randomUUID(), document });
  const saved = await request(`/authoring/projects/${document.projectId}/document`);
  assert.equal(created.project?.projectId, document.projectId);
  assert.equal(created.duplicateDelivery, false);
  assert.equal(saved.projectId, document.projectId);
  assert.equal(saved.document?.projectId, document.projectId);
  assert.deepEqual(saved.document, document);
  assert.equal(created.documentRevision, 0);
  assert.equal(saved.revision, created.documentRevision);
  assert.match(created.documentDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(saved.digest, created.documentDigest);
  return { projectId: document.projectId, saved, readSaved: () => request(`/authoring/projects/${document.projectId}/document`) };
}

export function provisionZ77Base(page, options) {
  return provision(page, options, z77FixtureDocument());
}
export function provisionZ77MissingCamera(page, options) {
  return provision(page, options, z77FixtureDocument({ missing: true }));
}
