// #2239: exact historical cue, captured source, and the queued atomic Restore.
import assert from "node:assert/strict";
import { test } from "node:test";
import { captureExtraRestore, projectZ68, resolveExtraCueRestore, matchesExtraCueRestore } from "../../packages/project-service-host/browser/next/z68-extras-model.js";
import { restoreExtra } from "../../packages/project-service-host/browser/next/z57-stash-placement.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const digest = n => "sha256:" + String(n).repeat(64);
const slot = (id, payload, boundaryBefore = { kind: "row_start" }, relation = { kind: "base" }) =>
  ({ id, kind: "content", relation, boundaryBefore, payload, playoutPolicy: "match_structural_interval", version: 1 });
const camera = { kind: "on_camera", presenterChoiceId: null };
const footage = { kind: "visual", payloadId: "original-payload", pictureKind: "clip", audioPolicy: "mute",
  source: { kind: "resolve_media", mediaId: "fixture" }, displayName: "Saved footage" };
const range = { startFrame: 12, durationFrames: 5 };
const heading = (id, title) => ({ id, type: "section", title });
function fixture() {
  const tokens = ["one", "two", "three", "four"].map((value, i, words) => {
    const startOffset = words.slice(0, i).reduce((n, word) => n + word.length + 1, 0);
    return { id: "word-" + i, value, startOffset, endOffset: startOffset + value.length };
  });
  const target = { id: "receiving-row", type: "narration", state: "active", version: 3,
    text: "one two three four", tokens, primaryVisualSequence: { version: 7, slots: [slot("camera", camera)] } };
  return { projectId, id: "script", schemaVersion: "script-document/v2", rowEditRevision: 9,
    activeDraft: { blocks: [heading("original-section", "Original section"), target, heading("second-section", "Other section")], supportingItems: [] },
    stash: [{ id: "bundle", rows: [{ id: "saved", type: "visual_only", payload: footage,
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: range } }], supportingItems: [],
      originalVisualCue: { rowId: target.id, sectionId: "original-section",
        startTokenId: tokens[0].id, endTokenId: tokens[2].id, tokenIds: tokens.slice(0, 3).map(token => token.id) } }],
    stashOutline: [{ rowId: "saved", kind: "clip", parentRowId: null, sectionId: null }] };
}
const item = doc => projectZ68(doc).extras.find(item => item.id === "saved");
const target = doc => doc.activeDraft.blocks.find(row => row.id === "receiving-row");

test("a cue-bearing item is From the script, not Notes, and follows its exact row into another section", () => {
  const doc = fixture();
  assert.deepEqual(projectZ68(doc).counts, { notes: 0, script: 1, all: 1 });
  assert.equal(item(doc).restore, "Restore");
  assert.equal(item(doc).where, "On “one two three” in “one two three four”");
  assert.equal(item(doc).sectionTitle, "Original section");
  const row = doc.activeDraft.blocks.splice(1, 1)[0];
  doc.activeDraft.blocks.push(row);
  assert.equal(item(doc).restore, "Restore");
  assert.match(item(doc).where, /now in Other section/);
  doc.activeDraft.blocks.shift(); // deleting original heading need not lose a surviving cue
  assert.equal(item(doc).restore, "Restore");
  assert.equal(item(doc).deleted, true);
  doc.stashOutline[0].kind = "row"; // a saved still isn't a compact footage clip
  assert.equal(item(doc).restorePlan.kind, "restore_visual_cue");
});

test("a #2343 saved Research still retains its exact cue and verifies the complete returned payload", () => {
  const doc = fixture();
  const payload = { ...footage, pictureKind: "image", sourceUsage: null,
    researchStill: { title: "Kept still", credit: "Synthetic credit" } };
  doc.stash[0].rows[0] = { id: "saved", type: "narration", text: "", tokens: [], plainDirection: true,
    primaryVisualSequence: { slots: [slot("old-slot", payload)] } };
  doc.stashOutline[0].kind = "row";
  const intent = captureExtraRestore(doc, "saved");
  const { batch } = resolveExtraCueRestore(doc, intent, () => "restored-slot");
  const result = accepted(doc, batch);
  target(result.document).primaryVisualSequence.slots[0].payload = payload;
  assert.equal(matchesExtraCueRestore(doc, batch, result), true);
  target(result.document).primaryVisualSequence.slots[0].payload = { ...payload, researchStill: { title: "Wrong still" } };
  assert.equal(matchesExtraCueRestore(doc, batch, result), false);
});

