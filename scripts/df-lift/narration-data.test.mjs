import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL, URLSearchParams } from "node:url";
import { narrationRuns, onCameraTokenIds, savedNarrationRows, spokenBoundary } from "../../packages/project-service-host/browser/next/narration-data.js";
import { narrationTemplate, createNarrationRow } from "../../packages/project-service-host/browser/next/narration-region.js";
import { stateHook } from "./narration-region.measure-state.mjs";
import { needsViewer } from "./measure-seed.mjs";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const saved = () => JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
const rowWith = () => {
  const row = saved().activeDraft.blocks[0];
  row.text = "  😀 One [hold still] two\n[one] One! ";
  row.tokens = ["One", "hold", "still", "two", "one", "One"].map((value, index) => {
    const startOffset = [5, 10, 15, 22, 27, 32][index];
    return { id: String(index), value, startOffset, endOffset: startOffset + value.length, spoken: ![1, 2].includes(index) };
  });
  // Isolate offset/direction handling from the fixture's unrelated sequence.
  delete row.primaryVisualSequence;
  return row;
};

test("UTF-16 slices preserve repeated words, literal brackets, direction brackets, newlines and whitespace", () => {
  const row = rowWith();
  const runs = narrationRuns(row, new Set(["0", "1", "2", "5"]));
  assert.equal(runs.map(run => run.text).join(""), row.text);
  assert.deepEqual(runs.filter(run => run.tokenId).map(run => [run.tokenId, run.kind]), [
    ["0", "on-camera"], ["1", "direction"], ["2", "direction"], ["3", "narration"], ["4", "narration"], ["5", "on-camera"],
  ]);
  assert.equal(runs.filter(run => run.kind === "direction").map(run => run.text).join(""), "[hold still]");
  assert.deepEqual(narrationRuns({ ...row, plainDirection: true }, new Set(["0"])), [{ kind: "direction", text: row.text }]);
  assert.deepEqual(narrationRuns({ ...row, tokens: [], text: "" }), []);
  assert.deepEqual(narrationRuns({ ...row, tokens: [], text: "[literal]" }), [{ kind: "narration", text: "[literal]" }]);
  assert.deepEqual(narrationRuns({ ...row, tokens: [{ ...row.tokens[0], startOffset: -1 }] }), [{ kind: "narration", text: row.text }]);
});

test("current word boundary uses spoken indices, row identity, quoted text and affinity", () => {
  const row = rowWith();
  const point = { blockId: row.id, tokenId: "3", quotedWord: "two", affinity: "before" };
  assert.equal(spokenBoundary(row, point), 1);
  assert.equal(spokenBoundary(row, { ...point, affinity: "after" }), 2);
  assert.equal(spokenBoundary(row, { ...point, tokenId: "1", quotedWord: "hold" }), null);
  assert.equal(spokenBoundary(row, { ...point, blockId: "other" }), null);
  assert.equal(spokenBoundary(row, { ...point, quotedWord: "stale" }), null);
  const staleOffset = { ...row, tokens: row.tokens.map(token => token.id === "3" ? { ...token, startOffset: 21, endOffset: 24 } : token) };
  assert.equal(spokenBoundary(staleOffset, point), null, "matching ID and quote cannot rescue stale text offsets");
  assert.equal(spokenBoundary(row, { ...point, tokenId: "unknown" }), null);
  assert.equal(spokenBoundary({ ...row, tokens: [...row.tokens, row.tokens[3]] }, point), null);
});

test("saved primary slots, not overlays, decide camera coverage, cutaway and return", () => {
  const row = saved().activeDraft.blocks[0];
  const [root, child, returned] = row.primaryVisualSequence.slots;
  const ids = row.tokens.map(token => token.id);
  assert.deepEqual([...onCameraTokenIds(row)], [ids[1]]);
  [root.payload, child.payload] = [child.payload, root.payload];
  assert.deepEqual([...onCameraTokenIds(row)], [ids[0], ids[2]]);
  returned.inpoint.affinity = "after";
  assert.deepEqual([...onCameraTokenIds(row)], [ids[0]]);
  returned.inpoint = null;
  assert.deepEqual([...onCameraTokenIds(row)], [ids[0]]);
  child.boundaryBefore.anchor.quotedWord = "stale";
  assert.deepEqual([...onCameraTokenIds(row)], []);
  assert.deepEqual([...onCameraTokenIds({ ...row, state: "excluded" })], []);
});

