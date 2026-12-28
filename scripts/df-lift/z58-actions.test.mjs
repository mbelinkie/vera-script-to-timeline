import assert from "node:assert/strict";
import { test } from "node:test";
import { statusRequest } from "../../packages/project-service-host/browser/next/z58-discussion-model.js";
import { createCommentAccountCapability } from "../../packages/project-service-host/browser/next/comment-account-capability.js";
import { postStatus } from "../../packages/project-service-host/browser/next/z58-discussion-state.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";
const lease = "33333333-3333-4333-8333-333333333333";
const mutation = "44444444-4444-4444-8444-444444444444";
const makeId = () => mutation;
const access = {actorId, role: "producer", membershipVersion: 2};
const head = {projectId, revision: 4, document: {projectId, schemaVersion: "script-document/v2",
  activeDraft: {blocks: [{id: "row", type: "narration", text: "hello", tokens: []}], supportingItems: []}}};
const view = (commentRevision = 9, resolved = false) => ({projectId, documentRevision: 4, commentRevision,
  threads: [{id: "thread", resolved, attachment: {anchor: {kind: "block", blockId: "row"}, status: "attached", tokens: [], quotedText: null},
    messages: [{id: "message", actorId, body: "hello", mentionActorIds: []}], history: [{kind: "create", actorId},
      ...(resolved ? [{kind: "resolve", actorId}] : [])]}]});
const response = (body, status = 200) => Response.json(body, {status});
function fixture({mode = "account", initialAccess = access, fresh = access, leaseId = lease,
  submit, read = () => response(view(10, true))} = {}) {
  const calls = [];
  const request = async (path, options) => {
    calls.push({path, options});
    if (path.endsWith("/access")) return response(fresh);
    if (path.endsWith("/write-session")) return response({writeSessionId: leaseId});
    if (path.endsWith("/operations")) {
      const input = JSON.parse(options.body);
      return submit ? submit(input) : response({projectId, clientMutationId: input.clientMutationId,
        commentRevision: input.expectedCommentRevision + 1, digest: "sha256:" + "a".repeat(64), duplicateDelivery: false});
    }
    if (path.endsWith("/comments")) return read();
    throw Error(path);
  };
  const capability = createCommentAccountCapability({mode, projectId, access: initialAccess,
    headers: {"X-VERA-CSRF": "synthetic", "X-VERA-Authoring": "1"}, request});
  return {calls, capability, saved: {head, commentAccount: capability, commentDiscussions: {view: view(), openable: new Set(["thread"])}}};
}
test("status request uses the observed state, explicit action and exact revision", () => {
  assert.deepEqual(statusRequest(view(), "thread", "resolve", makeId), {expectedCommentRevision: 9,
    clientMutationId: mutation, operation: {kind: "resolve", threadId: "thread"}});
  assert.equal(statusRequest(view(), "thread", "reopen", makeId), null);
  assert.equal(statusRequest(view(9,true), "thread", "reopen", makeId).operation.kind, "reopen");
  assert.equal(statusRequest(view(-1), "thread", "resolve", makeId), null);
  assert.equal(statusRequest(view(), "missing", "resolve", makeId), null);
});
test("lease is lazy and only exact verified account authority can submit", async () => {
  const f = fixture();
  assert.equal(f.calls.length, 0);
  const result = await postStatus(f.saved, "thread", "resolve", {makeId});
  assert.equal(result.changed, true);
  assert.equal(result.view.threads[0].resolved, true);
  const writes = f.calls.filter(c => c.options.method === "POST");
  assert.equal(writes.length, 2);
  assert.ok(writes[0].path.endsWith("/write-session"));
  assert.equal(writes[1].options.headers["X-VERA-Write-Session"], lease);
  assert.deepEqual(JSON.parse(writes[1].options.body), statusRequest(view(), "thread", "resolve", makeId));
  for (const options of [{mode:"local"}, {initialAccess:{...access,role:"viewer"}}, {initialAccess:{...access,role:"researcher"}},
    {fresh:{...access,actorId:lease}}, {fresh:{...access,membershipVersion:3}}, {fresh:{...access,role:"viewer"}}, {leaseId:"bad"}]) {
    const f = fixture(options);
    assert.equal((await postStatus(f.saved,"thread","resolve",{makeId})).changed,false);
    assert.ok(!f.calls.some(c=>c.path.endsWith("/operations")));
    if (!options.leaseId) assert.ok(!f.calls.some(c=>c.path.endsWith("/write-session")));
  }
});
test("unknown or mismatched delivery preserves exact retry; receipt with stale readback requires reload", async () => {
  for (const submit of [()=>{throw Error("lost")}, ()=>response({projectId,clientMutationId:mutation,commentRevision:11})]) {
    const f = fixture({submit});
    const result = await postStatus(f.saved,"thread","resolve",{makeId});
    assert.equal(result.changed,false);
    assert.deepEqual(result.retry,statusRequest(view(),"thread","resolve",makeId));
    assert.equal(result.view,undefined);
  }
  const f = fixture({read:()=>response(view(9,false))});
  const result = await postStatus(f.saved,"thread","resolve",{makeId});
  assert.equal(result.changed,true);
  assert.equal(result.refreshRequired,true);
  assert.equal(result.view,undefined);
});
test("version conflict refreshes without claiming another actor's action as ours", async () => {
  const f = fixture({submit:()=>response({error:"version_conflict",currentCommentRevision:10},409)});
  const result = await postStatus(f.saved,"thread","resolve",{makeId});
  assert.equal(result.changed,false);
  assert.equal(result.view.threads[0].resolved,true);
  assert.equal(result.retry,undefined);
});
test("disposed authority cannot acquire or use a lease", async () => {
  const f = fixture();
  f.capability.dispose();
  assert.equal((await postStatus(f.saved,"thread","resolve",{makeId})).changed,false);
  assert.equal(f.calls.length,0);
  // A new comment or a changed one says that access ended, not that the comments changed (#2189).
  const {postCreate, postOwn} = await import("../../packages/project-service-host/browser/next/z58-discussion-state.js");
  assert.deepEqual(await postCreate(f.saved, null, "note"), {posted: false, denied: true});
  assert.deepEqual(await postOwn(f.saved, () => assert.fail("nothing to send")), {saved: false, denied: true});
  assert.equal(f.calls.length,0);
});

