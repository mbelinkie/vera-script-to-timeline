/* global structuredClone, Response */
import assert from "node:assert/strict";
import { test } from "node:test";
import { importedPlacementIdentity, createImportPlacement, importedPlacementSource } from "../../packages/project-service-host/browser/next/library-import-placement.js";
import { createLibraryImportCapability, readImportedTarget } from "../../packages/project-service-host/browser/next/library-import-target.js";
import { captureQuoteTarget } from "../../packages/project-service-host/browser/next/z54-quote-placement-model.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { capturePickerTarget } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { openLibraryImport } from "../../packages/project-service-host/browser/next/library-import-entry.js";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const request = { targetProjectId:id(2), originProjectId:id(3), operationId:id(4), itemId:id(5), version:7 };
const mapping = { originItemId:id(5), originVersion:7, targetItemId:id(6), targetVersion:2, status:"skipped" };
const receipt = { originProjectId:id(3), operationId:id(4), imported:0, skipped:1, items:[mapping] };
const identity = { projectId:id(2), itemId:id(6), version:2 };
const confirmed = { status:"confirmed", targetProjectId:id(2), receipt };
const row = { id:id(8), type:"narration", state:"active", version:3, text:"One two.", primaryVisualSequence:{ id:id(9), version:5, slots:[] },
  tokens:[{id:id(10),value:"One",startOffset:0,endOffset:3},{id:id(11),value:"two.",startOffset:4,endOffset:8}] };
const doc = { id:id(12), projectId:id(1), activeDraft:{ blocks:[row] } };
const raw = { rowId:row.id,text:row.text,selection:{start:0,end:8} };
const quote = { projectId:id(2),itemId:id(6),itemVersion:2,sourceId:id(13) };
const quoteCatalog = { status:"available",projectId:id(2),cards:[quote] };
const selection = captureSelection(doc,raw);
const input = { request, kind:"quote", destination:captureQuoteTarget(doc,raw) };

function harness(overrides = {}) {
  let model = structuredClone(doc), access = { timelineProjectId:id(1),targetProjectId:id(2),actorId:id(14),
    role:"editor",membershipVersion:1,admissionGeneration:1,archived:false }, active = true;
  const calls = [];
  const edits = { writable:true,sessionIdentity:{},state:()=>({document:model}),placeQuote:async (...args)=>{calls.push(["quote",...args]);return {ok:true};},
    placeAudio:async (...args)=>{calls.push(["audio",...args]);return {ok:true};},drag:async (...args)=>{calls.push(["drag",...args]);return {ok:true};} };
  const ports = { edits, scope:()=>access,current:()=>active,readTarget:async (...args)=>{calls.push(["read",...args]);return quoteCatalog;},
    refreshView:async ()=>{calls.push(["refresh"]);},...overrides };
  const controller = createImportPlacement(ports);
  return { controller, edits, calls, ports, changeDoc:f=>f(model), changeScope:f=>{access=f(access);}, close:()=>{active=false;} };
}

test("strict exact single receipt maps skipped and imported copies, never source identity", () => {
  assert.deepEqual(importedPlacementIdentity(request,receipt),identity);
  assert.deepEqual(importedPlacementIdentity(request,{...receipt, imported:1,skipped:0,items:[{...mapping,status:"imported"}]}),identity);
  for (const invalid of [null,{...receipt,originProjectId:id(90)},{...receipt,operationId:id(90)},
    {...receipt,items:[]},{...receipt,items:[mapping,mapping]},{...receipt,imported:1},
    {...receipt,skipped:0},{...receipt,skipped:2},
    {...receipt,imported:1,skipped:1,items:[{...mapping,status:"imported"}]},
    {...receipt,imported:0,skipped:0,items:[{...mapping,status:"deleted"}]},
    ...[{originVersion:8},{targetVersion:0},{targetItemId:id(5)},{status:"deleted"}].map(p=>({...receipt,items:[{...mapping,...p}]}))])
    assert.equal(importedPlacementIdentity(request,invalid),null);
  assert.equal(importedPlacementIdentity({...request,targetProjectId:id(3)},receipt),null);
});

