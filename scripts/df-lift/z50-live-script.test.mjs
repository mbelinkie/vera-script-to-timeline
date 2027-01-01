/* global AbortController, Response */
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedTextRows, extrasReceiptArrived, matchesExtrasReceipt, moveEdit, wordsMovedTo } from "../../packages/project-service-host/browser/next/live-script.js";
import { createSortingTrial } from "../../packages/project-service-host/browser/next/sorting-trial.js";
import { createRestoreSession, restoreBasis } from "../../packages/project-service-host/browser/next/z62-history-actions.js";
import { createScriptWriter, textEditAt } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// #1979: how someone else's change and this person's typing meet. The two-page
// behavior is in next-live-edits.browser.test.ts.
const row = (id, text, more = {}) => ({ id, type: "narration", state: "active", version: 1, text, tokens: [], ...more });
const wordsRow = (id, text) => row(id, text, {
  tokens: [...text.matchAll(/\S+/gu)].map((match, i) => ({
    id: id + "-" + i, value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
  })),
});
const joinedRow = (a, b) => {
  const shift = a.text.length + 1;
  return row(a.id, a.text + "\n" + b.text, {
    tokens: [...a.tokens, ...b.tokens.map(token => ({
      ...token, startOffset: token.startOffset + shift, endOffset: token.endOffset + shift,
    }))],
  });
};
const doc = (...blocks) => ({ projectId: "p", id: "d", rowEditRevision: 1, activeDraft: { blocks, supportingItems: [] } });
const apply = (text, edit) => text.slice(0, edit.startOffset) + edit.insertedText + text.slice(edit.endOffset);

test("a typed character ends where the caret is, also beside the same character", () => {
  assert.deepEqual(textEditAt("Row 19 has", "Row 19  has", 7), { startOffset: 6, endOffset: 6, insertedText: " " });
  assert.deepEqual(textEditAt("Row 19 has", "Row 19  has", 8), { startOffset: 7, endOffset: 7, insertedText: " " });
  assert.deepEqual(textEditAt("hello", "helo", 2), { startOffset: 2, endOffset: 3, insertedText: "" });
  // A caret that cannot explain the change is ignored.
  assert.deepEqual(textEditAt("abc", "abXc", 1), { startOffset: 2, endOffset: 2, insertedText: "X" });
});

test("an edit moves with the other person's change, keeps typed words, and removes nothing on a guess", () => {
  const insert = (at, insertedText) => ({ startOffset: at, endOffset: at, insertedText });
  assert.equal(apply("Oh one two", moveEdit("one two", "Oh one two", insert(7, "!"))), "Oh one two!");
  assert.equal(apply("one two!", moveEdit("one two", "one two!", insert(0, "Oh "))), "Oh one two!");
  // Their replacement took the words this caret was in: the typed word is still kept.
  assert.equal(apply("one X three", moveEdit("one two three", "one X three", insert(5, "mine"))), "one Xmine three");
  // Replacing words they already changed keeps both people's words.
  assert.equal(apply("one X three", moveEdit("one two three", "one X three", { startOffset: 4, endOffset: 7, insertedText: "mine" })), "one Xmine three");
  assert.equal(moveEdit("one two three", "one X three", { startOffset: 4, endOffset: 7, insertedText: "" }), null);
});

test("a caret follows its words into the row that took them", () => {
  const a = wordsRow("a", "one two"), b = wordsRow("b", "three four");
  const before = doc(a, b);
  assert.deepEqual(wordsMovedTo(before, doc(joinedRow(a, b)), "b", "three four", 5), { rowId: "a", offset: 13 });
  assert.deepEqual(wordsMovedTo(before, doc(row("a", "one two"), row("b", "three"), row("c", "four")), "b", "three four", 8), { rowId: "c", offset: 2 });
  assert.equal(wordsMovedTo(before, doc(row("a", "one two"), row("b", "three"), row("c", "four")), "b", "three four", 3), null);
  assert.equal(wordsMovedTo(before, doc(row("a", "one two")), "b", "three four", 3), null);
});