test("exact replay can confirm a lost status receipt, without modifying its CAS basis", async () => {
  let attempts = 0;
  const f = fixture({submit: input => {
    if (++attempts === 1) throw Error("lost");
    return response({projectId, clientMutationId: input.clientMutationId, commentRevision: 10,
      digest: "sha256:" + "b".repeat(64), duplicateDelivery: true});
  }});
  const first = await postStatus(f.saved,"thread","resolve",{makeId});
  const second = await postStatus(f.saved,"thread","resolve",{retry:first.retry});
  assert.equal(second.changed,true);
  assert.deepEqual(f.calls.filter(c=>c.path.endsWith("/operations")).map(c=>JSON.parse(c.options.body)),
    [first.retry,first.retry]);
});

test("lease refusal and stale access invalidate authority; no later writes", async () => {
  const f = fixture({submit:()=>response({error:"action_not_allowed"},403)});
  const first = await postStatus(f.saved,"thread","resolve",{makeId});
  assert.equal(first.denied,true);
  assert.equal(f.capability.active,false);
  const count = f.calls.length;
  await postStatus(f.saved,"thread","resolve",{makeId});
  assert.equal(f.calls.length,count);
});
test("receipt proves the mutation even if a subsequent actor reopened it", async () => {
  const f = fixture({read:()=>response(view(11,false))});
  const result = await postStatus(f.saved,"thread","resolve",{makeId});
  assert.equal(result.changed,true);
  assert.equal(result.view.threads[0].resolved,false);
  const inconsistent = fixture({read:()=>response(view(10,false))});
  assert.equal((await postStatus(inconsistent.saved,"thread","resolve",{makeId})).refreshRequired,true);
});
test("a mismatched mutation, project, revision or digest cannot confirm status", async () => {
  const good = {projectId,clientMutationId:mutation,commentRevision:10,
    digest:"sha256:"+"a".repeat(64),duplicateDelivery:false};
  for (const wrong of [{projectId:actorId},{clientMutationId:lease},{commentRevision:9},
    {commentRevision:11},{digest:"bad"},{duplicateDelivery:undefined}]) {
    const f = fixture({submit:()=>response({...good,...wrong})});
    const result = await postStatus(f.saved,"thread","resolve",{makeId});
    assert.equal(result.changed,false);
    assert.deepEqual(result.retry,statusRequest(view(),"thread","resolve",makeId));
    assert.ok(!f.calls.some(c=>c.path.endsWith("/comments")));
  }
});
test("an authority disposed during a lease request cannot submit", async () => {
  let release;
  const pending = new Promise(resolve=>{release=resolve;});
  const calls = [];
  const cap = createCommentAccountCapability({mode:"account",projectId,access,
    headers:{"X-VERA-CSRF":"synthetic"},request:async path=>{
      calls.push(path);
      if(path.endsWith("/access")) return response(access);
      if(path.endsWith("/write-session")) {await pending;return response({writeSessionId:lease});}
      throw Error("unexpected");
    }});
  const saved={...fixture().saved,commentAccount:cap};
  const posting=postStatus(saved,"thread","resolve",{makeId});
  while (!calls.some(path=>path.endsWith("/write-session"))) await new Promise(resolve=>setImmediate(resolve));
  cap.dispose();
  release();
  assert.equal((await posting).denied,true);
  assert.ok(!calls.some(path=>path.endsWith("/operations")));
});

