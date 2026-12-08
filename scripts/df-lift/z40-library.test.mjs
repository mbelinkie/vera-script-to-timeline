import assert from "node:assert/strict";
import { test } from "node:test";
import * as controls from "../../packages/project-service-host/browser/next/z40-library-controls-default.generated.js";
import * as header from "../../packages/project-service-host/browser/next/z40-library-header.generated.js";
import * as quotes from "../../packages/project-service-host/browser/next/z40-library-quotes-list.generated.js";
import * as footage from "../../packages/project-service-host/browser/next/z40-library-footage-list.generated.js";
import { renderLibraryControls, renderLibraryHeader, renderLibraryList } from "../../packages/project-service-host/browser/next/z40-library-controls.js";
import { shouldMountLibrary } from "../../packages/project-service-host/browser/next/z40-library.js";

const walk = node => node.children ? [node, ...node.children.flatMap(walk)] : [];
const content = node => node.text ?? node.children.map(content).join("");
const matches = (node, selector) => selector.startsWith("[")
  ? Object.hasOwn(node.attrs, selector.slice(1, -1)) : node.tag === selector;
const document = {
  createTextNode: text => ({ text }),
  createElementNS: (_, tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(child) { child.parentElement = this; this.children.push(child); },
    querySelectorAll(selector) { return walk(this).slice(1).filter(node => matches(node, selector)); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
  }),
};

test("Z40 both generated defaults bind only read-only static chrome", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const root = renderLibraryControls(document, viewport, controls);
    assert.equal(root.attrs["data-df-variant"], viewport);
    assert.deepEqual(root.querySelectorAll("[data-q30kind]").map(node => [node.attrs["data-q30kind"], content(node)]),
      [["all", "All"], ["footage", "Footage"], ["quotes", "Quotes"]]);
    assert.equal(root.querySelector("[data-q30kinds]").attrs.role, "radiogroup");
    assert.equal(root.querySelector("[data-fp-q]").type, "search");
    assert.equal(root.querySelector("[data-fp-shortcb]").type, "checkbox");
    assert.equal(root.querySelector("[data-fp-thumb]").type, "range");
    for (const tag of ["input", "select"]) {
      for (const node of root.querySelectorAll(tag)) assert.equal(node.attrs.disabled, "");
    }
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.attrs["aria-disabled"], "true");
      assert.equal(button.tabIndex, -1);
    }
    assert.deepEqual(root.querySelector("[data-fp-logger]").querySelectorAll("option").map(content), ["Any logger"]);
    assert.deepEqual(root.querySelector("[data-fp-label]").querySelectorAll("option").map(content), ["Any label"]);
    assert.deepEqual(root.querySelector("[data-fp-sort]").querySelectorAll("option").map(content), ["Newest logged first", "Oldest logged first", "Title A–Z"]);
    assert.equal(content(root.querySelector("[data-fp-count]")), "Library count unavailable");
    const title = renderLibraryHeader(document, viewport, header);
    assert.match(content(title), /Library/);
    assert.equal(title.querySelector("button").attrs["aria-disabled"], "true");
    for (const [template, label] of [[quotes, "Quotes"], [footage, "Project footage"]]) {
      const list = renderLibraryList(document, viewport, template, label);
      assert.equal(list.attrs["aria-label"], label);
      assert.equal(list.children.length, 0);
    }
  }
});

test("Z40 only mounts within an authorized saved project and respects the existing sidebar preview", () => {
  const ctx = (role, query = "") => ({ savedProject: { headerContext: { role } }, params: new URLSearchParams(query) });
  assert.equal(shouldMountLibrary({ params: new URLSearchParams() }), false);
  assert.equal(shouldMountLibrary(ctx("producer")), true);
  assert.equal(shouldMountLibrary(ctx("viewer")), true);
  assert.equal(shouldMountLibrary(ctx("producer", "z11-state=stash")), false);
  assert.equal(shouldMountLibrary(ctx("producer", "z11-state=comments")), false);
});
