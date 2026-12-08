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