test("a missing/replaced/interposed spoken word or row requires an explicit chooser; old items stay manual", () => {
  for (const edit of [
    doc => target(doc).tokens.splice(1, 1),
    doc => { target(doc).tokens[1].id = "same-text-new-identity"; },
    doc => { target(doc).tokens[1].spoken = false; },
    doc => { target(doc).tokens.splice(1, 0, { ...target(doc).tokens[1], id: "extra" }); },
    doc => { target(doc).tokens.reverse(); },
    doc => { target(doc).id = "same-text-other-row"; },
  ]) {
    const doc = fixture(), intent = captureExtraRestore(doc, "saved");
    edit(doc);
    assert.equal(item(doc).restore, "Restore in Sorting…");
    assert.equal(item(doc).restorePlan, null);
    assert.match(item(doc).where, /original words or row/);
    assert.equal(resolveExtraCueRestore(doc, intent, () => assert.fail("allocate")).chooseDestination, true);
  }
  const old = fixture();
  delete old.stash[0].originalVisualCue;
  assert.equal(projectZ68(old).extras.length, 0);
  assert.equal(projectZ68(old).counts.notes, 1);
});

test("a captured cue is not refreshed after an asynchronous decision; changed Stash is not a destination fallback", () => {
  const doc = fixture(), intent = captureExtraRestore(doc, "saved");
  assert.ok(Object.isFrozen(intent.source.ids));
  const build = () => resolveExtraCueRestore(doc, intent, () => "restored-slot");
  const { batch } = build();
  assert.deepEqual(batch.operations, [
    { kind: "command", command: { kind: "insert_stash_visual", stashRowId: "saved",
      destinationRowId: "receiving-row", destinationSlotId: "restored-slot" } },
    { kind: "visual", expectedSequenceVersion: 8, command: { kind: "attach_visual_to_words",
      blockId: "receiving-row", slotId: "restored-slot", startTokenId: "word-0", endTokenId: "word-2", restoreCutaways: [] } },
  ]);
  target(doc).version++;
  assert.equal(build().chooseDestination, true);
  doc.stash[0].rows[0].payload = { ...footage, displayName: "Peer rename" };
  assert.equal(build().ok, false);
  assert.equal(build().chooseDestination, undefined);
});