test("confirmation, fresh exact target, then one quote placement; duplicate click cannot submit", async () => {
  const h = harness(); let release;
  const pending = h.controller.confirm(input, async value => {assert.deepEqual(value,request);return new Promise(r=>release=r);});
  assert.deepEqual(h.calls,[]);
  assert.equal((await h.controller.confirm(input,()=>{assert.fail("duplicate submit");})).status,"duplicate");
  release(confirmed);
  assert.equal((await pending).status,"placed");
  assert.deepEqual(h.calls.map(c=>c[0]),["read","quote","refresh"]);
  assert.deepEqual(h.calls[1][1],quote);
  assert.equal((await h.controller.confirm(input,()=>assert.fail("duplicate"))).status,"duplicate");
});

test("a valid request for a different target project is refused before submit", async () => {
  const operations = new Map();
  const h = harness({operations});
  let submits = 0;
  const result = await h.controller.confirm({...input, request:{...request,targetProjectId:id(90)}}, async () => {
    submits++;
    return {...confirmed,targetProjectId:id(90)};
  });
  assert.equal(result.status,"refused");
  assert.equal(submits,0);
  assert.deepEqual(h.calls,[]);
  assert.equal(operations.size,0);
});

test("unknown can only be explicitly checked with the same operation and destination; denial never places", async () => {
  const h = harness();
  assert.equal((await h.controller.confirm(input,async()=>{throw Error("timeout");})).status,"unknown");
  assert.deepEqual(h.calls,[]);
  assert.equal((await h.controller.confirm({...input,request:{...request,version:8}},()=>assert.fail("changed retry"),{checkAgain:true})).status,"duplicate");
  assert.equal((await h.controller.confirm(input,async v=>{assert.deepEqual(v,request);return confirmed;},{checkAgain:true})).status,"placed");
  const denied=harness();
  assert.equal((await denied.controller.confirm(input,async()=>({status:"denied"}))).status,"denied");
  assert.deepEqual(denied.calls,[]);
  const wrong=harness();
  assert.equal((await wrong.controller.confirm(input,async()=>({...confirmed,targetProjectId:id(99)}))).status,"unknown");
  assert.deepEqual(wrong.calls,[]);
});

test("cancel, changed role/project/actor/row and unavailable target leave the confirmed copy unplaced", async () => {
  for (const change of [h=>h.controller.cancel(),h=>h.close(),h=>h.changeScope(s=>({...s,role:"researcher"})),
    h=>h.changeScope(s=>({...s,targetProjectId:id(90)})),h=>h.changeScope(s=>({...s,actorId:id(90)})),
    h=>h.changeScope(s=>({...s,membershipVersion:2})),h=>h.changeScope(s=>({...s,admissionGeneration:2})),
    h=>h.changeDoc(m=>m.activeDraft.blocks[0].version++),h=>{h.edits.writable=false;},h=>{h.edits.sessionIdentity={};}]) {
    const h=harness();
    const result=await h.controller.confirm(input,async()=>{change(h);return confirmed;});
    assert.equal(result.status,"imported-not-placed");
    assert.ok(!h.calls.some(c=>c[0]==="quote"));
  }
  for(const catalog of [null,{...quoteCatalog,projectId:id(99)}, {...quoteCatalog,cards:[{...quote,itemVersion:3}]},{...quoteCatalog,cards:[quote,quote]}]){
    const h=harness({readTarget:async()=>catalog});
    assert.equal((await h.controller.confirm(input,async()=>confirmed)).status,"imported-not-placed");
    assert.ok(!h.calls.some(c=>c[0]==="quote"));
  }
});

test("read-only role or stale destination cannot submit; failed writer keeps import", async () => {
  const h=harness(); h.edits.writable=false;
  assert.equal((await h.controller.confirm(input,()=>assert.fail("readonly submit"))).status,"refused");
  for (const [role, archived] of [["viewer",false],["researcher",false],["editor",true]]) {
    const blocked=harness({scope:()=>({timelineProjectId:id(1),targetProjectId:id(2),actorId:id(14),
      role,membershipVersion:1,admissionGeneration:1,archived})});
    assert.equal((await blocked.controller.confirm(input,()=>assert.fail("read-only scope submit"))).status,"refused");
    assert.deepEqual(blocked.calls,[]);
  }
  const stale=harness(); stale.changeDoc(m=>m.activeDraft.blocks[0].version++);
  assert.equal((await stale.controller.confirm(input,()=>assert.fail("stale destination submit"))).status,"refused");
  assert.deepEqual(stale.calls,[]);
  const fail=harness(); fail.edits.placeQuote=async()=>({ok:false});
  assert.equal((await fail.controller.confirm(input,async()=>confirmed)).status,"imported-not-placed");
  assert.equal((await fail.controller.confirm(input,()=>assert.fail("duplicate"))).status,"duplicate");
});

