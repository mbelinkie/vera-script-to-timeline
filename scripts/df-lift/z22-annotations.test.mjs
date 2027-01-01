import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createNarrationRow, locateWord, tokenAtPoint } from "../../packages/project-service-host/browser/next/narration-region.js";
import { mountAnnotations, primaryOrdinals } from "../../packages/project-service-host/browser/next/z22-annotations.js";
import { bracketEndpoints } from "../../packages/project-service-host/browser/next/z22-data.js";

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
  contains(node) { return !!node && (node === this || this.nodes.some(child => child.contains(node))); }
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
function fixture(trailing = "", role = "viewer", prepareRow = () => {}) {
  const {document} = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json",import.meta.url)));
  const row = document.activeDraft.blocks[0];
  row.text += trailing;
  prepareRow(row);
  document.activeDraft.blocks = [row];
  const root = new Node("div");
  const prose = createNarrationRow(dom,row,"1280x800",undefined,{viewer:!["producer","editor"].includes(role),editable:role==="editor"});
  root.append(prose);
  const tokens = row.tokens.slice(0,2).map(({id,value}) => ({id,value}));
  const thread = {id:"thread",resolved:false,attachment:{status:"attached",anchor:{kind:"text",blockId:row.id,
    startTokenId:tokens[0].id,endTokenId:tokens[1].id},tokens}};
  const head = {projectId:document.projectId,revision:1,document};
  const saved = {head,commentView:{projectId:head.projectId,documentRevision:1,commentRevision:1,threads:[thread]},headerContext:{role}};
  return {root,prose,row,saved};
}
test("writable brackets are already inert when inserted into the prose", () => {
  const { root, saved } = fixture("", "editor");
  const inserted = [];
  const insert = Node.prototype.insert;
  Node.prototype.insert = function (node, offset) {
    if (node.dataset.z22Cap) inserted.push(node.attrs.get("contenteditable"));
    return insert.call(this, node, offset);
  };
  try {
    mountAnnotations(root, saved, "1280x800", { writable: true }).dispose();
    assert.deepEqual(inserted, ["false", "false"]);
  } finally {
    Node.prototype.insert = insert;
  }
});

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
  assert.ok(caps.every(node => !node.attrs.has("contenteditable")));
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
// Camera base, visual child, camera return: the representative Viewer shape.
function cameraCutaway(row, pictureKind, relation = "cutaway") {
  const [base, child] = row.primaryVisualSequence.slots;
  [base.payload, child.payload] = [child.payload, {...base.payload,pictureKind}];
  if (relation === "sequential") {
    child.relation = {kind:"sequential"};
    row.primaryVisualSequence.slots.pop();
  }
}