for (const left of ["river water and stones", "water", "river and stones"]) {
  test("a removed caret follows the actual moved water into " + left, () => {
    const a = wordsRow("a", left), b = wordsRow("b", "water"), c = wordsRow("c", "water");
    const before = doc(a, b, c), target = joinedRow(a, b);
    for (const offset of [3, 0, b.text.length]) {
      assert.deepEqual(wordsMovedTo(before, doc(target, c), b.id, b.text, offset),
        { rowId: a.id, offset: left.length + 1 + offset });
    }
  });
}

test("a removed caret refuses text-only matches and incomplete token moves", () => {
  const a = wordsRow("a", "river"), b = wordsRow("b", "water water"), c = wordsRow("c", "water water");
  const before = doc(a, b, c), target = joinedRow(a, b);
  assert.deepEqual(wordsMovedTo(before, doc(target, c), b.id, b.text, 8), { rowId: a.id, offset: 14 });
  const decoy = wordsRow("a", target.text);
  assert.equal(wordsMovedTo(before, doc(decoy, c), b.id, b.text, 8), null);
  assert.equal(wordsMovedTo(before, doc(target, c), b.id, "water", 3), null);
  assert.equal(wordsMovedTo(before, doc(target, c), b.id, b.text, -1), null);
  assert.equal(wordsMovedTo(before, doc(target, c), b.id, b.text, b.text.length + 1), null);
  const alter = change => ({ ...target, tokens: target.tokens.map(token =>
    token.id === b.tokens[1].id ? { ...token, ...change } : token) });
  assert.equal(wordsMovedTo(before, doc(alter({ id: "different" }), c), b.id, b.text, 8), null);
  assert.equal(wordsMovedTo(before, doc(alter({ endOffset: target.text.length - 1 }), c), b.id, b.text, 8), null);
  assert.equal(wordsMovedTo(before, doc({ ...target, state: "excluded" }, c), b.id, b.text, 8), null);
  assert.equal(wordsMovedTo(before, doc({ ...target, plainDirection: true }, c), b.id, b.text, 8), null);
});

test("only a change of words can be painted without a redraw", () => {
  const before = doc(row("a", "one"), row("b", "two"));
  assert.deepEqual(changedTextRows(before, { ...doc(row("a", "one"), row("b", "two!", { version: 2 })), rowEditRevision: 9 }), ["b"]);
  assert.equal(changedTextRows(before, doc(row("a", "one"))), null);
  assert.equal(changedTextRows(before, doc(row("b", "two"), row("a", "one"))), null);
  assert.equal(changedTextRows(before, doc(row("a", "one", { state: "excluded" }), row("b", "two"))), null);
});

test("a live command prepared on an older script is prepared again", async () => {
  let shared = doc(row("a", "one")), commands = 0;
  const peer = doc(row("a", "one"), row("b", "from someone else"));
  const committed = [];
  const live = { document: () => shared, state: () => ({ revision: 1, digest: "d", save: "saved", message: "", writable: true }),
    labels: () => [], commit(basis, next, entry) { if (basis !== shared) return false; shared = next; committed.push(entry.label); return true; } };
  const writer = createScriptWriter({ projectId: "p", head: { document: shared, revision: 1, digest: "d" }, headers: {}, live,
    request: async (path, init) => {
      assert.equal(path, "/authoring/command");
      const { document } = JSON.parse(init.body);
      if (++commands === 1) shared = peer;
      return Response.json({ ok: true, document: { ...document, activeDraft: { ...document.activeDraft, blocks: [...document.activeDraft.blocks, row("new", "")] } } });
    } });
  assert.equal((await writer.action({ kind: "create_row" }, "Add row")).ok, true);
  assert.deepEqual(shared.activeDraft.blocks.map(block => block.id), ["a", "b", "new"]);
  assert.deepEqual([commands, committed], [2, ["Add row"]]);
});