function accepted(before, batch) {
  const next = structuredClone(before), row = target(next);
  const id = batch.operations[0].command.destinationSlotId;
  const end = row.tokens[3];
  row.primaryVisualSequence.slots = [
    slot(id, { ...footage, sourceUsage: { sourceInFrame: range.startFrame }, selectedSourceRange: range }),
    slot("camera", camera, { kind: "spoken_word", anchor: { blockId: row.id,
      tokenId: end.id, quotedWord: end.value, affinity: "before" } }, { kind: "sequential" }),
  ];
  row.version += 2;
  row.primaryVisualSequence.version += 2;
  next.rowEditRevision++;
  next.stash = [];
  next.stashOutline = [];
  return { ok: true, changed: true, document: next };
}
function localWriter(before, mode = "ok") {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, method: init.method, body });
    if (path.endsWith("/sorting-trial")) {
      assert.equal(body.expectedRevision, 4);
      assert.equal(body.expectedDigest, digest(4));
      assert.equal(body.action, "accept");
      assert.equal(body.outcome, "all");
      assert.equal(body.operations.length, 1);
      const reply = accepted(before, body.operations[0]);
      if (mode === "refused") return Response.json({ ok: false, diagnostics: [{ message: "Attachment refused." }] });
      if (mode === "viewer") return Response.json({ error: "action_not_allowed" }, { status: 403 });
      if (mode === "waiting") target(reply.document).unattachedVisuals = [{ slotId: body.operations[0].operations[0].command.destinationSlotId }];
      if (mode === "wrong-words") target(reply.document).primaryVisualSequence.slots.pop();
      if (mode === "wrong-payload") target(reply.document).primaryVisualSequence.slots[0].payload.payloadId = "other-payload";
      if (mode === "wrong-revision") reply.document.rowEditRevision++;
      if (mode === "source-remains") reply.document.stash = before.stash;
      return Response.json(reply);
    }
    assert.equal(init.method, "PUT");
    assert.equal(body.expectedRevision, revision++);
    return Response.json({ revision, digest: digest(revision) });
  };
  const w = createScriptWriter({ projectId, head: { document: before, revision, digest: digest(revision) },
    request, headers: {}, newId: (() => { let i = 0; return () => "fresh-" + ++i; })() });
  return { w, calls };
}
test("ordinary direct Restore replays one batch, saves once, and has one exact Undo and Redo", async () => {
  const before = fixture(), { w, calls } = localWriter(before);
  const intent = captureExtraRestore(before, "saved");
  const undoFocus = { selector: "#saved" }, redoFocus = { selector: "#receiver" };
  const probe = resolveExtraCueRestore(before, intent, () => "probe").batch;
  assert.equal(matchesExtraCueRestore(before, probe, accepted(before, probe)), true, "pure replay verifier");
  const result = await w.restoreCue(intent, [], "Restore saved visual", { undoFocus, redoFocus });
  assert.equal(result.ok, true, result.message);
  assert.equal(w.read().revision, 5);
  assert.deepEqual(calls.map(call => call.method), ["POST", "PUT"]);
  const saved = calls[1].body.document;
  assert.deepEqual(w.read().document, saved);
  assert.deepEqual(w.read().undo, [{ label: "Restore saved visual" }]);
  assert.deepEqual(result.focus, redoFocus);
  assert.deepEqual((await w.undo()).focus, undoFocus);
  assert.deepEqual(w.read().document, before);
  assert.deepEqual((await w.redo()).focus, redoFocus);
  assert.deepEqual(w.read().document, saved);
  await w.settled();
  assert.equal(w.read().revision, 7);
});

test("refused attachment, denied role and malformed success cannot save half of a batch", async () => {
  for (const mode of ["refused", "viewer", "waiting", "wrong-words", "wrong-payload", "wrong-revision", "source-remains"]) {
    const before = fixture(), { w, calls } = localWriter(before, mode);
    const result = await w.restoreCue(captureExtraRestore(before, "saved"), [], "Restore");
    assert.equal(result.ok, false, mode);
    assert.equal(result.chooseDestination, undefined, mode);
    assert.deepEqual(calls.map(call => call.method), ["POST"], mode);
    assert.equal(w.read().document, before, mode);
    assert.deepEqual(w.read().undo, [], mode);
    assert.equal(w.read().revision, 4, mode);
  }
});

test("queued stale destination, stale source and read-only controller refuse before a request", async () => {
  for (const change of ["destination", "source"]) {
    const before = fixture(), intent = captureExtraRestore(before, "saved");
    if (change === "destination") target(before).primaryVisualSequence.version++;
    else before.stash[0].rows[0].payload = { ...footage, displayName: "Changed" };
    const { w, calls } = localWriter(before);
    const result = await w.restoreCue(intent, [], "Restore");
    assert.equal(result.ok, false);
    assert.equal(Boolean(result.chooseDestination), change === "destination");
    assert.equal(calls.length, 0);
  }
  const before = fixture(), intent = captureExtraRestore(before, "saved");
  assert.deepEqual(await restoreExtra({ writable: false, restoreCue: () => assert.fail("read-only") }, intent, item(before)), { ok: false });
  const calls = [];
  await restoreExtra({ writable: true, restoreCue: (...args) => calls.push(args) }, intent, item(before));
  assert.equal(calls[0][0], intent);
  assert.deepEqual(calls[0][3].after, { selector: '[data-rowmenu="receiving-row"]' });
});