test("create uses exact frozen live capture and no editing lease, including Researcher and Viewer", async () => {
  const {createRequest} = await import("../../packages/project-service-host/browser/next/z58-discussion-model.js");
  const capture = {projectId, documentRevision:4, liveSequence:7,
    anchor:{kind:"text",blockId:"row",startTokenId:"a",endTokenId:"a"},
    liveText:{startRelative:"AA==",endRelative:"AQ==",quote:"hello",characterDigest:"a".repeat(64)}};
  const input = createRequest(view(),capture," hello ",makeId);
  assert.equal(input.operation.body,"hello");
  assert.deepEqual(input.operation.anchorCapture,capture);
  assert.equal(createRequest(view(),{...capture,documentRevision:5},"hello",makeId),null);
  assert.equal(createRequest(view(),{...capture,liveText:null},"hello",makeId),null);
  for (const role of ["producer","editor","researcher","viewer"]) {
    const f = fixture({initialAccess:{...access,role},fresh:{...access,role}});
    await f.capability.create(input);
    assert.equal(f.calls.filter(c=>c.path.endsWith("/operations")).length,1);
    assert.ok(!f.calls.some(c=>c.path.endsWith("/write-session")));
    assert.deepEqual(JSON.parse(f.calls.find(c=>c.path.endsWith("/operations")).options.body),input);
    if (role==="viewer" || role==="researcher") {
      assert.equal(f.capability.canStatus,false);
      const before = f.calls.length;
      await assert.rejects(f.capability.status(statusRequest(view(),"thread","resolve",makeId)));
      assert.equal(f.calls.length,before);
    }
  }
});

