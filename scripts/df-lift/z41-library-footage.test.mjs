/* global Response, structuredClone */
import { URL, URLSearchParams } from "node:url";
import { setImmediate } from "node:timers";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { selectLibraryProject, savedLibraryUses, footageCatalogCards, readFootageCatalog, labelColors, loggedDate } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { renderFootageCard, mountLibraryFootage, ownedLibraryCard } from "../../packages/project-service-host/browser/next/z41-library-footage.js";
import { readProject, readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";
import seedCheck from "./97-z41-library-footage.seed-check.mjs";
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
    loggedAt:null,loggerId:null,loggerName:null,labels:[],scriptCount:2,stashCount:1,approximateTimes:false,mediaUnavailable:true});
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
  // The logged note is the card's title (r36 f.title); labels are the clip's own tags.
  const [noted] = footageCatalogCards(a,[{...clip,notes:"Harbor mouth",tags:["Tide change","Wide"]}]);
  assert.equal(noted.title,"Harbor mouth");
  assert.deepEqual(noted.labels,["Tide change","Wide"]);
  assert.deepEqual(footageCatalogCards(a,[{...clip,notes:" ",tags:"Tide"}])[0].labels,[]);
  assert.deepEqual(footageCatalogCards(a,[{...clip,tags:["ok",4]}])[0].labels,[]);
});

test("import provenance is optional target display metadata, never the footage pin", () => {
  const provenance = { originProjectId: b, originItemId: d, originVersion: 7, originProjectName: "<Project>",
    importedBy: d, importedAt: "2025-08-09T23:30:00Z", operationId: t };
  const uses = savedLibraryUses(doc);
  const [native] = footageCatalogCards(a, [clip], uses);
  const [imported] = footageCatalogCards(a, [{ ...clip, importProvenance: provenance, importedByName: "Dana Pell" }], uses);
  const { importMark, ...unchanged } = imported;
  assert.deepEqual(unchanged, native);
  assert.deepEqual(importMark, { originProjectId: b, originProjectName: "<Project>", originItemId: d, originVersion: 7,
    importedAt: provenance.importedAt, importerName: "Dana Pell", text: "From <Project> · Dana Pell · 9 Aug 2025" });
  for (const name of [undefined, d, "bad\nname"]) {
    const [former] = footageCatalogCards(a, [{ ...clip, importProvenance: provenance, importedByName: name }], uses);
    assert.equal(former.importMark.text, "From <Project> · 9 Aug 2025");
  }
  for (const bad of [null, {}, { ...provenance, originProjectId: a }, { ...provenance, originItemId: c },
    { ...provenance, importedAt: "2025-02-30T00:00:00Z" }, { ...provenance, originVersion: 0 },
    { ...provenance, originVersion: 2147483648 }, { ...provenance, importedBy: "not-an-id" },
    { ...provenance, originProjectName: "bad\u202ename" }]) {
    assert.deepEqual(footageCatalogCards(a, [{ ...clip, importProvenance: bad }], uses), [native]);
  }
  assert.equal(footageCatalogCards(a, [{ ...clip, projectId: b, importProvenance: provenance }]), null);
});

test("complete catalog retains the oldest exact clip identity and version after 500 clips", async () => {
  const oldest = { ...clip, id: c, version: 9, createdAt: "2025-01-01T00:00:00Z", englishText: "Unique oldest testimony" };
  const newer = Array.from({length: 501}, (_, i) => ({ ...clip,
    id: "00000000-0000-4000-8000-" + (1000 + i).toString(16).padStart(12, "0"),
    createdAt: "2026-01-01T00:00:00Z" }));
  const result = await readFootageCatalog(async path => path.endsWith("/projects")
    ? response({ projects: [{ id: a }] }) : response({ clips: [...newer, oldest] }), t, doc);
  assert.equal(result.status, "available");
  assert.equal(result.cards.length, 502);
  assert.deepEqual(result.cards.at(-1), { ...footageCatalogCards(a, [oldest], savedLibraryUses(doc))[0] });
  assert.equal(result.cards.at(-1).clipId, c);
  assert.equal(result.cards.at(-1).clipVersion, 9);
});

