import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { carrySplitOffsets, heldWords, commonShotDate, recordingFingerprint } from "../../packages/project-service-host/browser/next/recording-edit-hold-model.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { startRecordingRead } from "../../packages/project-service-host/browser/next/recording-read.js";

const projectId = "p", digest = "sha256:" + "1".repeat(64);
const row = (id, text) => ({ id, type: "narration", state: "active", text,
  tokens: [...text.matchAll(/\S+/gu)].map((m,i) => ({ id: id+i, startOffset: m.index, endOffset: m.index+m[0].length, value: m[0] })) });
const doc = (...blocks) => ({ id: "d", projectId, rowEditRevision: 0, activeDraft: { blocks } });
const before = "The second day.";
const touched = [{ sentence: { rowId: "r", text: before, shotOn: "2026-11-14" }, effect: "changed" }];
async function until(predicate) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await delay(5); }
  assert.fail("Expected state was never reached");
}
function serverFingerprint(value) {
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,x]) => [k,sorted(x)]));
    return v;
  }
  return "sha256:" + createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex");
}
function apply(document, command) {
  let blocks = document.activeDraft.blocks.slice(), index = blocks.findIndex(r => r.id === command.rowId);
  const prior = blocks[index];
  if (command.kind === "edit_narration_text") {
    const text = prior.text.slice(0, command.startOffset) + command.insertedText + prior.text.slice(command.endOffset);
    blocks[index] = row(prior.id, text);
  } else if (command.kind === "split_row") {
    const token = prior.tokens.find(t => t.id === command.at.beforeTokenId);
    const left = prior.text.slice(0, token.startOffset).trimEnd(), right = prior.text.slice(token.startOffset);
    blocks.splice(index,1,row(prior.id,left),row(command.newRowId,right));
  } else if (command.kind === "delete_rows") {
    blocks = blocks.filter(row => !command.rowIds.includes(row.id));
  } else throw Error("Unexpected command " + command.kind);
  return { ...document, rowEditRevision: document.rowEditRevision+1, activeDraft: { blocks } };
}
function fixture({ initial = doc(row("r", before), row("b", "Other row.")), classify = () => touched,
  retained = [], skip = false } = {}) {
  let document = initial, revision = 4, access = 1, writable = true, sequence = 10;
  const undo = [], redo = [], commits = [], requests = [], results = [];
  let writer, id = 0;
  const state = () => ({ writable, settled: true, revision, digest, liveSequence: sequence, save: "saved" });
  const head = () => ({ ...state(), document });
  const live = {
    state, document: () => document, recordingHead: head, accessEpoch: () => access,
    settledHead: async () => head(), labels: direction => (direction === "undo" ? undo : redo).map(x => ({label:x.entry.label})),
    applyRow: (doc, command) => ({ ok: true, document: apply(doc,command) }),
    relocate: () => null, rebase: () => null, sameSpoken: (a,b) => a.text.toLowerCase() === b.text.toLowerCase(),
    commit(base,next,entry,typing) {
      if (!writable || base !== document) return false;
      commits.push({base,next,entry,typing});
      undo.push({ document, entry }); redo.length = 0; document = next; revision++; sequence++;
      return true;
    },
    step(direction) {
      const from = direction === "undo" ? undo : redo, to = direction === "undo" ? redo : undo;
      const item = from.pop();
      if (!item) return {ok:false};
      to.push({document,entry:item.entry}); document = item.document; revision++; sequence++;
      return {ok:true,focus:direction === "undo" ? item.entry.focus : item.entry.reverseFocus};
    },
    close() {},
  };
  const request = async (path, init) => {
    assert.equal(path, "/authoring/projects/p/presenter-recordings/edit-preview");
    const body = JSON.parse(init.body), base = document;
    const next = body.commands.reduce(apply, base);
    const kept = structuredClone(next);
    for (const item of retained) {
      const row = kept.activeDraft.blocks.find(r => r.id === item.rowId);
      row.presenterRemoved = [...row.presenterRemoved ?? [],item.entry];
    }
    const answer = { projectId, script: body.script, proposalDigest: serverFingerprint(next),
      touched: classify(next), retainedRemovals: retained, retainedDigest: serverFingerprint(kept) };
    return await new Promise(resolve => requests.push({body, signal:init.signal, answer, resolve: (override = {}) =>
      resolve(new Response(JSON.stringify({...answer,...override}), { status: 200 }))}));
  };
  writer = createScriptWriter({projectId,head:head(),headers:{},live,request,recording:()=>({canSkip:()=>skip}),
    newId:()=> "id"+ ++id, onRecordingResult: result => results.push(result)});
  return { writer, initial, commits, requests, results, get document(){return document;},
    peer(next) { document = next; revision++; sequence++; writer.refresh(); },
    access(next) { writable = next; access++; writer.refresh(); } };
}

