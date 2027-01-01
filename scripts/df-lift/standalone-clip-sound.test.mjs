import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const digest = revision => "sha256:" + revision.toString(16).padStart(64, "0");
function fixture({ policy = "mute", shared = false, conflict = false, deny = false, pendingHead = false, evidenceRace = null } = {}) {
  const row = { id: "clip", type: "visual_only", version: 1,
    payload: { kind: "visual", payloadId: "payload", pictureKind: "clip", audioPolicy: policy,
      source: { kind: "media_reference", mediaReferenceId: "media" } },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 96 } } };
  const document = { id: "doc", projectId, rowEditRevision: 0, activeDraft: { blocks: [row,
    { id: "words", type: "narration", text: "Original words", version: 1 }] } };
  let head = { document, revision: 4, digest: digest(4), liveSequence: 4 };
  const advance = next => { const revision = head.revision + 1; head = { document: next, revision, digest: digest(revision), liveSequence: revision }; };
  const calls = [], history = [], redos = [];
  const editWords = () => {
    const next = structuredClone(head.document);
    next.activeDraft.blocks[1].text = "Other editor's words";
    next.rowEditRevision++;
    advance(next);
  };
  let shown = !pendingHead;
  const live = shared ? {
    state: () => ({ ...head, settled: shown, save: "saved", writable: true }), document: () => head.document,
    labels: direction => (direction === "undo" ? history : redos).map(entry => ({ label: entry.label })),
    settledHead: async () => head, shownHead: async () => {
      if (!shown) { editWords(); shown = true; }
      return head;
    }, acknowledged: async () => true,
    arrived: async revision => head.revision >= revision,
    recordSaved: (label, entry) => { history.push({ label, ...entry }); redos.length = 0; },
    step: async direction => {
      const from = direction === "undo" ? history : redos, to = direction === "undo" ? redos : history;
      const entry = from.at(-1);
      if (!entry) return { ok: false };
      const result = await entry.replay(direction);
      if (result.ok) { from.pop(); to.push(entry); }
      return result;
    }, close() {},
  } : undefined;
  let n = 0;
  const writer = createScriptWriter({ projectId, head, live, headers: {}, newId: () => "mutation-" + ++n,
    request: async (path, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path, method: init.method, body });
      if (init.method === "GET") return Response.json(head);
      if (path === "/authoring/research-media") {
        assert.equal(body.expectedRevision, head.revision);
        assert.equal(body.expectedDigest, head.digest);
        assert.equal(body.expectedRowEditRevision, head.document.rowEditRevision);
        const receipt = { audio: "audible", revision: head.revision, digest: head.digest };
        if (evidenceRace) {
          const race = evidenceRace;
          evidenceRace = null;
          if (race === "stale" || race === "late") editWords();
          if (race === "owner") {
            const changed = structuredClone(head.document);
            changed.activeDraft.blocks[0].version++;
            changed.rowEditRevision++;
            advance(changed);
          }
          if (race !== "late") return Response.json({ error: "research_media_stale" }, { status: 409 });
        }
        return Response.json(receipt);
      }
      if (path === "/authoring/command") {
        if (conflict) {
          conflict = false;
          editWords();
          return Response.json({ ok: false, diagnostics: [{ code: "CLIP_SOUND_STALE" }] });
        }
        if (deny) return Response.json({ ok: false, diagnostics: [{ code: "CLIP_SOUND_NO_AUDIO", message: "No audio" }] });
        assert.deepEqual(body.document, head.document);
        const next = structuredClone(body.document);
        const target = next.activeDraft.blocks[0];
        assert.equal(body.command.expectedRowVersion, target.version);
        assert.equal(body.command.expectedPolicy, target.payload.audioPolicy);
        assert.equal(body.expectedRowEditRevision, next.rowEditRevision);
        target.payload.audioPolicy = body.command.policy;
        target.version++;
        next.rowEditRevision++;
        return Response.json({ ok: true, document: next });
      }
      assert.equal(init.method, "PUT");
      assert.equal(body.expectedRevision, head.revision);
      advance(body.document);
      return Response.json({ projectId, clientMutationId: body.clientMutationId, revision: head.revision, digest: head.digest });
    } });
  const change = (desired, extra = {}) => {
    const target = writer.read().document.activeDraft.blocks[0];
    return writer.visual(target.id, { kind: "set_visual_only_clip_audio_policy", rowId: target.id,
      payloadId: target.payload.payloadId, expectedRowVersion: target.version, expectedPolicy: target.payload.audioPolicy,
      policy: desired, ...extra }, "Clip sound");
  };
  return { writer, change, calls, editWords, head: () => head };
}