test("r36's label colours: R13_HUES in the order labels were first logged; r12 dates", () => {
  const at = day => "2026-08-"+day+"T10:00:00Z";
  const cards = footageCatalogCards(a,[{...clip,id:d,createdAt:at(12),tags:["Ferry","Tide change"]},
    {...clip,createdAt:at("09"),tags:["Tide change"]}]);
  assert.deepEqual(Object.fromEntries(labelColors(cards)),{"Tide change":"oklch(0.56 0.12 235)",Ferry:"oklch(0.56 0.12 75)"});
  const many = footageCatalogCards(a,[{...clip,tags:Array.from({length:9},(_,i)=>"L"+i)}]);
  assert.equal(labelColors(many).get("L8"),"oklch(0.56 0.12 235)");
  assert.equal(loggedDate("2026-08-09T23:30:00.000Z"),"9 Aug 2026");
  assert.equal(loggedDate(null),null);
});

test("optional logger name leaves existing Library cards and availability unchanged", async () => {
  const read = candidate => readFootageCatalog(async path => path.endsWith("/projects") ?
    response({projects:[{id:a}]}) : response({clips:[candidate]}),t,doc);
  const baseline = {...clip,createdBy:d};
  const named = {...baseline,createdByName:"Dana Pell"};
  const result = await read(named);
  assert.equal(result.status,"available");
  const unnamed = await read(baseline);
  assert.equal(result.cards[0].loggerName, "Dana Pell");
  assert.equal(result.cards[0].loggerId, d);
  assert.deepEqual({...result.cards[0], loggerName: null}, unnamed.cards[0]);
  for (const invalid of [d, "Bad\nName", "x".repeat(81), " ", 7]) {
    assert.equal(footageCatalogCards(a,[{...named,createdByName:invalid}])[0].loggerName,null);
  }
  assert.equal(footageCatalogCards(a,[{...named,createdBy:"invalid"}])[0].loggerName,null);
  assert.deepEqual(footageCatalogCards(a,[{...named,tags:["Harbor","Harbor","Fog"]}])[0].labels,["Harbor","Fog"]);
  assert.deepEqual(footageCatalogCards(a,[{...named,tags:["x".repeat(81)]}])[0].labels,[]);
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

const catalogBase = `/authoring/research/${t}/projects`;
const clipsPath = `${catalogBase}/${a}/clips`;

test("footage transient projects or clips failure restarts complete authorized read", async () => {
  for (const faultPath of [catalogBase, clipsPath]) {
    for (const fault of [() => Response.json({}, { status: 503 }), () => { throw new TypeError("network"); },
      () => { throw new DOMException("timeout", "TimeoutError"); }]) {
      const paths = [];
      let failed = false;
      const result = await readFootageCatalog(async path => {
        paths.push(path);
        if (path === faultPath && !failed) { failed = true; return fault(); }
        return path === catalogBase ? response({ projects: [{ id: a }] }) : response({ clips: [clip] });
      }, t, doc);
      assert.deepEqual(paths, faultPath === catalogBase ? [catalogBase, catalogBase, clipsPath] :
        [catalogBase, clipsPath, catalogBase, clipsPath]);
      assert.deepEqual(result, { status: "available", projectId: a, cards: footageCatalogCards(a, [clip], savedLibraryUses(doc)) });
    }
  }
});

test("footage body interruption restarts the catalog, invalid JSON remains terminal", async () => {
  for (const error of [new TypeError("body interrupted"), new DOMException("body timed out", "TimeoutError"), new SyntaxError("bad JSON")]) {
    const paths = [];
    const result = await readFootageCatalog(async path => {
      paths.push(path);
      if (path === catalogBase) return response({ projects: [{ id: a }] });
      if (paths.length === 2) return { ok: true, json: async () => { throw error; } };
      return response({ clips: [clip] });
    }, t, doc);
    if (error instanceof SyntaxError) {
      assert.deepEqual(paths, [catalogBase, clipsPath]);
      assert.deepEqual(result, { status: "unavailable", projectId: null, cards: null });
    } else {
      assert.deepEqual(paths, [catalogBase, clipsPath, catalogBase, clipsPath]);
      assert.equal(result.status, "available");
    }
  }
});

test("footage retries cap and refusal/malformed/foreign data never produce a partial catalog", async () => {
  for (const [fault, expected] of [
    [() => Response.json({}, { status: 503 }), [catalogBase, clipsPath, catalogBase, clipsPath]],
    [() => Response.json({}, { status: 401 }), [catalogBase, clipsPath]],
    [() => Response.json({}, { status: 403 }), [catalogBase, clipsPath]],
    [() => new Response("bad JSON"), [catalogBase, clipsPath]],
    [() => response({ clips: [clip, { ...clip, id: d, projectId: b }] }), [catalogBase, clipsPath]],
    [() => response({ clips: [clip, clip] }), [catalogBase, clipsPath]],
  ]) {
    const paths = [];
    const result = await readFootageCatalog(async path => {
      paths.push(path);
      if (paths.length > 4) return Response.json({}, { status: 403 });
      return path === catalogBase ? response({ projects: [{ id: a }] }) : fault();
    }, t, doc);
    assert.deepEqual(paths, expected);
    assert.deepEqual(result, { status: "unavailable", projectId: null, cards: null });
  }
});

test("footage stale ownership during backoff or in flight prevents retry or publication", async () => {
  for (const inFlight of [false, true]) {
    const paths = [];
    let live = true;
    const result = await readFootageCatalog(async path => {
      paths.push(path);
      if (path === catalogBase) return response({ projects: [{ id: a }] });
      if (inFlight) { live = false; return response({ clips: [clip] }); }
      setImmediate(() => { live = false; });
      return Response.json({}, { status: 503 });
    }, t, doc, () => live);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(paths, [catalogBase, clipsPath]);
    assert.deepEqual(result, { status: "unavailable", projectId: null, cards: null });
  }
});

test("core reader and app expose only core options, not region imports or projections", async () => {
  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  for (const file of ["read-project.js", "read-project.d.ts", "app.js", "library-badge-read.js", "saved-research-uses.js", "sidebar-navigation.js"]) {
    const source = await readFile(new URL(file, base), "utf8");
    if (file === "read-project.js") {
      assert.match(source, /request = fetch, \{ includeHeaderContext = false, includePictureHeaders = false \} = \{\}/);
    } else if (file === "read-project.d.ts") {
      assert.match(source, /type ReadOptions = \{ includeHeaderContext\?: boolean; includePictureHeaders\?: boolean \};/);
    }
    // DF-50's page-level write controller (including the History blur hold)
    // and writer are not read projections.
    // Permit only these exact page-owned controllers/model imports in app.js, never in the reader.
    // Every other region import (including dynamic imports) remains prohibited.
    const readSource = file === "app.js" ? source
      .replace('import { cardPayloadIdentity, cardAnchorPayload, cardCommentEvidence, cardCommentThreads } from "./z45-comments-model.js";', "")
      .replace('import { createScriptWriter } from "./z50-script-writer.js";', "")
      .replace('import { createEdits, mountHistoryBlur, mountUndoKeys, mountWritingInput } from "./z50-typing.js";', "") : source;
    // The DF-53 writer receives a read-only catalog callback; it neither owns
    // the region nor performs any catalog read or projection in app.js.
    const projectionSource = file === "app.js" ? source.replace(
      'libraryCatalog: () => (savedProject ?? project).libraryFootage,', "") : source;
    assert.doesNotMatch(projectionSource, /include(?!HeaderContext\b|PictureHeaders\b)[A-Z]\w*|libraryFootage|libraryStatus|commentView|commentPanelView/);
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
  for (const role of ["producer", "viewer"]) for (const state of ["stash", "comments"]) {
    const savedProject = { project: { projectId: t }, head: { document: doc }, headerContext: { role } };
    const paths = [];
    await descriptor.read({ savedProject, params: new URLSearchParams(`panel=${state}`) }, async path => {
      paths.push(path);
      throw new Error("hidden Library must not request the clip catalog");
    });
    assert.deepEqual(paths, [], `${role} on ${state} does not fetch the full clip catalog`);
    assert.equal(savedProject.libraryFootage, undefined);
  }

  const savedProject = { project: { projectId: t }, head: { document: doc }, headerContext: { role: "viewer" } };
  const paths = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const reading = descriptor.read({ savedProject, params: new URLSearchParams() }, async path => {
    paths.push(path);
    if (path.endsWith("/projects")) return response({ projects: [{ id: a }] });
    return await held;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(paths, [
    "/authoring/research/" + t + "/projects",
    "/authoring/research/" + t + "/projects/" + a + "/clips",
  ], "Viewer on the visible Library reads the full authorized catalog");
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
  constructor(tag){ this.tag=tag; this.attrs={}; this.children=[]; this.props={}; this.style={setProperty:(k,v)=>{this.props[k]=v;}}; }
  setAttribute(k,v){this.attrs[k]=v;}
  hasAttribute(k){return Object.hasOwn(this.attrs,k);}
  set title(value){this.setAttribute("title",value);}
  get title(){return this.attrs.title ?? "";}
  append(...children){for(const c of children){this.children.push(c);c.parent=this;}}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(c=>c!==this);this.parent=null;}}
  querySelector(selector){return walk(this).find(n=>Object.hasOwn(n.attrs??{},selector.slice(1,-1)))??null;}
}
const document = { createElementNS:(_ns,tag)=>new Node(tag),createTextNode:text=>({text}) };
const walk = root=>[root,...(root.children??[]).flatMap(walk)];
const content = root=>walk(root).filter(n=>Object.hasOwn(n,"text")).map(n=>n.text).join("");
const byAttr = (root,name) => walk(root).filter(n=>Object.hasOwn(n.attrs??{},name));
test("r36 card text, labels, usage and no-picture thumbnail from the catalog; nothing remote",()=>{
  for(const viewport of ["1280x800","1024x768"]) for(const [count,labels] of [[0,[]],[1,["Tide change"]],[3,["Ferry","Channel light"]]]){
    const card={...footageCatalogCards(a,[{...clip,notes:"Harbor mouth",tags:labels,createdAt:"2026-08-12T09:00:00Z"}])[0],scriptCount:count,stashCount:1};
    const colors=new Map(labels.map((l,i)=>[l,"oklch(0.56 0.12 "+[235,75][i]+")"]));
    const root=renderFootageCard(document,viewport,card,colors);
    assert.equal(root.attrs["data-z41-card"],c);
    assert.equal(root.attrs["data-df-variant"],viewport);
    assert.equal(root.attrs["aria-label"],"Harbor mouth. "+(count?count===1?"Used once":"Used 3 times":"Not in the script yet")+". "+
      (labels.length?"Labels: "+labels.join(", "):"No labels")+".");
    assert.equal(content(root.querySelector("[data-ftitle]")),"Harbor mouth");
    assert.equal(root.querySelector("[data-ftitle]").attrs["aria-label"],"Preview Harbor mouth at its logged range");
    assert.equal(content(walk(root).find(n=>n.attrs?.["data-df-node"]==="0.0.1.1")),"2.2s · logged 12 Aug 2026");
    // The transcript keeps r36's three runs; no trim is known, so the mark is empty.
    assert.equal(content(root.querySelector("[data-ftr]")),"<saved text>");
    assert.equal(content(root.querySelector("[data-ftrmark]")),"");
    assert.deepEqual(byAttr(root,"data-flab").map(n=>content(n.children.find(x=>Object.hasOwn(x.attrs??{},"data-flabfilter")))),labels);
    assert.deepEqual(byAttr(root,"data-flab").map(n=>n.children[0].props["background-color"]),labels.map(l=>colors.get(l)));
    assert.equal(content(root.querySelector("[data-flabadd]")),"+ Label");
    assert.equal(Boolean(root.querySelector("[data-fpill]")),count>0);
    if(count) assert.equal(content(root.querySelector("[data-fpill]")),count===1?"Used once":"Used 3 times");
    assert.equal(content(root.querySelector("[data-fplace]")),"Place in script…");
    assert.equal(root.querySelector("[data-fthumb]").attrs["data-z41-unwired"],"");
    assert.equal(root.querySelector("[data-fthumb]").attrs.tabindex,"-1");
    for (const n of walk(root).filter(n => n.tag === "button" && n !== root.querySelector("[data-fthumb]"))) {
      assert.equal(n.attrs.tabindex, undefined, "native tab order for card controls");
    }
    for(const n of walk(root)){
      if(n.tag==="button"){
        assert.equal(n.attrs.disabled,undefined);
        // Place and every used pill are live; other nested controls remain unwired.
        assert.equal(Object.hasOwn(n.attrs,"data-z41-unwired"),!(Object.hasOwn(n.attrs,"data-fpill") || Object.hasOwn(n.attrs,"data-fplace") || Object.hasOwn(n.attrs,"data-flabfilter") || Object.hasOwn(n.attrs,"data-flabadd") || Object.hasOwn(n.attrs,"data-flabrm")));
      }
      assert.ok(!["img","video","audio","a"].includes(n.tag));
      assert.ok(Object.keys(n.attrs??{}).every(k=>!/^on|src|href|draggable/u.test(k)));
    }
  }
});
test("full authorized summary, date and labels survive every usage template and viewport", async () => {
  // The Sensor card's source contains all three sentences, not just the
  // shorter Library excerpt. A different selection must not replace English.
  const full = "The housing is fouled to about here, that is the waterline. " +
    "Salt and weed on the rope as well. When the tide drops you can see the opening is half blocked.";
  const labels = ["Tide change", "A long descriptive label with several words", "LongUnbrokenLabel".repeat(4)];
  const cases = [
    { englishText: " " + full + " ", selectionText: "Short fallback", expected: full, tags: labels },
    { englishText: "  ", selectionText: " " + full + " ", expected: full, tags: labels },
    { englishText: undefined, selectionText: "<literal fallback>", expected: "<literal fallback>", tags: ["Tide change"] },
    { englishText: "", selectionText: " ", expected: "No saved transcript", tags: [] },
  ];
  for (const { englishText, selectionText, expected, tags } of cases) {
    for (const count of [0, 1, 3]) {
      const saved = { ...doc, activeDraft: { ...doc.activeDraft,
        blocks: Array.from({ length: count }, (_, i) => row(pin(a), "r" + i)) } };
      const candidate = { ...clip, englishText, selection: { ...clip.selection, text: selectionText },
        tags, createdAt: "2026-08-13T01:59:00+02:00" };
      const catalog = await readFootageCatalog(async path => path.endsWith("/projects") ?
        response({ projects: [{ id: a }] }) : response({ clips: [candidate] }), t, saved);
      assert.equal(catalog.status, "available");
      const [card] = catalog.cards;
      assert.equal(card.transcript, expected);
      assert.equal(card.scriptCount, count);
      assert.deepEqual(card.labels, tags);
      for (const viewport of ["1280x800", "1024x768"]) {
        const root = renderFootageCard(document, viewport, card);
        assert.equal(root.attrs["data-z41-card"], c);
        assert.equal(root.attrs["data-df-variant"], viewport);
        assert.equal(root.attrs["data-df-lift"], "z41-footage-" +
          (count === 0 ? "unused" : count === 1 ? "used-single" : "used-multiple") + "-default");
        assert.equal(content(root.querySelector("[data-ftr]")), expected);
        assert.equal(content(root.querySelector("[data-ftrmark]")), "");
        assert.deepEqual(byAttr(root, "data-flabfilter").map(content), tags);
        assert.deepEqual(byAttr(root, "data-flabrm").map(content), tags.map(() => "×"));
        assert.equal(content(root.querySelector("[data-flabadd]")), "+ Label");
        assert.equal(content(walk(root).find(n => n.attrs?.["data-df-node"] === "0.0.1.1")),
          "2.2s · logged 12 Aug 2026");
      }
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
  viewport="1280x800";resizes[0]();
  assert.equal(list.children.length,2);
  assert.equal(list.children[1].attrs["data-df-variant"],viewport);
  cleanup[0]();
  assert.deepEqual(list.children,[sentinel]);
});

test("mounted footage tooltips reflect preview availability in writable and Viewer sessions", () => {
  const cards = footageCatalogCards(a, [clip, { id: d, projectId: a, version: 1 }]);
  for (const writable of [true, false]) {
    const list = new Node("div"), cleanup = [], resizes = [];
    let viewport = "1280x800";
    mountLibraryFootage({ document, viewport: () => viewport, slots: new Map([["libraryFootage", list]]),
      savedProject: { actorId: "synthetic", requestHeaders: {}, headerContext: { role: writable ? "editor" : "viewer" }, libraryFootage: { status: "available", cards } },
      edits: { writable }, defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) });
    const check = () => {
      const available = list.children.find(node => node.attrs["data-z41-card"] === c);
      const unavailable = list.children.find(node => node.attrs["data-z41-card"] === d);
      assert.equal(available.title, "Preview at its logged range");
      assert.equal(unavailable.title, writable ? "Preview is not available yet." : "Preview and dragging are not available yet.");
      for (const node of [available, unavailable]) {
        assert.equal(Object.hasOwn(node.attrs, "data-z53-library"), writable);
        assert.equal(Boolean(node.querySelector("[data-fplace]")), writable);
      }
      assert.equal(Object.hasOwn(available.attrs, "data-z55-preview"), true);
      assert.equal(Object.hasOwn(unavailable.attrs, "data-z55-preview"), false);
    };
    check();
    viewport = "1024x768"; resizes[0](); check();
    cleanup.forEach(fn => fn());
  }
});

test("Library label layout permits long text without shrinking the dot or remove control", async () => {
  const css = await readFile(new URL("../../packages/project-service-host/browser/next/z41-library.css", import.meta.url), "utf8");
  const prefix = "#next-side-panel [data-z41-card] ";
  const rules = new Map([...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}]+)\{([^{}]+)\}/gu)]
    .map(([, selector, declarations]) => [selector.trim(), declarations.trim()]));
  assert.match(rules.get(prefix + "[data-flabs]") ?? "", /min-width: 0;/u);
  const chip = rules.get(prefix + "[data-flab]") ?? "";
  for (const declaration of ["min-width: 0;", "max-width: 100%;", "height: auto;", "min-height: 22px;"]) {
    assert.ok(chip.includes(declaration), declaration);
  }
  assert.match(rules.get(prefix + "[data-flabfilter]") ?? "", /min-width: 0;/u);
  const text = rules.get(prefix + "[data-flabfilter],\n" + prefix + "[data-flabfilter] span") ?? "";
  assert.match(text, /white-space: normal;/u);
  assert.match(text, /overflow-wrap: anywhere;/u);
  assert.match(rules.get(prefix + "[data-flabrm]") ?? "", /flex-shrink: 0;/u);
});

test("the thumbnail's focus ring shows only on :focus-visible, not baked into the card at rest", async () => {
  const css = await readFile(new URL("../../packages/project-service-host/browser/next/z41-library.css", import.meta.url), "utf8");
  assert.match(css, /\[data-z41-card\] \[data-fthumb\] \{\s*outline: 3px none rgb\(231, 228, 221\);\s*outline-offset: 0;\s*\}/);
  assert.match(css, /\[data-z41-card\] \[data-fthumb\]:focus-visible \{\s*outline: 2px solid #c49b50;\s*outline-offset: 2px;\s*\}/);
});

test("Z41 scoped keyboard ring, visible Place and unavailable note stay modality-specific", async () => {
  const css = await readFile(new URL("../../packages/project-service-host/browser/next/z41-library.css", import.meta.url), "utf8");
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}]+)\{([^{}]+)\}/gu)]
    .map(([, selector, declarations]) => [selector.trim(), declarations.trim()]);
  const prefix = "#next-side-panel [data-z41-card] ";
  const keyboard = prefix + ":is([data-ftitle], [data-flabfilter], [data-flabrm], [data-flabadd], [data-fpill]):focus-visible";
  const place = prefix + "[data-fplace]:focus-visible";
  const note = prefix + "[data-z41-unwired]:is(:hover, :not([data-fthumb]):focus-visible)";
  const bySelector = new Map(rules);
  for (const selector of [keyboard, place, prefix + "[data-fthumb]:focus-visible"]) {
    assert.match(bySelector.get(selector) ?? "", /outline: 2px solid #c49b50;/u);
    assert.match(bySelector.get(selector) ?? "", /outline-offset: [12]px;/u);
  }
  assert.match(bySelector.get(prefix + "[data-fplace]") ?? "", /position: static;[\s\S]*height: 28px;[\s\S]*clip: auto;[\s\S]*overflow: visible;/u);
  assert.match(bySelector.get(prefix + "[data-fplace]") ?? "", /width: 158px;[\s\S]*min-width: 158px;[\s\S]*max-width: 158px;/u);
  assert.match(bySelector.get(note + "::after") ?? "", /content: "Not available yet";/u);
  assert.match(bySelector.get(note + "::after") ?? "", /pointer-events: none;/u);
  assert.deepEqual(rules.filter(([, body]) => /outline: 2px solid|content: "Not available yet"/u.test(body))
    .map(([selector]) => selector).sort(), [keyboard, place, prefix + "[data-fthumb]:focus-visible", note + "::after", "[data-fuselist] button:focus", prefix + "[data-fexp]:focus-visible", "#next-side-panel [data-flabpop] :is(button,input):focus-visible"].sort(),
  "no unconditional keyboard ring or unavailable tooltip");
});

