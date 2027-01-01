import assert from "node:assert/strict";
import test from "node:test";
import { commitVerifiedTrim, createSelectedPointModel, createTrimModel, trimKey, verifiedDescription, validRange } from "../../packages/project-service-host/browser/next/z55-library-trim-model.js";
import { createLibraryMediaRead } from "../../packages/project-service-host/browser/next/z55-library-media.js";
import { mountLibraryPlayback, nextLibrarySegment } from "../../packages/project-service-host/browser/next/z55-library-playback.js";
import { previewTarget, previewOpener } from "../../packages/project-service-host/browser/next/z55-library-player.js";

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
  const requests=[]; let accessActor=actorId, role="editor", mediaCut=cut, denied=false, revokeAfterRead=false;
  const request = async (path,init) => {
    requests.push([path,init]); init.signal.throwIfAborted();
    assert.equal(init.headers["X-VERA-Session"],"synthetic");
    assert.equal(init.credentials,"same-origin"); assert.equal(init.cache,"no-store"); assert.equal(init.redirect,"error");
    if(path.endsWith("/access")) return globalThis.Response.json({actorId:accessActor,role,membershipVersion:1});
    assert.equal(path,"/authoring/research-library-media");
    if(denied) return globalThis.Response.json({}, {status:403});
    const body=JSON.parse(init.body);
    assert.deepEqual(body,{timelineProjectId:projectId,researchProjectId:card.projectId,clipId:card.clipId,clipVersion:5,
      action:body.action,...(body.action==="frame"?{frame:2}:body.action==="preview"||body.action==="segment"?{startFrame:2,endFrame:6,...(body.action==="segment"?{mediaReferenceId:cut}:{})}:{})});
    if(body.action==="describe") return globalThis.Response.json({...dto,mediaReferenceId:mediaCut});
    if (revokeAfterRead) accessActor=id(9);
    return new globalThis.Response("synthetic",{headers:{"Content-Type":body.action==="frame"?"image/png":"video/mp4","X-VERA-Library-Cut":mediaCut}});
  };
  const read=createLibraryMediaRead({actorId,role,projectId,card,requestHeaders:{"X-VERA-Session":"synthetic"},request});
  const signal=new globalThis.AbortController().signal;
  await assert.rejects(read("segment",{start:2,end:6},signal),/cut is unavailable/);
  assert.deepEqual(await read("describe",{},signal),dto);
  assert.equal((await read("frame",{frame:2},signal)).type,"image/png");
  assert.equal((await read("preview",{start:2,end:6},signal)).type,"video/mp4");
  assert.equal((await read("segment",{start:2,end:6},signal)).type,"video/mp4");
  assert.equal(requests.length,12);
  revokeAfterRead=true;
  await assert.rejects(read("segment",{start:2,end:6},signal),/access changed/);
  revokeAfterRead=false; accessActor=actorId;
  mediaCut=id(9); await assert.rejects(read("segment",{start:2,end:6},signal),/cut changed/);
  mediaCut=cut;
  mediaCut=id(9); await assert.rejects(read("frame",{frame:2},signal),/cut changed/);
  await assert.rejects(read("describe",{},signal),/cut changed/);
  mediaCut=cut; denied=true; await assert.rejects(read("describe",{},signal),/unavailable/);
  denied=false; accessActor=id(9); await assert.rejects(read("describe",{},signal),/access changed/);
  await assert.rejects(read("segment",{start:2,end:6},signal),/access changed/);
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


