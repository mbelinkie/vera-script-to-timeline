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
  get attributes() { return [...this.attrs].map(([name,value]) => ({name,value})); }
  get textContent() { return this.text ?? this.nodes.map(node=>node.textContent).join(""); }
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
function fixture() {
  const {document} = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json",import.meta.url)));
  const row = document.activeDraft.blocks[0];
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
  const words = root.querySelectorAll("[data-w]");
  const slot = row.primaryVisualSequence.slots[0];
  const original = prose.textContent;
  assert.deepEqual([...primaryOrdinals(row,saved.head.document)],[[slot.id,1]]);
  const mounted = mountAnnotations(root,saved,"1280x800");
  const caps = root.querySelectorAll("[data-z22-cap]");
  assert.deepEqual(caps.map(node=>[node.dataset.z22Slot,node.dataset.z22Token,node.dataset.z22Glyph]),
    [[slot.id,row.tokens[0].id,"⟦1"],[slot.id,row.tokens.at(-1).id,"1⟧"]]);
  assert.ok(caps.every(node=>node.tag==="span"&&node.dataset.dfLift.endsWith("-viewer")));
  assert.equal(root.querySelectorAll("[data-z22-highlight]").map(node=>node.textContent).join(""),"alpha beta");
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
  assert.equal(prose.textContent,original);
  assert.deepEqual(root.querySelectorAll("[data-w]"),words);
});
test("no mismatched comment revision is painted and malformed token identity fails closed",()=>{
  const {root,prose,row,saved} = fixture();
  saved.commentView.documentRevision++;
  const mounted = mountAnnotations(root,saved,"1280x800");
  assert.equal(root.querySelectorAll("[data-z22-highlight]").length,0);
  assert.equal(root.querySelectorAll("[data-z22-cap]").length,2);
  mounted.dispose();
  root.querySelectorAll("[data-w]")[1].dataset.w="wrong";
  assert.throws(()=>mountAnnotations(root,saved,"1280x800"),/token mismatch/);
  assert.equal(root.querySelectorAll("[data-z22-row]").length,0);
  assert.equal(prose.textContent,row.text);
});
