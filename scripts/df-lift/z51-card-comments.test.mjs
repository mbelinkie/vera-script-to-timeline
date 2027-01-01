import assert from "node:assert/strict";
import {test} from "node:test";
import {cardAnchorFor, cardAnchorPayload, cardCommentEvidence, cardCommentThreads} from "../../packages/project-service-host/browser/next/z45-comments-model.js";
import {mountCardComments, renderedCardAnchor} from "../../packages/project-service-host/browser/next/z51-card-comments.js";
import {cardMenu} from "../../packages/project-service-host/browser/next/z51-visual-menus.js";
import {createCommentAccountCapability} from "../../packages/project-service-host/browser/next/comment-account-capability.js";
import {createRequest, newDiscussionView, takenTypes, reattachCards} from "../../packages/project-service-host/browser/next/z58-discussion-model.js";
import {postCreate} from "../../packages/project-service-host/browser/next/z58-discussion-state.js";
const projectId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";
const payload = payloadId => ({payloadId,kind:"visual",pictureKind:"image",displayName:"Harbor"});
const head = {projectId,revision:4,document:{projectId,activeDraft:{blocks:[
  {id:"words",type:"narration",text:"same words",tokens:[],primaryVisualSequence:{slots:[
    {kind:"content",id:"slot",payload:payload("p1")},{kind:"return",id:"return"}]},
    unattachedVisuals:[{slotId:"waiting",payload:payload("p2")}]},
  {id:"row",type:"visual_only",payload:payload("p3"),additionalVisuals:[{payload:payload("p4")}]},
]}}};
const anchor = (blockId,cardId) => ({kind:"card",blockId,cardId});
const thread = (id,a,options={}) => ({id,resolved:false,attachment:{anchor:a,status:"attached",tokens:[],quotedText:null},
  messages:[{id:id+"-message",actorId,body:"note"}],...options});