test("Viewer clip cutaway keeps both saved endpoints but omits only its opening glyph",()=>{
  for (const role of ["viewer","researcher","editor","producer","unknown",null]) {
    const {root,prose,row,saved} = fixture("",role,row=>cameraCutaway(row,"clip"));
    const child = row.primaryVisualSequence.slots[1];
    const savedBefore = JSON.stringify(saved);
    const originalRuns = prose.children.flatMap(chunk=>chunk.children);
    const originalWords = row.tokens.map(token=>locateWord(prose,token.id).node);
    const expected = [{slotId:child.id,payloadId:child.payload.payloadId,startTokenIndex:1,
      endTokenIndexExclusive:2,startTokenId:row.tokens[1].id,lastTokenId:row.tokens[1].id}];
    assert.deepEqual(bracketEndpoints(row),expected);
    const mounted = mountAnnotations(root,saved,"1280x800");
    const caps = root.querySelectorAll("[data-z22-cap]");
    assert.deepEqual(caps.map(node=>[node.dataset.z22Cap,node.dataset.z22Slot,node.dataset.z22Token,node.dataset.z22Ordinal,node.dataset.z22Glyph]),
      [["start",child.id,row.tokens[1].id,"1",!["producer","editor"].includes(role)?"":"⟦1"],
       ["end",child.id,row.tokens[1].id,"1","1⟧"]],role);
    assert.ok(caps.every(node=>node.tag==="span" && !node.attrs.has("tabindex")));
    assert.equal(prose.textContent,row.text);
    assert.deepEqual(bracketEndpoints(row),expected);
    assert.equal(JSON.stringify(saved),savedBefore);
    assert.deepEqual(root.querySelectorAll("[data-w]").map(node=>node.dataset.w),row.tokens.slice(0,2).map(t=>t.id));
    mounted.resize("1024x768");
    assert.ok(caps.every(node=>node.dataset.dfVariant==="1024x768"));
    assert.deepEqual(caps.map(node=>node.dataset.z22Glyph),[!["producer","editor"].includes(role)?"":"⟦1","1⟧"]);
    mounted.dispose();
    assert.equal(root.querySelectorAll("[data-z22-cap]").length,0);
    assert.equal(root.querySelectorAll("[data-z22-highlight]").length,0);
    assert.deepEqual(prose.children.flatMap(chunk=>chunk.children),originalRuns);
    assert.deepEqual(row.tokens.map(token=>locateWord(prose,token.id).node),originalWords);
    assert.equal(prose.textContent,row.text);
    assert.equal(JSON.stringify(saved),savedBefore);
  }
});