test("whole-word summary, common date, and only pasted separators survive private keystrokes", () => {
  assert.deepEqual(heldWords(before,"The third day."),{kind:"replacing",old:"second",next:"third"});
  assert.equal(commonShotDate(touched),"2026-11-14");
  assert.equal(commonShotDate([...touched,{sentence:{shotOn:null}}]),null);
  assert.deepEqual(carrySplitOffsets([5],{startOffset:0,endOffset:0,insertedText:"xx"},"xxhello\n\nthere"),[7]);
  assert.deepEqual(carrySplitOffsets([5],{startOffset:6,endOffset:7,insertedText:""},"hello\nthere"),[]);
});
test("private rapid typing ignores old previews and Continue commits once with exact undo and redo",async () => {
  const f=fixture(), w=f.writer;
  const initialFocus={rowId:"r",offset:4};
  assert.equal((await w.edit("r",before,"The th day.",{typing:true,caret:6,originalFocus:initialFocus})).held,true);
  await until(()=>f.requests.length===1);
  assert.equal(w.read().document,f.initial);
  assert.equal(w.read().undo.length,0);
  assert.equal(w.read().save,"saved");
  await w.edit("r","The th day.","The third day.",{typing:true,caret:9});
  await w.edit("r","The third day.","The third  day.",{typing:true,caret:10});
  f.requests[0].resolve(); // old response arrives after later keys
  await until(()=>f.requests.length===2);
  assert.equal(f.requests[0].signal.aborted,true);
  assert.equal(w.read().recordingHold.draft.after,"The third  day.");
  assert.equal(w.read().recordingHold.phase,"checking");
  assert.equal(f.commits.length,0);
  f.requests[1].resolve();
  await until(()=>w.read().recordingHold?.phase==="held");
  const {id,version}=w.read().recordingHold;
  assert.equal(w.continueRecording(id,version-1).ok,false);
  assert.equal(w.continueRecording(id,version).ok,true);
  assert.equal(w.continueRecording(id,version).ok,false);
  assert.equal(f.commits.length,1);
  assert.equal(f.document.activeDraft.blocks[0].text,"The third  day.");
  assert.deepEqual(f.commits[0].entry.focus,initialFocus);
  assert.equal(w.read().undo.length,1);
  assert.equal((await w.undo()).ok,true);
  assert.equal(f.document,f.initial);
  assert.equal((await w.redo()).ok,true);
  assert.equal(f.document.activeDraft.blocks[0].text,"The third  day.");
});
test("Cancel and a late reply never publish or alter Undo; returning to original text is no edit",async()=>{
  const f=fixture(),w=f.writer;
  await w.edit("r",before,"The new day.",{caret:7});
  await until(()=>f.requests.length===1);
  const cancelled=w.cancelRecording();
  assert.equal(cancelled.draft.after,"The new day.");
  f.requests[0].resolve();
  await delay(20);
  assert.equal(w.read().recordingHold,null);
  assert.equal(f.document,f.initial);
  assert.equal(f.commits.length,0);
  await w.edit("r",before,"The new day.");
  await w.edit("r","The new day.",before);
  await until(()=>w.read().recordingHold===null);
  assert.equal(f.commits.length,0);
  assert.equal(w.read().undo.length,0);
});
test("composition suspends old consent, keeps completed native text, and uses a new preview",async()=>{
  const f=fixture(),w=f.writer;
  await w.edit("r",before,"The th day.");
  await until(()=>f.requests.length===1);
  w.recordingComposition(true);
  f.requests[0].resolve();
  await delay(80);
  assert.equal(f.commits.length,0);
  assert.equal(w.read().recordingHold.phase,"checking");
  assert.equal(f.requests.length,1);
  await w.edit("r","The th day.","The 三 day.");
  w.recordingComposition(false);
  await until(()=>f.requests.length===2);
  f.requests[1].resolve();
  await until(()=>w.read().recordingHold?.phase==="held");
  const {id,version}=w.read().recordingHold;
  assert.equal(w.continueRecording(id,version).ok,true);
  assert.equal(f.document.activeDraft.blocks[0].text,"The 三 day.");
});
for (const change of ["peer", "access", "writable role change", "digest"]) {
  test("no stale commit after "+change+" changes",async()=>{
    const f=fixture(),w=f.writer;
    await w.edit("r",before,"The new day.");
    await until(()=>f.requests.length===1);
    if(change==="digest") f.requests[0].resolve({proposalDigest:"sha256:"+"9".repeat(64)});
    else {
      f.requests[0].resolve();
      await until(()=>w.read().recordingHold?.phase==="held");
      if(change==="peer") f.peer(doc(row("r","Their day."),row("b","Other row.")));
      else f.access(change === "writable role change");
    }
    await until(()=>w.read().recordingHold?.phase==="invalid");
    const {id,version,draft}=w.read().recordingHold;
    assert.equal(w.continueRecording(id,version).ok,false);
    assert.equal(draft.after,"The new day.");
    assert.equal(f.commits.length,0);
    w.cancelRecording();
    assert.equal(w.read().recordingHold,null);
  });
}
test("a peer editing another row keeps the private words but requires fresh consent on the new head", async () => {
  const f = fixture(), w = f.writer;
  await w.edit("r", before, "The new day.");
  await until(() => f.requests.length === 1);
  f.requests[0].resolve();
  await until(() => w.read().recordingHold?.phase === "held");
  const prior = w.read().recordingHold;
  f.peer(doc(structuredClone(f.initial.activeDraft.blocks[0]), row("b", "Peer changed this.")));
  assert.equal(w.continueRecording(prior.id, prior.version).ok, false);
  assert.equal(w.read().recordingHold.draft.after, "The new day.");
  await until(() => f.requests.length === 2);
  assert.equal(f.requests[1].body.script.revision, 5);
  f.requests[1].resolve();
  await until(() => w.read().recordingHold?.phase === "held");
  const next = w.read().recordingHold;
  assert.ok(next.version > prior.version);
  assert.equal(w.continueRecording(next.id, next.version).ok, true);
  assert.deepEqual(f.document.activeDraft.blocks.map(row => row.text), ["The new day.", "Peer changed this."]);
  assert.equal(f.commits.length, 1);
});
test("structural paste and more typing create only intended new rows in one commit",async()=>{
  const original="The second day.\n\nAlready a paragraph.";
  const f=fixture({initial:doc(row("r",original),row("b","Other row."))}), w=f.writer;
  await w.structural("r",{kind:"paste",startOffset:4,endOffset:10,blocks:["third","another"]});
  const draft=w.read().recordingHold.draft.after;
  await w.edit("r",draft,draft.replace("another","another new"),{caret:19});
  await until(()=>f.requests.length===1);
  assert.deepEqual(f.requests[0].body.commands.map(x=>x.kind),["edit_narration_text","split_row"]);
  f.requests[0].resolve();
  await until(()=>w.read().recordingHold?.phase==="held");
  const {id,version}=w.read().recordingHold;
  assert.equal(w.continueRecording(id,version).ok,true);
  assert.equal(f.commits.length,1);
  assert.equal(f.document.activeDraft.blocks.length,3);
  assert.match(f.document.activeDraft.blocks[1].text,/Already a paragraph\./);
});
test("exact unchosen removal evidence is included in the same commit; no extra history step",async()=>{
  const entry={id:"removal",text:before,readings:[],recordedEvidence:{tokenIds:["r0"],readings:[{readingId:"take",from:0,to:2}]}};
  const f=fixture({retained:[{rowId:"r",entry}]}),w=f.writer;
  await w.edit("r",before,"");
  await until(()=>f.requests.length===1);
  f.requests[0].resolve();
  await until(()=>w.read().recordingHold?.phase==="held");
  const {id,version}=w.read().recordingHold;
  assert.equal(w.continueRecording(id,version).ok,true);
  assert.deepEqual(f.document.activeDraft.blocks[0].presenterRemoved,[entry]);
  assert.equal(w.read().undo.length,1);
  await w.undo();
  assert.equal(f.document,f.initial);
});
test("a no-touch exact preview applies automatically; canonical changes and known unrecorded path do not preview",async()=>{
  const f=fixture({classify:()=>[]}),w=f.writer;
  await w.edit("r",before,before.toUpperCase());
  assert.equal(f.requests.length,0);
  assert.equal(f.commits.length,1);
  await w.edit("r",before.toUpperCase(),"The third day.");
  await until(()=>f.requests.length===1);
  f.requests[0].resolve();
  await until(()=>w.read().recordingHold===null);
  assert.equal(f.commits.length,2);
  const n=fixture({skip:true});
  await n.writer.edit("r",before,"The third day.");
  await n.writer.edit("r","The third day.","The third day!");
  assert.equal(n.requests.length,0);
  assert.equal(n.document.activeDraft.blocks[0].text,"The third day!");
});
test("dispose aborts in-flight preview without committing",async()=>{
  const f=fixture(),w=f.writer;
  await w.edit("r",before,"The new day.");
  await until(()=>f.requests.length===1);
  w.dispose();
  f.requests[0].resolve();
  await delay(20);
  assert.equal(f.requests[0].signal.aborted,true);
  assert.equal(w.read().recordingHold,null);
  assert.equal(f.commits.length,0);
});
test("fingerprint matches the service's canonical nested JSON ordering",async()=>{
  const data={z:[{b:2,a:3}],a:"日本語"};
  assert.equal(await recordingFingerprint(data),serverFingerprint(data));
  assert.equal(await recordingFingerprint({ ...data, liveHeadSequence: 8, liveStateVector: "AQ==", liveContentHash: digest }),
    serverFingerprint(data));
  assert.notEqual(await recordingFingerprint({ ...data, rowEditRevision: 1 }),serverFingerprint(data));
});
test("recording status keeps unchanged marks and lets only known unrecorded rows continue typing",async()=>{
  const document=doc(row("r",before),row("b","Other row."));
  const status={projectId,script:{documentId:"d",revision:4,digest},entries:[],sections:[],
    sentences:[{rowId:"r",state:"recorded"},{rowId:"b",state:"never_recorded"}],unreadableRowIds:[]};
  const read=startRecordingRead(async()=>new Response(JSON.stringify(status)),projectId);
  const state={document,revision:4,digest,settled:true};
  assert.equal(read.canSkip("b",state),false);
  await until(()=>read.status!==null);
  assert.equal(read.canSkip("r",state),false);
  assert.equal(read.canSkip("b",state),true);
  const changed={...state,document:doc(structuredClone(document.activeDraft.blocks[0]),row("b","Changed")),settled:false};
  assert.equal(read.canSkip("b",changed),true);
  assert.deepEqual(read.sentencesFor(changed),[status.sentences[0]]);
  const movedWord = row("b", "Other row.");
  movedWord.tokens[0] = { ...movedWord.tokens[0], id: document.activeDraft.blocks[0].tokens[0].id };
  assert.equal(read.canSkip("b",{...changed,document:doc(document.activeDraft.blocks[0],movedWord)}),false);
  assert.equal(read.canSkip("unknown",changed),false);
});