test("create receipt requires exact anchored message; lost delivery retries byte-identically", async () => {
  const {postCreate} = await import("../../packages/project-service-host/browser/next/z58-discussion-state.js");
  const capture = {projectId, documentRevision:4, liveSequence:7,
    anchor:{kind:"text",blockId:"row",startTokenId:"a",endTokenId:"a"},
    liveText:{startRelative:"AA==",endRelative:"AQ==",quote:"hello",characterDigest:"a".repeat(64)}};
  const ids = [mutation,lease,actorId];
  let input, attempts=0;
  const accepted = () => ({...view(10),threads:[...view().threads,{
    id:lease,resolved:false,attachment:{anchor:capture.anchor,status:"attached",tokens:[{id:"a",value:"hello"}],quotedText:"hello"},
    messages:[{id:actorId,actorId,body:"new note",mentionActorIds:[]}],history:[{kind:"create",actorId}]
  }]});
  const f=fixture({submit:body=>{
    if (++attempts===1) {input=body;throw Error("lost");}
    assert.deepEqual(body,input);
    return response({projectId,clientMutationId:mutation,commentRevision:10,digest:"sha256:"+"a".repeat(64),duplicateDelivery:true});
  },read:()=>response(accepted())});
  f.saved.head={...head,document:{...head.document,activeDraft:{...head.document.activeDraft,blocks:[{
    ...head.document.activeDraft.blocks[0],state:"active",tokens:[{id:"a",value:"hello",startOffset:0,endOffset:5}]}]}}};
  const first=await postCreate(f.saved,capture,"new note",{makeId:()=>ids.shift()});
  assert.equal(first.posted,false);
  assert.deepEqual(first.retry,input);
  const second=await postCreate(f.saved,capture,"new note",{retry:first.retry});
  assert.equal(second.posted,true);
  assert.equal(second.threadId,lease);
  assert.equal(second.view.threads.at(-1).attachment.quotedText,"hello");
  f.saved.commentDiscussions=second.discussions;
  const duplicate=await postCreate(f.saved,capture,"another note");
  assert.equal(duplicate.duplicateThreadId,lease);
  assert.equal(attempts,2);
  const stale=fixture({submit:()=>response({error:"version_conflict",commentAnchor:"selection_changed"},409)});
  const refused=await postCreate(stale.saved,capture,"new note",{makeId});
  assert.deepEqual(refused,{posted:false,stale:true});
});

test("a rejected create CAS followed by a newer saved document invalidates capture without applying the new view", async () => {
  const {postCreate} = await import("../../packages/project-service-host/browser/next/z58-discussion-state.js");
  const capture = {projectId, documentRevision:4, liveSequence:7,
    anchor:{kind:"text",blockId:"row",startTokenId:"a",endTokenId:"a"},
    liveText:{startRelative:"AA==",endRelative:"AQ==",quote:"hello",characterDigest:"a".repeat(64)}};
  const newer = {...view(10), documentRevision:5};
  for (const [read, expected] of [
    [() => response(newer), {posted:false,stale:true,refreshRequired:true}],
    [() => response({...newer,projectId:lease}), {posted:false,refreshRequired:true}],
    [() => response({...newer,commentRevision:9}), {posted:false,refreshRequired:true}],
    [() => response({...newer,documentRevision:"5"}), {posted:false,refreshRequired:true}],
    [() => response({...newer,documentRevision:3}), {posted:false,refreshRequired:true}],
    [() => response({...newer,commentRevision:"10"}), {posted:false,refreshRequired:true}],
    [() => response({...newer,threads:null}), {posted:false,refreshRequired:true}],
    [() => response(newer,403), {posted:false,refreshRequired:true}],
  ]) {
    const f = fixture({submit:() => response({error:"version_conflict",currentCommentRevision:10},409),read});
    const original = f.saved.commentDiscussions;
    assert.deepEqual(await postCreate(f.saved,capture,"keep draft",{makeId}),expected);
    assert.equal(f.saved.commentDiscussions,original);
    assert.equal(f.calls.filter(c=>c.path.endsWith("/operations")).length,1);
  }
  const sameBasis = fixture({submit:() => response({error:"version_conflict",currentCommentRevision:10},409),
    read:() => response(view(10))});
  const sameResult = await postCreate(sameBasis.saved,capture,"keep draft",{makeId});
  assert.equal(sameResult.stale,undefined);
  assert.equal(sameResult.view.documentRevision,4);
  const committed = fixture({read:() => response(newer)});
  assert.deepEqual(await postCreate(committed.saved,capture,"keep draft",{makeId}),{posted:true,refreshRequired:true});
  const revoked = fixture({submit:() => response({error:"version_conflict",currentCommentRevision:10},409)});
  revoked.saved.commentAccount = {
    ...revoked.capability, get active() { return revoked.capability.active; },
    async read() { revoked.capability.dispose(); return newer; },
  };
  assert.deepEqual(await postCreate(revoked.saved,capture,"keep draft",{makeId}),{posted:false,refreshRequired:true});
});