// Trim is checked by the host against one saved revision, then lands in the shared script.
function trimming(answer) {
  const footage = (id, frames) => row(id, undefined, { type: "visual_only", frames });
  const at = { document: doc(row("a", "one"), footage("clip", 1)), revision: 1, digest: "d" };
  const requests = [], live = { document: () => at.document, state: () => ({ revision: at.revision, digest: at.digest, save: "saved", message: "", writable: true }),
    labels: () => [], settledHead: async () => ({ ...at }), shownHead: async () => ({ ...at }),
    commit(basis, next) { if (basis !== at.document) return false; at.document = next; return true; } };
  const writer = createScriptWriter({ projectId: "p", head: { ...at }, headers: {}, live, request: async (path, init) => {
    const body = JSON.parse(init.body);
    requests.push([path, body.expectedRevision]);
    return answer({ at, requests, footage }) ?? Response.json({ ok: true, document: { ...at.document, liveHeadSequence: 9,
      activeDraft: { ...at.document.activeDraft, blocks: at.document.activeDraft.blocks.map(item => item.id === "clip" ? footage("clip", 2) : item) } } });
  } });
  return { at, requests, basis: { ...at }, trim: basis => writer.trim(basis, { kind: "trim_research_clip", clipRowId: "clip", edge: "reset" }, null), writer };
}
test("a trim follows someone else's save, and keeps the host's own bookkeeping out of the shared script", async () => {
  const { at, requests, basis, trim } = trimming(({ at: now, requests: sent }) => {
    if (sent.length > 1) return undefined;
    now.document = { ...now.document, activeDraft: { ...now.document.activeDraft, blocks: [row("a", "one and theirs"), now.document.activeDraft.blocks[1]] } };
    now.revision = 2;
    return Response.json({ error: "research_trim_stale" }, { status: 409 });
  });
  assert.equal((await trim(basis)).ok, true);
  assert.deepEqual(requests, [["/authoring/research-trim", 1], ["/authoring/research-trim", 2]]);
  assert.deepEqual(at.document.activeDraft.blocks.map(item => item.text ?? item.frames), ["one and theirs", 2]);
  assert.equal("liveHeadSequence" in at.document, false);
});
test("a trim stops when someone else changed that footage, or the host refuses, and editing goes on", async () => {
  const changed = trimming(() => undefined);
  changed.at.document = doc(row("a", "one"), row("clip", undefined, { type: "visual_only", frames: 7 }));
  assert.deepEqual(await changed.trim(changed.basis), { ok: false, message: "This footage changed. Reopen it." });
  assert.deepEqual(changed.requests, []);
  const refused = trimming(() => Response.json({ error: "action_not_allowed" }, { status: 403 }));
  assert.equal((await refused.trim(refused.basis)).ok, false);
  assert.equal(refused.writer.read().writable, true);
});

// ---- Sorting and Restore over a shared script ----------------------------------------
const projectId = "11111111-2222-4333-8444-555555555555", sha = letter => "sha256:" + letter.repeat(64);
const documentId = "33333333-2222-4333-8444-555555555555";
const script = (...blocks) => ({ id: documentId, projectId, schemaVersion: "script-document/v2", rowEditRevision: 1, activeDraft: { blocks, supportingItems: [] } });
const account = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "token" };

