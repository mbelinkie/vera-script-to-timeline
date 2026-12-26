import assert from "node:assert/strict";
import { test } from "node:test";
import { labelDraft, labelChoices, labelIntent } from "../../packages/project-service-host/browser/next/z41-library-labels.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

test("label picker distinguishes canonical names, normalized duplicates, limits and draft formatting", () => {
  const card = { labels: ["Harbor"] };
  assert.deepEqual(labelChoices([card, { labels: ["Ｈarbor", "Night  sky", "night  sky", "Fog"] }], card), ["Night  sky", "Fog"]);
  assert.equal(labelDraft("  New   label  "), "New label");
  assert.equal(labelDraft("x".repeat(81)), null);
  assert.equal(labelDraft("x\u0000y"), null);
  assert.equal(labelIntent(card, "add", "Ｈarbor"), null);
  assert.equal(labelIntent(card, "add", "Night  sky"), "Night  sky");
  assert.equal(labelIntent(card, "remove", "harbor"), null);
  assert.equal(labelIntent(card, "remove", "Harbor"), "Harbor");
  assert.equal(labelIntent({ labels: Array.from({ length: 50 }, (_, i) => "Tag " + i) }, "add", "New"), null);
});

const projectId = "11111111-2222-4333-8444-555555555555";
const researchProjectId = "aaaaaaaa-2222-4333-8444-555555555555";
const clipId = "bbbbbbbb-2222-4333-8444-555555555555";
function fixture() {
  let version = 3, labels = ["Harbor"], refreshes = 0, writes = [], denied = false, lost = false;
  let receiptPatch = {}, labelWrites = true;
  const document = { projectId, activeDraft: { blocks: [] } };
  const card = () => ({ projectId: researchProjectId, clipId, clipVersion: version, labels: [...labels] });
  const catalog = () => ({ status: "available", labelWrites, cards: [card()] });
  const writer = createScriptWriter({ projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) },
    headers: { "X-VERA-Session": "current-actor" }, libraryCatalog: catalog,
    refreshLibraryCatalog: async () => { refreshes++; },
    request: async (path, init) => {
      assert.equal(path, "/authoring/research-clip-label");
      assert.equal(init.headers["X-VERA-Session"], "current-actor");
      const body = JSON.parse(init.body);
      writes.push(body);
      if (denied) return Response.json({}, { status: 403 });
      if (body.expectedVersion !== version) return Response.json({}, { status: 409 });
      labels = body.action === "add" ? [...labels, body.label] : labels.filter(label => label !== body.label);
      version++;
      if (lost) throw new Error("lost");
      return Response.json({ researchProjectId, clipId, version, label: body.label, ...receiptPatch });
    },
  });
  return { writer, document, card, writes, refreshes: () => refreshes,
    collaborator: () => { version++; labels.push("Other actor"); }, deny: () => { denied = true; },
    lose: () => { lost = true; }, corruptReceipt: patch => { receiptPatch = patch; },
    disableLabels: () => { labelWrites = false; } };
}

test("one-step label history reverses and repeats the exact version without a script save", async () => {
  const f = fixture(), w = f.writer;
  const result = await w.editLibraryLabel(f.card(), "add", "Fog");
  assert.equal(result.ok, true);
  assert.deepEqual(w.read().undo, [{ label: "Add label" }]);
  assert.deepEqual(f.card().labels, ["Harbor", "Fog"]);
  assert.equal((await w.undoAction(result.undoToken)).ok, true);
  assert.deepEqual(f.card().labels, ["Harbor"]);
  assert.equal((await w.redo()).ok, true);
  assert.deepEqual(f.card().labels, ["Harbor", "Fog"]);
  assert.equal(w.read().revision, 4);
  assert.equal(w.read().document, f.document);
  assert.deepEqual(f.writes.map(({ expectedVersion, action, label }) => [expectedVersion, action, label]),
    [[3, "add", "Fog"], [4, "remove", "Fog"], [5, "add", "Fog"]]);
  assert.equal(f.refreshes(), 3);
});

test("stale label history refuses rather than overwriting another actor; refreshes even on refusal", async () => {
  const f = fixture(), w = f.writer;
  const stale = f.card();
  assert.equal((await w.editLibraryLabel(stale, "add", "Fog")).ok, true);
  assert.equal((await w.editLibraryLabel(stale, "add", "Other")).ok, false);
  assert.equal(f.writes.length, 1);
  f.collaborator();
  const result = await w.undo();
  assert.equal(result.ok, false);
  assert.equal(result.refreshCatalog, true);
  assert.deepEqual(f.card().labels, ["Harbor", "Fog", "Other actor"]);
  assert.equal(f.writes.at(-1).expectedVersion, 4);
  assert.equal(w.read().redo.length, 0);
  assert.equal(f.refreshes(), 2);
});

test("revoked, disposed opening and lost answer do not produce false history or a second request", async () => {
  for (const mode of ["deny", "lose"]) {
    const f = fixture();
    assert.equal((await f.writer.editLibraryLabel(f.card(), "add", "Fog", null, () => false)).ok, false);
    assert.equal(f.writes.length, 0);
    f[mode]();
    const result = await f.writer.editLibraryLabel(f.card(), "add", "Fog");
    assert.equal(result.ok, false);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writer.read().undo.length, 0);
    assert.equal(f.refreshes(), 1);
  }
});

test("label history requires an exact successful receipt, not a mismatched clip, version or label", async () => {
  for (const patch of [{ version: 3 }, { version: 5 }, { clipId: projectId },
    { researchProjectId: projectId }, { label: "Other" }, { label: null }]) {
    const f = fixture();
    f.corruptReceipt(patch);
    const result = await f.writer.editLibraryLabel(f.card(), "add", "Fog");
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.equal(f.writes.length, 1);
    assert.equal(f.writer.read().undo.length, 0);
    assert.equal(f.refreshes(), 1);
  }
});

test("label commands refuse a catalog without current write capability before sending", async () => {
  const f = fixture();
  f.disableLabels();
  assert.equal((await f.writer.editLibraryLabel(f.card(), "add", "Fog")).ok, false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.writer.read().undo.length, 0);
});

test("successive local label inverses link only versions whose exact metadata was restored", async () => {
  const f = fixture(), w = f.writer;
  assert.equal((await w.editLibraryLabel(f.card(), "add", "Fog")).ok, true);
  assert.equal((await w.editLibraryLabel(f.card(), "remove", "Harbor")).ok, true);
  assert.equal((await w.undo()).ok, true);
  assert.equal((await w.undo()).ok, true);
  assert.deepEqual(f.card().labels, ["Harbor"]);
  assert.equal((await w.redo()).ok, true);
  assert.equal((await w.redo()).ok, true);
  assert.deepEqual(f.card().labels, ["Fog"]);
  f.collaborator();
  assert.equal((await w.undo()).ok, false);
  assert.deepEqual(f.card().labels, ["Fog", "Other actor"]);
});
