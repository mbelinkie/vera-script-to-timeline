import assert from "node:assert/strict";
import test from "node:test";
import { commitVerifiedTrim, createTrimModel, trimKey, verifiedDescription, validRange } from "../../packages/project-service-host/browser/next/z55-library-trim-model.js";
import { createLibraryMediaRead } from "../../packages/project-service-host/browser/next/z55-library-media.js";
import { previewTarget } from "../../packages/project-service-host/browser/next/z55-library-player.js";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const card = { projectId: id(2), clipId: id(3), clipVersion: 5 };
const actorId = id(1), projectId = id(4), cut = id(5);
const dto = { clipId: card.clipId, clipVersion: 5, mediaReferenceId: cut,
  totalFrames: 8, frameRate: { numerator: 24000, denominator: 1001 }, transcriptTiming: null };
const description = verifiedDescription(card, dto);
const key = trimKey(actorId, projectId, card);
function store() {
  const values = new Map(); let writes = 0;
  return { getItem: k => values.get(k), setItem(k,v) { values.set(k,v); writes++; }, writes: () => writes };
}
test("exact actor, both projects, version and verified digest-derived cut identity isolate trim", () => {
  const storage = store(), model = createTrimModel(description, key, storage);
  assert.deepEqual(model.range(), { start: 0, end: 8 });
  model.begin(); model.update("start", 2); model.update("end", 6);
  assert.equal(storage.writes(), 0);
  assert.equal(model.commit(), true);
  assert.equal(storage.writes(), 1);
  assert.deepEqual(createTrimModel(description, key, storage).range(), { start: 2, end: 6 });
  for (const other of [trimKey(id(7), projectId, card), trimKey(actorId, id(8), card),
    trimKey(actorId, projectId, {...card, projectId:id(8)}), trimKey(actorId, projectId, {...card,clipId:id(8)}),
    trimKey(actorId, projectId, {...card,clipVersion:6})]) {
    assert.deepEqual(createTrimModel(description, other, storage).range(), { start: 0, end: 8 });
  }
  for (const d of [{...description,mediaReferenceId:id(8)}, {...description,totalFrames:7},
    {...description,frameRate:{numerator:25,denominator:1}}]) {
    assert.deepEqual(createTrimModel(d,key,storage).range(), { start: 0, end: d.totalFrames });
  }
  assert.equal(trimKey(null,projectId,card),null);
});
test("cancel and noop do not write; bounds remain integral and at least one frame", () => {
  const storage = store(), model = createTrimModel(description,key,storage);
  model.begin(); model.update("start",3); model.commit();
  model.begin(); model.update("end",4); model.cancel();
  assert.deepEqual(model.range(),{start:3,end:8});
  assert.equal(storage.writes(),1);
  model.begin(); model.update("end",-9); model.update("start",90); model.update("start",2.5);
  assert.deepEqual(model.range(),{start:3,end:4});
  model.cancel();
  assert.equal(model.commit(),false);
  model.begin(); assert.equal(model.commit(),false);
  assert.equal(storage.writes(),1);
  assert.equal(validRange({start:7,end:8},8),true);
  for(const range of [{start:-1,end:8},{start:2,end:2},{start:0,end:9},{start:0.5,end:1}]) assert.equal(validRange(range,8),false);
});
test("invalid storage, unavailable storage and timing are honest", () => {
  for(const raw of ["bad","{}",JSON.stringify({mediaReferenceId:cut,total:8,...dto.frameRate,range:{start:7,end:9}})]) {
    assert.deepEqual(createTrimModel(description,key,{getItem:()=>raw}).range(),{start:0,end:8});
  }
  const model = createTrimModel(description,key,{getItem(){throw Error()},setItem(){throw Error()}});
  model.begin(); model.update("start",2); model.commit(); assert.equal(model.range().start,2);
  for (const change of [{clipVersion:6},{clipId:id(8)},{mediaReferenceId:"bad"},{totalFrames:0},{frameRate:{numerator:0,denominator:1}}])
    assert.equal(verifiedDescription(card,{...dto,...change}),null);
  assert.equal(verifiedDescription(card,{...dto,transcriptTiming:{precision:"word",entries:[{startFrame:0,endFrame:9,text:"fake"}]}}).transcriptTiming,null);
  assert.equal(verifiedDescription(card,{...dto,transcriptTiming:{precision:"cue",entries:[{startFrame:0,endFrame:2,text:"saved"}]}}).transcriptTiming.precision,"cue");
});
test("authenticated media read checks actor before and after, cut identity, exact shape and cancellation", async () => {
  const requests=[]; let accessActor=actorId, role="editor", mediaCut=cut, denied=false;
  const request = async (path,init) => {
    requests.push([path,init]); init.signal.throwIfAborted();
    assert.equal(init.headers["X-VERA-Session"],"synthetic");
    assert.equal(init.credentials,"same-origin"); assert.equal(init.cache,"no-store"); assert.equal(init.redirect,"error");
    if(path.endsWith("/access")) return globalThis.Response.json({actorId:accessActor,role,membershipVersion:1});
    assert.equal(path,"/authoring/research-library-media");
    if(denied) return globalThis.Response.json({}, {status:403});
    const body=JSON.parse(init.body);
    assert.deepEqual(body,{timelineProjectId:projectId,researchProjectId:card.projectId,clipId:card.clipId,clipVersion:5,
      action:body.action,...(body.action==="frame"?{frame:2}:body.action==="preview"?{startFrame:2,endFrame:6}:{})});
    if(body.action==="describe") return globalThis.Response.json({...dto,mediaReferenceId:mediaCut});
    return new globalThis.Response("synthetic",{headers:{"Content-Type":body.action==="frame"?"image/png":"video/mp4","X-VERA-Library-Cut":mediaCut}});
  };
  const read=createLibraryMediaRead({actorId,role,projectId,card,requestHeaders:{"X-VERA-Session":"synthetic"},request});
  const signal=new globalThis.AbortController().signal;
  assert.deepEqual(await read("describe",{},signal),dto);
  assert.equal((await read("frame",{frame:2},signal)).type,"image/png");
  assert.equal((await read("preview",{start:2,end:6},signal)).type,"video/mp4");
  assert.equal(requests.length,9);
  mediaCut=id(9); await assert.rejects(read("frame",{frame:2},signal),/cut changed/);
  await assert.rejects(read("describe",{},signal),/cut changed/);
  mediaCut=cut; denied=true; await assert.rejects(read("describe",{},signal),/unavailable/);
  denied=false; accessActor=id(9); await assert.rejects(read("describe",{},signal),/access changed/);
  accessActor=actorId; role="viewer"; await assert.rejects(read("describe",{},signal),/access changed/);
  role="researcher";
  const researchRead=createLibraryMediaRead({actorId,role,projectId,card,requestHeaders:{"X-VERA-Session":"synthetic"},request});
  assert.deepEqual(await researchRead("describe",{},signal),dto);
  role="administrator"; await assert.rejects(researchRead("describe",{},signal),/access changed/);
  role="editor"; const abort=new globalThis.AbortController(); abort.abort();
  await assert.rejects(read("describe",{},abort.signal),{name:"AbortError"});
});
test("only card body and preview controls activate; nested keyboard actions stay native",()=>{
  const root={closest:()=>null};
  assert.equal(previewTarget(root,root,true),true);
  const title={closest:s=>s.includes("[data-ftitle]")?title:null};
  const nested={closest:s=>s.includes("button,")?nested:null};
  assert.equal(previewTarget(title,root),true);
  assert.equal(previewTarget(title,root,true),false);
  assert.equal(previewTarget(nested,root),false);
});


