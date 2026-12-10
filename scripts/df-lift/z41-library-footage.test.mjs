import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { selectLibraryProject, savedLibraryUses, footageCatalogCards, readFootageCatalog } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { renderFootageCard, mountLibraryFootage } from "../../packages/project-service-host/browser/next/z41-library-footage.js";
import { readProject, readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";
import descriptor from "../../packages/project-service-host/browser/next/97-z41-library-footage.region.js";
import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";

const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const c = "00000000-0000-4000-8000-000000000003";
const d = "00000000-0000-4000-8000-000000000004";
const t = "00000000-0000-4000-8000-000000000005";
const pin = (projectId, clipId = c) => ({ researchProjectId: projectId, clipId, clipVersion: 1 });
const payload = p => ({ kind: "visual", pictureKind: "clip", source: {kind: "media_reference"}, researchClip: p });
const row = (p, id) => ({ type: "narration", id, primaryVisualSequence: { slots: [{kind: "content", id: "slot", payload: payload(p)}] } });
const doc = { projectId:t, schemaVersion:"script-document/v2", activeDraft:{ blocks:[row(pin(a),"r1"),row(pin(a),"r2")], supportingItems:[] },
  stash:[{rows:[row(pin(b),"r3"),row(pin(a),"r4")]}] };
const clip = { id:c, projectId:a, version:2, video:{title:"Actual source", canonicalUrl:"https://invalid.example"}, englishText:"<saved text>",
  selection:{text:"fallback", exportStartMs:100, exportEndMs:2300} };
const response = data => Response.json(data);

test("select only authorized unambiguous provenance", () => {
  assert.equal(selectLibraryProject([{id:b},{id:a}], [a]), a);
  assert.equal(selectLibraryProject([{id:b}], [a]), null);
  assert.equal(selectLibraryProject([{id:a},{id:b}], [a,b]), null);
  assert.equal(selectLibraryProject([{id:a},{id:b}], []), null);
  assert.equal(selectLibraryProject([{id:a}], []), a);
  assert.equal(selectLibraryProject([{id:a},{id:a}], [a]), null);
  assert.equal(selectLibraryProject([{id:a}], ["invalid"]), null);
});

test("catalog identity, unplaced clips, cross-project and saved version usage", () => {
  const uses = savedLibraryUses(doc);
  const cards = footageCatalogCards(a,[clip,{...clip,id:d}],uses);
  assert.deepEqual(cards[0], {projectId:a,clipId:c,clipVersion:2,title:"Actual source",transcript:"<saved text>",startMs:100,endMs:2300,
    loggedAt:null,scriptCount:2,stashCount:1,mediaUnavailable:true});
  assert.equal(cards[1].scriptCount,0);
  assert.equal(cards[1].stashCount,0);
  assert.deepEqual(footageCatalogCards(a,[clip,{...clip,id:d,createdAt:"2026-01-01T12:00:00Z"}]).map(c=>c.clipId),[d,c]);
  assert.equal(footageCatalogCards(a,[clip,{...clip,projectId:b}],uses),null);
  assert.equal(footageCatalogCards(a,[clip,{...clip,id:d,projectId:b}],uses),null);
  assert.equal(footageCatalogCards(a,[{...clip,projectId:b}],uses),null);
  assert.equal(footageCatalogCards(a,[clip,clip],uses),null);
  assert.equal(footageCatalogCards(a,[{...clip,version:0}],uses),null);
  assert.equal(footageCatalogCards(a,undefined,uses),null);
  assert.deepEqual(footageCatalogCards(a,[],uses),[]);
  const [missing] = footageCatalogCards(a,[{id:c,projectId:a,version:1}]);
  assert.equal(missing.title,"Saved footage");
  assert.equal(missing.startMs,null);
});

test("attachment mirror counts once; independent attachment and audio count separately", () => {
  const p = {...payload(pin(a)),audioPolicy:"mute",framingPolicy:"fit",selectedSourceRange:{startFrame:1,durationFrames:2},sourceUsage:{sourceInFrame:1}};
  const attachment = {id:"attached",payload:{...p},researchClip:pin(a),visualOnlyTiming:{selectedSourceRange:p.selectedSourceRange}};
  const r = {type:"narration",id:"r1",primaryVisualSequence:{slots:[{kind:"content",id:"slot",payload:p}]},attachedFootage:{clip:attachment}};
  const testDoc = {activeDraft:{blocks:[r]},rowAudioSpans:[{id:"audio",startRowId:"r1",source:{researchClipAudio:{snapshot:pin(a)}}}]};
  assert.deepEqual(savedLibraryUses(testDoc).map(u=>u.placementId),["slot","audio"]);
  attachment.payload = {...attachment.payload,framingPolicy:"crop"};
  assert.deepEqual(savedLibraryUses(testDoc).map(u=>u.placementId),["slot","attached","audio"]);
});

test("catalog reader denies stale/ambiguous/malformed access without fallback", async () => {
  const paths = [];
  const get = async path => { paths.push(path); return path.endsWith("/projects") ? response({projects:[{id:a},{id:b}]}) : response({clips:[clip]}); };
  const available = await readFootageCatalog(get,t,doc);
  assert.equal(available.status,"available");
  assert.deepEqual(paths,["/authoring/research/"+t+"/projects","/authoring/research/"+t+"/projects/"+a+"/clips"]);
  paths.length = 0;
  assert.equal((await readFootageCatalog(get,"bad",doc)).status,"unavailable");
  assert.equal((await readFootageCatalog(get,t,{...doc,projectId:b})).status,"unavailable");
  assert.equal(paths.length,0);
  const denied = await readFootageCatalog(async path => { paths.push(path); return Response.json({}, {status:403}); },t,doc);
  assert.deepEqual(denied,{status:"unavailable",projectId:null,cards:null});
  assert.equal(paths.length,1);
  assert.equal((await readFootageCatalog(async path => path.endsWith("/projects") ? response({projects:[{id:a}]}) :
    Response.json({}, {status:403}),t,doc)).cards,null);
  assert.equal((await readFootageCatalog(async () => response({projects:[{id:b}]}),t,doc)).cards,null);
});

test("core reader and app expose only core options, not region imports or projections", async () => {
  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  for (const file of ["read-project.js", "read-project.d.ts", "app.js"]) {
    const source = await readFile(new URL(file, base), "utf8");
    if (file === "read-project.js") {
      assert.match(source, /request = fetch, \{ includeHeaderContext = false, includePictureHeaders = false \} = \{\}/);
    } else if (file === "read-project.d.ts") {
      assert.match(source, /type ReadOptions = \{ includeHeaderContext\?: boolean; includePictureHeaders\?: boolean \};/);
    }
    // DF-50's page-level write controller and writer are not read projections.
    // Permit only these two existing static imports in app.js, never in the reader.
    // Every other region import (including dynamic imports) remains prohibited.
    const readSource = file === "app.js" ? source
      .replace('import { createScriptWriter } from "./z50-script-writer.js";', "")
      .replace('import { createEdits } from "./z50-typing.js";', "") : source;
    assert.doesNotMatch(source, /include(?!HeaderContext\b|PictureHeaders\b)[A-Z]\w*|libraryFootage|libraryStatus|commentView|commentPanelView/);
    assert.doesNotMatch(readSource, /(?:import|from)\s*\(?\s*["']\.\/z\d/);
  }
});

test("Z41 catalog uses existing authorized GET closure only after valid saved receipt", async () => {
  const calls = [];
  const head = {projectId:t,revision:1,digest:"sha256:"+"0".repeat(64),document:doc};
  const request = async (path,options) => {
    calls.push([path,options]);
    if (path === "/authoring/account") return response({mode:"account",csrfToken:"synthetic"});
    if (path.endsWith("/document")) return response(head);
    if (path.endsWith("/projects")) return response({projects:[{id:a}]});
    if (path.endsWith("/clips")) return response({clips:[clip]});
    return response({project:{projectId:t,title:"Test"}});
  };
  const read = async (proof, request) => {
    const { savedProject, get } = await readProjectSession(t, proof, request);
    assert.deepEqual(Object.keys(savedProject).sort(), ["head", "project"]);
    const runtime = createRegionRuntime({ params: new URLSearchParams() }, [descriptor]);
    await runtime.readRegions(savedProject, get);
    return savedProject;
  };
  const result = await read("", request);
  assert.deepEqual(result.head,head);
  assert.equal(result.libraryFootage.status,"available");
  assert.ok(calls.every(([,o])=>o.method==="GET" && o.credentials==="same-origin" && o.cache==="no-store" && o.redirect==="error"));
  assert.ok(calls.slice(1).every(([,o])=>o.headers["X-VERA-CSRF"]==="synthetic"));
  calls.length=0;
  await read("a".repeat(64),async (path,opts)=> path === "/authoring/account" ? Response.json({mode:"local"},{status:404}) : request(path,opts));
  assert.ok(calls.every(([,o])=>o.headers["X-VERA-Session"]==="a".repeat(64)));
  calls.length=0;
  await assert.rejects(read("",async (path,opts)=> path === "/authoring/account" ? Response.json({mode:"local"},{status:404}) : request(path,opts)));
  assert.equal(calls.length,0);
  await readProject(t,"",request);
  assert.ok(calls.every(([path])=>!path.includes("/research/")));
  calls.length=0;
  await assert.rejects(read("",async (path,opts)=>path.endsWith("/document") ? response({...head,projectId:b}) : request(path,opts)));
  assert.ok(calls.every(([path])=>!path.includes("/research/")));
});

test("Z41 skips full catalogs for hidden Stash and Comments but a real Viewer keeps the Library read", async () => {
  for (const state of ["stash", "comments"]) {
    const savedProject = { project: { projectId: t }, head: { document: doc }, headerContext: { role: "producer" } };
    const paths = [];
    await descriptor.read({ savedProject, params: new URLSearchParams(`z11-state=${state}`) }, async path => {
      paths.push(path);
      throw new Error("hidden Library must not request the clip catalog");
    });
    assert.deepEqual(paths, [], `${state} does not fetch the full clip catalog`);
    assert.equal(savedProject.libraryFootage, undefined);
  }

  const savedProject = { project: { projectId: t }, head: { document: doc }, headerContext: { role: "viewer" } };
  const paths = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const reading = descriptor.read({ savedProject, params: new URLSearchParams("z11-state=stash") }, async path => {
    paths.push(path);
    if (path.endsWith("/projects")) return response({ projects: [{ id: a }] });
    return await held;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(paths, [
    "/authoring/research/" + t + "/projects",
    "/authoring/research/" + t + "/projects/" + a + "/clips",
  ], "Viewer role overrides the requested Stash preview and preserves the visible catalog read");
  let settled = false;
  reading.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, "the visible clip catalog read remains awaited");
  assert.equal(savedProject.libraryFootage, undefined);
  release(response({ clips: [clip] }));
  await reading;
  assert.equal(savedProject.libraryFootage.status, "available");
  assert.equal(savedProject.libraryFootage.cards.length, 1);
});

class Node {
  constructor(tag){ this.tag=tag; this.attrs={}; this.children=[]; }
  setAttribute(k,v){this.attrs[k]=v;}
  append(...children){for(const c of children){this.children.push(c);c.parent=this;}}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(c=>c!==this);this.parent=null;}}
  querySelector(selector){return walk(this).find(n=>Object.hasOwn(n.attrs??{},selector.slice(1,-1)))??null;}
}
const document = { createElementNS:(_ns,tag)=>new Node(tag),createTextNode:text=>({text}) };
const walk = root=>[root,...(root.children??[]).flatMap(walk)];
const content = root=>walk(root).filter(n=>Object.hasOwn(n,"text")).map(n=>n.text).join("");
test("lifted DOM uses actual text, no search marks, labels or remote media, disabled actions",()=>{
  for(const viewport of ["1280x800","1024x768"]) for(const count of [0,1,3]){
    const card={...footageCatalogCards(a,[clip])[0],scriptCount:count,stashCount:1};
    const root=renderFootageCard(document,viewport,card);
    assert.equal(root.attrs["data-z41-card"],c);
    assert.equal(root.attrs["data-df-variant"],viewport);
    assert.equal(content(root.querySelector("[data-ftitle]")),card.title);
    assert.equal(content(root.querySelector("[data-ftr]")),card.transcript);
    assert.equal(Boolean(root.querySelector("[data-fpill]")),count>0);
    if(count) assert.equal(content(root.querySelector("[data-fpill]")),"Used "+count+(count===1?" time":" times"));
    assert.equal(root.querySelector("[data-flab]"),null);
    for(const n of walk(root)){
      if(n.tag==="button"){assert.equal(n.attrs.disabled,"");assert.equal(n.attrs["aria-disabled"],"true");}
      assert.ok(!["img","video","audio","mark","a"].includes(n.tag));
      assert.ok(Object.keys(n.attrs??{}).every(k=>!/^on|src|href|draggable/u.test(k)));
    }
  }
});
test("only Z40 slot, no duplicate owner, resize replaces owned cards and cleanup preserves siblings",()=>{
  const list=new Node("div"), sentinel=new Node("span");list.append(sentinel);
  const cleanup=[],resizes=[];let viewport="1280x800";
  const ctx={document,viewport:()=>viewport,slots:new Map([["libraryFootage",list]]),
    savedProject:{libraryFootage:{status:"available",cards:footageCatalogCards(a,[clip])}},
    defer:fn=>cleanup.push(fn),onResize:fn=>resizes.push(fn)};
  mountLibraryFootage({...ctx,slots:new Map()});
  mountLibraryFootage({...ctx,savedProject:{libraryFootage:{status:"unavailable",cards:[clip]}}});
  assert.deepEqual(list.children,[sentinel]);
  mountLibraryFootage(ctx);
  assert.equal(list.children.length,2);
  assert.throws(()=>mountLibraryFootage(ctx),/Duplicate/);
  viewport="1024x768";resizes[0]();
  assert.equal(list.children.length,2);
  assert.equal(list.children[1].attrs["data-df-variant"],viewport);
  cleanup[0]();
  assert.deepEqual(list.children,[sentinel]);
});