test("a Sorting trial replays its moves on someone else's newer script, and accepts into the shared one", async () => {
  const at = { document: script(row("a", "one"), row("b", "two")), revision: 1, digest: sha("a") }, sent = [];
  const live = { document: () => at.document, state: () => ({ revision: at.revision, digest: at.digest, settled: true, save: "saved", message: "", writable: true }),
    labels: () => [], settledHead: async () => ({ ...at }), acknowledged: async () => true, committed: [],
    commit(basis, next, entry) { if (basis !== at.document) return false; at.document = next; live.committed.push(entry.label); return true; } };
  const request = async (path, init) => {
    const { action, operations, expectedRevision } = JSON.parse(init.body);
    sent.push([action, expectedRevision]);
    if (expectedRevision !== at.revision) return Response.json({ ok: false, diagnostics: [] }, { status: 409 });
    const blocks = operations.length ? [...at.document.activeDraft.blocks].reverse() : at.document.activeDraft.blocks;
    return Response.json({ ok: true, changed: operations.length > 0, movedRowIds: operations.length ? ["b"] : [], undoDepth: operations.length,
      document: { ...at.document, liveHeadSequence: 4, rowEditRevision: at.document.rowEditRevision + operations.length,
        activeDraft: { ...at.document.activeDraft, blocks } } });
  };
  const head = { projectId, ...at }, writer = createScriptWriter({ projectId, head, headers: account, live, request });
  const trial = createSortingTrial({ projectId, head, context: { mode: "account", role: "editor" }, headers: account, writer, request });
  assert.equal(writer.read().writable, false);
  assert.equal((await trial.move({ kind: "move_rows", rowIds: ["b"], destination: {} })).ok, true);
  Object.assign(at, { document: script(row("a", "one, and theirs"), row("b", "two")), revision: 2, digest: sha("b") });
  assert.equal((await trial.accept()).ok, true);
  assert.deepEqual(at.document.activeDraft.blocks.map(item => item.text), ["two", "one, and theirs"]);
  assert.equal("liveHeadSequence" in at.document, false);
  assert.deepEqual(live.committed, ["Sort rows"]);
  assert.deepEqual(sent.at(-1), ["accept", 2]);
  assert.equal(trial.read().accepted, true);
});

test("Restore names the exact shared revision, and sends nothing once the script has moved on", async () => {
  const document = script(row("a", "one")), basis = { projectId, revision: 3, digest: sha("a"), document };
  const saved = { project: { projectId }, head: basis, headerContext: { mode: "account", role: "producer" }, requestHeaders: account };
  const checkpoint = { projectId, checkpointId: "22222222-2222-4333-8444-555555555555", documentId, name: "Before", sourceRevision: 1, sourceDigest: sha("c"),
    createdBy: "someone", createdAt: "2026-12-01T00:00:00.000Z", approval: null };
  const state = { document, revision: 3, digest: sha("a"), save: "saved", writable: true };
  assert.equal(restoreBasis(saved, state, false), null);
  assert.equal(restoreBasis({ ...saved, headerContext: { mode: "account", role: "viewer" } }, state, true), null);
  for (const at of [{ revision: 3, digest: sha("a"), liveSequence: 8 }, { revision: 4, digest: sha("b"), liveSequence: 9 }]) {
    let locked = false, released = false, body;
    const answer = async (path, init) => {
      if (init.method === "POST") { body = JSON.parse(init.body); return Response.json({ error: "version_conflict" }, { status: 409 }); }
      return Response.json({ ...checkpoint, document });
    };
    const session = createRestoreSession();
    const ok = await session.submit({ saved, state: () => ({ ...state, restoreLocked: locked }), checkpoint, request: answer, signal: new AbortController().signal,
      current: () => true, reload: assert.fail, edits: { live: true, request: answer, settledHead: async () => at,
        beginRestore: () => (locked = true), releaseRestore: () => (released = true), completeRestore: () => true } });
    assert.equal(ok, false);
    assert.equal(released, true);
    if (at.revision === 3) assert.deepEqual([body.expectedRevision, body.liveHead], [3, { digest: sha("a"), liveSequence: 8 }]);
    else assert.equal(body, undefined);
  }
});

