import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createNarrationRow } from "../../packages/project-service-host/browser/next/narration-region.js";
import { mountAnnotations, primaryOrdinals } from "../../packages/project-service-host/browser/next/z22-annotations.js";

// Minimal DOM for identity, ownership and rollback. Real CSS and visibility
// are independently asserted by the seeded and authorized Chromium checks.
class Node {
  constructor(tag, text) {
    this.tag = tag; this.text = text; this.nodes = []; this.attrs = new Map(); this.ownerDocument = dom;
    const key = name => "data-" + name.replace(/[A-Z]/gu, char => "-" + char.toLowerCase());
    this.dataset = new Proxy({}, {
      get: (_, name) => this.attrs.get(key(name)),
      set: (_, name, value) => { this.attrs.set(key(name), value); return true; },
    });
  }
  get children() { return this.nodes.filter(node => node.tag !== "#text"); }
  get parentElement() { return this.parent ?? null; }
  get nextElementSibling() {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get attributes() { return [...this.attrs].map(([name,value]) => ({name,value})); }
  get textContent() { return this.text ?? this.nodes.map(node=>node.textContent).join(""); }
  set textContent(value) { this.text = value; }
  setAttribute(name,value) { this.attrs.set(name,value); }
  removeAttribute(name) { this.attrs.delete(name); }
  remove() {
    if (!this.parent) return;
    this.parent.nodes.splice(this.parent.nodes.indexOf(this),1);
    this.parent = undefined;
  }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  insert(node, offset) {
    const parent = this.parent;
    node.remove();
    parent.nodes.splice(parent.nodes.indexOf(this)+offset,0,node);
    node.parent = parent;
  }
  before(node) { this.insert(node,0); }
  after(node) { this.insert(node,1); }
  querySelectorAll(selector) {
    const attr = selector.slice(1,-1);
    return this.children.flatMap(node => [
      ...(node.attrs.has(attr) ? [node] : []), ...node.querySelectorAll(selector),
    ]);
  }
}
const dom = {
  createElement: tag => new Node(tag),
  createElementNS: (_,tag) => new Node(tag),
  createTextNode: text => new Node("#text",text),
};
function fixture(trailing = "") {
  const {document} = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json",import.meta.url)));
  const row = document.activeDraft.blocks[0];
  row.text += trailing;
  document.activeDraft.blocks = [row];
  const root = new Node("div");
  const prose = createNarrationRow(dom,row,"1280x800");
  root.append(prose);
  const tokens = row.tokens.slice(0,2).map(({id,value}) => ({id,value}));
  const thread = {id:"thread",resolved:false,attachment:{status:"attached",anchor:{kind:"text",blockId:row.id,
    startTokenId:tokens[0].id,endTokenId:tokens[1].id},tokens}};
  const head = {projectId:document.projectId,revision:1,document};
  const saved = {head,commentView:{projectId:head.projectId,documentRevision:1,commentRevision:1,threads:[thread]},headerContext:{role:"viewer"}};
  return {root,prose,row,saved};
}
test("binds exact tokens and saved slots, keeps original nodes and all intervening text, and reverses owned mounts",()=>{
  const {root,prose,row,saved} = fixture();
  const originalRuns = prose.children.flatMap(chunk=>chunk.children);
  const slot = row.primaryVisualSequence.slots[0];
  const original = prose.textContent;
  assert.deepEqual([...primaryOrdinals(row,saved.head.document)],[[slot.id,1]]);
  const mounted = mountAnnotations(root,saved,"1280x800");
  const words = root.querySelectorAll("[data-w]");
  const caps = root.querySelectorAll("[data-z22-cap]");
  assert.deepEqual(caps.map(node=>[node.dataset.z22Slot,node.dataset.z22Token,node.dataset.z22Glyph]),
    [[slot.id,row.tokens[0].id,"⟦1"],[slot.id,row.tokens.at(-1).id,"1⟧"]]);
  assert.ok(caps.every(node=>node.tag==="span"&&node.dataset.dfLift.endsWith("-viewer")));
  // r36 names the row by its words and the edge by its saved word.
  assert.deepEqual(caps.map(node=>node.attrs.get("aria-label")),
    ["“alpha beta gamma”, visual 1 starts on “alpha”.","“alpha beta gamma”, visual 1 ends on “gamma”."]);
  assert.equal(root.querySelectorAll("[data-z22-highlight]").map(node=>node.textContent).join(""),"alpha beta");
  // The row's last word has no saved trailing space; r36 still draws one before the
  // close bracket, so the word carries it as generated content, not text.
  assert.deepEqual(words.map(word=>word.dataset.z22Tail),[undefined,undefined,""]);
  assert.equal(prose.textContent,original);
  assert.deepEqual(root.querySelectorAll("[data-w]"),words);
  mounted.resize("1024x768");
  assert.ok(caps.every(node=>node.dataset.dfVariant==="1024x768"));
  assert.throws(()=>mountAnnotations(root,saved,"1280x800"),/already annotated/);
  mounted.dispose();
  mounted.dispose();
  assert.equal(root.querySelectorAll("[data-z22-cap]").length,0);
  assert.equal(root.querySelectorAll("[data-z22-highlight]").length,0);
  assert.equal(root.querySelectorAll("[data-z22-row]").length,0);
  assert.ok(words.every(word=>word.dataset.z22Tail===undefined));
  assert.equal(prose.textContent,original);
  assert.deepEqual(prose.children.flatMap(chunk=>chunk.children),originalRuns);
});
test("no mismatched comment revision is painted and malformed token identity fails closed",()=>{
  const {root,prose,row,saved} = fixture();
  saved.commentView.documentRevision++;
  const mounted = mountAnnotations(root,saved,"1280x800");
  assert.equal(root.querySelectorAll("[data-z22-highlight]").length,0);
  assert.equal(root.querySelectorAll("[data-z22-cap]").length,2);
  mounted.dispose();
  row.tokens[1].id="wrong";
  assert.throws(()=>mountAnnotations(root,saved,"1280x800"),/token mismatch/);
  assert.equal(root.querySelectorAll("[data-z22-row]").length,0);
  assert.equal(prose.textContent,row.text);
});
test("a close bracket follows its word's trailing space, as r36 draws “word ” then the bracket",()=>{
  const {root,row,saved} = fixture(" ");
  const last = row.tokens.at(-1);
  const mounted = mountAnnotations(root,saved,"1280x800");
  const close = root.querySelectorAll("[data-z22-cap]").find(node=>node.dataset.z22Cap==="end");
  assert.equal(close.dataset.z22Token,last.id);
  const word = root.querySelectorAll("[data-w]").at(-1);
  assert.equal(word.nextElementSibling.textContent," ");
  assert.equal(word.nextElementSibling.nextElementSibling,close);
  assert.equal(word.dataset.z22Tail,undefined);
  // r36 keeps a bracket and its word on one line (wrapStyle nowrap).
  const wrappers = root.querySelectorAll("[data-z22-cap]").map(node=>node.parentElement);
  assert.ok(wrappers.every(wrapper=>wrapper.dataset.z22Nowrap===""&&wrapper.querySelectorAll("[data-w]").length===1));
  mounted.dispose();
  assert.equal(word.nextElementSibling.nextElementSibling,null);
  assert.ok(wrappers.every(wrapper=>wrapper.dataset.z22Nowrap===undefined));
});
test("the start bracket of a visual that follows one of its type carries r36's 4px join",()=>{
  const {document} = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json",import.meta.url)));
  const row = document.activeDraft.blocks[0];
  document.activeDraft.blocks = [row];
  const [root, camera] = row.primaryVisualSequence.slots;
  const second = {...root,id:"00000000-0000-4000-8000-000000000101",relation:{kind:"sequential"},
    boundaryBefore:{...camera.boundaryBefore},payload:{...root.payload,payloadId:"00000000-0000-4000-8000-000000000201"}};
  row.primaryVisualSequence.slots = [root, second];
  const parent = new Node("div");
  parent.append(createNarrationRow(dom,row,"1280x800"));
  const mounted = mountAnnotations(parent,{head:{projectId:document.projectId,revision:1,document},commentView:null,headerContext:{role:"editor"}},"1280x800");
  const starts = parent.querySelectorAll("[data-z22-cap]").filter(node=>node.dataset.z22Cap==="start");
  assert.deepEqual(starts.map(node=>[node.dataset.z22Slot,node.dataset.z22Join]),[[root.id,undefined],[second.id,""]]);
  mounted.dispose();
});

test("saved UTF-16 offsets locate every word across leading gaps, directions and merged camera runs", async () => {
  const { locateWord } = await import("../../packages/project-service-host/browser/next/narration-region.js");
  const text = " 😀 Hi Hi [hold still] last";
  const tokens = [...text.matchAll(/[a-z]+/giu)].map(({0:value,index},i) => ({
    id:String(i), value, startOffset:index, endOffset:index+value.length, spoken:i!==2 && i!==3,
  }));
  const row = { type:"narration", id:"row", text, tokens };
  const { narrationRuns } = await import("../../packages/project-service-host/browser/next/narration-data.js");
  const runs = narrationRuns(row,new Set(["0","1"]));
  const prose = createNarrationRow(dom,row,"1280x800",undefined,{runs});
  assert.equal(prose.textContent,text);
  assert.equal(prose.querySelectorAll("[data-w]").length,0);
  const points = tokens.map(token=>locateWord(prose,token.id));
  assert.equal(points[0].node,points[1].node);
  assert.equal(points[2].node,points[3].node);
  assert.deepEqual(points.map(({node,offset},i)=>node.textContent.slice(offset,offset+tokens[i].value.length)),
    tokens.map(token=>token.value));
  assert.equal(points[0].offset,4);
});

test("token identity, offsets and order must still agree with the rendered snapshot",()=>{
  for (const corrupt of [tokens=>tokens.reverse(), tokens=>tokens.pop(), tokens=>tokens[0].startOffset++,
    tokens=>tokens[1].id=tokens[0].id, tokens=>tokens[0].value="wrong"]) {
    const {root,row,saved} = fixture();
    corrupt(row.tokens);
    assert.throws(()=>mountAnnotations(root,saved,"1280x800"),/saved token mismatch/);
    assert.equal(root.querySelectorAll("[data-z22-cap]").length,0);
  }
});

test("typing in a run keeps the words before and after the typed stretch reachable by offset", async () => {
  const { locateWord, wordElement } = await import("../../packages/project-service-host/browser/next/narration-region.js");
  const { narrationRuns } = await import("../../packages/project-service-host/browser/next/narration-data.js");
  const text = " 😀 Hi there Hi [hold still] last";
  const tokens = [...text.matchAll(/[a-z]+/giu)].map(({0:value,index},i) => ({
    id:String(i), value, startOffset:index, endOffset:index+value.length, spoken:i!==3 && i!==4,
  }));
  const row = { type:"narration", id:"row", text, tokens };
  const prose = createNarrationRow(dom,row,"1280x800",undefined,{runs:narrationRuns(row,new Set(["0","1","2"]))});
  const run = locateWord(prose,"0").node;
  assert.equal(run,locateWord(prose,"2").node);
  assert.notEqual(run,locateWord(prose,"5").node);
  // DF-50 edits the text node in place and redraws only when focus leaves:
  // "there" becomes "thexyzre".
  const original = run.textContent;
  const at = run.textContent.indexOf("there") + 3;
  run.text = run.textContent.slice(0,at) + "xyz" + run.textContent.slice(at);
  const shown = prose.textContent;
  assert.equal(locateWord(prose,"1"),null);
  assert.equal(wordElement(prose,"1",[]),null);
  const undo = [];
  assert.equal(wordElement(prose,"0",undo)?.textContent,"Hi");
  assert.equal(wordElement(prose,"2",undo)?.textContent,"Hi");
  assert.equal(wordElement(prose,"5",undo)?.textContent,"last");
  assert.equal(prose.textContent,shown);
  while (undo.length) undo.pop()();
  assert.equal(prose.textContent,shown);
  assert.equal(locateWord(prose,"2").node,run);
  // Letters typed right after a word (before its space): the word and the words after it still split.
  // (One typed stretch per run until focus leaves; start again from the saved run.)
  const end = original.lastIndexOf("Hi") + 2;
  run.text = original.slice(0,end) + "qq" + original.slice(end);
  assert.equal(locateWord(prose,"1")?.offset,original.indexOf("there"));
  const typed = prose.textContent;
  assert.equal(wordElement(prose,"2",undo)?.textContent,"Hi");
  assert.equal(wordElement(prose,"5",undo)?.textContent,"last");
  assert.equal(prose.textContent,typed);
  while (undo.length) undo.pop()();
  assert.equal(prose.textContent,typed);
});