test("Use current sends both operations as the one trusted range follow-up, never an ordinary save", async () => {
  const before = fixture(), saved = before.stash[0].rows[0];
  saved.researchClip = { researchProjectId: "rp", clipId: "clip", clipVersion: 2 };
  const review = { occurrenceId: saved.id, researchProjectId: "rp", clipId: "clip",
    saved: { clipVersion: 2 }, changed: { clipVersion: 3 } };
  const calls = [];
  let next;
  const w = createScriptWriter({ projectId, head: { document: before, revision: 4, digest: digest(4) }, headers: {},
    newId: (() => { let i = 0; return () => "fresh-" + ++i; })(),
    request: async (path, init) => {
      const body = init.body && JSON.parse(init.body);
      calls.push({ path, method: init.method, body });
      if (init.method === "POST") {
        assert.match(path, /research-choices\/saved$/);
        assert.equal(body.expectedRevision, 4);
        assert.deepEqual(body.followUp.operations.map(op => op.command.kind),
          ["insert_stash_visual", "attach_visual_to_words"]);
        next = accepted(before, { operations: body.followUp.operations }).document;
        target(next).primaryVisualSequence.slots[0].payload.researchClip = { ...saved.researchClip, clipVersion: 3 };
        return Response.json({ revision: 5, digest: digest(5), undoProof: "trusted-proof" });
      }
      assert.equal(init.method, "GET");
      return Response.json({ projectId, revision: 5, digest: digest(5), document: next });
    } });
  const result = await w.restoreCue(captureExtraRestore(before, "saved"), [review], "Restore");
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls.map(call => call.method), ["POST", "GET"]);
  assert.deepEqual(w.read().undo, [{ label: "Restore" }]);
  assert.equal(w.read().revision, 5);
});

test("trusted range follow-up refuses stale cue before posting the range update", async () => {
  const before = fixture(), saved = before.stash[0].rows[0];
  saved.researchClip = { researchProjectId: "rp", clipId: "clip", clipVersion: 2 };
  const intent = captureExtraRestore(before, "saved");
  target(before).version++;
  const { w, calls } = localWriter(before);
  const result = await w.restoreCue(intent, [{ occurrenceId: "saved", saved: { clipVersion: 2 } }], "Restore");
  assert.equal(result.ok, false);
  assert.equal(result.chooseDestination, true);
  assert.equal(calls.length, 0);
});

function sharedWriter(before, mode = "ok") {
  let document = before, revision = 4, writable = true;
  const calls = [], commits = [];
  const live = {
    state: () => ({ writable, settled: true, revision, digest: digest(revision), save: "saved" }),
    document: () => document,
    labels: () => commits.map(({ label }) => ({ label })),
    settledHead: async () => ({ document, revision, digest: digest(revision) }),
    commit: (prior, next, entry) => {
      assert.equal(prior, document);
      commits.push(entry);
      document = next;
      revision++;
      return true;
    },
    acknowledged: async () => true,
  };
  const w = createScriptWriter({ projectId, head: { document, revision, digest: digest(revision) }, live,
    headers: {}, newId: () => "new-slot",
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, body });
      assert.match(path, /sorting-trial$/);
      const reply = accepted(document, body.operations[0]);
      if (mode === "peer") {
        document = structuredClone(document);
        target(document).primaryVisualSequence.version++;
        revision++;
      }
      if (mode === "role-loss") writable = false;
      return Response.json(reply);
    } });
  return { w, commits, calls };
}

test("shared writer commits an accepted batch once, never a separate PUT; peer cue change or role loss prevents commit", async () => {
  for (const mode of ["ok", "peer", "role-loss"]) {
    const before = fixture(), { w, calls, commits } = sharedWriter(before, mode);
    const result = await w.restoreCue(captureExtraRestore(before, "saved"), [], "Restore");
    assert.equal(result.ok, mode === "ok", mode + ": " + result.message);
    assert.equal(Boolean(result.chooseDestination), mode === "peer");
    assert.equal(calls.length, 1);
    assert.equal(commits.length, mode === "ok" ? 1 : 0);
    assert.equal(w.read().document.stash.length, mode === "ok" ? 0 : 1);
  }
});

test("a trusted choice for another occurrence cannot travel with the saved visual", async () => {
  const before = fixture(), saved = before.stash[0].rows[0];
  saved.researchClip = { researchProjectId: "rp", clipId: "clip", clipVersion: 2 };
  before.stash.push({ id: "other-bundle", supportingItems: [], rows: [{
    ...structuredClone(saved), id: "other", payload: { ...saved.payload, payloadId: "different-payload" },
  }] });
  before.stashOutline.push({ rowId: "other", kind: "clip", parentRowId: null, sectionId: null });
  const { w, calls } = localWriter(before);
  const result = await w.restoreCue(captureExtraRestore(before, "saved"), [{
    occurrenceId: "other", researchProjectId: "rp", clipId: "clip", saved: { clipVersion: 2 },
    changed: { clipVersion: 3 },
  }], "Restore");
  assert.equal(result.ok, false);
  assert.match(result.message, /does not belong/);
  assert.equal(calls.length, 0);
});