test("seed selection skips already occupied anchors and excluded or direction rows", async () => {
  const {unusedWord} = await import("./98-z58-discussion.seed-check.mjs");
  const tokens = ["a","b","c","d"].map(id=>({id,spoken:true}));
  const row = {id:"r",type:"narration",state:"active",tokens};
  const saved = {document:{activeDraft:{blocks:[{...row,id:"excluded",state:"excluded"},{...row,id:"direction",plainDirection:true},row]}}};
  const thread = {attachment:{anchor:{kind:"text",blockId:"r",startTokenId:"b",endTokenId:"b"}}};
  assert.deepEqual(unusedWord(saved,[thread]),{row,token:tokens[2]});
  assert.throws(()=>unusedWord({document:{activeDraft:{blocks:[]}}},[]),/No unused/);
});

test("account seed read uses the signed-in session's CSRF proof, never a local enrollment", async () => {
  const {readSeedComments} = await import("./98-z58-discussion.seed-check.mjs");
  const path = "/authoring/projects/synthetic/comments";
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.headers]);
    if (url === "/authoring/account") return new Response(JSON.stringify({mode:"account",csrfToken:"synthetic-proof"}));
    return options.headers["X-VERA-CSRF"] === "synthetic-proof"
      ? new Response(JSON.stringify({threads:[],commentRevision:0})) : new Response(null,{status:403});
  };
  assert.deepEqual(await readSeedComments(path,request),{threads:[],commentRevision:0});
  assert.deepEqual(calls,[["/authoring/account",{"X-VERA-Authoring":"1"}],[path,{"X-VERA-Authoring":"1","X-VERA-CSRF":"synthetic-proof"}]]);
  let attempts=0;
  await assert.rejects(readSeedComments(path,async()=>{
    attempts++;
    return new Response(JSON.stringify({mode:"local"}),{status:404});
  }),/Comment seed account unavailable/);
  assert.equal(attempts,1);
});

test("Researcher comment authority rechecks the exact actor, role and generation and never revives", async () => {
  const researcher = {...access,role:"researcher"};
  const input = {operation:{kind:"create"}, clientMutationId:mutation, expectedCommentRevision:9};
  for (const fresh of [{...researcher,actorId:lease},{...researcher,role:"viewer"},
    {...researcher,membershipVersion:3}]) {
    const f = fixture({initialAccess:researcher,fresh});
    assert.ok(f.capability);
    await assert.rejects(f.capability.create(input), {status:403});
    assert.equal(f.capability.active,false);
    const count=f.calls.length;
    await assert.rejects(f.capability.create(input), {status:403});
    assert.equal(f.calls.length,count);
    assert.ok(f.calls.every(c=>c.options.method==="GET"));
  }
  for (const role of ["owner","administrator","Researcher",null,undefined]) {
    assert.equal(fixture({initialAccess:{...researcher,role}}).capability,null);
  }
  for (const membershipVersion of [0,-1,1.5,undefined]) {
    assert.equal(fixture({initialAccess:{...researcher,membershipVersion}}).capability,null);
  }
});