test("a Restore whose request was lost lets go once the host says it was never saved", async () => {
  const document = script(row("a", "one")), basis = { projectId, revision: 3, digest: sha("a"), document };
  const saved = { project: { projectId }, head: basis, headerContext: { mode: "account", role: "producer" }, requestHeaders: account };
  const checkpoint = { projectId, checkpointId: "22222222-2222-4333-8444-555555555555", documentId, name: "Before", sourceRevision: 1, sourceDigest: sha("c"),
    createdBy: "someone", createdAt: "2026-12-01T00:00:00.000Z", approval: null };
  let locked = false, answer = () => { throw new Error("lost"); };
  const request = async (path, init) => init.method === "POST" ? answer() : Response.json({ ...checkpoint, document });
  const session = createRestoreSession();
  const submit = () => session.submit({ saved, state: () => ({ document, revision: 3, digest: sha("a"), save: "saved", writable: !locked, restoreLocked: locked }),
    checkpoint, request, signal: new AbortController().signal, current: () => true, reload: assert.fail,
    edits: { live: true, request, settledHead: async () => ({ revision: 3, digest: sha("a"), liveSequence: 8 }),
      beginRestore: () => (locked = true), releaseRestore: () => { locked = false; }, completeRestore: () => true } });
  await submit();
  assert.deepEqual([locked, !!session.snapshot().pending], [true, true]);
  answer = () => Response.json({ error: "idempotency_conflict" }, { status: 409 });
  await submit();
  assert.equal(locked, true);
  answer = () => Response.json({ error: "version_conflict" }, { status: 409 });
  await submit();
  assert.deepEqual([locked, session.snapshot().pending], [false, null]);
});

test("Extras completion requires the exact receipt and a caught-up saved head", () => {
  const digest = "sha256:" + "a".repeat(64);
  const receipt = { projectId: "p", clientMutationId: "m", revision: 5, digest };
  assert.equal(matchesExtrasReceipt(receipt, "p", "m", 4), true);
  for (const forged of [{ ...receipt, projectId: "other" }, { ...receipt, clientMutationId: "old" },
    { ...receipt, revision: 4 }, { ...receipt, digest: "unverified" }, null]) {
    assert.equal(matchesExtrasReceipt(forged, "p", "m", 4), false);
  }
  assert.equal(extrasReceiptArrived(null, receipt), false);
  assert.equal(extrasReceiptArrived({ revision: 4, digest }, receipt), false);
  assert.equal(extrasReceiptArrived({ revision: 5, digest: "sha256:" + "b".repeat(64) }, receipt), false);
  assert.equal(extrasReceiptArrived({ revision: 5, digest }, receipt), true);
  assert.equal(extrasReceiptArrived({ revision: 6, digest: "sha256:" + "b".repeat(64) }, receipt), true);
});

test("a shared Stash command retries only an unchanged source under peer typing and commits one history step", async () => {
  const original = { ...doc(row("a", "one")), stash: [{ id: "bundle", rows: [row("saved", "saved text")], supportingItems: [] }] };
  let shared = original, prepared = 0, writable = true;
  const committed = [];
  const live = { document: () => shared, state: () => ({ writable, revision: 1, digest: "d", save: "saved", message: "" }),
    labels: () => [], acknowledged: async () => true,
    commit(basis, next, entry) { assert.equal(basis, shared); shared = next; committed.push(entry.label); return true; } };
  const writer = createScriptWriter({ projectId: "p", head: { document: original, revision: 1, digest: "d" }, headers: {}, live,
    request: async (_path, init) => {
      const { document } = JSON.parse(init.body);
      if (++prepared === 1) shared = { ...shared, activeDraft: { ...shared.activeDraft, blocks: [row("a", "peer text")] } };
      return Response.json({ ok: true, document: { ...document, stash: [] } });
    } });
  const result = await writer.stashCommand(() => ({ kind: "delete_rows", rowIds: ["saved"] }), "Delete saved", null, original);
  assert.equal(result.ok, true);
  assert.equal(prepared, 2);
  assert.deepEqual(committed, ["Delete saved"]);
  assert.equal(shared.activeDraft.blocks[0].text, "peer text");
  assert.deepEqual(shared.stash, []);
  writable = false;
  const admission = await writer.stashCommand(() => assert.fail("read-only command"), "Delete", null, shared);
  assert.equal(admission.ok, false);
  assert.equal(admission.committed, false);
  assert.equal(prepared, 2);
});