test("audio uses actual target file identity and existing audio writer",async()=>{
  const audio={status:"candidate",selection:{researchProjectId:id(2),itemId:id(6),itemVersion:2,sourceVersion:4,role:"music",title:"Music"}};
  const catalog={status:"available",projectId:id(2),audio:[audio]};
  const h=harness({readTarget:async()=>catalog});
  assert.equal((await h.controller.confirm({request,kind:"audio",destination:selection},async()=>confirmed)).status,"placed");
  assert.equal(h.calls[0][0],"audio");
  assert.deepEqual(h.calls[0][1],{kind:"file",researchProjectId:id(2),itemId:id(6),itemVersion:2,sourceVersion:4,role:"music",unassigned:false,title:"Music"});
  assert.equal(importedPlacementSource(doc,"audio",identity,{...catalog,audio:[{...audio,selection:{...audio.selection,itemVersion:3}}]}),null);
});

test("fresh paged still catalog uses target route and rejects stale/malformed pages",async()=>{
  const paths=[];
  const get=async path=>{paths.push(path);return new Response(JSON.stringify({stills:[{itemId:id(6),itemVersion:2}],nextOffset:null}));};
  const result=await readImportedTarget(get,doc,"still",identity,()=>true);
  assert.deepEqual(paths,["/authoring/research/"+id(1)+"/projects/"+id(2)+"/stills?offset=0"]);
  assert.deepEqual(importedPlacementSource(doc,"still",identity,result),{timelineProjectId:id(1),documentId:id(12),researchProjectId:id(2),itemId:id(6),itemVersion:2});
  assert.equal(await readImportedTarget(get,doc,"still",identity,()=>false),null);
  assert.equal(await readImportedTarget(async()=>new Response(JSON.stringify({stills:[],nextOffset:0})),doc,"still",identity,()=>true),null);
});

test("fresh target pages reject each invalid response or continuation independently", async () => {
  const item = {itemId:id(6),itemVersion:2};
  const good = {stills:[item],nextOffset:null};
  for (const bad of [
    {ok:false,redirected:false,body:good},
    {ok:true,redirected:true,body:good},
  ]) {
    let parsed = 0;
    const result = await readImportedTarget(async()=>({...bad,json:async()=>{parsed++;return bad.body;}}),doc,"still",identity,()=>true);
    assert.equal(result,null);
    assert.equal(parsed,0);
  }
  for (const first of [
    {stills:[item,item],nextOffset:null},
    {stills:[{...item,itemVersion:0}],nextOffset:null},
    {stills:[item],nextOffset:0},
  ]) {
    let reads = 0;
    const result = await readImportedTarget(async()=>Response.json(reads++ ? {stills:[{itemId:id(7),itemVersion:2}],nextOffset:null} : first),doc,"still",identity,()=>true);
    assert.equal(result,null);
    assert.equal(reads,1);
  }
  let current = true, parsed = 0;
  assert.equal(await readImportedTarget(async()=>{
    current=false;
    return {ok:true,redirected:false,json:async()=>{parsed++;return good;}};
  },doc,"still",identity,()=>current),null);
  assert.equal(parsed,0);
  current=true;
  assert.equal(await readImportedTarget(async()=>({ok:true,redirected:false,json:async()=>{current=false;return good;}}),doc,"still",identity,()=>current),null);
});

