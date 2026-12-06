import assert from "node:assert/strict";
import { test } from "node:test";
import { mountHeaderShell } from "../../packages/project-service-host/browser/next/header-shell.js";
import { variants } from "../../packages/project-service-host/browser/next/z10-header-shell.generated.js";

class Node {
  constructor(tag, id) { this.tag = tag; this.id = id; this.children = []; this.attrs = {}; }
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1]; }
  setAttribute(key, value) { this.attrs[key] = value; }
  insertBefore(node, sibling) {
    node.remove();
    this.children.splice(sibling ? this.children.indexOf(sibling) : this.children.length, 0, node);
    node.parentNode = this;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  before(node) { this.parentNode.insertBefore(node, this); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = undefined;
  }
}

test("both locked shallow nav variants have identical binding shape and no row content", () => {
  assert.deepEqual(variants["1280x800"].tree, variants["1024x768"].tree);
  for (const variant of Object.values(variants)) {
    assert.equal(variant.tree.tag, "div");
    assert.deepEqual(variant.tree.children, []);
    assert.deepEqual(variant.slots.map(slot => slot.key), ["0:data-product-nav"]);
  }
});

test("header shell composes stable prepared anchors, changes variant, and restores idle order on cleanup", () => {
  const frame = new Node("main");
  const header = new Node("div", "next-z10-header");
  const status = new Node("p", "next-status");
  const row2 = new Node("div", "next-z11-row2");
  const narration = new Node("section", "next-narration");
  frame.append(header, status, row2, narration);
  let viewport = "1280x800", resize;
  const disposals = [];
  const slots = new Map([["header", header], ["row2", row2]]);
  const ctx = {
    frame, document: { createElementNS: (_namespace, tag) => new Node(tag) },
    requireSlot: name => slots.get(name),
    viewport: () => viewport,
    defer: fn => disposals.push(fn),
    onResize: fn => { resize = fn; disposals.push(() => { resize = undefined; }); },
  };
  const shell = mountHeaderShell(ctx);
  assert.deepEqual(frame.children, [shell, status, narration]);
  assert.deepEqual(shell.children, [header, row2]);
  assert.equal(shell.attrs["data-product-nav"], "1");
  assert.equal(shell.attrs["data-df-variant"], viewport);
  viewport = "1024x768";
  resize();
  assert.equal(shell.attrs["data-df-variant"], viewport);
  assert.deepEqual(shell.children, [header, row2]);
  viewport = "1280x800";
  resize();
  assert.equal(shell.attrs["data-df-variant"], viewport);
  while (disposals.length) disposals.pop()();
  assert.deepEqual(frame.children, [header, status, row2, narration]);
  assert.equal(resize, undefined);
  assert.equal(shell.parentNode, undefined);
  assert.deepEqual(shell.children, []);
});