test("a Stash command refuses a changed saved branch or lost edit access during preparation", async () => {
  for (const change of ["stash", "role"]) {
    const original = { ...doc(row("a", "one")), stash: [{ id: "bundle", rows: [row("saved", "before")], supportingItems: [] }] };
    let shared = original, writable = true, prepared = 0, commitAttempts = 0;
    const live = { document: () => shared, state: () => ({ writable, revision: 1, digest: "d", save: "saved", message: "" }),
      labels: () => [], acknowledged: async () => true, commit() { commitAttempts++; return false; } };
    const writer = createScriptWriter({ projectId: "p", head: { document: original, revision: 1, digest: "d" }, headers: {}, live,
      request: async (_path, init) => {
        const { document } = JSON.parse(init.body);
        prepared++;
        if (change === "role") writable = false;
        else shared = { ...shared, stash: [{ ...shared.stash[0], rows: [row("saved", "peer edit")] }] };
        return Response.json({ ok: true, document: { ...document, stash: [] } });
      } });
    const refusal = await writer.stashCommand(() => ({ kind: "delete_rows", rowIds: ["saved"] }), "Delete", null, original);
    assert.equal(refusal.ok, false);
    assert.equal(refusal.committed, false, `${change}: the refused save is known to be uncommitted`);
    assert.equal(prepared, 1);
    assert.equal(commitAttempts, 0, `${change}: stale or unauthorized preparation must not attempt a commit`);
    assert.equal(shared.stash.length, 1);
  }
});

test("#2581 a committed Stash edit with an unconfirmed acknowledgement is not a proven refusal", async () => {
  for (const throws of [false, true]) {
    const original = { ...doc(row("a", "one")), stash: [{ id: "bundle", rows: [row("saved", "before")], supportingItems: [] }] };
    let shared = original, commits = 0;
    const live = { document: () => shared, state: () => ({ writable: true, revision: 1, digest: "d", save: "saved", message: "" }),
      labels: () => [], acknowledged: async () => { if (throws) throw Error("Uncertain acknowledgement"); return false; },
      commit(basis, next) { assert.equal(basis, shared); shared = next; commits++; return true; } };
    const writer = createScriptWriter({ projectId: "p", head: { document: original, revision: 1, digest: "d" }, headers: {}, live,
      request: async () => Response.json({ ok: true, document: { ...shared, stash: [] } }) });
    const refused = await writer.stashCommand(() => { throw Error("Captured Stash changed"); }, "Delete", null, original);
    assert.equal(refused.ok, false);
    assert.equal(refused.committed, false);
    assert.equal(commits, 0);
    const result = await writer.stashCommand(() => ({ kind: "delete_rows", rowIds: ["saved"] }), "Delete", null, original);
    assert.equal(result.ok, false);
    assert.equal(result.committed, throws ? undefined : true);
    assert.equal(commits, 1);
    assert.deepEqual(shared.stash, []);
  }
});

test("#2269 a stale manual checklist revision cannot overwrite a peer's completion", async () => {
  const original = { ...doc(row("a", "one")), stash: [{ id: "bundle", rows: [row("saved", "note", {
    stashChecklist: { completed: false, manualRevision: 1 },
  })], supportingItems: [] }], stashOutline: [{ rowId: "saved", kind: "note", sectionId: null, parentRowId: null }] };
  const shared = structuredClone(original);
  shared.stash[0].rows[0].stashChecklist = { completed: false, manualRevision: 3 };
  let requests = 0, commits = 0;
  const live = { document: () => shared, state: () => ({ writable: true, revision: 3, digest: "d", save: "saved", message: "" }),
    labels: () => [], acknowledged: async () => true, commit() { commits++; return true; } };
  const writer = createScriptWriter({ projectId: "p", head: { document: original, revision: 1, digest: "d" }, headers: {}, live,
    request: async () => { requests++; throw Error("Stale completion must not reach authoring"); } });
  const result = await writer.stashCommand(() => ({ kind: "set_stash_completion", rowId: "saved", completed: true }),
    "Complete Stash note", null, original);
  assert.equal(result.ok, false);
  assert.equal(requests, 0);
  assert.equal(commits, 0);
  assert.deepEqual(shared.stash[0].rows[0].stashChecklist, { completed: false, manualRevision: 3 });
});