test("keyboard card preview returns to the actual card stop, not the next title button", () => {
  const title = {};
  const root = { querySelector: () => title };
  assert.equal(previewOpener(root, true), root);
  assert.equal(previewOpener(root, false), title);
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
  for (const action of [{ action: "describe" }, { action: "frame", frame: 0 }, { action: "preview", startFrame: 2, endFrame: 3 }, { action: "segment", startFrame: 2, endFrame: 3, mediaReferenceId: cut }])
    assert.equal(isNextLibraryRead(request({ ...body, ...action }), origin), true);
  for (const action of [{ action: "commit" }, { action: "frame", frame: -1 }, { action: "preview", startFrame: 2, endFrame: 2 },
    { action: "segment", startFrame: 2, endFrame: 3 }, { action: "segment", startFrame: 2, endFrame: 3, mediaReferenceId: "bad" },
    { action: "segment", startFrame: 3, endFrame: 3, mediaReferenceId: cut },
    { action: "describe", binding: {} }, { action: "preview", startFrame: 2, endFrame: 3, mediaPath: "bad" }])
    assert.equal(isNextLibraryRead(request({ ...body, ...action }), origin), false);
  assert.equal(isNextLibraryRead(request({ ...body, action: "describe", clipId: "bad" }), origin), false);
  assert.equal(isNextLibraryRead(request({ ...body, action: "describe" }, "/authoring/research-trim"), origin), false);
});

test("Library segment planner partitions a ten-minute rational-rate range exactly", () => {
  const rate = { numerator: 24000, denominator: 1001 };
  const end = 14387;
  let start = 17, count = 0;
  while (start < end) {
    const chunk = nextLibrarySegment(start, end, rate);
    assert.equal(chunk.start, start);
    assert.equal(chunk.end, Math.min(start + 72, end));
    start = chunk.end; count++;
  }
  assert.equal(start, end);
  assert.ok(count > 190);
  assert.deepEqual(nextLibrarySegment(7, 8, rate), { start: 7, end: 8 });
  for (const range of [[-1, 10], [2, 2], [0.5, 10]]) {
    assert.throws(() => nextLibrarySegment(...range, rate), /bounds/);
  }
});

function fakePlayback() {
  const requests = [], frames = [], statuses = [], playing = [], elements = [], sources = [];
  let failures = 0;
  class Element extends EventTarget {
    paused = true;
    ended = false;
    currentTime = 0;
    callbacks = new Map();
    serial = 0;
    setAttribute() {}
    removeAttribute() { this.src = ""; }
    load() {}
    async decode() {}
    async play() { this.paused = false; this.dispatchEvent(new Event("play")); }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
    requestVideoFrameCallback(fn) { this.callbacks.set(++this.serial, fn); return this.serial; }
    cancelVideoFrameCallback(id) { this.callbacks.delete(id); }
    present(mediaTime) {
      this.currentTime = mediaTime;
      const callbacks = [...this.callbacks.values()]; this.callbacks.clear();
      callbacks.forEach(fn => fn(0, { mediaTime }));
      this.dispatchEvent(new Event("timeupdate"));
    }
    finish() { this.ended = true; this.paused = true; this.dispatchEvent(new Event("pause")); this.dispatchEvent(new Event("ended")); }
  }
  class Buffer extends EventTarget {
    appends = []; removed = []; start = 0; end = Infinity;
    get appendWindowStart() { return this.start; }
    set appendWindowStart(value) { assert.ok(value >= 0 && value < this.end); this.start = value; }
    get appendWindowEnd() { return this.end; }
    set appendWindowEnd(value) { assert.ok(value > this.start); this.end = value; }
    settle() { setImmediate(() => this.dispatchEvent(new Event(this.refuse ? "error" : "updateend"))); }
    appendBuffer() { this.appends.push([this.timestampOffset, this.start, this.end]); this.settle(); }
    remove(from, to) { this.removed.push([from, to]); this.settle(); }
  }
  class Source extends EventTarget {
    static isTypeSupported = () => true;
    ended = 0; buffers = [];
    constructor() { super(); sources.push(this); setImmediate(() => this.dispatchEvent(new Event("sourceopen"))); }
    addSourceBuffer() { const buffer = new Buffer(); this.buffers.push(buffer); return buffer; }
    endOfStream() { this.ended++; }
  }
  const mount = { child: null, ownerDocument: { createElement(tag) {
    const element = new Element(); element.tag = tag; elements.push(element); return element;
  } }, replaceChildren(child = null) { this.child = child; } };
  const read = (action, fields, signal) => new Promise((resolve, reject) => {
    requests.push({ action, fields, signal, resolve: () => resolve(new Blob(["generated"])), reject });
  });
  const transport = mountLibraryPlayback(mount, read, f => frames.push(f), s => statuses.push(s),
    p => playing.push(p), () => failures++, Source);
  return { requests, frames, statuses, playing, elements, sources, mount, transport, Source, failures: () => failures };
}
const flush = async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setImmediate(resolve)); };
const originalObjectURL = URL.createObjectURL;
test.before(() => { URL.createObjectURL = value => value instanceof Blob ? originalObjectURL(value) : "blob:generated"; });
test.after(() => { URL.createObjectURL = originalObjectURL; });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + " is not " + expected);