test("completed gesture awaits fresh authorization; abandoned or replaced owner never persists", async () => {
  const storage=store(), model=createTrimModel(description,key,storage);
  let finish;
  const read=()=>new Promise(resolve=>{finish=resolve;});
  const abort=new globalThis.AbortController();
  model.begin();model.update("start",3);
  const cancelled=commitVerifiedTrim({read,card,description,model,signal:abort.signal,isCurrent:()=>false});
  abort.abort();finish(dto);
  assert.equal(await cancelled,false);
  assert.equal(storage.writes(),0);
  assert.deepEqual(model.range(),{start:0,end:8});
  model.begin();model.update("end",6);
  const stale=commitVerifiedTrim({read,card,description,model,signal:new globalThis.AbortController().signal,isCurrent:()=>true});
  finish({...dto,mediaReferenceId:id(9)});
  await assert.rejects(stale,/cut changed/);
  assert.equal(storage.writes(),0);
  assert.deepEqual(model.range(),{start:0,end:8});
  model.begin();model.update("end",4);
  await assert.rejects(commitVerifiedTrim({read:async()=>{throw new Error("denied");},card,description,model,signal:new globalThis.AbortController().signal,isCurrent:()=>true}),/denied/);
  assert.equal(storage.writes(),0);
  assert.deepEqual(model.range(),{start:0,end:8});
  model.begin();model.update("end",5);
  const committed=commitVerifiedTrim({read,card,description,model,signal:new globalThis.AbortController().signal,isCurrent:()=>true});
  finish(dto);assert.equal(await committed,true);
  assert.equal(storage.writes(),1);
  assert.deepEqual(createTrimModel(description,key,storage).range(),{start:0,end:5});
});

