import assert from "node:assert/strict";
import { test } from "node:test";
import { commentPanelView } from "../../packages/project-service-host/browser/next/z45-comments-model.js";
import { renderComments } from "../../packages/project-service-host/browser/next/z45-comments.js";
import { readProject } from "../../packages/project-service-host/browser/next/read-project.js";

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
    set tabIndex(value){this.setAttribute("tabindex",String(value));},
    get tabIndex(){return Number(this.attrs.tabindex);},
    querySelectorAll(tag){return this.children.flatMap(walk).filter(n=>n.tag===tag);}};
}
const walk = n => [n,...(n.children??[]).flatMap(walk)];
const doc = {createTextNode:text=>({textContent:text}),createElementNS:(_ns,tag)=>fakeNode(tag),createElement:fakeNode};
const all = roots => roots.flatMap(walk);
const text = roots => all(roots).map(n=>n.textContent??"").join(" ");

test("Z45 uses the Z40 header and real summary bindings and arbitrary counts, no active controls", () => {
  for (const viewport of ["1280x800","1024x768"]) {
    const view = commentPanelView(raw,head);
    const rendered = renderComments(doc,viewport,view);
    assert.equal(rendered[0].attrs["data-df-lift"],"z40-library-header");
    assert.equal(rendered[0].attrs["data-df-variant"],viewport);
    assert.equal(text([rendered[0].children[0]]).trim(),"Comments");
    const closes = all(rendered).filter(n=>n.attrs?.["data-cmt-side-close"]);
    assert.equal(closes.length,1);
    assert.equal(closes[0],rendered[0].querySelectorAll("button")[0]);
    assert.equal(closes[0].attrs.disabled,"");
    assert.equal(closes[0].attrs["aria-label"],"Close the sidebar. Drafts are kept.");
    assert.equal(closes[0].tabIndex,-1);
    assert.equal(text(closes).trim(),"✕");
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
  for (const mode of ["local","account"]) for (const includeCommentPanel of [false,true]) {
    const paths=[];
    const request=async(path,init)=>{
      paths.push(path); assert.equal(init.method,"GET"); assert.equal(init.credentials,"same-origin");
      if(path==="/authoring/account") return mode==="local"?Response.json({mode},{status:404}):Response.json({mode,csrfToken:"synthetic"});
      if(path.endsWith("/document")) return Response.json(head);
      if(path.endsWith("/comments")) {assert.equal(mode,"account");return Response.json(raw);}
      return Response.json({project:{projectId,title:"Synthetic"}});
    };
    const result=await readProject(projectId,"a".repeat(64),request,{includeCommentContext:true,includeCommentPanel});
    assert.equal(paths.filter(p=>p.endsWith("/comments")).length,mode==="account"?1:0);
    assert.doesNotMatch(JSON.stringify(result.commentView),/Saved message/);
    if (!includeCommentPanel) assert.equal(Object.hasOwn(result,"commentPanelView"),false);
    else if(mode==="local") assert.equal(result.commentPanelView,null);
    else assert.equal(result.commentPanelView.groups[0].items[0].snippet,"Saved message one");
  }
});
