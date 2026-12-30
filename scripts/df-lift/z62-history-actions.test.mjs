/* global AbortController, structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { comparisonBasis, savedBasis, checkpointIntent, matchesCheckpointReceipt,
  createCheckpointSession, canApproveCheckpoint, createApprovalSession, compareSaved, compareVisualSaved, createRestoreSession, restoreIntent, matchesRestoreReceipt, matchesRestoredHead } from "../../packages/project-service-host/browser/next/z62-history-actions.js";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [projectId, documentId, checkpointId, mutationId, rowId] = [1,2,3,4,5].map(id);
const digest = n => "sha256:" + String(n).repeat(64);
const document = text => ({ projectId, id: documentId, activeDraft: {
  blocks: [{ id: rowId, type: "narration", text }], supportingItems: [],
} });
const rev = (revision, text) => ({ projectId, revision, digest: digest(revision), document: document(text),
  attribution: { revision, digest: digest(revision) } });
const before = rev(1, "The original narration");
const after = rev(2, "The changed narration");
const saved = { project: { projectId }, head: after, headerContext: { mode: "local", role: "editor" },
  requestHeaders: { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) } };
const writer = { writable: true, save: "saved", revision: 2, digest: after.digest, document: after.document };
const checkpoint = { projectId, documentId, checkpointId, name: "Cut for Dana", sourceRevision: 1,
  sourceDigest: before.digest, createdBy: id(7), createdAt: "2026-12-15T00:00:00Z", approval: null };
const detail = { ...checkpoint, document: before.document };
const diff = { projectId, from: before.attribution, to: after.attribution, totalChanges: 1,
  truncated: false, changes: [{ surface: "draft_block", entityId: rowId, kind: "modified", fields: ["text"] }] };
const response = (body, status = 200) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const receipt = body => ({ ...checkpoint, ...body, document: after.document,
  sourceDigest: after.digest, duplicateDelivery: false });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function fixture(overrides = {}) {
  const calls = [], session = createCheckpointSession();
  let current = true, state = writer, refreshes = 0, ids = 0;
  const controller = new AbortController();
  const opts = { saved, state: () => state, current: () => current, signal: controller.signal, name: " Cut for Dana ",
    makeId: () => [checkpointId, mutationId, id(8), id(9)][ids++],
    refresh: async () => { refreshes++; return true; },
    request: async (path, options) => { calls.push({ path, options }); return response(receipt(JSON.parse(options.body))); },
    ...overrides };
  return { opts, calls, session, submit: () => session.submit(opts), invalidate: () => { current = false; },
    setState: next => { state = next; }, abort: () => controller.abort(), refreshes: () => refreshes, ids: () => ids };
}

test("only acknowledged local writers can create; read-only roles can compare their authorized saved head", () => {
  const basis = savedBasis(saved, writer);
  assert.deepEqual(basis, { projectId, documentId, revision: 2, digest: after.digest });
  for (const invalid of [null, {...writer, save:"saving"}, {...writer, save:"failed"},
    {...writer, writable:false}, {...writer, revision:3}, {...writer, digest:before.digest},
    {...writer, document:{...writer.document,id:id(8)}}]) assert.equal(savedBasis(saved, invalid), null);
  for (const mode of ["local","account"]) for (const role of ["viewer","researcher",null]) {
    const readOnly = {...saved,headerContext:{mode,role}};
    assert.equal(savedBasis(readOnly, writer), null);
    assert.equal(savedBasis(readOnly, undefined), null);
    assert.deepEqual(comparisonBasis(readOnly, undefined), basis);
  }
  assert.equal(savedBasis({...saved,headerContext:{mode:"account",role:"producer"}},writer),null);
  assert.equal(comparisonBasis(saved,{...writer,save:"saving"}),null);
  for (const name of ["", "   ", "a\u0000b", "x".repeat(121), null])
    assert.equal(checkpointIntent(basis,name,()=>assert.fail("invalid name allocated an ID")),null);
  const ids = [checkpointId,mutationId];
  assert.deepEqual(checkpointIntent(basis,"  Cut for Dana  ",()=>ids.shift()),
    {checkpointId,clientMutationId:mutationId,name:"Cut for Dana",sourceRevision:2});
});

test("create posts only the immutable intent and validates a real receipt before refresh", async () => {
  const f = fixture();
  assert.equal(await f.submit(), true);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.session.snapshot().pending, null);
  const [{path,options}] = f.calls;
  assert.equal(path,"/authoring/projects/"+projectId+"/checkpoints");
  assert.equal(options.method,"POST");
  assert.equal(options.headers["X-VERA-Session"],"a".repeat(64));
  assert.equal(options.headers["Content-Type"],"application/json");
  assert.deepEqual(JSON.parse(options.body), {checkpointId,clientMutationId:mutationId,name:"Cut for Dana",sourceRevision:2});
  const attempt = {basis:savedBasis(saved,writer),body:JSON.parse(options.body)};
  for (const patch of [{projectId:id(9)}, {checkpointId:id(9)}, {clientMutationId:id(9)}, {name:"different"},
    {sourceRevision:1}, {sourceDigest:before.digest}, {documentId:id(9)}, {document:before.document && {...before.document,projectId:id(9)}},
    {duplicateDelivery:"true"}, {approval:{approvedBy:"x",approvedAt:"2026-01-01"}}, {createdBy:""}])
    assert.equal(matchesCheckpointReceipt(saved,attempt,{...receipt(attempt.body),...patch}),false);
  assert.equal(matchesCheckpointReceipt(saved,attempt,{...receipt(attempt.body),duplicateDelivery:true}),true);
});

test("lost response retries the very same body, not a new name or key; busy attempts are refused", async () => {
  const f = fixture();
  const sent = [], held = deferred();
  f.opts.request = async (_, options) => { sent.push(options.body); return sent.length === 1 ? held.promise :
    response({...receipt(JSON.parse(options.body)),duplicateDelivery:true}); };
  const first = f.submit();
  assert.equal(f.session.snapshot().busy,true);
  assert.equal(await f.submit(),false);
  held.resolve(response(null,503));
  assert.equal(await first,false);
  assert.match(f.session.snapshot().error,/uncertain/);
  const pending = f.session.snapshot().pending;
  assert.ok(Object.isFrozen(pending.body));
  f.opts.name = "different name";
  assert.equal(await f.submit(),true);
  assert.equal(sent[0],sent[1]);
  assert.equal(f.ids(),2);
  assert.equal(f.refreshes(),1);
});

test("invalid, denied and dirty paths cannot falsely acknowledge or allocate a mutation", async () => {
  for (const patch of [{name:" "},{saved:{...saved,headerContext:{mode:"local",role:"viewer"}}},
    {saved:{...saved,requestHeaders:{}}},{state:()=>({...writer,save:"saving"})}]) {
    const f = fixture(patch);
    assert.equal(await f.submit(),false);
    assert.equal(f.calls.length,0); assert.equal(f.ids(),0);
  }
  for (const status of [403,409]) {
    const f = fixture({request:async()=>response(null,status)});
    assert.equal(await f.submit(),false);
    assert.equal(f.session.snapshot().pending,null);
    assert.match(f.session.snapshot().error,/rejected/);
    assert.equal(f.refreshes(),0);
  }
  const f = fixture({refresh:async()=>false});
  assert.equal(await f.submit(),true);
  assert.match(f.session.snapshot().error,/saved; History could not be refreshed/);
  assert.equal(f.session.snapshot().pending,null);
});

test("foreign receipt and closed panel retain uncertain intent without acknowledgement", async () => {
  for (const stale of ["foreign","mount","closed"]) {
    const f = fixture();
    const held = deferred();
    f.opts.request = async () => held.promise;
    const pending = f.submit();
    if (stale === "mount") f.invalidate();
    if (stale === "closed") f.abort();
    held.resolve(response({...receipt(f.session.snapshot().pending.body),...(stale==="foreign"?{projectId:id(9)}:{})}));
    assert.equal(await pending,false);
    assert.equal(f.refreshes(),0);
    assert.ok(f.session.snapshot().pending);
    assert.equal(f.session.snapshot().busy,false);
  }
});

test("someone else's save while a checkpoint is on its way does not make it uncertain; a lost answer still does", async () => {
  for (const meanwhile of [{ ...writer, save: "saving" }, { ...writer, revision: 3, digest: digest(3) }]) {
    for (const [answer, ok] of [["created", true], ["foreign", false], ["lost", false]]) {
      const f = fixture(), held = deferred();
      f.opts.request = () => held.promise;
      const submitting = f.submit();
      f.setState(meanwhile);
      const { body } = f.session.snapshot().pending;
      held.resolve(answer === "lost" ? response(null, 503) : response({ ...receipt(body), ...(answer === "foreign" ? { sourceDigest: digest(3) } : {}) }));
      assert.equal(await submitting, ok, answer);
      assert.equal(f.refreshes(), Number(ok));
      assert.equal(!!f.session.snapshot().pending, !ok);
      if (ok) assert.equal(f.session.snapshot().error, "");
      else assert.match(f.session.snapshot().error, /uncertain/u);
    }
  }
});

function comparisonFixture({ selected = checkpoint, modify = (_, value) => value, ...overrides } = {}) {
  const calls = [];
  const opts = { saved, state:()=>writer, checkpoint:selected, current:()=>true,
    signal:new AbortController().signal, request:async(path,options)=>{
      calls.push({path,options});
      const suffix=path.split("/authoring/projects/"+projectId)[1];
      const values = { ["/checkpoints/"+selected.checkpointId]: {...selected,document:selected.sourceRevision===2?after.document:before.document},
        "/history/1":before,"/history/2":after,
        "/history/compare?fromRevision=1&toRevision=2":diff,
        "/history/compare?fromRevision=2&toRevision=2":{...diff,from:after.attribution,changes:[],totalChanges:0} };
      assert.ok(Object.hasOwn(values,suffix),suffix);
      return response(modify(suffix,structuredClone(values[suffix])));
    }, ...overrides };
  return {calls,opts, run:()=>compareSaved(opts)};
}

test("saved-to-saved comparison displays actual prose using exact revisions and never mutates head", async () => {
  const original=structuredClone(saved);
  const f=comparisonFixture();
  const result=await f.run();
  assert.deepEqual(result,{fromRevision:1,toRevision:2,totalChanges:1,truncated:false,changes:[
    {heading:"Modified Row 1",fields:["Prose"],prose:{before:{text:"The original narration",truncated:false},
      after:{text:"The changed narration",truncated:false}}}
  ]});
  assert.equal(f.calls.length,4);
  assert.ok(f.calls.every(c=>c.options.method==="GET" && c.options.body===undefined));
  assert.deepEqual(saved,original);
  const same=await comparisonFixture({selected:{...checkpoint,sourceRevision:2,sourceDigest:after.digest}}).run();
  assert.deepEqual(same,{fromRevision:2,toRevision:2,totalChanges:0,truncated:false,changes:[]});
});

test("comparison rejects dirty, foreign, denied, stale and mismatched exact saved evidence", async () => {
  for (const opts of [{selected:{...checkpoint,projectId:id(9)}},{state:()=>({...writer,save:"saving"})},{current:()=>false}]) {
    const f=comparisonFixture(opts); await assert.rejects(f.run()); assert.equal(f.calls.length,0);
  }
  for (const [path, patch] of [["/checkpoints/"+checkpointId,{sourceDigest:after.digest}],
    ["/history/2",{digest:before.digest}],["/history/1",{projectId:id(9)}],
    ["/history/compare?fromRevision=1&toRevision=2",{to:before.attribution}],
    ["/history/compare?fromRevision=1&toRevision=2",{totalChanges:2,truncated:true}],
    ["/history/compare?fromRevision=1&toRevision=2",{changes:[{...diff.changes[0],entityId:id(9)}]}]]) {
    await assert.rejects(comparisonFixture({modify:(suffix,value)=>suffix===path?{...value,...patch}:value}).run());
  }
  await assert.rejects(comparisonFixture({request:async()=>response(null,403)}).run());
  const held=deferred(); let active=true;
  const f=comparisonFixture({current:()=>active,request:async()=>held.promise});
  const result=f.run(); active=false; held.resolve(response(detail));
  await assert.rejects(result);
});

const restored = { projectId, revision: 3, digest: before.digest, clientMutationId: mutationId, duplicateDelivery: false };
const restoredHead = { ...before, revision: 3 };
const restoredRevision = { ...restoredHead, attribution: { revision: 3, digest: before.digest,
  expectedRevision: 2, clientMutationId: mutationId,
  restoreOrigin: { checkpointId, sourceRevision: 1, sourceDigest: before.digest } } };

function restoreFixture() {
  const session = createRestoreSession(), calls = [];
  let token, reloads = 0, ids = 0, state = writer;
  const edits = {
    beginRestore(basis, attempt) {
      if (token && token !== attempt) return false;
      token = attempt; state = {...writer, writable:false, restoreLocked:true}; return true;
    },
    releaseRestore(attempt) { if (token !== attempt) return false; token = null; state = writer; return true; },
    completeRestore(attempt) { return token === attempt; },
  };
  const opts = { saved, state: () => state, checkpoint, edits, signal: new AbortController().signal,
    current: () => true, makeId: () => { ids++; return mutationId; }, reload: () => { reloads++; },
    request: async (path, options) => {
      calls.push({path, options});
      if (path.endsWith("/restore")) return response(restored);
      if (path.endsWith("/document")) return response(restoredHead);
      if (path.endsWith("/history/3")) return response(restoredRevision);
      return response(detail);
    } };
  return { session, opts, calls, submit: () => session.submit(opts), reloads: () => reloads, ids: () => ids };
}

test("restore is exact and checks the receipt, current head and immutable provenance", async () => {
  const attempt = restoreIntent(savedBasis(saved,writer), checkpoint, () => mutationId);
  assert.deepEqual(attempt.body, {expectedRevision:2,clientMutationId:mutationId});
  assert.ok(Object.isFrozen(attempt.body));
  assert.equal(restoreIntent(attempt.basis, {...checkpoint,projectId:id(99)}, () => mutationId),null);
  for (const patch of [{projectId:id(99)},{clientMutationId:id(99)},{revision:4},{digest:after.digest},{duplicateDelivery:"yes"}])
    assert.equal(matchesRestoreReceipt(attempt,{...restored,...patch}),false);
  assert.equal(matchesRestoredHead(attempt, restored, restoredHead, restoredRevision, detail),true);
  assert.equal(matchesRestoredHead(attempt, restored, {...restoredHead, document:after.document}, restoredRevision, detail),false);
  assert.equal(matchesRestoredHead(attempt, restored, restoredHead,
    {...restoredRevision,attribution:{...restoredRevision.attribution,restoreOrigin:null}},detail),false);
  const f = restoreFixture();
  assert.equal(await f.submit(),true);
  assert.equal(f.reloads(),1);
  assert.equal(f.opts.state().writable,false);
  assert.deepEqual(f.calls.map(c => c.options.method),["GET","POST","GET","GET"]);
  assert.deepEqual(JSON.parse(f.calls[1].options.body), attempt.body);
});

test("wrong receipt retains writer lock and exact mutation for retry, only verified readback reloads", async () => {
  const f = restoreFixture();
  const send = f.opts.request;
  const bodies = [];
  f.opts.request = async (path, options) => {
    if (path.endsWith("/restore")) {
      bodies.push(options.body);
      return response(bodies.length === 1 ? {...restored,digest:after.digest} : {...restored,duplicateDelivery:true});
    }
    return send(path,options);
  };
  assert.equal(await f.submit(),false);
  assert.match(f.session.snapshot().error,/uncertain/);
  assert.equal(f.opts.state().restoreLocked,true);
  assert.equal(f.reloads(),0);
  assert.equal(await f.submit(),true);
  assert.equal(f.ids(),1);
  assert.equal(bodies[0],bodies[1]);
  assert.equal(f.reloads(),1);
});

test("definitive initial CAS rejection unlocks; ambiguous delivery followed by denial does not", async () => {
  const f = restoreFixture(), send = f.opts.request;
  f.opts.request = (path, options) => path.endsWith("/restore") ? response(null,409) : send(path,options);
  assert.equal(await f.submit(),false);
  assert.equal(f.session.snapshot().pending,null);
  assert.equal(f.opts.state().writable,true);
  let count = 0;
  f.opts.request = (path,options) => path.endsWith("/restore") ? response(null, ++count === 1 ? 503 : 403) : send(path,options);
  assert.equal(await f.submit(),false);
  assert.equal(await f.submit(),false);
  assert.ok(f.session.snapshot().pending);
  assert.equal(f.opts.state().restoreLocked,true);
  assert.equal(f.reloads(),0);
});

const signedIn = role => ({ ...saved, headerContext: { mode: "account", role },
  requestHeaders: { "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic" } });

test("a signed-in Editor or Producer names a checkpoint of the saved shared script; other roles and a page that is not live cannot", async () => {
  for (const [role, live, ok] of [["editor", true, true], ["producer", true, true], ["editor", false, false],
    ["viewer", true, false], ["researcher", true, false], [null, true, false]]) {
    const f = fixture({ saved: signedIn(role), live });
    assert.equal(await f.submit(), ok, role + " " + live);
    assert.equal(f.calls.length, Number(ok));
    if (ok) assert.equal(f.calls[0].options.headers["X-VERA-CSRF"], "synthetic");
  }
  const unsaved = fixture({ saved: signedIn("editor"), live: true });
  unsaved.setState({ ...writer, save: "saving" });
  assert.equal(await unsaved.submit(), false);
  assert.equal(unsaved.calls.length, 0);
});

test("a checkpoint of a shared script names the exact saved head that holds the latest words, or nothing", async () => {
  // The page still shows revision 2 as saved; the host writes revision 3 when asked.
  const next = rev(3, "The changed narration, and more");
  const answer = body => response({ ...receipt(body), document: next.document, sourceDigest: next.digest });
  const f = fixture({ saved: signedIn("editor"), live: true, settle: async () => next,
    request: async (path, options) => { f.calls.push({ path, options }); return answer(JSON.parse(options.body)); } });
  assert.equal(await f.submit(), true);
  assert.equal(JSON.parse(f.calls[0].options.body).sourceRevision, 3);
  assert.deepEqual({ ...f.session.named() }, { checkpointId, clientMutationId: mutationId, name: "Cut for Dana", sourceRevision: 3 });

  // One at a time, also while the words are still being saved.
  const held = deferred();
  const slow = fixture({ saved: signedIn("editor"), live: true, settle: () => held.promise });
  const first = slow.submit();
  assert.equal(slow.session.snapshot().busy, true);
  assert.equal(await slow.submit(), false);
  slow.invalidate();
  held.resolve(writer);
  assert.equal(await first, false, "History was closed meanwhile");
  assert.deepEqual(slow.session.snapshot(), { pending: null, busy: false, error: "" });

  for (const settle of [async () => null, async () => { throw Error("offline"); }, async () => before,
    async () => ({ ...next, document: { ...next.document, id: id(8) } })]) {
    const refused = fixture({ saved: signedIn("producer"), live: true, settle });
    assert.equal(await refused.submit(), false);
    assert.match(refused.session.snapshot().error, /no checkpoint was made/u);
    assert.equal(refused.session.snapshot().pending, null);
    assert.equal(refused.session.snapshot().busy, false);
    assert.deepEqual([refused.calls.length, refused.ids()], [0, 0]);
  }
  const ended = fixture({ saved: signedIn("editor"), live: true, settle: async () => {
    ended.setState({ ...writer, writable: false });
    return next;
  } });
  assert.equal(await ended.submit(), false, "access ended meanwhile");
  assert.equal(ended.calls.length, 0);
  // A name that cannot be used asks the host for nothing.
  const unusable = fixture({ saved: signedIn("editor"), live: true, name: " ", settle: () => assert.fail("settled for no name") });
  assert.equal(await unusable.submit(), false);
  assert.match(unusable.session.snapshot().error, /Use a checkpoint name/u);

  // A retry repeats the request as it was; it does not take up newer words.
  let settles = 0, posts = 0;
  const lost = fixture({ saved: signedIn("editor"), live: true, settle: async () => { settles++; return writer; },
    request: async (path, options) => {
      lost.calls.push({ path, options });
      if (++posts === 1) throw Error("lost");
      return response(receipt(JSON.parse(options.body)));
    } });
  assert.equal(await lost.submit(), false);
  assert.match(lost.session.snapshot().error, /uncertain/u);
  assert.equal(await lost.submit(), true);
  assert.equal(settles, 1);
  assert.equal(lost.calls[0].options.body, lost.calls[1].options.body);
});

function approvalFixture(reply, overrides = {}) {
  const calls = [], session = createApprovalSession();
  let refreshes = 0, ids = 10;
  const opts = { saved: signedIn("producer"), state: () => writer, checkpoint, current: () => true,
    signal: new AbortController().signal, makeId: () => id(ids++), refresh: async () => { refreshes++; return true; },
    request: async (path, options) => {
      calls.push({ path, body: options.body });
      return reply({ projectId, checkpointId, clientMutationId: JSON.parse(options.body).clientMutationId,
        approvedBy: id(7), approvedAt: "2026-12-16T00:00:00.000Z", duplicateDelivery: false }, calls.length);
    }, ...overrides };
  return { session, calls, submit: () => session.submit(opts), refreshes: () => refreshes };
}

test("only a Producer approves, and only an unapproved checkpoint of this script", async () => {
  assert.equal(canApproveCheckpoint(signedIn("producer"), writer, checkpoint), true);
  assert.equal(canApproveCheckpoint({ ...saved, headerContext: { mode: "local", role: "producer" } }, writer, checkpoint), true);
  for (const role of ["editor", "researcher", "viewer", null])
    assert.equal(canApproveCheckpoint(signedIn(role), writer, checkpoint), false, String(role));
  for (const other of [{ ...checkpoint, approval: { approvedBy: id(7), approvedAt: "2026-12-16T00:00:00Z" } },
    { ...checkpoint, projectId: id(9) }, { ...checkpoint, documentId: id(9) }, { ...checkpoint, sourceRevision: 3 }, null]) {
    const f = approvalFixture(body => response(body, 201), { checkpoint: other });
    assert.equal(await f.submit(), false);
    assert.equal(f.calls.length, 0);
  }
  const f = approvalFixture(body => response(body, 201));
  assert.equal(await f.submit(), true);
  assert.deepEqual(f.calls, [{ path: "/authoring/projects/" + projectId + "/checkpoints/" + checkpointId + "/approve",
    body: JSON.stringify({ clientMutationId: id(10) }) }]);
  assert.equal(f.refreshes(), 1);
  assert.deepEqual(f.session.snapshot(), { busy: false, error: "" });
});

test("a lost approval answer repeats the same request; a refusal does not, and shows someone else's approval", async () => {
  const lost = approvalFixture((body, n) => { if (n === 1) throw Error("network"); return response({ ...body, duplicateDelivery: true }); });
  assert.equal(await lost.submit(), false);
  assert.match(lost.session.snapshot().error, /uncertain/u);
  assert.equal(await lost.submit(), true);
  assert.equal(lost.calls[0].body, lost.calls[1].body);
  for (const other of [{ checkpointId: id(9) }, { projectId: id(9) }, { clientMutationId: id(9) }, { approvedBy: "" }, { approvedAt: "soon" }]) {
    const wrong = approvalFixture(body => response({ ...body, ...other }, 201));
    assert.equal(await wrong.submit(), false);
    assert.match(wrong.session.snapshot().error, /uncertain/u);
  }
  for (const [status, refreshes] of [[409, 1], [403, 0]]) {
    const refused = approvalFixture(() => response({ error: "refused" }, status));
    assert.equal(await refused.submit(), false);
    assert.match(refused.session.snapshot().error, new RegExp("rejected \\(HTTP " + status));
    assert.equal(refused.refreshes(), refreshes);
    await refused.submit();
    assert.notEqual(refused.calls[0].body, refused.calls[1].body);
  }
});

const visualDiff = { ...diff, structured: {
  totalChanges: 1, truncated: false, changes: [{
    surface: "row", entityId: rowId, kinds: ["edited"], fields: ["text"],
    before: { area: "draft", parentId: null, index: 0, content: before.document.activeDraft.blocks[0] },
    after: { area: "draft", parentId: null, index: 0, content: after.document.activeDraft.blocks[0] },
  }],
} };
const earlier = rev(0, "Earliest narration");
const approved = { ...checkpoint, checkpointId: id(11), name: "Approved cut", sourceRevision: 0, sourceDigest: earlier.digest,
  approval: { approvedBy: id(7), approvedAt: "2026-12-16T00:00:00Z" } };
const atHead = { ...checkpoint, checkpointId: id(12), sourceRevision: 2, sourceDigest: after.digest };
const earlierDiff = { ...visualDiff, from: earlier.attribution, structured: { ...visualDiff.structured,
  changes: [{ ...visualDiff.structured.changes[0],
    before: { ...visualDiff.structured.changes[0].before, content: earlier.document.activeDraft.blocks[0] } }] } };
function visualFixture({ selected = checkpoint, modify = (_, value) => value, ...overrides } = {}) {
  const calls = [];
  const opts = { saved, state: () => writer, checkpoint: selected, current: () => true,
    signal: new AbortController().signal, request: async (path, options) => {
      calls.push({ path, options });
      const suffix = path.split("/authoring/projects/" + projectId)[1];
      const values = {
        ["/checkpoints/" + selected.checkpointId]: { ...selected,
          document: selected.sourceRevision === 2 ? after.document : selected.sourceRevision === 0 ? earlier.document : before.document },
        "/history/0": earlier, "/history/1": before, "/history/2": after,
        "/history/compare?fromRevision=0&toRevision=2&detail=structured": earlierDiff,
        "/history/compare?fromRevision=1&toRevision=2&detail=structured": visualDiff,
        "/history/compare?fromRevision=2&toRevision=2&detail=structured": { ...visualDiff, from: after.attribution,
          structured: { totalChanges: 0, truncated: false, changes: [] } },
      };
      assert.ok(Object.hasOwn(values, suffix), suffix);
      return response(modify(suffix, structuredClone(values[suffix])));
    }, ...overrides };
  return { calls, opts, run: () => compareVisualSaved(opts) };
}

test("visual comparison uses two distinct checkpoint identities, exact authorized sequential GETs and saved rows", async () => {
  const originals = structuredClone({ saved, checkpoint, approved, visualDiff });
  for (const selected of [checkpoint, approved]) {
    for (const role of ["viewer", "editor", "producer"]) for (const mode of ["local", "account"]) {
      const headers = mode === "local" ? saved.requestHeaders : { "X-VERA-Authoring": "1", "X-VERA-CSRF": "test" };
      const f = visualFixture({ selected, saved: { ...saved, headerContext: { mode, role }, requestHeaders: headers },
        state: () => role === "viewer" ? undefined : writer });
      const result = await f.run();
      assert.equal(result.checkpointId, selected.checkpointId);
      assert.equal(result.fromRevision, selected.sourceRevision);
      assert.equal(result.toRevision, 2);
      assert.equal(result.totalChanges, 1);
      assert.deepEqual(result.changes, (selected === approved ? earlierDiff : visualDiff).structured.changes);
      assert.deepEqual(result.before, (selected === approved ? earlier : before).document);
      assert.deepEqual(result.after, after.document);
      assert.equal(result.passages[0].after.item.text, "The changed narration");
      assert.deepEqual(f.calls.map(c => c.path), ["/checkpoints/" + selected.checkpointId, "/history/" + selected.sourceRevision,
        "/history/2", "/history/compare?fromRevision=" + selected.sourceRevision + "&toRevision=2&detail=structured"]
        .map(suffix => "/authoring/projects/" + projectId + suffix));
      for (const { options } of f.calls) {
        assert.equal(options.method, "GET");
        assert.equal(options.body, undefined);
        assert.equal(options.cache, "no-store");
        assert.equal(options.credentials, "same-origin");
        assert.deepEqual(options.headers, headers);
      }
    }
  }
  assert.deepEqual({ saved, checkpoint, approved, visualDiff }, originals);
});

test("same saved revision reads one snapshot and still validates the zero-change receipt", async () => {
  const f = visualFixture({ selected: atHead });
  const result = await f.run();
  assert.equal(result.fromRevision, result.toRevision);
  assert.deepEqual(result.passages, []);
  assert.equal(result.totalChanges, 0);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.filter(c => c.path.endsWith("/history/2")).length, 1);
  await assert.rejects(visualFixture({ selected: atHead, modify: (path, value) => path.includes("compare?") ?
    { ...value, structured: visualDiff.structured } : value }).run(), /unavailable/);
});

test("visual comparison rejects denied, stale, foreign and mismatched exact evidence", async () => {
  for (const overrides of [
    { selected: { ...checkpoint, projectId: id(99) } }, { state: () => ({ ...writer, save: "saving" }) },
    { current: () => false }, { saved: { ...saved, requestHeaders: {} } },
  ]) {
    const f = visualFixture(overrides);
    await assert.rejects(f.run());
    assert.equal(f.calls.length, 0);
  }
  const comparePath = "/history/compare?fromRevision=1&toRevision=2&detail=structured";
  for (const [path, modify] of [
    ["/checkpoints/" + checkpointId, v => ({ ...v, sourceDigest: after.digest })],
    ["/checkpoints/" + checkpointId, v => ({ ...v, document: after.document })],
    ["/history/1", v => ({ ...v, revision: 0 })],
    ["/history/1", v => ({ ...v, projectId: id(99) })],
    ["/history/1", v => ({ ...v, attribution: after.attribution })],
    ["/history/2", v => ({ ...v, digest: before.digest })],
    ["/history/2", v => ({ ...v, document: { ...v.document, id: id(99) } })],
    [comparePath, v => ({ ...v, to: before.attribution })],
    [comparePath, v => ({ ...v, structured: undefined })],
    [comparePath, v => ({ ...v, structured: { ...v.structured, truncated: true } })],
  ]) {
    await assert.rejects(visualFixture({ modify: (suffix, value) => suffix === path ? modify(value) : value }).run(), /unavailable/);
  }
  for (const status of [403, 404]) {
    const f = visualFixture({ request: async () => response(null, status) });
    await assert.rejects(f.run(), error => error.status === status);
  }
});

test("a held visual read never overlaps the next read or returns stale saved evidence", async () => {
  for (const invalidation of ["current", "abort", "dirty", "newHead", "writerGone", "role", "session"]) {
    const hold = deferred(), started = deferred(), controller = new AbortController();
    let active = true, state = writer, calls = 0, inFlight = 0;
    const localSaved = structuredClone(saved);
    const f = visualFixture({ saved: localSaved, signal: controller.signal, state: () => state, current: () => active });
    const normal = f.opts.request;
    f.opts.request = async (path, options) => {
      assert.equal(++inFlight, 1);
      try {
        calls++;
        if (calls === 2) { started.resolve(); await hold.promise; }
        return await normal(path, options);
      } finally { inFlight--; }
    };
    const pending = f.run();
    await started.promise;
    assert.equal(calls, 2);
    if (invalidation === "current") active = false;
    if (invalidation === "abort") controller.abort();
    if (invalidation === "dirty") state = { ...writer, save: "saving" };
    if (invalidation === "newHead") state = { ...writer, revision: 3, digest: digest(3) };
    if (invalidation === "writerGone") state = undefined;
    if (invalidation === "role") localSaved.headerContext.role = "viewer";
    if (invalidation === "session") localSaved.requestHeaders["X-VERA-Session"] = "b".repeat(64);
    hold.resolve();
    await assert.rejects(pending);
    assert.equal(calls, 2);
  }
});
