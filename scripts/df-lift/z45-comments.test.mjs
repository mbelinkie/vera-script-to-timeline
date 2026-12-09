import assert from "node:assert/strict";
import { test } from "node:test";
import { commentPanelView } from "../../packages/project-service-host/browser/next/z45-comments-model.js";
import { renderComments } from "../../packages/project-service-host/browser/next/z45-comments.js";
import { readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";

import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";
import annotations from "../../packages/project-service-host/browser/next/65-z22-annotations.region.js";
import comments from "../../packages/project-service-host/browser/next/96-z45-comments.region.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const blocks = [
  {id: "r1", type: "narration", text: "Saved words", tokens: [{id:"w1",startOffset:0,endOffset:5,value:"Saved"}], primaryVisualSequence:{slots:[{kind:"content",id:"card1"}]}},
  {id: "r2", type: "narration", text: "Other row", tokens: []},
];
const head = {projectId, revision: 4, digest: "sha256:" + "a".repeat(64), document: {projectId, schemaVersion:"script-document/v2", activeDraft:{blocks,supportingItems:[]}}};
function thread(id, anchor, {resolved=false,status="attached",tokens=[],quotedText=null}={}) {
  return {id, resolved, attachment:{anchor,status,tokens,quotedText}, messages:[{id:"message-"+id,actorId:"actor",body:"Saved message "+id,mentionActorIds:[]}], history:[{actorId:"private-replay"}]};
}
const threads = [thread("two",{kind:"block",blockId:"r2"}),
  thread("one",{kind:"text",blockId:"r1",startTokenId:"w1",endTokenId:"w1"},{tokens:[{id:"w1",value:"Saved"}],quotedText:"Saved"}),
  thread("missing-card",{kind:"card",blockId:"r1",cardId:"absent"}),
  thread("resolved",{kind:"block",blockId:"r1"},{resolved:true}),
  thread("stale",{kind:"block",blockId:"r1"},{status:"stale"}),
  thread("card",{kind:"card",blockId:"r1",cardId:"card1"}),
];
const raw = {projectId, documentRevision:4, commentRevision:6,threads};

test("Z45 projects exact saved comment context, orders current targets, and keeps inactive groups collapsed", () => {
  const original = structuredClone(raw);
  const view = commentPanelView(raw,head);
  assert.deepEqual(view.groups.map(g=>[g.key,g.count,g.items.map(i=>i.id)]),[["active",3,["one","card","two"]],["orph",2,[]],["res",1,[]]]);
  assert.equal(view.groups[0].items[0].target,"Words: Saved");
  assert.equal(view.groups[0].items[0].snippet,"Saved message one");
  assert.equal(view.groups[0].items[0].meta,"1 comment");
  assert.deepEqual(raw, original);
  assert.doesNotMatch(JSON.stringify(view), /private-replay|Saved message stale|Saved message resolved/);
  for (const invalid of [{...raw,projectId:"other"},{...raw,documentRevision:3},{...raw,threads:[threads[0],threads[0]]},{...raw,threads:[{...threads[0],messages:[]}]}]) assert.equal(commentPanelView(invalid,head),null);
  assert.equal(commentPanelView({...raw,threads:[]},head).groups[0].count,0);
});

function fakeNode(tag) {
  return {tag, attrs:{}, children:[], textContent:"", setAttribute(k,v){this.attrs[k]=v;}, append(...nodes){this.children.push(...nodes);},
    querySelectorAll(tag){return this.children.flatMap(walk).filter(n=>n.tag===tag);}};
}
const walk = n => [n,...(n.children??[]).flatMap(walk)];
const doc = {createTextNode:text=>({textContent:text}),createElementNS:(_ns,tag)=>fakeNode(tag),createElement:fakeNode};
const all = roots => roots.flatMap(walk);
const text = roots => all(roots).map(n=>n.textContent??"").join(" ");

test("Z45 instantiates both lifts from real summary bindings and arbitrary counts, no active controls", () => {
  for (const viewport of ["1280x800","1024x768"]) {
    const view = commentPanelView(raw,head);
    const rendered = renderComments(doc,viewport,view);
    assert.equal(rendered[0].attrs["data-df-variant"],viewport);
    assert.equal(rendered[1].attrs["data-df-variant"],viewport);
    assert.deepEqual(all(rendered).filter(n=>n.attrs?.["data-cmt-item"]).map(n=>n.attrs["data-cmt-item"]),["one","card","two"]);
    assert.match(text(rendered), /Saved message one/);
    assert.doesNotMatch(text(rendered), /Saved message stale/);
    for (const button of all(rendered).filter(n=>n.tag==="button")) {
      assert.equal(button.attrs.type,"button"); assert.equal(button.attrs["aria-disabled"],"true"); assert.equal(button.attrs.tabindex,"-1");
      assert.ok(Object.keys(button.attrs).every(k=>!/^on|^href$|^formaction$/u.test(k)));
    }
    assert.match(text(renderComments(doc,viewport,null)), /Comments unavailable/);
    assert.doesNotMatch(text(renderComments(doc,viewport,null)), /No active discussions/);
    assert.match(text(renderComments(doc,viewport,commentPanelView({...raw,threads:[]},head))), /No active discussions/);
  }
});

test("Z45 GET projection is explicit, authorized, same-revision and distinct from the evidence-only view", async () => {
  for (const mode of ["local","account"]) for (const selected of ["stash","comments","viewer-comments"]) {
    const paths=[];
    const actorId = "22222222-2222-4222-8222-222222222222";
    const request=async(path,init)=>{
      paths.push(path); assert.equal(init.method,"GET"); assert.equal(init.credentials,"same-origin");
      if(path==="/authoring/account") return mode==="local"?Response.json({mode},{status:404}):Response.json({mode,actorId,csrfToken:"synthetic"});
      if(path.endsWith("/access")) return Response.json({actorId,role:selected==="viewer-comments"?"viewer":"editor",membershipVersion:1});
      if(path.endsWith("/document")) return Response.json(head);
      if(path.endsWith("/comments")) {assert.equal(mode,"account");return Response.json(raw);}
      return Response.json({project:{projectId,title:"Synthetic"}});
    };
    const {savedProject: result, get}=await readProjectSession(projectId,"a".repeat(64),request,{includeHeaderContext:true});
    const runtime = createRegionRuntime({params:new URLSearchParams({ "z11-state":selected==="viewer-comments"?"comments":selected })}, [annotations, comments]);
    await runtime.readRegions(result,get);
    assert.equal(Object.hasOwn(result,"get"),false);
    assert.equal(Object.hasOwn(result,"pictureHeaders"),false);
    assert.equal(paths.filter(p=>p.endsWith("/comments")).length,mode==="account"?1:0);
    assert.doesNotMatch(JSON.stringify(result.commentView),/Saved message/);
    if(mode==="local") assert.equal(result.commentPanelView,null);
    else {
      assert.equal(result.commentPanelView.groups[0].count,3);
      if (selected === "comments") assert.equal(result.commentPanelView.groups[0].items[0].snippet,"Saved message one");
      else {
        assert.deepEqual(result.commentPanelView.groups[0].items,[]);
        assert.doesNotMatch(JSON.stringify(result),/Saved message|private-replay/);
      }
    }
  }
});