test("a restored cutaway may only take back its own words, from the picture around it", () => {
  const before = fixture(), row = target(before), words = row.tokens;
  const picture = payloadId => ({ ...footage, payloadId });
  const anchor = index => ({ blockId: row.id, tokenId: words[index].id, quotedWord: words[index].value, affinity: "before" });
  const cutaway = index => [{ kind: "spoken_word", anchor: anchor(index) }, { kind: "cutaway", parentSlotId: "around" }];
  const back = index => ({ id: "back", kind: "return", parentSlotId: "around", inpoint: anchor(index), version: 1 });
  // "one [two] [three] four": the cutaway on "two" was stashed, and "three" is still there.
  before.stash[0].originalVisualCue = { rowId: row.id, sectionId: "original-section", startTokenId: words[1].id, endTokenId: words[1].id, tokenIds: [words[1].id] };
  row.primaryVisualSequence.slots = [slot("around", picture("around")),
    slot("neighbour", picture("neighbour"), ...cutaway(2)), back(3)];
  const { batch } = resolveExtraCueRestore(before, captureExtraRestore(before, "saved"), () => "restored-slot");
  const reply = neighbourAt => {
    const result = accepted(before, batch);
    const restored = target(result.document).primaryVisualSequence.slots[0].payload;
    target(result.document).primaryVisualSequence.slots = [slot("around", picture("around")),
      slot("restored-slot", restored, ...cutaway(1)),
      ...(neighbourAt ? [slot("neighbour", picture("neighbour"), ...cutaway(neighbourAt))] : []), back(neighbourAt === 2 ? 3 : 2)];
    return result;
  };
  assert.equal(matchesExtraCueRestore(before, batch, reply(2)), true);
  assert.equal(matchesExtraCueRestore(before, batch, reply(null)), false, "the neighbour must survive on its own word");
});

