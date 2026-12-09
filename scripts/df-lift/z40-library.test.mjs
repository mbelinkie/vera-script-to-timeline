import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { familyMembers, generatedFiles, readManifests } from "./regenerate.mjs";
import libraryRegion from "../../packages/project-service-host/browser/next/96-z40-library.region.js";
import commentsRegion from "../../packages/project-service-host/browser/next/96-z45-comments.region.js";
import stashRegion from "../../packages/project-service-host/browser/next/98-z44-stash.region.js";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";
import * as controls from "../../packages/project-service-host/browser/next/z40-library-controls-default.generated.js";
import * as quotes from "../../packages/project-service-host/browser/next/z40-library-quotes-list.generated.js";
import * as footage from "../../packages/project-service-host/browser/next/z40-library-footage-list.generated.js";
import { renderLibraryControls, renderSidePanelHeader, renderLibraryList } from "../../packages/project-service-host/browser/next/z40-library-controls.js";
import { mountLibrary, shouldMountLibrary } from "../../packages/project-service-host/browser/next/z40-library.js";
import { stateHook } from "./z40-library.measure-state.mjs";

const walk = node => node.children ? [node, ...node.children.flatMap(walk)] : [];
const content = node => node.text ?? node.children.map(content).join("");
const matches = (node, selector) => selector.startsWith("[")
  ? Object.hasOwn(node.attrs, selector.slice(1, -1)) : node.tag === selector;
const document = {
  createTextNode: text => ({ text }),
  createElementNS: (_, tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
    get parentNode() { return this.parentElement; },
    append(...nodes) { for (const node of nodes) this.insertBefore(node, null); },
    insertBefore(node, reference) {
      if (node.parentElement) node.parentElement.children.splice(node.parentElement.children.indexOf(node), 1);
      node.parentElement = this;
      this.children.splice(reference ? this.children.indexOf(reference) : this.children.length, 0, node);
    },
    remove() {
      if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
      this.parentElement = undefined;
    },
    replaceWith(node) { this.parentElement.insertBefore(node, this); this.remove(); },
    querySelectorAll(selector) {
      return walk(this).slice(1).filter(node => selector.split(", ").some(part => matches(node, part)));
    },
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
    assert.equal(root.querySelector("[data-fp-q]").value, "");
    const checkbox = root.querySelector("[data-fp-shortcb]");
    assert.equal(checkbox.type, "checkbox");
    assert.equal(checkbox.checked, false);
    assert.match(content(root.querySelector("[data-fp-short]")), /read-only draft/);
    const slider = root.querySelector("[data-fp-thumb]");
    assert.deepEqual([slider.type, slider.min, slider.max, slider.step, slider.value], ["range", "0", "100", "5", "40"]);
    for (const key of ["data-q30kind", "data-fp-use"]) {
      assert.deepEqual(root.querySelectorAll("[" + key + "]").map(node =>
        [node.attrs[key], node.attrs["aria-checked"]]),
      (key === "data-q30kind" ? ["all", "footage", "quotes"] : ["all", "unused", "used"])
        .map(value => [value, String(value === "all")]));
    }
    assert.equal(root.querySelector("[data-fp-use]").parentElement.attrs.role, "radiogroup");
    for (const tag of ["input", "select"]) {
      for (const node of root.querySelectorAll(tag)) assert.equal(node.attrs.disabled, "");
    }
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.attrs["aria-disabled"], "true");
      assert.equal(button.attrs.disabled, "");
      assert.equal(button.tabIndex, -1);
    }
    assert.deepEqual(root.querySelector("[data-fp-logger]").querySelectorAll("option").map(content), ["Any logger"]);
    assert.deepEqual(root.querySelector("[data-fp-label]").querySelectorAll("option").map(content), ["Any label"]);
    assert.deepEqual(root.querySelector("[data-fp-sort]").querySelectorAll("option").map(content), ["Newest logged first", "Oldest logged first", "Title A–Z"]);
    for (const [key, value] of [["data-fp-logger", ""], ["data-fp-label", ""], ["data-fp-sort", "new"]]) {
      assert.equal(root.querySelector("[" + key + "]").value, value);
    }
    assert.equal(content(root.querySelector("[data-fp-count]")), "Library count unavailable");
    const title = renderSidePanelHeader(document, viewport, "Library");
    assert.equal(content(title.children[0]), "Library");
    for (const [template, label] of [[quotes, "Quotes"], [footage, "Project footage"]]) {
      const list = renderLibraryList(document, viewport, template, label);
      assert.equal(list.attrs["aria-label"], label);
      assert.equal(list.children.length, 0);
    }
  }
});