test("Z41 resize assertion waits for the real asynchronous viewport transition, then checks every card", async () => {
  let settled = false;
  const expected = [{ id: c, title: "Harbor" }];
  let actualVariant = "1280x800";
  let layoutChecks = 0;
  let layoutErrors = [];
  let reads = 0;
  const next = { locator(selector) {
    if (selector === '[data-z41-card][data-df-variant="1280x800"]') return {
      first: () => ({ waitFor: async options => { assert.deepEqual(options, { state: "attached" }); settled = true; reads = 0; } }),
    };
    assert.equal(selector, "[data-z41-card]");
    return { evaluateAll: async () => {
      assert.ok(settled, "media-query change has not settled yet");
      if (++reads === 2) {
        layoutChecks++;
        return layoutErrors;
      }
      return expected.map(card => ({ ...card, variant: actualVariant, media: "unavailable", painted: "", owner: "Project footage", soundOnly: [["Place audio only", false]], stashSound: [["Add audio only to Stash", false]], inert: true, unsafe: false }));
    } };
  } };
  await seedCheck.resized({ next, viewport: "1280x800" }, { expected });
  assert.equal(layoutChecks, 1);
  layoutErrors = ["Harbor: summary overlaps footer"];
  await assert.rejects(seedCheck.resized({ next, viewport: "1280x800" }, { expected }), /Z41 date, summary and chip geometry/);
  assert.equal(layoutChecks, 2);
  actualVariant = "1024x768";
  await assert.rejects(seedCheck.resized({ next, viewport: "1280x800" }, { expected }), /deep-equal/);
  assert.equal(layoutChecks, 2, "stale card variant fails before geometry");
});