const view = {projectId,documentRevision:4,commentRevision:9,threads:[
  thread("one",anchor("words","slot")),thread("two",anchor("row","p3")),
  thread("other",anchor("row","p4")),thread("resolved",anchor("row","p3"),{resolved:true}),
  thread("wrong",anchor("row","row")),thread("stale",anchor("words","return")),
]};
test("exact card anchor uses slot for narration and payload for standalone, not the primary row occurrence",()=>{
  const d=head.document;
  for(const [row,occurrence,p,id] of [["words","slot","p1","slot"],["words","waiting","p2","waiting"],
    ["row","row","p3","p3"],["row","p3","p3","p3"],["row","p4","p4","p4"]]) {
    assert.deepEqual(cardAnchorFor(d,row,occurrence,p),anchor(row,id));
  }
  for(const [row,occurrence,p] of [["words","p1","p1"],["words","slot","p2"],["words","return","p1"],
    ["row","row","p4"],["row","other","p3"]]) assert.equal(cardAnchorFor(d,row,occurrence,p),null);
  const duplicate=structuredClone(d); duplicate.activeDraft.blocks[0].unattachedVisuals.push({slotId:"slot",payload:payload("other")});
  assert.equal(cardAnchorPayload(duplicate,anchor("words","slot")),undefined);
  const node={closest:()=>({getAttribute:()=>"row"}),hasAttribute:k=>k==="data-card-comment-id",
    getAttribute:k=>({"data-z31-placement":"row","data-z31-payload":"p3","data-card-comment-id":"p3"})[k]??null};
  assert.deepEqual(renderedCardAnchor(d,node),anchor("row","p3"));
  assert.equal(cardMenu({kind:"still",placement:"standalone",commentAnchor:anchor("row","p3")}).items.find(i=>i.action==="comment").label,"Comment");
});
test("only attached unresolved threads on the exact current card open from its marker",()=>{
  const evidence=cardCommentEvidence(view,head);
  assert.deepEqual(cardCommentThreads(evidence,head,anchor("words","slot")),["one"]);
  assert.deepEqual(cardCommentThreads(evidence,head,anchor("row","p3")),["two"]);
  assert.deepEqual(cardCommentThreads(evidence,head,anchor("row","p4")),["other"]);
  assert.deepEqual(cardCommentThreads(evidence,head,anchor("row","row")),[]);
  assert.deepEqual(cardCommentThreads(evidence,{...head,revision:5},anchor("row","p3")),[]);
  const gone=structuredClone(head); gone.document.activeDraft.blocks.pop();
  assert.deepEqual(cardCommentThreads(evidence,gone,anchor("row","p3")),[]);
  assert.equal(cardCommentEvidence({...view,projectId:"different"},head),null);
  assert.ok(!JSON.stringify([...evidence.threads]).includes("note"));
});
test("Viewer captures a real card without invented live text and stale/deleted/replaced anchors refuse",async()=>{
  const access={actorId,role:"viewer",membershipVersion:2,admissionGeneration:1};
  const calls=[];
  let fresh=access;
  const cap=createCommentAccountCapability({mode:"account",projectId,access,headers:{"X-VERA-CSRF":"synthetic"},
    request:async path=>{calls.push(path);return Response.json(fresh);},
    capture:async(_access,h,a)=>({projectId,documentRevision:h.revision,liveSequence:7,anchor:a})});
  const a=anchor("row","p3");
  const captured=await cap.capture(head,a);
  assert.deepEqual(captured,{projectId,documentRevision:4,liveSequence:7,anchor:a});
  assert.equal(calls.length,2);
  assert.equal(cap.canStatus,false);
  assert.equal(await cap.capture(head,anchor("row","row")),null);
  assert.equal(await cap.capture(head,anchor("words","return")),null);
  const next=structuredClone(head);next.revision++;
  assert.equal((await cap.recaptureCard(next,captured)).documentRevision,5);
  const narrated=await cap.capture(head,anchor("words","slot"));
  next.document.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload=payload("replacement");
  assert.equal(await cap.recaptureCard(next,narrated),null);
  next.document.activeDraft.blocks.pop();
  assert.equal(await cap.recaptureCard(next,captured),null);
  fresh={...access,membershipVersion:3};
  await assert.rejects(cap.capture(head,a),{status:403});
  assert.equal(cap.active,false);
  const archived=createCommentAccountCapability({mode:"account",projectId,access:{...access,archived:true},
    headers:{"X-VERA-CSRF":"synthetic"},request:()=>{throw Error("must not request");}});
  assert.equal(await archived.capture(head,a),null);
});
test("card create uses existing comment protocol, exact confirmation and type identity",async()=>{
  const a=anchor("words","waiting");
  const capture={projectId,documentRevision:4,liveSequence:7,anchor:a};
  const makeId=()=>crypto.randomUUID();
  const request=createRequest(view,capture," note ",makeId);
  assert.deepEqual(request.operation.anchorCapture,capture);
  assert.equal(Object.hasOwn(request.operation.anchorCapture,"liveText"),false);
  assert.equal(createRequest(view,{...capture,liveText:{quote:"fake"}},"note",makeId),null);
  assert.equal(newDiscussionView(capture,head).context,"Visual · Harbor");
  assert.deepEqual(takenTypes(view,head,anchor("row","p3")),["ordinary"]);
  let resultView;
  const cap={active:true,projectId,create:async input=>{
    const t=thread(input.operation.threadId,a);
    t.messages[0].id=input.operation.messageId;
    resultView={...view,commentRevision:10,threads:[...view.threads,t]};
    return {projectId,clientMutationId:input.clientMutationId,commentRevision:10,digest:"sha256:"+"a".repeat(64),duplicateDelivery:false};
  },read:async()=>resultView};
  const result=await postCreate({head,commentAccount:cap,commentDiscussions:{view}},capture,"note",{makeId});
  assert.equal(result.posted,true);
  assert.equal(result.threadId,resultView.threads.at(-1).id);
});