test("Z40 owns one S03 header recipe and stylesheet", async () => {
  const selector = "[data-cmt-sidebar] > div:has(> [data-cmt-side-close])";
  const manifests = await readManifests(fileURLToPath(new URL("./regions/", import.meta.url)));
  const owners = [];
  for (const { region, commands } of manifests) {
    for (const command of commands) {
      const members = Array.isArray(command) ? [command] : familyMembers(command).map(member => member.args);
      for (const args of members) {
        if (args.includes(selector)) owners.push([region, args[args.indexOf("--name") + 1]]);
      }
    }
  }
  assert.deepEqual(owners, [["z40", "z40-library-header"]]);

  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  const files = await generatedFiles(fileURLToPath(base));
  const canonicalFile = "z40-library-header.generated.css";
  assert.ok(files.includes(canonicalFile));
  assert.ok(!files.includes("z45-comments-header.generated.css"));
  assert.ok(!files.includes("z45-comments-header.generated.js"));
  // Normalize only the generated scope identity, not the captured declarations.
  const normalize = css => css.replace(/data-df-lift="[^"]+"/gu, 'data-df-lift="HEADER"');
  const canonical = normalize(await readFile(new URL(canonicalFile, base), "utf8"));
  for (const file of files.filter(file => file.endsWith(".generated.css") &&
    ![canonicalFile, "z70-side-header.generated.css"].includes(file))) {
    assert.notEqual(normalize(await readFile(new URL(file, base), "utf8")), canonical, file);
  }
  assert.ok(libraryRegion.styles.includes(canonicalFile));
  assert.ok(!commentsRegion.styles.includes(canonicalFile));
  assert.ok(!stashRegion.styles.includes(canonicalFile));
  assert.equal(orderedStyles([libraryRegion, stashRegion, commentsRegion])
    .filter(file => file === canonicalFile).length, 1);
});

test("Z40 shared header binds all three titles and exactly one inert close at both viewports", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const title of ["Library", "Stash", "Comments"]) {
      const root = renderSidePanelHeader(document, viewport, title);
      assert.equal(root.attrs["data-df-lift"], "z40-library-header");
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(content(root.children[0]), title);
      const buttons = root.querySelectorAll("button");
      assert.equal(buttons.length, 1);
      assert.deepEqual(root.querySelectorAll("[data-cmt-side-close]"), buttons);
      const [close] = buttons;
      assert.equal(close.attrs["data-cmt-side-close"], "1");
      assert.equal(close.attrs.type, "button");
      assert.equal(close.attrs["aria-label"], "Close the sidebar. Drafts are kept.");
      assert.equal(content(close), "✕");
      assert.equal(close.attrs["aria-disabled"], "true");
      assert.equal(close.attrs.disabled, "");
      assert.equal(close.tabIndex, -1);
      assert.equal(close.onclick, undefined);
    }
  }
  assert.throws(() => renderSidePanelHeader(document, "1280x800", "Other"), /Invalid sidebar title/);
});