const mockDocument = {
  createTextNode: text => ({ text }),
  createDocumentFragment: () => element("fragment"),
  createElementNS: (_, tag) => element(tag),
};
function element(tag) {
  return { tag, attrs: {}, children: [], ownerDocument: mockDocument,
    setAttribute(key, value) { this.attrs[key] = value; },
    removeAttribute(key) { delete this.attrs[key]; },
    append(child) { this.children.push(child); },
    replaceChildren(fragment) { this.children = fragment.children; },
  };
}
const textOf = node => node.text ?? node.children.map(textOf).join("");
const elements = node => node.children ? [node, ...node.children.flatMap(elements)] : [];
test("all lifted state/size combinations bind saved text and word IDs without controls or samples", () => {
  const document = saved();
  const first = document.activeDraft.blocks[0];
  const second = rowWith();
  second.id = "different-row";
  const direction = { type: "direction", id: "direction", text: "<literal> [quiet]" };
  document.activeDraft.blocks = [first, { type: "visual_only", id: "visual" }, second, direction];
  const before = JSON.stringify(document);
  assert.deepEqual(savedNarrationRows(document).map(row => row.id), [first.id, second.id, direction.id]);
  const mount = element("section");
  for (const [query, state] of [["", "default"], ["text=small", "text-small"], ["thumbs=0", "thumbs-off"]]) {
    for (const size of ["1280x800", "1024x768"]) {
      mount.children = savedNarrationRows(document).map(row =>
        createNarrationRow(mockDocument, row, size, narrationTemplate(new URLSearchParams(query))));
      assert.deepEqual(mount.children.map(textOf), [first.text, second.text, direction.text]);
      assert.equal(mount.children[0].attrs["data-df-lift"], "z21-prose-" + state);
      assert.equal(mount.children[0].attrs["data-df-variant"], size);
      assert.equal(mount.children[0].attrs["aria-readonly"], "true");
      assert.equal(elements(mount).filter(node => node.attrs["data-w"]).length, 0);
      const camera = mount.children[0].children[1];
      assert.equal(camera.children[0].children[0].attrs["data-df-node"], "0.0.1.0");
      assert.ok(elements(mount.children[1]).some(node =>
        node.attrs["data-df-node"] === "0.0.0.0" && textOf(node).includes("[hold still]")));
      assert.ok(elements(mount).every(node => node.tag !== "button" && !Object.hasOwn(node.attrs, "contenteditable")));
      assert.equal(JSON.stringify(document), before);
    }
  }
});

// r36 (S03 Integrated Authoring, the prose chunks/words/runs builder): one chunk per
// visual segment, and every word carries its own trailing space in its own style.
const shape = paragraph => paragraph.children.map(chunk => [chunk.attrs["data-df-node"],
  chunk.children.map(wrapper => wrapper.children.map(run => run.attrs["data-df-node"] + ":" + textOf(run)))]);
test("gaps take the preceding word's style; chunks change only with camera coverage", () => {
  const text = "  Across the channel. A ferry [pause] wakes. Then calm. ";
  const values = ["Across", "the", "channel.", "A", "ferry", "pause", "wakes.", "Then", "calm."];
  let cursor = 0;
  const tokens = values.map((value, index) => {
    const startOffset = text.indexOf(value, cursor);
    cursor = startOffset + value.length;
    return { id: "t" + index, value, startOffset, endOffset: cursor, spoken: index !== 5 };
  });
  const row = { id: "r", type: "narration", text, tokens };
  const runs = narrationRuns(row, new Set(["t0", "t1", "t2", "t7", "t8"]));
  const paragraph = createNarrationRow(mockDocument, row, "1280x800", narrationTemplate(new URLSearchParams()), { runs });
  assert.equal(textOf(paragraph), text);
  assert.deepEqual(shape(paragraph), [
    ["0.0", [["0.0.1.0:  Across the channel. "]]],
    ["0.1", [["0.1.1.0:A ferry "], ["0.0.0.0:[pause] "], ["0.1.1.0:wakes. "]]],
    ["0.0", [["0.0.1.0:Then calm. "]]],
  ]);
  // r36 nests each run's text one span deeper: word span, then its text span, then text.
  for (const run of paragraph.children.flatMap(chunk => chunk.children.flatMap(wrapper => wrapper.children))) {
    assert.equal(run.children.length, 1);
    const [inner] = run.children;
    assert.equal(inner.attrs["data-df-node"], run.attrs["data-df-node"] + ".0");
    assert.deepEqual(inner.children.map(child => typeof child.text), ["string"]);
  }
  // A row of only directions, or with no words, is one chunk of literal text.
  const plain = createNarrationRow(mockDocument, { id: "d", type: "direction", text: "[quiet] " }, "1280x800");
  assert.deepEqual(shape(plain), [["0.0", [["0.0.0.0:[quiet] "]]]]);
});