test("completed pending trim persists exactly once; fresh readback sees it only after verification", async () => {
  const storage = store(), original = createTrimModel(description, key, storage);
  original.begin(); original.update("start", 1); original.commit();
  const previous = { start: 1, end: 8 }, completed = { start: 1, end: 6 };
  original.begin(); original.update("end", completed.end);
  let finish;
  const read = (action, fields, signal) => {
    assert.equal(action, "describe"); assert.deepEqual(fields, {}); assert.equal(signal.aborted, false);
    return new Promise(resolve => { finish = resolve; });
  };
  const saving = commitVerifiedTrim({ read, card, description, model: original,
    signal: new globalThis.AbortController().signal, isCurrent: () => true });
  assert.deepEqual(original.range(), completed);
  assert.deepEqual(original.committed(), previous);
  assert.equal(storage.writes(), 1, "pending draft does not persist prematurely");
  assert.deepEqual(createTrimModel(description, key, storage).range(), previous);
  finish(dto);
  assert.equal(await saving, true);
  assert.equal(storage.writes(), 2, "verified edit adds exactly one write");
  assert.deepEqual(original.committed(), completed);
  const reopened = createTrimModel(description, key, storage);
  assert.deepEqual(reopened.range(), completed);
  assert.deepEqual(reopened.committed(), completed);
  assert.equal(storage.writes(), 2, "readback is read-only");
});

test("seed request recorder only admits exact read-only Library media POSTs", async () => {
  const { isNextLibraryRead } = await import("./measure-seed.mjs");
  const origin = "http://127.0.0.1:12345";
  const body = { timelineProjectId: projectId, researchProjectId: card.projectId, clipId: card.clipId, clipVersion: 5 };
  const request = (data, path = "/authoring/research-library-media", method = "POST") => ({
    method: () => method, url: () => origin + path, postData: () => JSON.stringify(data),
  });
  for (const action of [{ action: "describe" }, { action: "frame", frame: 0 }, { action: "preview", startFrame: 2, endFrame: 3 }])
    assert.equal(isNextLibraryRead(request({ ...body, ...action }), origin), true);
  for (const action of [{ action: "commit" }, { action: "frame", frame: -1 }, { action: "preview", startFrame: 2, endFrame: 2 },
    { action: "describe", binding: {} }, { action: "preview", startFrame: 2, endFrame: 3, mediaPath: "bad" }])
    assert.equal(isNextLibraryRead(request({ ...body, ...action }), origin), false);
  assert.equal(isNextLibraryRead(request({ ...body, action: "describe", clipId: "bad" }), origin), false);
  assert.equal(isNextLibraryRead(request({ ...body, action: "describe" }, "/authoring/research-trim"), origin), false);
});