test("a page with nothing usable, or sound that needs relinking, does not hide the imported item", async () => {
  const still = { itemId: id(6), itemVersion: 2 };
  const stills = await readImportedTarget(async path => Response.json(path.endsWith("=0") ? { stills: [], nextOffset: 12 } :
    { stills: [still], nextOffset: null }), doc, "still", identity, () => true);
  assert.deepEqual(stills.stills, [still]);
  const sound = (n, status, projectId = id(2)) => ({ status, selection: { researchProjectId: projectId, itemId: id(n), itemVersion: 2,
    sourceVersion: 1, title: "Sound", ...(status === "candidate" ? { role: "music" } : {}) } });
  const read = (...audio) => readImportedTarget(async () => Response.json({ audio, nextOffset: null }), doc, "audio", identity, () => true);
  const catalog = await read(sound(7, "relink_required"), sound(6, "candidate"));
  assert.equal(importedPlacementSource(doc, "audio", identity, catalog).itemId, id(6));
  assert.equal(importedPlacementSource(doc, "audio", identity, await read(sound(6, "relink_required"))), null);
  assert.equal(await read(sound(6, "candidate"), sound(7, "candidate", id(3))), null);
});

test("Library-owned refresh publishes the ordinary target catalog and redraws the current page", async () => {
  const saved = { project: { projectId: id(1) }, head: { document: doc },
    libraryFootage: { status: "available", projectId: id(2), cards: [] } };
  const mounted = { ...saved, headerContext: { role: "editor", archived: false } };
  const get = async path => Response.json(path.endsWith("/projects") ? { projects: [{ id: id(2) }] } :
    { clips: [{ id: id(6), projectId: id(2), version: 2 }] });
  const redraws = [], redrawing = { ...saved };
  const capability = createLibraryImportCapability({ operations: new Map(), project: () => saved,
    receipt: () => mounted, session: () => get, state: () => ({ document: doc }),
    access: () => ({ actorId: id(14) }), redraw: async value => redraws.push(value), redrawing: () => redrawing });
  assert.equal(capability.scope().targetProjectId, id(2));
  await capability.refreshView(() => true);
  assert.equal(saved.libraryFootage.cards[0].clipId, id(6));
  assert.equal(saved.libraryFootage, mounted.libraryFootage);
  assert.equal(saved.libraryFootage, redrawing.libraryFootage);
  assert.deepEqual(redraws, [doc]);
});

test("shared entry passes lifecycle-owned hooks and closes once, restores focus",()=>{
  const h=harness(), opened=[], counts={close:0,focus:0};
  const opener={isConnected:true,focus(){counts.focus++;}};
  const ctx={edits:h.edits,savedProject:{libraryImport:h.ports}};
  const close=openLibraryImport(ctx,{open(o){opened.push(o);return()=>counts.close++;}},{opener,query:"one",current:()=>true});
  assert.equal(opened[0].query,"one");
  assert.equal(opened[0].current(),true);
  assert.equal(typeof opened[0].confirmPlacement,"function");
  close();close();
  assert.equal(opened[0].current(),false);
  assert.deepEqual(counts,{close:1,focus:1});
});

test("clip and still use the exact fresh catalog and the existing visual picker writer", async () => {
  const destination=capturePickerTarget(doc,row.id,selection);
  assert.ok(destination);
  for(const kind of ["clip","still"]){
    const catalog={status:"available",projectId:id(2),cards:[{projectId:id(2),clipId:id(6),clipVersion:2}],
      stills:[{itemId:id(6),itemVersion:2}]};
    const h=harness({readTarget:async()=>catalog});
    assert.equal((await h.controller.confirm({request,kind,destination},async()=>confirmed)).status,"placed");
    assert.equal(h.calls[0][0],"drag");
    const intent=h.calls[0][1];
    assert.equal(intent.media,kind);
    assert.deepEqual(intent.destination,destination);
    assert.equal(intent.source.clipId??intent.source.itemId,id(6));
    assert.equal(intent.source.clipVersion??intent.source.itemVersion,2);
  }
});

test("a closed mount cannot resurrect an unknown placement through a later dialog",async()=>{
  const operations=new Map();
  const a=harness({operations});
  assert.equal((await a.controller.confirm(input,async()=>({status:"unknown"}))).status,"unknown");
  a.controller.cancel();
  const b=harness({operations});
  assert.equal((await b.controller.confirm(input,()=>assert.fail("old intent"),{checkAgain:true})).status,"duplicate");
});

