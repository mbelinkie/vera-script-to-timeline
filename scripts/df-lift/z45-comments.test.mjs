/* global structuredClone, Response, URLSearchParams */
import assert from "node:assert/strict";
import { test } from "node:test";
import { commentPanelView, firstLast } from "../../packages/project-service-host/browser/next/z45-comments-model.js";
import { openableThreads } from "../../packages/project-service-host/browser/next/z58-discussion-model.js";
import { renderComments } from "../../packages/project-service-host/browser/next/z45-comments.js";
import { readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";

import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";
import annotations from "../../packages/project-service-host/browser/next/65-z22-annotations.region.js";
import comments from "../../packages/project-service-host/browser/next/96-z45-comments.region.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const long = "When the harbor bell sounded at dusk the keeper climbed the long stair again.";
const blocks = [
  {id: "r1", type: "narration", text: "Saved words", tokens: [{id:"w1",startOffset:0,endOffset:5,value:"Saved"}],
    primaryVisualSequence:{slots:[{kind:"content",id:"card1",payload:{payloadId:"p1",displayName:"Harbor caretaker"}}]}},
  {id: "r2", type: "narration", text: "Other row", tokens: []},
  {id: "r3", type: "narration", text: long, tokens: []},
];
const head = {projectId, revision: 4, digest: "sha256:" + "a".repeat(64), document: {projectId, schemaVersion:"script-document/v2", activeDraft:{blocks,supportingItems:[]}}};
function thread(id, anchor, {resolved=false,status="attached",tokens=[],quotedText=null,bodies=["Saved message "+id]}={}) {
  return {id, resolved, attachment:{anchor,status,tokens,quotedText},
    messages:bodies.map((body,index)=>({id:"message-"+id+index,actorId:"actor",body,mentionActorIds:[]})), history:[{actorId:"private-replay"}]};
}
const threads = [thread("two",{kind:"block",blockId:"r2"}),
  thread("one",{kind:"text",blockId:"r1",startTokenId:"w1",endTokenId:"w1"},{tokens:[{id:"w1",value:"Saved"}],quotedText:"Saved",bodies:["First","Second"]}),
  thread("missing-card",{kind:"card",blockId:"r1",cardId:"absent"}),
  thread("resolved",{kind:"block",blockId:"r1"},{resolved:true}),
  thread("stale",{kind:"block",blockId:"gone"},{status:"stale"}),
  thread("card",{kind:"card",blockId:"r1",cardId:"card1"}),
  thread("gap",{kind:"between_blocks",afterBlockId:"r2",beforeBlockId:"r3"}),
];
const raw = {projectId, documentRevision:4, commentRevision:6,threads};

test("Z45 names a row's words by their first and last words, as r36's r24FirstLast does", () => {
  assert.equal(firstLast("Saved words"), "Saved words");
  assert.equal(firstLast("[beat] one two, three four five six seven eight"), "one two, three four five six seven eight");
  assert.equal(firstLast(long), "When the harbor… climbed the long stair again.");
  assert.equal(firstLast("A b c, d e f g h i"), "A b c… e f g h i");
  assert.equal(firstLast("   "), "");
});

test("Z45 projects saved threads in r36's words, row order and kind order", () => {
  const original = structuredClone(raw);
  const view = commentPanelView(raw,head);
  assert.deepEqual(view.groups.map(g=>[g.key,g.count,g.items.map(i=>i.id)]),
    [["active",4,["one","card","two","gap"]],["orph",2,["missing-card","stale"]],["res",1,["resolved"]]]);
  const [one, card, two, gap] = view.groups[0].items;
  assert.deepEqual(one, {id:"one", target:"Words in “Saved words”", status:"", snippet:"“Saved”", meta:"2 comments",
    aria:"Words in “Saved words”. 2 comments."});
  assert.equal(card.target, "Visual · Harbor caretaker");
  assert.equal(card.snippet, "Saved message card");
  assert.equal(two.target, "Whole row · “Other row”");
  assert.equal(two.meta, "1 comment");
  assert.equal(gap.target, "Gap before “When the harbor… climbed the long stair again.”");
  const [missing, stale] = view.groups[1].items;
  assert.deepEqual([missing.target, missing.status], ["Visual · Removed visual", "Visual removed"]);
  assert.deepEqual([stale.target, stale.status], ["Whole row · “Removed row”", "Row deleted"]);
  assert.equal(stale.aria, "Whole row · “Removed row”. Row deleted. 1 comment.");
  assert.equal(view.groups[2].items[0].status, "");
  assert.deepEqual(raw, original);
  assert.doesNotMatch(JSON.stringify(view), /private-replay|actor/);
  for (const invalid of [{...raw,projectId:"other"},{...raw,documentRevision:3},{...raw,threads:[threads[0],threads[0]]},{...raw,threads:[{...threads[0],messages:[]}]}]) assert.equal(commentPanelView(invalid,head),null);
  assert.deepEqual(commentPanelView({...raw,threads:[]},head).groups.map(g=>[g.key,g.count]), [["active",0]]);
});

test("Z45 shortens long snippets and reports edited words", () => {
  const body = "x".repeat(120);
  const edited = thread("edited",{kind:"text",blockId:"r2",startTokenId:"w9",endTokenId:"w9"},{tokens:[{id:"w9",value:"Gone"}],quotedText:"Gone"});
  const view = commentPanelView({...raw,threads:[thread("long",{kind:"block",blockId:"r2"},{bodies:[body]}),edited]},head);
  assert.equal(view.groups[0].items[0].snippet, "x".repeat(108) + "…");
  // A cut never splits a surrogate pair.
  const emoji = commentPanelView({...raw,threads:[thread("emoji",{kind:"block",blockId:"r2"},{bodies:["x".repeat(107) + "😀".repeat(5)]})]},head);
  assert.equal(emoji.groups[0].items[0].snippet, "x".repeat(107) + "…");
  assert.deepEqual([view.groups[1].items[0].target, view.groups[1].items[0].status], ["Words in “Other row”", "Words edited"]);
});

function fakeNode(tag) {
  return {tag, attrs:{}, children:[], textContent:"", parent:null,
    setAttribute(k,v){this.attrs[k]=String(v);}, getAttribute(k){return this.attrs[k] ?? null;},
    hasAttribute(k){return k in this.attrs;}, removeAttribute(k){delete this.attrs[k];},
    append(...nodes){for (const n of nodes) n.parent=this; this.children.push(...nodes);},
    remove(){if (this.parent) this.parent.children=this.parent.children.filter(n=>n!==this);},
    get dataset(){return new Proxy({}, {set:(_t,k,v)=>{this.attrs["data-"+k.replace(/[A-Z]/g,c=>"-"+c.toLowerCase())]=String(v);return true;}});},
    querySelectorAll(sel){return this.children.flatMap(walk).filter(n=>sel==="button"?n.tag==="button":n.attrs&&sel.slice(1,-1) in n.attrs);}};
}
const walk = n => [n,...(n.children??[]).flatMap(walk)];
const doc = {createTextNode:text=>({textContent:text}),createElementNS:(_ns,tag)=>fakeNode(tag),createElement:fakeNode};
const all = roots => roots.flatMap(walk);
const text = roots => all(roots).map(n=>n.textContent??"").join(" ");
const items = roots => all(roots).filter(n=>n.attrs?.["data-cmt-item"]).map(n=>n.attrs["data-cmt-item"]);

test("Z45 renders r36's groups from real data; only Active is open until a group is expanded", () => {
  for (const viewport of ["1280x800","1024x768"]) {
    const view = commentPanelView(raw,head);
    const rendered = renderComments(doc,viewport,view);
    assert.equal(rendered[0].attrs["data-df-variant"],viewport);
    assert.equal(rendered[1].attrs["data-df-variant"],viewport);
    assert.deepEqual(items(rendered),["one","card","two","gap"]);
    assert.match(text(rendered), /Words in “Saved words”/);
    assert.match(text(rendered), /Orphaned comments/);
    const toggles = all(rendered).filter(n=>n.attrs?.["data-cmt-grp"]);
    assert.deepEqual(toggles.map(n=>[n.attrs["data-cmt-grp"], n.attrs["aria-expanded"]]), [["orph","false"],["res","false"]]);
    assert.ok(text(toggles).includes("▸"));
    const open = renderComments(doc,viewport,view,new Set(["orph"]));
    assert.deepEqual(items(open),["one","card","two","gap","missing-card","stale"]);
    const openToggle = all(open).find(n=>n.attrs?.["data-cmt-grp"]==="orph");
    assert.equal(openToggle.attrs["aria-expanded"],"true");
    assert.ok(text([openToggle]).includes("▾"));
    assert.match(text(open), /Visual removed/);
    for (const button of all(open).filter(n=>n.tag==="button")) {
      assert.equal(button.attrs.type,"button");
      assert.equal(button.attrs.tabindex, undefined, "every control stays focusable");
      assert.equal(button.attrs["aria-disabled"], undefined, "r36's accessible names and states, unchanged");
      assert.equal("data-z45-unwired" in button.attrs, !button.attrs["data-cmt-grp"] && !button.attrs["data-cmt-side-close"]);
      assert.ok(Object.keys(button.attrs).every(k=>!/^on|^href$|^formaction$/u.test(k)));
    }
    const discussions = renderComments(doc,viewport,view,new Set(["orph","res"]),openableThreads(raw,head));
    assert.equal(items(discussions).length, threads.length);
    assert.ok(all(discussions).filter(n=>n.attrs?.["data-cmt-item"]).every(n=>!("data-z45-unwired" in n.attrs)));
    assert.match(text(renderComments(doc,viewport,null)), /Comments unavailable/);
    assert.doesNotMatch(text(renderComments(doc,viewport,null)), /No active discussions/);
    const empty = renderComments(doc,viewport,commentPanelView({...raw,threads:[]},head));
    assert.match(text(empty), /^.*No active discussions\. Select words in a row, open a visual, or hover a row or the gap between rows to start one\./s);
    assert.deepEqual(items(empty), []);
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
    const runtime = createRegionRuntime({params:new URLSearchParams({ "panel":selected==="viewer-comments"?"comments":selected })}, [annotations, comments]);
    await runtime.readRegions(result,get);
    assert.equal(Object.hasOwn(result,"get"),false);
    assert.equal(Object.hasOwn(result,"pictureHeaders"),false);
    assert.equal(paths.filter(p=>p.endsWith("/comments")).length,mode==="account"?1:0);
    assert.doesNotMatch(JSON.stringify(result.commentView),/Saved message/);
    if (mode === "local") assert.equal(result.commentPanelView, null);
    else {
      assert.equal(result.commentPanelView.groups[0].count, 4);
      if (selected === "comments" || selected === "viewer-comments") {
        assert.deepEqual(result.commentPanelView, commentPanelView(raw, head));
        assert.equal(result.commentPanelView.groups[0].items[1].snippet, "Saved message card");
      } else {
        assert.ok(result.commentPanelView.groups.every(group => group.items.length === 0));
        assert.doesNotMatch(JSON.stringify(result), /Saved message|private-replay/);
      }
    }
  }
});

test("only the thread list needs the signed-in measurement browser", async () => {
  const { stateHook } = await import("./z45-comments.measure-state.mjs");
  const list = { id: "s03.dfz-z45-comments.comments" };
  assert.ok(stateHook.matches(list));
  assert.equal(stateHook.plan(list).signedIn, true);
  assert.ok(!stateHook.plan({ id: "s03.dfz-z45-comments.header" }).signedIn);
});

test("count-only approval cannot hide wrong, missing or extra metadata", async () => {
  const { stateHook } = await import("./z45-comments.measure-state.mjs");
  const plan = stateHook.plan({ id: "s03.dfz-z45-comments.comments" });
  const expected = [2,3,2,1,1,1,1,2].map(n => n === 1 ? "1 comment" : n + " comments");
  const check = values => plan.verify({ page: { locator: () => ({ allTextContents: async () => values }) } });
  await check(expected);
  for (const values of [[], expected.slice(1), [...expected, "1 comment"],
    expected.with(0, "3 comments"), expected.with(7, "2 comments · last @someone")]) {
    await assert.rejects(check(values));
  }
});

test("stashed text retains its words; deleted text and unnamed visuals use their actual labels", () => {
  const copy = structuredClone(head);
  const parked = copy.document.activeDraft.blocks.splice(2,1)[0];
  copy.document.stash = [{rows:[parked]}];
  const card = copy.document.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload;
  delete card.displayName; card.pictureKind = "clip";
  const view = commentPanelView({...raw,threads:[
    thread("parked",{kind:"text",blockId:parked.id,startTokenId:"x",endTokenId:"x"},{status:"stale"}),
    thread("deleted",{kind:"text",blockId:"gone",startTokenId:"x",endTokenId:"x"},{status:"stale"}),
    threads.find(t=>t.id==="card"),
  ]},copy);
  assert.equal(view.groups[0].items[0].target,"Visual · Footage");
  assert.equal(view.groups[1].items.find(i=>i.id==="parked").target,"Words in “When the harbor… climbed the long stair again.”");
  assert.equal(view.groups[1].items.find(i=>i.id==="deleted").target,"Words in “Removed row”");
});
