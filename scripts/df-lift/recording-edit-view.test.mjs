import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmationCopy, editSummary, sentenceSpans, draftSpan, shotDate, markerCopy, createConfirmation, mountRecordingEditView } from "../../packages/project-service-host/browser/next/recording-edit-view.js";
import { createRecordingWarnings } from "../../packages/project-service-host/browser/next/recording-warning-preference.js";
import { createRecordingHold } from "../../packages/project-service-host/browser/next/recording-edit-hold-model.js";

const now = new Date(2026, 11, 27), touched = (date = "2026-11-14", effect = "changed") => ({effect, sentence:{shotOn:date}});
test("whole-word summaries and middle ellipsis keep direction of the edit", () => {
  assert.equal(editSummary({before:"The second day.",after:"The third day."}), "“second” → “third”");
  assert.equal(editSummary({before:"The day.",after:"The third day."}), "Adding “third”");
  assert.equal(editSummary({before:"The third day.",after:"The day."}), "Removing “third”");
  const long = editSummary({before:"one two three four five six seven eight nine ten eleven twelve",after:"new words at the end"}, 26);
  assert.match(long, /…/); assert.match(long, /→/); assert.match(long, /one/);
  assert.equal(editSummary({before:"The day.",after:"The  day."}), "");
});
test("dates are calendar dates, omitted for mixed or unknown dates, with specific removal wording", () => {
  assert.equal(shotDate("2026-11-14", now), "14 Nov");
  assert.match(confirmationCopy([touched()], now).detail, /14 Nov/);
  assert.match(confirmationCopy([touched(),touched(),touched()], now).detail, /all three switch/);
  assert.doesNotMatch(confirmationCopy([touched(),touched("2026-11-15")], now).detail, /were recorded on/);
  assert.doesNotMatch(confirmationCopy([touched(),touched(null)], now).detail, /were recorded on/);
  assert.deepEqual(confirmationCopy([touched(null,"removed")], now), {title:"Remove a recorded sentence?", detail:"The recording is kept."});
  assert.match(confirmationCopy([touched(),touched(null,"removed")], now).detail, /original recordings are kept/i);
  assert.match(markerCopy({availability:"offline"}), /offline/);
  assert.doesNotMatch(markerCopy({availability:"offline"}), /restore/i);
});
test("part one explains retained recordings without promising a compare or restore action", () => {
  for (const items of [[touched()], [touched(),touched()], [touched(null,"removed")], [touched(null,"removed"),touched(null,"removed")], [touched(),touched(null,"removed")]]) {
    const {detail}=confirmationCopy(items,now);
    assert.match(detail,/recordings? (is|are) kept/i);
    assert.doesNotMatch(detail,/compare|restore|put .* back|row menu|from the margin/i);
  }
  for (const availability of ["available","offline"]) {
    const copy=markerCopy({availability});
    assert.match(copy,/temporary voiceover/i);
    assert.doesNotMatch(copy,/compare|restore|click/i);
  }
});
test("recorded ranges exclude direction tokens and subsequent sentences, private splice extends the affected sentence", () => {
  const row = {text:"Hello [pause] there. Next.",tokens:[
    {id:"a",startOffset:0,endOffset:5}, {id:"dir",startOffset:6,endOffset:13,spoken:false},
    {id:"b",startOffset:14,endOffset:20}, {id:"c",startOffset:21,endOffset:26}]};
  assert.deepEqual(sentenceSpans(row,{startTokenId:"a",endTokenId:"b"}), [[0,5],[14,20]]);
  assert.deepEqual(sentenceSpans(row,{startTokenId:"a",endTokenId:"missing"}), []);
  assert.deepEqual(draftSpan([0,15],"The second day. Next.","The third day. Next."), [0,14]);
  assert.deepEqual(draftSpan([0,15],"The second day. Next.","The very second day. Next."), [0,20]);
});
function storageFixture() {
  const data = new Map(), listeners = new Set();
  return { data, listeners, view:{localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},
    addEventListener:(_,fn)=>listeners.add(fn), removeEventListener:(_,fn)=>listeners.delete(fn)} };
}
test("warning preference defaults on, is personal per verified account and project, and restores across opening", () => {
  const {view,data,listeners} = storageFixture();
  const a = createRecordingWarnings(view,"a","p"), b = createRecordingWarnings(view,"b","p"), c = createRecordingWarnings(view,"a","q"), unknown = createRecordingWarnings(view,undefined,"p");
  let changed=0; a.subscribe(()=>changed++);
  a.set(false); unknown.set(false);
  assert.deepEqual([a.enabled,b.enabled,c.enabled,unknown.enabled],[false,true,true,true]);
  const reopened = createRecordingWarnings(view,"a","p");
  assert.equal(reopened.enabled,false);
  const key=[...data.keys()][0]; for (const fn of listeners) fn({key,newValue:null});
  assert.equal(reopened.enabled,true); assert.equal(changed,2);
  a.set(true); assert.equal(data.size,0);
  for (const pref of [a,b,c,unknown,reopened]) pref.dispose();
  assert.equal(listeners.size,0);
});
test("warnings off still classifies the exact proposal and consumes only a current preview", async () => {
  const doc = {id:"d",activeDraft:{blocks:[{id:"r",type:"narration",text:"one",tokens:[]}]}};
  const base = {document:doc,projectId:"p",accessEpoch:1,revision:1,digest:"d",liveSequence:1};
  let committed=0, resolve;
  const controller = createRecordingHold({basis:()=>base,prepare:()=>new Promise(r=>resolve=r),commit:()=>{committed++;return {ok:true};},changed(){},warningsEnabled:()=>false});
  controller.edit({rowId:"r",before:"one",after:"two"},null);
  await Promise.resolve();
  assert.equal(committed,0);
  resolve({base,touched:[touched()]});
  await new Promise(r=>setImmediate(r));
  assert.equal(committed,1); assert.equal(controller.read(),null);
});
function fakeDocument() {
  const document = { activeElement:null, createElement(tag) {
    return {tag, children:[], attrs:{}, listeners:{}, style:{}, classList:{add(){},toggle(){}},
      setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]??null;},
      append(...children){for(const child of children){child.parentElement=this;this.children.push(child);}},
      remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(c=>c!==this);},
      contains(node){return this===node||this.children.some(c=>c.contains(node));},
      querySelectorAll(selector){return this.children.flatMap(c=>[...(selector.split(",").includes(c.tag)?[c]:[]),...c.querySelectorAll(selector)]);},
      focus(){document.activeElement=this;}, addEventListener(k,fn){this.listeners[k]=fn;},
      get textContent(){return (this.ownText??"")+this.children.map(c=>c.textContent).join("");},set textContent(v){this.ownText=v;},
      getBoundingClientRect(){return {left:20,right:220,top:100,bottom:120,width:200,height:20};},
      getContext(){return null;},clientWidth:200,clientLeft:0,clientTop:0,currentCSSZoom:1,
    };
  }, createTreeWalker(prose){let done=false;return {nextNode(){if(done)return null;done=true;return {data:prose.textContent};}};},
  createRange(){return {setStart(){},setEnd(){},getClientRects(){return [{left:20,right:80,top:100,bottom:120}];}};},
  getElementById(){return null;}, defaultView:{getComputedStyle:()=>({position:"static"}),ResizeObserver:class{observe(){} disconnect(){}},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},CustomEvent:class{}}};
  return document;
}
test("confirmation controls update without replacing focused controls or saving warning preference on refusal", async () => {
  const doc=fakeDocument(), calls=[]; let succeeds=false;
  const panel=createConfirmation(doc,{continueRecording:async(id,version)=>{calls.push([id,version]);return {ok:succeeds};},cancelRecording:()=>calls.push("cancel")},{personal:true,set:v=>calls.push(v)});
  const item={id:1,version:0,phase:"checking",draft:{before:"one",after:"two"}};
  const [cancel,proceed]=panel.root.querySelectorAll("button");
  proceed.focus(); panel.update(item);
  assert.equal(doc.activeElement,proceed);
  await proceed.listeners.click(); assert.deepEqual(calls,[]);
  panel.checkbox.checked=true;
  panel.update({...item,version:1,phase:"held",preview:{touched:[touched()]}});
  await proceed.listeners.click(); assert.deepEqual(calls,[[1,1]]);
  succeeds=true; panel.update({...item,version:2,phase:"held",preview:{touched:[touched()]}});
  await proceed.listeners.click(); assert.deepEqual(calls,[[1,1],[1,2],false]);
  cancel.listeners.click(); assert.equal(calls.at(-1),"cancel");
});
test("row adornments and confirmation are siblings, never editable text, and teardown removes them", () => {
  const document=fakeDocument(), root=document.createElement("div"), cell=document.createElement("div"), prose=document.createElement("div");
  const row={id:"r",text:"One.",tokens:[{id:"a",startOffset:0,endOffset:4}]};
  prose.textContent=row.text; root.append(cell);cell.append(prose);
  root.querySelector=selector=>selector.includes("data-prose")?prose:null;
  const priorCSS=globalThis.CSS;globalThis.CSS={escape:v=>v};
  const sentence={rowId:"r",state:"changed",readings:[{}],startTokenId:"a",endTokenId:"a",availability:"available"};
  const hold={id:1,version:0,phase:"held",draft:{rowId:"r",before:row.text,after:row.text},preview:{touched:[{sentence,effect:"changed"}]}};
  const state={document:{activeDraft:{blocks:[row]}},recordingHold:hold};
  let unsubscribed=0;
  try {
    const dispose=mountRecordingEditView({document,root,edits:{state:()=>state,subscribe:()=>()=>unsubscribed++},read:{sentencesFor:()=>[sentence],subscribe:()=>()=>unsubscribed++},saved:{}});
    assert.equal(prose.textContent,"One.");
    assert.equal(prose.children.length,0);
    assert.equal(cell.children.length,3);
    const marks=cell.children[1];
    assert.equal(marks.querySelectorAll("button").length,0);
    const marker=marks.children.find(child=>child.className==="recording-marker");
    assert.ok(marker);
    assert.equal(marker.getAttribute("role"),"img");
    assert.equal(marker.getAttribute("tabindex"),"0");
    assert.match(marker.getAttribute("aria-label"),/temporary voiceover/i);
    assert.doesNotMatch(marker.getAttribute("aria-label"),/compare|restore|click/i);
    assert.equal(marker.listeners.click,undefined);
    marker.focus();assert.equal(document.activeElement,marker);
    assert.match(marker.children[0].textContent,/original recording is kept/i);
    assert.match(cell.children[2].textContent,/Change a recorded sentence/);
    dispose();assert.deepEqual(cell.children,[prose]);assert.equal(unsubscribed,2);
  } finally {globalThis.CSS=priorCSS;}
});

