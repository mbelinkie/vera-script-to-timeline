import assert from "node:assert/strict";
import { test } from "node:test";
import { labelDraft, labelChoices, labelIntent } from "../../packages/project-service-host/browser/next/z41-library-labels.js";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";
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
  assert.deepEqual(w.read().undo, [], "a step that can never apply does not block the ones before it");
});

test("a refused label Undo leaves the next step free; one that may still apply is kept", async () => {
  const f = fixture(), w = f.writer;
  assert.equal((await w.editLibraryLabel(f.card(), "add", "Fog")).ok, true);
  f.collaborator();
  assert.equal((await w.editLibraryLabel(f.card(), "add", "Tide")).ok, true);
  f.deny();
  assert.equal((await w.undo()).ok, false);
  assert.equal(w.read().undo.length, 2, "access can return");
});

test("finishing a label edit never takes the caret from someone who went back to writing", async () => {
  for (const where of ["prose", "liveProse", "body", "script"]) {
    const prose = { isContentEditable: true, closest: selector => selector === "[data-prose]" ? prose : null };
    const body = {}, elsewhere = { closest: () => null, getAttribute: () => null, hasAttribute: () => false };
    const focused = [];
    let mounts = 0, soon = 0;
    const page = { body, activeElement: body, querySelector: selector => ({ focus: () => focused.push(selector) }) };
    const edits = createEdits({ document: page, status: {}, remount: async (_model, restore) => { mounts++; await restore(); } });
    const writer = { live: where === "liveProse", redrawSoon: beside => { assert.equal(beside, true); soon++; }, settled: async () => {},
      read: () => ({ writable: true, undo: [], redo: [], document: {} }), subscribe() {},
      editLibraryLabel: async () => {
        page.activeElement = { prose, liveProse: prose, script: elsewhere }[where] ?? body;
        return { ok: true, refreshCatalog: true };
      } };
    edits.attach(writer);
    await edits.editLibraryLabel({}, "add", "Fog", { focus: { selector: "[data-flabadd]" } });
    assert.deepEqual([where, mounts, soon, focused], [where, where.endsWith("rose") ? 0 : 1, where === "liveProse" ? 1 : 0,
      where === "body" ? ["[data-flabadd]"] : []]);
  }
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

test("a Library refresh that ends during a redraw also reaches the copy that redraw makes current", async () => {
  const { default: region } = await import("../../packages/project-service-host/browser/next/97-z41-library-footage.region.js");
  const document = { projectId, activeDraft: { blocks: [] } };
  const saved = () => ({ project: { projectId }, headerContext: { role: "producer" }, head: { document }, libraryFootage: "old" });
  const project = saved(), receipt = saved(), next = saved();
  let redrawing;
  await region.refreshRead({ project: () => project, receipt: () => receipt, redrawing: () => redrawing,
    params: new URLSearchParams(), document, current: () => true,
    get: async path => {
      redrawing = next; // The redraw copied the old catalog before this answer arrived.
      return Response.json(path.endsWith("/projects") ? { projects: [{ id: researchProjectId }] } : { clips: [], labelWrites: true });
    } });
  for (const copy of [project, receipt, next]) assert.deepEqual(copy.libraryFootage,
    { status: "available", projectId: researchProjectId, cards: [], labelWrites: true });
});