test("refresh only usage counts from saved document, never expand authorized catalog", async () => {
  const { refreshLibraryUses } = await import("../../packages/project-service-host/browser/next/z41-library-data.js");
  const catalog = { status: "available", projectId: a, cards: footageCatalogCards(a, [clip], savedLibraryUses(doc)) };
  const next = globalThis.structuredClone(doc);
  next.activeDraft.blocks.push(row(pin(a), "new"), row(pin(b, d), "other"));
  const refreshed = refreshLibraryUses(catalog, next);
  assert.deepEqual(refreshed.cards, [{ ...catalog.cards[0], scriptCount: 3 }]);
  assert.equal(catalog.cards[0].scriptCount, 2);
  assert.deepEqual(refreshLibraryUses(refreshed, doc), catalog);
  assert.equal(refreshLibraryUses(undefined, next), undefined);
});

test("preview wiring binds only actual card and leaves nested actions unwired", () => {
  const card = footageCatalogCards(a, [clip])[0];
  const root = renderFootageCard(document, "1280x800", card, labelColors([card]), true);
  assert.equal(ownedLibraryCard(root), card);
  root.setAttribute("data-z41-card", "tampered");
  assert.equal(ownedLibraryCard(root), card);
  assert.equal(ownedLibraryCard(new Node("div")), undefined);
  assert.equal(root.attrs.tabindex, "0");
  for (const node of walk(root).filter(n => n.tag === "button")) {
    const enabled = Object.hasOwn(node.attrs, "data-fthumb") || Object.hasOwn(node.attrs, "data-ftitle") || Object.hasOwn(node.attrs, "data-fplace") || Object.hasOwn(node.attrs, "data-flabadd") || Object.hasOwn(node.attrs, "data-flabrm");
    assert.equal(Object.hasOwn(node.attrs, "data-z41-unwired"), !enabled);
  }
});