test("Explicit sequential clips and non-clip cutaways keep both glyphs in every role",()=>{
  for (const role of ["viewer", "editor", "producer"]) for (const [pictureKind,relation] of [["clip","sequential"],["image","cutaway"],["graphic","cutaway"]]) {
    const {root,row,saved,prose} = fixture("",role,row=>cameraCutaway(row,pictureKind,relation));
    const slot = row.primaryVisualSequence.slots[1];
    const mounted = mountAnnotations(root,saved,"1280x800");
    assert.deepEqual(root.querySelectorAll("[data-z22-cap]").map(node=>[node.dataset.z22Slot,node.dataset.z22Glyph]),
      [[slot.id,"⟦1"],[slot.id,"1⟧"]],pictureKind+":"+relation);
    mounted.dispose();
    assert.equal(prose.textContent,row.text);
  }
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
  const undo = [];
  assert.equal(wordElement(prose,"1",undo)?.textContent,"thexyzre");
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

test("edited bracket endpoints retain their owned leaf and undo preserves text", async () => {
  const { locateWord, wordElement } = await import("../../packages/project-service-host/browser/next/narration-region.js");
  for (const edge of ["start", "end"]) {
    const {root,prose,saved} = fixture("", "editor");
    const mounted = mountAnnotations(root,saved,"1280x800");
    const id = root.querySelectorAll("[data-z22-cap]").find(cap => cap.dataset.z22Cap === edge).dataset.z22Token;
    const before = wordElement(prose,id);
    const {node,offset} = locateWord(prose,id);
    node.text = node.textContent.slice(0,offset+1) + "q" + node.textContent.slice(offset+1);
    const shown = prose.textContent;
    assert.equal(locateWord(prose,id),null);
    assert.equal(wordElement(prose,id),before,edge);
    mounted.dispose();
    assert.equal(prose.textContent,shown);
  }
});

test("a new word typed beside a bracket endpoint keeps the endpoint resolvable and hittable", async () => {
  const { wordElement } = await import("../../packages/project-service-host/browser/next/narration-region.js");
  for (const [edge,type] of [["start", word => "and " + word], ["end", word => word + " and"]]) {
    const {root,prose,saved} = fixture("", "editor");
    const mounted = mountAnnotations(root,saved,"1280x800");
    const id = root.querySelectorAll("[data-z22-cap]").find(cap => cap.dataset.z22Cap === edge).dataset.z22Token;
    const leaf = wordElement(prose,id);
    const node = leaf.children[0].nodes[0];
    const word = node.textContent;
    node.text = type(word);
    assert.equal(wordElement(prose,id),leaf,edge);
    checkHit(prose,node,node.textContent.indexOf(word)+1,id);
    mounted.dispose();
  }
});

function liveFixture() {
  const text = " 😀 Hi there Hi";
  const tokens = [...text.matchAll(/[a-z]+/giu)].map(({0:value,index},i) => ({
    id:String(i),value,startOffset:index,endOffset:index+value.length,spoken:true,
  }));
  return createNarrationRow(dom,{type:"narration",id:"live",text,tokens},"1280x800");
}

// Fixed synthetic rects expose exact live Range offsets, not CSS layout.
function checkHit(prose,node,offset,expected,{rangeAPI=false,x=offset*10+1,y=5,element=node.parentElement}={}) {
  dom.elementFromPoint = () => element;
  if (rangeAPI) dom.caretRangeFromPoint = () => ({startContainer:node,startOffset:offset});
  else dom.caretPositionFromPoint = () => ({offsetNode:node,offset});
  dom.createRange = () => {
    let start,end;
    return {
      setStart(n,at) { assert.equal(n,node); assert.ok(at>=0 && at<=n.textContent.length); start=at; },
      setEnd(n,at) { assert.equal(n,node); assert.ok(at>=start && at<=n.textContent.length); end=at; },
      getClientRects() { return [{left:start*10,right:end*10,top:0,bottom:10}]; },
    };
  };
  try { assert.equal(tokenAtPoint(prose,x,y),expected); }
  finally {
    delete dom.elementFromPoint;
    delete dom.caretRangeFromPoint;
    delete dom.caretPositionFromPoint;
    delete dom.createRange;
  }
}

test("live hit testing and materialization map edited word and shifted neighbors", async () => {
  const {locateWord,wordElement} = await import("../../packages/project-service-host/browser/next/narration-region.js");
  for (const [replacement,rangeAPI] of [["thexyzre",false],["thare",true],["thre",false]]) {
    const prose = liveFixture();
    const {node,offset} = locateWord(prose,"1");
    node.text = node.textContent.replace("there",replacement);
    const shown = prose.textContent;
    checkHit(prose,node,offset+2,"1",{rangeAPI});
    checkHit(prose,node,offset+replacement.length+1,"2",{rangeAPI});
    checkHit(prose,node,offset+replacement.length,undefined,{x:(offset+replacement.length)*10+5});
    checkHit(prose,node,offset+2,undefined,{y:15});
    assert.equal(locateWord(prose,"1"),null);
    const undo = [];
    const selection = {rangeCount:1,anchorNode:node,anchorOffset:offset+2,
      get isCollapsed() { throw Error("Selection.isCollapsed synchronously lays out dirty prose"); },
      getRangeAt(i) {
        assert.equal(i,0);
        return {collapsed:true,startContainer:this.anchorNode,startOffset:this.anchorOffset};
      },
      collapse(n,at) { this.anchorNode=n; this.anchorOffset=at; }};
    dom.getSelection = () => selection;
    try {
      const leaf = wordElement(prose,"1",undo);
      assert.equal(leaf?.textContent,replacement);
      assert.equal(selection.anchorNode.parentElement.parentElement,leaf);
      assert.equal(selection.anchorOffset,2);
      checkHit(prose,selection.anchorNode,2,"1");
      assert.equal(wordElement(prose,"2",undo)?.textContent,"Hi");
      while (undo.length) undo.pop()();
      assert.equal(selection.anchorNode,node);
      assert.equal(selection.anchorOffset,offset+2);
      assert.equal(prose.textContent,shown);
    } finally { delete dom.getSelection; }
  }
});

test("ambiguous, empty, replaced and foreign live words fail closed", async () => {
  const {locateWord,wordElement} = await import("../../packages/project-service-host/browser/next/narration-region.js");
  for (const edit of [" 😀 Hx thare Hi"," 😀 Hi th ere Hi"," 😀 Hi  Hi"]) {
    const prose = liveFixture();
    const {node,offset} = locateWord(prose,"1");
    node.text = edit;
    assert.equal(wordElement(prose,"1",[]),null);
    checkHit(prose,node,offset,undefined);
  }
  for (const corrupt of [
    (prose,leaf,node) => node.remove(),
    (prose,leaf,node) => { node.remove(); leaf.append(dom.createTextNode(node.textContent)); },
    (prose,leaf) => new Node("foreign").append(leaf.parentElement),
    (prose,leaf) => { leaf.dataset.w = "foreign"; },
    (prose,leaf,node) => { node.text = ""; },
    (prose,leaf,node) => { node.text = "two words"; },
  ]) {
    const prose = liveFixture();
    const leaf = wordElement(prose,"1",[]);
    const {node} = locateWord(prose,"1");
    corrupt(prose,leaf,node);
    assert.equal(wordElement(prose,"1",[]),null);
    checkHit(prose,node,0,undefined,{element:prose});
  }
});

test("materializing and undoing a word never collapse an unrelated or noncollapsed selection", async () => {
  const {wordElement} = await import("../../packages/project-service-host/browser/next/narration-region.js");
  for (const kind of ["empty","foreign","expanded"]) {
    const prose = liveFixture();
    const {node,offset} = locateWord(prose,"1");
    const foreign = dom.createTextNode("outside prose");
    const selection = {
      rangeCount:kind === "empty" ? 0 : 1,
      get isCollapsed() { throw Error("Selection.isCollapsed synchronously lays out dirty prose"); },
      getRangeAt(i) {
        assert.equal(kind === "empty",false);
        assert.equal(i,0);
        return {collapsed:kind !== "expanded",startContainer:kind === "foreign" ? foreign : node,startOffset:offset};
      },
      collapse() { assert.fail("must not move unrelated or expanded selection"); },
    };
    dom.getSelection = () => selection;
    try {
      const undo = [];
      const shown = prose.textContent;
      assert.equal(wordElement(prose,"1",undo).textContent,"there");
      while (undo.length) undo.pop()();
      assert.equal(prose.textContent,shown);
      assert.equal(locateWord(prose,"1").node,node);
    } finally { delete dom.getSelection; }
  }
});

test("#1857 unresolved Research cutaway keeps exact numbered caps for the entire row", () => {
  for (const role of ["producer", "editor", "viewer"]) {
    const {root, prose, row, saved} = fixture("", role, row => {
      const [base, child] = row.primaryVisualSequence.slots;
      child.payload = { ...base.payload, payloadId: "00000000-0000-4000-8000-000000009999",
        pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: "No verified media binding" },
        sourceUsage: null, researchClip: { researchProjectId: "00000000-0000-4000-8000-000000009997",
          clipId: "00000000-0000-4000-8000-000000009998" } };
      delete child.payload.frameBinding;
      delete child.payload.selectedSourceRange;
    });
    const [base, child] = row.primaryVisualSequence.slots;
    const before = JSON.stringify(saved);
    const mounted = mountAnnotations(root, saved, "1280x800");
    const caps = root.querySelectorAll("[data-z22-cap]");
    assert.deepEqual(caps.map(n => [n.dataset.z22Slot, n.dataset.z22Token, n.dataset.z22Glyph]),
      [[base.id, row.tokens[0].id, "⟦1"], [child.id, row.tokens[1].id, "⟦2"],
        [child.id, row.tokens[1].id, "2⟧"], [base.id, row.tokens[2].id, "1⟧"]]);
    assert.ok(caps.filter(n => n.dataset.z22Slot === child.id).every(n => n.dataset.dfFamily.includes("clip")));
    assert.equal(prose.textContent, row.text);
    mounted.resize("1024x768");
    assert.ok(caps.every(n => n.dataset.dfVariant === "1024x768"));
    mounted.dispose();
    assert.equal(JSON.stringify(saved), before);
    assert.equal(prose.textContent, row.text);
  }
});