test("entry uses only a captured destination and discards callbacks from a closed dialog", async () => {
  const h=harness(), opened=[];
  h.edits.captureQuoteTarget=async target=>captureQuoteTarget(h.edits.state().document,target);
  const close=openLibraryImport({edits:h.edits,savedProject:{libraryImport:h.ports}},
    {open(o){opened.push(o);return()=>{};}},{opener:{isConnected:false},query:"",current:()=>true});
  const port=opened[0];
  assert.equal((await port.confirmPlacement(input,()=>assert.fail("uncaptured target"))).status,"refused");
  const destination=await port.capturePlacement("quote",raw);
  assert.deepEqual(destination,input.destination);
  let release;
  const pending=port.confirmPlacement({...input,destination},()=>new Promise(r=>release=r));
  port.onClose();
  release(confirmed);
  assert.equal((await pending).status,"imported-not-placed");
  assert.ok(!h.calls.some(c=>c[0]==="quote"));
  close();
});

test("recapturing a different selection during target read retains the copy without placing at the old selection", async () => {
  let releaseRead;
  const operations = new Map();
  const h = harness({operations,readTarget:async () => new Promise(resolve => {releaseRead=resolve;})});
  const opened = [];
  h.edits.captureQuoteTarget=async target=>captureQuoteTarget(h.edits.state().document,target);
  const close=openLibraryImport({edits:h.edits,savedProject:{libraryImport:h.ports}},
    {open(port){opened.push(port);return()=>{};}},{opener:{isConnected:false},query:"",current:()=>true});
  const port=opened[0];
  try {
    const destination=await port.capturePlacement("quote",raw);
    assert.deepEqual(destination,input.destination);
    let submits=0;
    const pending=port.confirmPlacement({...input,destination},async()=>{submits++;return confirmed;});
    await Promise.resolve();
    assert.equal(typeof releaseRead,"function");
    const replacement=await port.capturePlacement("quote",{...raw,selection:{start:0,end:3}});
    assert.ok(replacement);
    assert.notDeepEqual(replacement,destination);
    assert.deepEqual(h.edits.state().document,doc);
    releaseRead(quoteCatalog);
    assert.equal((await pending).status,"imported-not-placed");
    assert.equal(submits,1);
    assert.deepEqual(h.calls.map(c=>c[0]),["refresh"]);
    assert.equal(operations.get(request.operationId).status,"confirmed");
    assert.equal((await port.confirmPlacement({...input,destination:replacement},()=>assert.fail("duplicate submit"))).status,"duplicate");
  } finally { close(); }
});

test("a clip or still can be placed from the import result in its own row, on a row or on words", async () => {
  const clips = { status: "available", projectId: id(2), cards: [{ projectId: id(2), clipId: id(6), clipVersion: 2 }] };
  const stills = { status: "available", projectId: id(2), stills: [{ itemId: id(6), itemVersion: 2 }] };
  const gap = { sectionId: null, afterRowId: row.id, beforeRowId: null };
  for (const [kind, target, mode] of [["clip", { gap }, "gap"], ["clip", { rowId: row.id }, "unattached"],
    ["clip", { rowId: row.id, selection: raw }, "selected"], ["still", { rowId: row.id }, "unattached"],
    ["still", { rowId: row.id, selection: raw }, "selected"], ["still", { gap }, "gap"],
    ["still", { gap: { ...gap, beforeRowId: id(99) } }, null],
    ["clip", { gap: { ...gap, afterRowId: id(99) } }, null], ["clip", { rowId: id(99) }, null]]) {
    const h = harness({ readTarget: async () => kind === "clip" ? clips : stills }), opened = [];
    h.edits.captureSelection = async value => captureSelection(h.edits.state().document, value);
    openLibraryImport({ edits: h.edits, savedProject: { libraryImport: h.ports } },
      { open(port) { opened.push(port); return () => {}; } }, { opener: { isConnected: false }, query: "", current: () => true });
    const destination = await opened[0].capturePlacement(kind, target);
    assert.equal(destination?.mode ?? null, mode, kind + " " + mode);
    if (!mode) continue;
    assert.equal((await opened[0].confirmPlacement({ request, kind, destination }, async () => confirmed)).status, "placed", kind + " " + mode);
    const intent = h.calls.find(call => call[0] === "drag")[1];
    assert.deepEqual([intent.media, intent.destination], [kind, destination]);
  }
});