test("#2240 historical quote classification, exact review and attach-only replay", async () => {
  const { captureExtraSource, resolveQuoteCueRestore, extraTransferOperations, matchesQuoteRestore } =
    await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const { resolveExtraQuote } = await import("../../packages/project-service-host/browser/next/z68-research.js");
  const { createSortingTrial } = await import("../../packages/project-service-host/browser/next/sorting-trial.js");
  const doc = fixture();
  const origin = doc.stash[0].originalVisualCue;
  delete doc.stash; delete doc.stashOutline;
  const quote = { researchProjectId: "rp", researchSourceId: "source", researchQuoteId: "quote",
    researchQuoteVersion: 7, displayText: "Kept text", speakerName: "Speaker", speakerTitle: "Title",
    citationText: "Citation", italicSpan: null, templateRevision: "template" };
  doc.stashResearchItems = [{ id: "saved", kind: "quote", sectionId: null, noteRowId: null, quote, originalQuoteCue: origin }];
  assert.deepEqual(projectZ68(doc).counts, { notes: 0, script: 1, all: 1 });
  assert.equal(item(doc).kind, "quote");
  assert.equal(item(doc).sectionTitle, "Original section");
  const intent = captureExtraRestore(doc, "saved"), source = captureExtraSource(doc, "saved");
  assert.equal(intent.kind, "restore_quote_cue");
  const placement = resolveQuoteCueRestore(doc, intent).placement;
  const proof = "e".repeat(64);
  const current = { ...quote, researchQuoteVersion: 8, displayText: "Current text", speakerTitle: "New title" };
  const comparison = { itemId: "saved", saved: quote, current, version: 8, kind: "changed", proof };
  const resolve = (choice, response = comparison) => resolveExtraQuote({ source, state: () => ({ document: doc }),
    compare: async () => response, decide: async () => choice });
  assert.equal((await resolve("cancel")).ok, false);
  assert.equal((await resolve("use_current", { ...comparison, current: { ...current, researchSourceId: "wrong" } })).ok, false);
  for (const choice of ["use_current", "keep_saved", "restore_removed"]) {
    const reviewed = await resolve(choice, choice === "restore_removed"
      ? { itemId: "saved", saved: quote, kind: "removed", proof } : comparison);
    assert.equal(reviewed.ok, true, reviewed.message);
    const selected = reviewed.source;
    assert.equal(selected.quoteExpected.displayText, choice === "use_current" ? "Current text" : "Kept text");
    assert.equal(selected.quoteExpected.sourceRemoved, choice === "restore_removed" ? true : undefined);
    assert.equal(extraTransferOperations(doc, selected, { gap: { sectionId: null } }, () => assert.fail("gap")), null);
    assert.equal(extraTransferOperations(doc, source, { cue: intent.cue }, () => assert.fail("unreviewed")), null);
    const operation = extraTransferOperations(doc, selected, { cue: intent.cue }, () => "seed");
    assert.deepEqual(operation, { kind: "restore_quote", itemId: "saved", placement, review: selected.quoteReview, seed: "seed" });
    const next = structuredClone(doc);
    delete next.stashResearchItems;
    next.rowEditRevision++;
    target(next).overlayEvents = [{ id: "restored", quoteBox: selected.quoteExpected, timing: {
      kind: "timed", start: { kind: "word", anchor: { blockId: "receiving-row", tokenId: "word-0", affinity: "before" } },
      end: { kind: "audible_word_end", anchor: { blockId: "receiving-row", tokenId: "word-2", affinity: "after" } },
    } }];
    assert.ok(matchesQuoteRestore(doc, next, selected, placement));
    const wrong = structuredClone(next);
    target(wrong).overlayEvents[0].quoteBox.researchSourceId = "other";
    assert.equal(matchesQuoteRestore(doc, wrong, selected, placement), false);
    const calls = [];
    const request = async (path, init) => {
      const body = JSON.parse(init.body); calls.push({ path, method: init.method, body });
      if (init.method === "PUT") return Response.json({ revision: 5, digest: digest(5) });
      if (path.endsWith("/sorting-trial")) {
        const placed = body.action !== "discard" && body.operations.length > 0;
        return Response.json({ ok: true, document: placed ? next : doc, movedRowIds: [],
          undoDepth: placed ? 1 : 0, changed: placed });
      }
      assert.equal(body.action, "place");
      assert.deepEqual(body.review, selected.quoteReview);
      return Response.json({ ok: true, document: next });
    };
    const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) };
    const head = { projectId, document: doc, revision: 4, digest: digest(4) };
    const writer = createScriptWriter({ projectId, head, headers, request, newId: () => "seed" });
    const trial = createSortingTrial({ projectId, head, context: { role: "producer", mode: "local" },
      headers, writer, request, newId: () => "seed" });
    assert.ok(trial.holdExtra(selected));
    assert.equal((await trial.stageExtra(source.id, { cue: intent.cue })).ok, true, trial.read().message);
    assert.deepEqual(trial.read().placed, ["saved"]);
    assert.deepEqual(writer.read().document, doc);
    assert.equal((await trial.cancelExtra(source.id)).ok, true, trial.read().message);
    assert.deepEqual(trial.read().document, doc);
    assert.ok(trial.holdExtra(selected));
    assert.equal((await trial.stageExtra(source.id, { cue: intent.cue })).ok, true, trial.read().message);
    assert.equal((await trial.discard()).ok, true);
    assert.deepEqual(writer.read().document, doc);
    assert.ok(calls.every(call => call.method === "POST"));
    const direct = createScriptWriter({ projectId, head, headers, request, newId: () => "seed" });
    const restored = await direct.restoreQuoteCue(intent, selected, "Restore quote");
    assert.equal(restored.ok, true, restored.message);
    assert.deepEqual(direct.read().document, next);
    assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  }
  target(doc).tokens[1].id = "different";
  assert.equal(resolveQuoteCueRestore(doc, intent).chooseDestination, true);
  assert.equal(item(doc).restore, "Restore in Sorting…");
  doc.stashResearchItems[0].quote.displayText = "Peer changed";
  assert.equal((await resolve("keep_saved")).ok, false);
});