test("one element plays contiguous segments with bounded lookahead to the exact end", async () => {
  const f = fakePlayback(), rate = { numerator: 2, denominator: 1 };
  await f.transport.load("segment", { start: 3, end: 43 }, rate);
  assert.deepEqual(f.requests.map(r => r.fields), [{ start: 3, end: 9 }], "only the first bounded segment is awaited");
  assert.equal(f.mount.child, null);
  f.requests[0].resolve(); await flush();
  const video = f.mount.child, [source] = f.sources;
  assert.equal(source.duration, 20);
  video.present(0); assert.equal(f.frames.at(-1), 3);
  f.requests[1].resolve(); await flush();
  assert.equal(f.requests.length, 2, "six seconds ahead is enough");
  video.present(2.5); assert.equal(f.frames.at(-1), 8);
  await flush();
  assert.equal(f.requests.length, 3);
  video.present(3); assert.equal(f.frames.at(-1), 9);
  await flush();
  assert.equal(f.requests.length, 3, "one read at a time");
  video.dispatchEvent(new Event("waiting"));
  assert.equal(f.statuses.at(-1), "Preparing playback…");
  assert.equal(f.playing.at(-1), true);
  for (let index = 2; index < 7; index++) {
    f.requests[index].resolve(); await flush();
    video.present(3 * index); await flush();
  }
  assert.equal(f.mount.child, video, "segments never replace the element");
  assert.deepEqual(f.requests.map(r => r.fields),
    [[3, 9], [9, 15], [15, 21], [21, 27], [27, 33], [33, 39], [39, 43]].map(([start, end]) => ({ start, end })));
  const [buffer] = source.buffers;
  assert.equal(source.buffers.length, 1);
  buffer.appends.forEach(([offset, from, to], index) => {
    near(offset, 3 * index); near(from, Math.max(0, 3 * index - 1e-4)); near(to, Math.min(20, 3 * index + 3) + 1e-4);
  });
  assert.ok(buffer.removed.length > 0 && buffer.removed.every(([from, to]) => from === 0 && to <= video.currentTime - 6),
    "played media is dropped behind the presented frame");
  assert.equal(source.ended, 1);
  video.present(19.5); assert.equal(f.frames.at(-1), 42);
  video.present(20); assert.equal(f.frames.at(-1), 42, "half-open end never presented");
  video.finish();
  assert.equal(f.statuses.at(-1), "Playback finished.");
  assert.equal(f.playing.at(-1), false);
  assert.equal(f.transport.toggle(), false);
  await f.transport.load("segment", { start: 3, end: 43 }, rate);
  assert.deepEqual(f.requests.at(-1).fields, { start: 3, end: 9 }, "replay starts again");
  f.transport.clear();
});