test("row status decorations only use the exact checked receipt or unchanged row content", async () => {
  const {startRecordingRead} = await import("../../packages/project-service-host/browser/next/recording-read.js");
  const row={id:"r",type:"narration",text:"One.",tokens:[]}, other={id:"s",type:"narration",text:"Two.",tokens:[]};
  const doc={id:"d",activeDraft:{blocks:[row,other]}};
  const sentences=[{rowId:"r",state:"recorded"},{rowId:"s",state:"changed"}];
  const receipt={projectId:"p",script:{documentId:"d",revision:2,digest:"d2"},sentences,entries:[],sections:[]};
  const request=async()=>new Response(JSON.stringify(receipt));
  const read=startRecordingRead(request,"p"); await read.refresh();
  const state={document:doc,settled:true,revision:2,digest:"d2"};
  assert.deepEqual(read.sentencesFor({...state,digest:"other"}),[]);
  assert.deepEqual(read.sentencesFor(state),sentences);
  const rebuilt=structuredClone(doc);
  assert.deepEqual(read.sentencesFor({...state,document:rebuilt,settled:false}),sentences);
  const newer={...doc,activeDraft:{blocks:[{...row,text:"Edited."},{...other}]}};
  assert.deepEqual(read.sentencesFor({...state,document:newer,settled:false}),[sentences[1]]);
  await read.refresh(async()=>new Response(null,{status:403}));
  assert.deepEqual(read.sentencesFor(state),[]);
});