test("reattach uses editing lease, frozen card proof, exact duplicate retry and never rebases a refusal", async () => {
  const {beginReattach} = await import("../../packages/project-service-host/browser/next/z58-discussion-model.js");
  const {postReattach} = await import("../../packages/project-service-host/browser/next/z58-discussion-state.js");
  const anchor = {kind:"card",blockId:"row",cardId:"placement"};
  const capture = {projectId,documentRevision:4,liveSequence:7,anchor};
  const stale = view();
  stale.threads[0].attachment.status = "stale";
  const currentHead = structuredClone(head);
  currentHead.document.activeDraft.blocks[0].primaryVisualSequence = {slots:[{id:"placement",kind:"content",payload:{kind:"on_camera"}}]};
  const intent = {...beginReattach(stale,currentHead,"thread"),mode:"card"};
  const attached = structuredClone(stale);
  attached.commentRevision = 10;
  attached.threads[0].attachment = {anchor,status:"attached",tokens:[],quotedText:null};
  const prepare = f => Object.assign(f.saved,{head:currentHead,commentDiscussions:{view:stale,openable:new Set(["thread"])}});
  let attempts = 0;
  const f = fixture({submit: input => {
    if (++attempts === 1) throw Error("lost");
    return response({projectId,clientMutationId:input.clientMutationId,commentRevision:10,
      digest:"sha256:"+"b".repeat(64),duplicateDelivery:true});
  },read:()=>response(attached)});
  const page = prepare(f);
  const lost = await postReattach(page,intent,capture,{makeId});
  assert.equal(lost.changed,false);
  assert.ok(lost.retry);
  const duplicate = await postReattach(page,intent,capture,{retry:lost.retry});
  assert.equal(duplicate.changed,true);
  assert.equal(duplicate.receipt.duplicateDelivery,true);
  const writes = f.calls.filter(c=>c.path.endsWith("/operations"));
  assert.deepEqual(writes.map(c=>JSON.parse(c.options.body)),[lost.retry,lost.retry]);
  assert.ok(writes.every(c=>c.options.headers["X-VERA-Write-Session"]===lease));
  const refusal = fixture({submit:()=>response({error:"version_conflict",currentCommentRevision:10},409),read:()=>response(attached)});
  const result = await postReattach(prepare(refusal),intent,capture,{makeId});
  assert.equal(result.changed,false);
  assert.equal(result.retry,undefined);
  assert.equal(result.view.commentRevision,10);
  assert.equal(refusal.calls.filter(c=>c.path.endsWith("/operations")).length,1);
  const denied = fixture({initialAccess:{...access,role:"viewer"}});
  assert.equal((await postReattach(prepare(denied),intent,capture,{makeId})).changed,false);
  assert.equal(denied.calls.length,0);
  const cancelled = fixture();
  assert.equal((await postReattach(prepare(cancelled),null,capture,{makeId})).changed,false);
  assert.equal(cancelled.calls.length,0);
});

// #2226 lets anyone who can comment start a discussion on a card, so a plain capture is no longer
// refused. Moving an existing discussion still needs an Editor.
test("capturing a card to move a discussion is never available to a Viewer or Researcher", async () => {
  const anchor = {kind:"card",blockId:"row",cardId:"placement"};
  const at = structuredClone(head);
  at.document.activeDraft.blocks[0].primaryVisualSequence = {slots:[{id:"placement",kind:"content",
    payload:{kind:"visual",payloadId:"picture",pictureKind:"clip"}}]};
  for (const role of ["editor","viewer","researcher"]) {
    const basis = {...access,role};
    let captures = 0;
    const cap = createCommentAccountCapability({mode:"account",projectId,access:basis,
      headers:{"X-VERA-CSRF":"synthetic"},request:async()=>response(basis),
      capture:async()=>{captures++;return {anchor};}});
    assert.equal(await cap.capture(at,{...anchor,cardId:"absent"},{reattach:true}),null);
    assert.equal(captures,0);
    const result = await cap.capture(at,anchor,{reattach:true});
    assert.equal(captures,role==="editor"?1:0);
    assert.deepEqual(result,role==="editor"?{anchor}:null);
    assert.deepEqual(await cap.capture(at,anchor),{anchor});
    assert.equal(captures,role==="editor"?2:1);
  }
});