test("mounted Viewer markers route the exact saved thread and refresh on resolution", () => {
  class Control {
    constructor(attrs={}) { this.attrs=new Map(Object.entries(attrs)); this.textContent=""; }
    setAttribute(k,v) { this.attrs.set(k,v); }
    getAttribute(k) { return this.attrs.get(k)??null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    toggleAttribute(k,on) { if(on) this.setAttribute(k,""); else this.removeAttribute(k); }
    closest() { return this; }
  }
  const row = new Control({"data-rowid":"row"});
  const card = (id,occurrence) => {
    const node = new Control({"data-card-comment-id":id,"data-z31-placement":occurrence,"data-z31-payload":id});
    const controls=[];
    const header={querySelector:()=>null,lastElementChild:null,insertBefore:button=>controls.push(button)};
    node.closest=()=>row;
    node.querySelector=selector=>selector==='[data-df-node="0.0"]'?header:null;
    return {node,controls};
  };
  const a=card("p3","row"), b=card("p4","p4");
  const listeners=new Map();
  const addEventListener=(event,fn)=>listeners.set(event,fn);
  const removeEventListener=event=>listeners.delete(event);
  const root={ownerDocument:{createElement:()=>new Control()},querySelectorAll:()=>[a.node,b.node],
    contains:node=>node===a.node||node===b.node,addEventListener,removeEventListener};
  const frame={addEventListener,removeEventListener};
  const opened=[];
  let page={head,commentAccount:{active:true,canComment:true},cardCommentEvidence:cardCommentEvidence(view,head),
    openCommentThread:(id,options)=>opened.push([id,options.cardAnchor]),openComment:anchor=>opened.push(["create",anchor])};
  const dispose=mountCardComments({root,frame,saved:()=>page});
  const marker=entry=>entry.controls.find(c=>c.hasAttribute("data-cmt-marker"));
  const click=target=>listeners.get("click")({target,preventDefault(){},stopImmediatePropagation(){}});
  assert.equal(marker(a).textContent,"❝ 1");
  assert.equal(marker(b).textContent,"❝ 1");
  // r36 draws a Viewer the markers only: a comment is started from the ⋯, which a Viewer's card has not.
  assert.equal(a.controls.length,1);assert.equal(b.controls.length,1);
  click(marker(a));click(marker(b));
  assert.deepEqual(opened,[["two",anchor("row","p3")],["other",anchor("row","p4")]]);
  page={...page,commentDiscussions:{view:{...view,commentRevision:10,threads:view.threads.map(t=>t.id==="two"?{...t,resolved:true}:t)}}};
  listeners.get("vera-comments-changed")();
  assert.equal(marker(a).hasAttribute("data-z51-comment-hidden"),true);
  click(marker(a));
  assert.equal(opened.length,2);
  const gone=structuredClone(head);gone.document.activeDraft.blocks.pop();
  page={...page,head:gone};click(marker(b));
  assert.equal(opened.length,2);
  dispose();assert.equal(listeners.size,0);
});

test("a comment chip goes before the approximate-times note, which stays beside the spacer it sits in", () => {
  const item=(name,attrs={})=>({name,attrs:new Map(Object.entries(attrs)),
    setAttribute(k,v){this.attrs.set(k,v);},getAttribute(k){return this.attrs.get(k)??null;},hasAttribute(k){return this.attrs.has(k);},
    removeAttribute(k){this.attrs.delete(k);},toggleAttribute(k,on){on?this.attrs.set(k,""):this.attrs.delete(k);},textContent:""});
  for (const more of [true,false]) for (const note of [true,false]) {
    const kids=[item("label"),...(note?[item("note",{"data-approximate-times":""})]:[]),item("spacer"),...(more?[item("more",{"data-vmore":"row"})]:[])];
    for (const kid of kids) Object.defineProperty(kid,"previousElementSibling",{get:()=>kids[kids.indexOf(kid)-1]??null});
    const header={get lastElementChild(){return kids.at(-1);},querySelector:s=>s==="[data-vmore]"?kids.find(k=>k.name==="more")??null:null,
      insertBefore(chip,before){assert.ok(kids.includes(before));chip.name="chip";kids.splice(kids.indexOf(before),0,chip);}};
    const node=item("card",{"data-card-comment-id":"p3","data-z31-placement":"row","data-z31-payload":"p3"});
    node.closest=()=>item("row",{"data-rowid":"row"});
    node.querySelector=s=>s==='[data-df-node="0.0"]'?header:null;
    const page={head,commentAccount:{active:true,canComment:true},cardCommentEvidence:cardCommentEvidence(view,head)};
    const root={ownerDocument:{createElement:()=>item("new")},querySelectorAll:()=>[node],contains:n=>n===node,addEventListener(){},removeEventListener(){}};
    mountCardComments({root,frame:{addEventListener(){},removeEventListener(){}},saved:()=>page});
    assert.deepEqual(kids.map(k=>k.name),["label","chip",...(note?["note"]:[]),"spacer",...(more?["more"]:[])]);
  }
});

test("graphic discussions identify the saved event, not a payload, source, or neighboring card", () => {
  const next = structuredClone(head);
  const row = next.document.activeDraft.blocks[0];
  const graphic = {kind:"visual",pictureKind:"graphic",payloadId:"title-payload",displayName:"Lower third",
    source:{kind:"graphic_revision",graphicId:"template",revisionId:"revision"}};
  row.overlayEvents = [{id:"title",payload:graphic}, {id:"another",payload:{...graphic,payloadId:"another-payload"}},
    {id:"clip-overlay",payload:{...graphic,pictureKind:"clip"}}];
  const a = anchor("words","title");
  assert.deepEqual(reattachCards(next).filter(item => ["title","another","clip-overlay"].includes(item.anchor.cardId))
    .map(item => item.anchor.cardId),["title","another"]);
  assert.deepEqual(cardAnchorFor(next.document,"words","title","title-payload"),a);
  for (const id of ["title-payload","template","revision","another","clip-overlay"])
    assert.equal(cardAnchorFor(next.document,"words",id,"title-payload"),null);
  const nextView = {...view,threads:[thread("title-thread",a),thread("other-thread",anchor("words","another"))]};
  const evidence = cardCommentEvidence(nextView,next);
  assert.deepEqual(cardCommentThreads(evidence,next,a),["title-thread"]);
  assert.deepEqual(cardCommentThreads(evidence,next,anchor("words","another")),["other-thread"]);
  const capture = {projectId,documentRevision:4,liveSequence:7,anchor:a};
  assert.equal(newDiscussionView(capture,next).context,"Visual · Lower third");
  assert.deepEqual(createRequest(nextView,capture,"comment",()=>crypto.randomUUID()).operation.anchor,a);
  const node = {closest:()=>({getAttribute:()=>"words"}),hasAttribute:()=>false,
    getAttribute:k=>({"data-z33-card":"title","data-z33-payload":"title-payload"})[k]??null};
  assert.deepEqual(renderedCardAnchor(next.document,node),a);
  const ambiguous = structuredClone(next);
  ambiguous.document.activeDraft.blocks[0].primaryVisualSequence.slots.push({id:"title",kind:"return"});
  assert.equal(cardAnchorPayload(ambiguous.document,a),undefined);
  assert.equal(reattachCards(ambiguous).some(item=>item.anchor.cardId==="title"),false);
  row.overlayEvents.shift();
  assert.equal(cardAnchorPayload(next.document,a),undefined);
  assert.deepEqual(cardCommentThreads(evidence,next,a),[]);
  assert.deepEqual(cardCommentThreads(evidence,next,anchor("words","another")),["other-thread"]);
});