test("Z40 preserves list mounts and foreign panel children across both breakpoints and cleanup", () => {
  const element = tag => document.createElementNS("", tag);
  let panel = element("aside"), viewport = "1280x800";
  const sibling = element("div"), cleanup = [], resizes = [];
  panel.append(sibling);
  const slots = new Map([["sidePanel", panel]]);
  const ctx = { document, slots, savedProject: { headerContext: { role: "producer" } },
    viewport: () => viewport, requireSlot: name => slots.get(name),
    defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) };
  mountLibrary(ctx);
  const interior = panel.querySelector("[data-fpanel]");
  const quote = slots.get("libraryQuotes"), footageList = slots.get("libraryFootage");
  const futureCard = element("article");
  quote.append(futureCard);
  assert.equal(panel.querySelectorAll("[data-cmt-side-close]").length, 1);
  assert.equal(panel.children[1].attrs["data-df-lift"], "z40-library-header");
  assert.equal(content(panel.children[1].children[0]), "Library");
  // A close inside a future list belongs to that list, not to the panel owner.
  futureCard.setAttribute("data-cmt-side-close", "1");
  const resize = size => {
    viewport = size;
    const replacement = element("aside");
    replacement.append(...panel.children);
    panel = replacement;
    slots.set("sidePanel", panel);
    resizes.forEach(fn => fn());
    assert.equal(panel.querySelector("[data-fpanel]"), interior);
    assert.equal(slots.get("libraryQuotes"), quote);
    assert.equal(slots.get("libraryFootage"), footageList);
    assert.equal(quote.children[0], futureCard);
    assert.equal(sibling.parentNode, panel);
    for (const node of [interior, quote, footageList]) assert.equal(node.attrs["data-df-variant"], size);
    assert.equal(panel.children.filter(node => node.querySelector("[data-cmt-side-close]") && node !== interior).length, 1);
  };
  resize("1024x768");
  // A subsequently supplied shared header replaces only the Z40 fallback.
  const shared = element("div"), close = element("button");
  close.setAttribute("data-cmt-side-close", "1");
  shared.append(close);
  panel.insertBefore(shared, interior);
  resize("1280x800");
  assert.equal(shared.parentNode, panel);
  assert.equal(panel.children.length, 3);
  cleanup.reverse().forEach(fn => fn());
  assert.deepEqual(panel.children, [sibling, shared]);
  assert.equal(slots.has("libraryQuotes"), false);
  assert.equal(slots.has("libraryFootage"), false);
  assert.equal(slots.get("sidePanel"), panel);
});

test("Z40 cannot mount without a saved read or overwrite an existing list owner", () => {
  const slots = new Map([["libraryQuotes", {}]]);
  assert.doesNotThrow(() => mountLibrary({ slots }));
  assert.throws(() => mountLibrary({ slots, savedProject: {} }), /Duplicate Library slot/);
  assert.equal(slots.size, 1);
});

test("Z40 measurement hook never fabricates the five nondefault live states", () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z40.json", import.meta.url), "utf8"));
  assert.equal(regions.length, 6);
  for (const region of regions) {
    assert.equal(stateHook.matches(region), true);
    const plan = stateHook.plan(region);
    if (region.state === "s03.default") {
      assert.deepEqual(plan.query, {});
      assert.match(plan.label, /catalog not loaded/);
      assert.equal(typeof plan.verify, "function");
    } else assert.equal(plan, null, region.state);
  }
  assert.equal(stateHook.matches({ id: "s03.dfz-z41-library.default" }), false);
});

test("Z40 only mounts within an authorized saved project and respects the existing sidebar preview", () => {
  const ctx = (role, query = "") => ({ savedProject: { headerContext: { role } }, params: new URLSearchParams(query) });
  assert.equal(shouldMountLibrary({ params: new URLSearchParams() }), false);
  assert.equal(shouldMountLibrary(ctx("producer")), true);
  assert.equal(shouldMountLibrary(ctx("viewer")), true);
  assert.equal(shouldMountLibrary(ctx("producer", "z11-state=stash")), false);
  assert.equal(shouldMountLibrary(ctx("producer", "z11-state=comments")), false);
});