test("inverse history retries identical delivery, obtains fresh CAS for Redo, and refuses known conflicts", async () => {
  const {reattachReplay} = await import("../../packages/project-service-host/browser/next/z58-discussion-state.js");
  let revision = 9, attempts = 0, ids = 0;
  const original = "55555555-5555-4555-8555-555555555555", seen = [];
  const f = fixture({read:()=>response(view(revision)),submit:input=>{
    if (++attempts === 1) { revision++; throw Error("receipt lost"); }
    if (attempts === 4) return response({error:"version_conflict"},409);
    if (attempts === 3) revision++;
    return response({projectId,clientMutationId:input.clientMutationId,
      commentRevision:input.expectedCommentRevision+1,digest:"sha256:"+"a".repeat(64),duplicateDelivery:attempts===2});
  }});
  const replay = reattachReplay(f.capability,"thread",v=>seen.push(v.commentRevision),()=>mutation.slice(0,-1)+ ++ids);
  assert.equal((await replay(original,"undo")).ok,false);
  assert.equal((await replay(original,"undo")).ok,true);
  assert.equal((await replay(original,"redo")).ok,true);
  assert.deepEqual(await replay(original,"undo"),{ok:false,incompatible:true});
  const writes = f.calls.filter(c=>c.path.endsWith("/operations")).map(c=>JSON.parse(c.options.body));
  assert.deepEqual(writes[0],writes[1]);
  assert.equal(writes[0].expectedCommentRevision,9);
  assert.equal(writes[2].expectedCommentRevision,10);
  assert.equal(writes[2].operation.direction,"redo");
  assert.equal(writes[2].operation.originalOperationId,original);
  assert.notEqual(writes[2].clientMutationId,writes[0].clientMutationId);
  assert.equal(writes.length,4);
  assert.deepEqual(seen,[9,10,10,11,11,11]);
});

test("whole-row capture and creation use verified comment access, never an edit lease or invented word range", async () => {
  const {createRequest,newDiscussionView} = await import("../../packages/project-service-host/browser/next/z58-discussion-model.js");
  const anchor = {kind:"block",blockId:"row"};
  const capture = {projectId,documentRevision:4,liveSequence:7,anchor};
  const input = createRequest(view(),capture," note ",makeId);
  assert.deepEqual(input.operation.anchor,anchor);
  assert.deepEqual(input.operation.anchorCapture,capture);
  assert.ok(Object.isFrozen(input.operation.anchorCapture.anchor));
  assert.equal(createRequest(view(),{...capture,liveText:{quote:"fake"}},"note",makeId),null);
  assert.equal(createRequest(view(),{...capture,anchor:{...anchor,cardId:"other"}},"note",makeId),null);
  assert.match(newDiscussionView(capture,head).kindLabel,/^Whole row · /u);
  assert.match(newDiscussionView(capture,head).context,/hello/u);
  for (const role of ["producer","editor","viewer","researcher"]) {
    const initial = {...access,role};
    let fresh = initial;
    const calls = [];
    const cap = createCommentAccountCapability({mode:"account",projectId,access:initial,
      headers:{"X-VERA-CSRF":"synthetic"},
      request:async (path,options)=>{
        calls.push(path);
        return path.endsWith("/access") ? response(fresh) : response({body:JSON.parse(options.body)});
      },
      capture:async (_access,basis,a)=>({...capture,documentRevision:basis.revision,anchor:a})});
    assert.deepEqual(await cap.capture(head,anchor),capture);
    assert.equal(await cap.capture(head,anchor,{reattach:true}),null);
    assert.equal(await cap.capture(head,{kind:"block",blockId:"missing"}),null);
    assert.equal(await cap.capture(head,{...anchor,cardId:"other"}),null);
    await cap.create(input);
    assert.equal(calls.filter(path=>path.endsWith("/operations")).length,1);
    assert.ok(!calls.some(path=>path.endsWith("/write-session")));
    fresh = {...initial,membershipVersion:3};
    await assert.rejects(cap.capture(head,anchor),{status:403});
    assert.equal(cap.active,false);
    await assert.rejects(cap.capture(head,anchor),{status:403});
    await assert.rejects(cap.create(input),{status:403});
    assert.equal(calls.filter(path=>path.endsWith("/operations")).length,1);
  }
  const archived = createCommentAccountCapability({mode:"account",projectId,access:{...access,archived:true},
    headers:{"X-VERA-CSRF":"synthetic"},request:()=>assert.fail("archived project must not request")});
  assert.equal(await archived.capture(head,anchor),null);
  await assert.rejects(archived.create(input),{status:403});
});