test("a proven comment receipt records exactly one external history step, even before readback", async () => {
  const document = script(row("a", "unchanged"));
  const at = { document, revision: 1, digest: sha("a") };
  const stacks = {undo:[],redo:[]}, replays = [];
  const live = { document: () => document, state: () => ({revision:1,digest:sha("a"),settled:true,save:"saved",message:"",writable:true}),
    labels: direction => stacks[direction].map(entry=>({label:entry.label})),
    recordSaved: (label, entry) => { stacks.undo.push({label,...entry}); stacks.redo.length=0; },
    step: async direction => {
      const source=stacks[direction], entry=source.at(-1);
      if (!entry) return {ok:false};
      const result=await entry.replay(direction);
      if (result.ok) stacks[direction==="undo"?"redo":"undo"].push(source.pop());
      return result;
    } };
  const writer = createScriptWriter({projectId,head:{projectId,...at},headers:account,live,request:assert.fail});
  const receipt={projectId,clientMutationId:"reattach-1",commentRevision:8,digest:sha("b"),duplicateDelivery:false};
  const replay=async (id,direction)=>{replays.push([id,direction]);return {ok:true};};
  await writer.reattachDiscussion(async()=>({changed:false}),replay);
  assert.equal(writer.read().undo.length,0);
  await writer.reattachDiscussion(async()=>({changed:true,receipt,refreshRequired:true}),replay);
  await writer.reattachDiscussion(async()=>({changed:true,receipt:{...receipt,duplicateDelivery:true}}),replay);
  assert.deepEqual(writer.read().undo,[{label:"Reattach discussion"}]);
  assert.equal((await writer.undo()).ok,true);
  assert.equal(writer.read().undo.length,0);
  assert.equal(writer.read().redo.length,1);
  assert.equal((await writer.redo()).ok,true);
  assert.deepEqual(replays,[["reattach-1","undo"],["reattach-1","redo"]]);
  assert.deepEqual(writer.read().document,document);
  assert.equal(writer.read().revision,1);
});

test("locked writer replays only the admitted one-step comment history, never ordinary script history", async () => {
  const document = script(row("a", "unchanged"));
  const at = { document, revision: 1, digest: sha("a") };
  const stacks = {undo:[{label:"Edit narration"}],redo:[]}, calls = [];
  const live = { document: () => document,
    state: () => ({...at,settled:true,save:"saved",message:"",writable:false,lock:{on:true},
      commentUndo:stacks.undo.at(-1)?.commentHistory===true,
      commentRedo:stacks.redo.at(-1)?.commentHistory===true}),
    labels: direction => stacks[direction].map(({label})=>({label})),
    recordSaved: (label, entry) => { stacks.undo.push({label,...entry}); stacks.redo.length=0; },
    step: async (direction,steps) => {
      calls.push([direction,steps]);
      const source=stacks[direction], entry=source.at(-1);
      assert.equal(entry.commentHistory,true);
      const result=await entry.replay(direction);
      if (result.ok) stacks[direction==="undo"?"redo":"undo"].push(source.pop());
      return result;
    } };
  const writer = createScriptWriter({projectId,head:{projectId,...at},headers:account,live,request:assert.fail});
  assert.equal((await writer.undo()).ok,false);
  const receipt={projectId,clientMutationId:"locked-reattach",commentRevision:8,digest:sha("b")};
  const replays=[];
  await writer.reattachDiscussion(async()=>({changed:true,receipt}),async(id,direction)=>{
    replays.push([id,direction]); return {ok:true};
  });
  assert.equal(writer.read().writable,false);
  assert.equal(writer.read().commentUndo,true);
  assert.equal((await writer.undo(2)).ok,false);
  assert.equal((await writer.undo()).ok,true);
  assert.equal((await writer.undo()).ok,false);
  assert.equal((await writer.redo()).ok,true);
  assert.deepEqual(calls,[["undo",1],["redo",1]]);
  assert.deepEqual(replays,[["locked-reattach","undo"],["locked-reattach","redo"]]);
  assert.deepEqual(writer.read().document,document);
});
