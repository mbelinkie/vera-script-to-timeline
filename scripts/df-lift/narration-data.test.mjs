import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { narrationRuns, onCameraTokenIds, savedNarrationRows, spokenBoundary } from "../../packages/project-service-host/browser/next/narration-data.js";
import { narrationTemplate, createNarrationRow } from "../../packages/project-service-host/browser/next/narration-region.js";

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
      const words = elements(mount).filter(node => node.attrs["data-w"]);
      assert.deepEqual(words.map(node => node.attrs["data-w"]), [...first.tokens, ...second.tokens].map(token => token.id));
      assert.deepEqual(words.slice(0, 3).map(node => node.attrs["data-df-node"]), ["0.1.1.0", "0.0.1.0", "0.1.1.0"]);
      assert.deepEqual(words.slice(4, 6).map(node => node.attrs["data-df-node"]), ["0.0.0.0", "0.0.0.0"]);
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
    ["0.0", [
      ["0.0.1.0.0:  ", "0.0.1.0:Across", "0.0.1.0.0: "],
      ["0.0.1.0:the", "0.0.1.0.0: "],
      ["0.0.1.0:channel.", "0.0.1.0.0: "],
    ]],
    ["0.1", [
      ["0.1.1.0:A", "0.1.1.0.0: "],
      ["0.1.1.0:ferry", "0.1.1.0.0: ", "0.0.0.0.0:["],
      ["0.0.0.0:pause", "0.0.0.0.0:]", "0.0.0.0.0: "],
      ["0.1.1.0:wakes.", "0.1.1.0.0: "],
    ]],
    ["0.0", [
      ["0.0.1.0:Then", "0.0.1.0.0: "],
      ["0.0.1.0:calm.", "0.0.1.0.0: "],
    ]],
  ]);
  const wrappers = paragraph.children.flatMap(chunk => chunk.children.map(wrapper => wrapper.attrs["data-df-node"]));
  assert.deepEqual(wrappers, ["0.0.1", "0.0.1", "0.0.1", "0.1.1", "0.1.1", "0.0.0", "0.1.1", "0.0.1", "0.0.1"]);
  // A row of only directions, or with no words, is one chunk of literal text.
  const plain = createNarrationRow(mockDocument, { id: "d", type: "direction", text: "[quiet] " }, "1280x800");
  assert.deepEqual(shape(plain), [["0.0", [["0.0.0.0.0:[quiet] "]]]]);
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