test("standalone sound no-op and stale owner do not save or enter history", async () => {
  const f = fixture();
  assert.equal((await f.change("mute")).noop, true);
  assert.equal((await f.change("full", { expectedRowVersion: 9 })).ok, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.writer.read().undo.length, 0);
});

test("standalone sound denial does not save", async () => {
  const f = fixture({ deny: true });
  assert.equal((await f.change("full")).ok, false);
  assert.equal(f.calls.filter(call => call.method === "PUT").length, 0);
  assert.equal(f.writer.read().undo.length, 0);
});

test("Quiet is restored only as verified history, not as a menu choice", async () => {
  const f = fixture({ policy: "quiet" });
  assert.equal((await f.change("full")).ok, true);
  assert.equal((await f.change("quiet")).ok, false);
  assert.equal((await f.writer.undo()).ok, true);
  assert.equal(f.head().document.activeDraft.blocks[0].payload.audioPolicy, "quiet");
  const replay = f.calls.filter(call => call.path === "/authoring/command").at(-1).body.command;
  assert.equal(replay.historyRevision, 4);
  assert.equal((await f.writer.redo()).ok, true);
  assert.equal(f.head().document.activeDraft.blocks[0].payload.audioPolicy, "full");
});

test("shared sound rebase and history preserve unrelated words", async () => {
  const f = fixture({ shared: true, conflict: true });
  assert.equal((await f.change("full")).ok, true);
  assert.equal(f.head().document.activeDraft.blocks[1].text, "Other editor's words");
  f.editWords();
  assert.equal((await f.writer.undo()).ok, true);
  assert.equal(f.head().document.activeDraft.blocks[0].payload.audioPolicy, "mute");
  assert.equal(f.head().document.activeDraft.blocks[1].text, "Other editor's words");
  assert.equal((await f.writer.redo()).ok, true);
  assert.equal(f.head().document.activeDraft.blocks[0].payload.audioPolicy, "full");
  assert.equal(f.head().document.activeDraft.blocks[1].text, "Other editor's words");
});

test("standalone sound evidence waits for the shown saved head without accepting a stale owner", async () => {
  const f = fixture({ shared: true, pendingHead: true });
  const row = structuredClone(f.head().document.activeDraft.blocks[0]);
  assert.equal(f.writer.read().settled, false);
  assert.deepEqual(await f.writer.standaloneSoundEvidence(row), { audio: "audible", revision: 5, digest: digest(5) });
  assert.equal(f.head().document.activeDraft.blocks[1].text, "Other editor's words");
  assert.equal(f.calls.length, 1);
  assert.equal(await f.writer.standaloneSoundEvidence({ ...row, version: 99 }), null);
  assert.equal(f.calls.length, 1);
  const controller = new AbortController();
  controller.abort();
  assert.equal(await f.writer.standaloneSoundEvidence(row, controller.signal), null);
  assert.equal(f.calls.length, 1);
});

for (const evidenceRace of ["stale", "late"]) {
  test(`standalone sound evidence rechecks a newer saved head after peer typing (${evidenceRace})`, async () => {
    const f = fixture({ shared: true, evidenceRace });
    const row = structuredClone(f.head().document.activeDraft.blocks[0]);
    assert.deepEqual(await f.writer.standaloneSoundEvidence(row), { audio: "audible", revision: 5, digest: digest(5) });
    assert.deepEqual(f.calls.filter(call => call.path === "/authoring/research-media").map(call => call.body.expectedRevision), [4, 5]);
    assert.equal(f.head().document.activeDraft.blocks[1].text, "Other editor's words");
  });
}

for (const evidenceRace of ["owner", "same"]) {
  test(`standalone sound evidence refuses without retrying an incompatible or unchanged head (${evidenceRace})`, async () => {
    const f = fixture({ shared: true, evidenceRace });
    const row = structuredClone(f.head().document.activeDraft.blocks[0]);
    assert.equal(await f.writer.standaloneSoundEvidence(row), null);
    assert.equal(f.calls.filter(call => call.path === "/authoring/research-media").length, 1);
  });
}