test("labels name the row by its words, and a Viewer gets r36's plain paragraph", () => {
  const row = { id: "r", type: "narration", text: "Hello there", tokens: [] };
  const template = narrationTemplate(new URLSearchParams());
  const named = createNarrationRow(mockDocument, row, "1280x800", template, { name: "Hello there" });
  assert.equal(named.attrs["aria-label"], "Narration: Hello there");
  assert.equal(named.attrs.role, "textbox");
  assert.equal(named.attrs["aria-readonly"], "true");
  const direction = createNarrationRow(mockDocument, { ...row, type: "direction" }, "1280x800", template, { name: "Hello there" });
  assert.equal(direction.attrs["aria-label"], "Stage direction: Hello there");
  assert.equal(createNarrationRow(mockDocument, row, "1280x800", template).attrs["aria-label"], "Narration");
  const viewer = createNarrationRow(mockDocument, row, "1280x800", template, { name: "Hello there", viewer: true });
  for (const attribute of ["role", "aria-label", "aria-multiline", "aria-readonly"]) {
    assert.ok(!Object.hasOwn(viewer.attrs, attribute), attribute);
  }
  assert.equal(viewer.attrs["data-prose"], "r");
});

test("Z21 real Viewer recipe preserves the editor's nested runs and saved text", async () => {
  const { regions } = await loadFidelityInputs();
  const original = regions.regions.find(r => r.id === "s03.dfz-z21-prose.default");
  assert.ok(original);
  const viewerRegion = {
    ...original, id: "s03.dfz-z21-prose.role-viewer", state: "s03.role-viewer",
  };
  const plan = stateHook.plan(viewerRegion);
  assert.ok(plan, "Viewer prose recipe must resolve");
  assert.ok(needsViewer(viewerRegion), "recipe needs the real Viewer account");
  assert.deepEqual(plan.query, {});
  const row = { ...rowWith(), state: "active" };
  const snapshot = JSON.stringify(row);
  const runs = narrationRuns(row, new Set(["0", "5"]));
  for (const size of original.viewports) {
    const viewerTemplate = narrationTemplate(new URLSearchParams(plan.query));
    const editorTemplate = narrationTemplate(new URLSearchParams());
    const editor = createNarrationRow(mockDocument, row, size, editorTemplate, {
      runs, editable: true, name: "fixture",
    });
    const viewer = createNarrationRow(mockDocument, row, size, viewerTemplate, {
      runs, viewer: true, editable: true, name: "fixture",
    });
    assert.equal(editor.attrs.contenteditable, "true");
    assert.equal(editor.attrs["data-vera-spelling"], "narration");
    assert.equal(editor.spellcheck, false);
    assert.equal(viewer.attrs["data-df-lift"], "z21-prose-default");
    assert.equal(viewer.attrs["data-df-variant"], size);
    assert.equal(viewer.attrs["data-prose"], row.id);
    for (const attr of ["role", "aria-label", "aria-multiline", "aria-readonly", "contenteditable", "data-vera-spelling"]) {
      assert.ok(!Object.hasOwn(viewer.attrs, attr), attr);
    }
    assert.equal(textOf(viewer), row.text);
    assert.deepEqual(shape(viewer), shape(editor));
    assert.ok(viewer.children.length > 0);
    for (const leaf of viewer.children.flatMap(c => c.children.flatMap(w => w.children))) {
      assert.equal(leaf.tag, "span");
      assert.equal(leaf.children.length, 1);
      const inner = leaf.children[0];
      assert.equal(inner.tag, "span");
      assert.equal(inner.attrs["data-df-node"], leaf.attrs["data-df-node"] + ".0");
      assert.deepEqual(inner.children.map(child => typeof child.text), ["string"]);
    }
    assert.ok(elements(viewer).every(node => !Object.hasOwn(node.attrs, "contenteditable")));
  }
  assert.equal(JSON.stringify(row), snapshot);
});