test("a pause holds across a late segment and seek or close reject ignored aborts and stale events", async () => {
  const f = fakePlayback(), rate = { numerator: 2, denominator: 1 };
  await f.transport.load("segment", { start: 0, end: 40 }, rate);
  assert.equal(f.transport.toggle(), true);
  assert.equal(f.playing.at(-1), false);
  f.requests[0].resolve(); await flush();
  f.requests[1].resolve(); await flush();
  const old = f.mount.child;
  assert.equal(old.paused, true, "a late segment does not resume playback");
  assert.equal(f.requests.length, 2, "a paused player reads no further than its lookahead");
  assert.equal(f.statuses.at(-1), "Paused.");
  assert.equal(f.transport.toggle(), true);
  assert.equal(old.paused, false);
  const staleFrame = [...old.callbacks.values()][0];
  old.present(1); await flush();
  const seek = f.transport.load("frame", { start: 7, end: 8 }, rate, 7);
  assert.equal(f.requests[2].signal.aborted, true);
  f.requests[2].resolve(); f.requests[3].resolve(); await seek; await flush();
  assert.equal(f.mount.child.tag, "img");
  assert.equal(f.frames.at(-1), 7);
  staleFrame(0, { mediaTime: 1 });
  old.finish(); old.dispatchEvent(new Event("error")); old.dispatchEvent(new Event("timeupdate"));
  await flush();
  assert.equal(f.frames.at(-1), 7);
  assert.equal(f.requests.length, 4);
  assert.equal(f.sources[0].buffers[0].appends.length, 2);
  assert.equal(f.transport.toggle(), false, "a still frame is not playback");
  await f.transport.load("segment", { start: 7, end: 20 }, rate);
  f.transport.clear();
  assert.equal(f.requests[4].signal.aborted, true);
  f.requests[4].resolve(); await flush();
  assert.equal(f.mount.child, null);
  assert.equal(f.failures(), 0);
});

test("a refused read, append or element each clear playback once", async () => {
  const rate = { numerator: 2, denominator: 1 };
  for (const refusal of ["read", "append", "element"]) {
    const f = fakePlayback();
    await f.transport.load("segment", { start: 0, end: 20 }, rate);
    f.requests[0].resolve(); await flush();
    f.mount.child.present(0);
    if (refusal === "read") f.requests[1].reject(new Error("access revoked"));
    else if (refusal === "append") { f.sources[0].buffers[0].refuse = true; f.requests[1].resolve(); }
    else f.mount.child.dispatchEvent(new Event("error"));
    await flush();
    assert.equal(f.failures(), 1);
    assert.equal(f.mount.child, null);
    assert.equal(f.frames.at(-1), null);
    assert.equal(f.playing.at(-1), false);
    assert.equal(f.transport.toggle(), false);
    assert.equal(f.requests.length, 2);
  }
});

test("a browser without MediaSource plays one whole verified range", async () => {
  const f = fakePlayback(), rate = { numerator: 2, denominator: 1 };
  f.Source.isTypeSupported = () => false;
  await f.transport.load("segment", { start: 3, end: 23 }, rate);
  assert.deepEqual(f.requests.map(r => [r.action, r.fields]), [["preview", { start: 3, end: 23 }]]);
  assert.equal(f.transport.toggle(), true);
  f.requests[0].resolve(); await flush();
  assert.equal(f.mount.child.paused, true, "a pause holds while the range loads");
  assert.equal(f.transport.toggle(), true);
  f.mount.child.present(1); await flush();
  assert.equal(f.frames.at(-1), 5);
  assert.equal(f.requests.length, 1);
  assert.equal(f.sources.length, 0);
  assert.equal(f.failures(), 0);
});

test("selected point switches atomically, cancels, and leaves the personal trim unchanged", async () => {
  const storage = store(), ordinary = createTrimModel(description, key, storage);
  ordinary.begin(); ordinary.update("start", 2); ordinary.update("end", 7); ordinary.commit();
  const model = createSelectedPointModel(description, { edge: "start", frame: 2 });
  model.begin(); model.update("end", 6);
  assert.deepEqual(model.point(), { edge: "end", frame: 6 });
  assert.deepEqual(model.range(), { start: 0, end: 6 });
  assert.deepEqual(model.committedPoint(), { edge: "start", frame: 2 });
  assert.equal(await commitVerifiedTrim({ read: async () => dto, card, description, model, signal: new AbortController().signal, isCurrent: () => true }), true);
  assert.deepEqual(model.committedPoint(), { edge: "end", frame: 6 });
  model.begin(); model.update("start", 7); model.cancel();
  assert.deepEqual(model.point(), { edge: "end", frame: 6 });
  model.begin(); model.update("start", 4); model.commit();
  assert.deepEqual(model.committedPoint(), { edge: "start", frame: 4 });
  assert.deepEqual(ordinary.committed(), { start: 2, end: 7 });
  assert.equal(storage.writes(), 1);
});