test("imported footage renders durable plain-text mark at both sizes without origin navigation", () => {
  const [card] = footageCatalogCards(a,[clip]);
  for (const viewport of ["1280x800","1024x768"]) {
    const native = renderFootageCard(document, viewport, card);
    assert.equal(native.querySelector("[data-amark]"), null);
    const imported = renderFootageCard(document, viewport, { ...card, importMark: { text: "From <Project> · Dana Pell · 9 Aug 2025" } });
    const mark = imported.querySelector("[data-amark]");
    assert.equal(content(mark), "From <Project> · Dana Pell · 9 Aug 2025");
    assert.equal(mark.tag, "span");
    assert.equal(mark.attrs.href, undefined);
    assert.equal(imported.attrs["data-z41-card"], native.attrs["data-z41-card"]);
    // r3: the mark takes the place of who logged it and when.
    assert.equal(content(mark.parentElement ?? walk(imported).find(node => node.children?.includes(mark))), "2.2s · From <Project> · Dana Pell · 9 Aug 2025");
  }
});

test("opening the Library asks again for a missing cut; a resize redraw does not", () => {
  const list = new Node("div"), resizes = [], retries = [];
  mountLibraryFootage({ document, viewport: () => "1280x800", slots: new Map([["libraryFootage", list]]),
    savedProject: { project: { projectId: t }, libraryFootage: { status: "available", cards: footageCatalogCards(a, [clip]) },
      pictures: { loadClipPicture: (_, retry) => { retries.push(retry); return Promise.resolve(null); } } },
    defer() {}, onResize: fn => resizes.push(fn) });
  resizes[0]();
  assert.deepEqual(retries, [true, false]);
});
