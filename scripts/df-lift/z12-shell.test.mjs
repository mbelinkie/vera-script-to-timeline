import assert from "node:assert/strict";
import { test } from "node:test";
import { createFooter, footerBindings, spokenWordCount } from "../../packages/project-service-host/browser/next/footer.js";
import { createPageScroller } from "../../packages/project-service-host/browser/next/page-scroller.js";
import { createBodyRow } from "../../packages/project-service-host/browser/next/body-row.js";
import { instantiate as instantiateFooter, variants as footerVariants } from "../../packages/project-service-host/browser/next/dfz-footer.generated.js";

const narration = (tokens, extra = {}) => ({ type: "narration", state: "active", tokens, ...extra });
const savedDocument = {
  title: "A <literal> project",
  activeDraft: { blocks: [
    narration([{ id: "a" }, { id: "b", spoken: false }, { id: "c", spoken: true }]),
    narration([{ id: "d" }], { plainDirection: true }),
    narration([{ id: "e" }], { state: "excluded" }),
    { type: "section", title: "Heading" },
    { type: "direction", text: "Stage only" },
    { type: "visual_only", state: "active" },
  ], supportingItems: [narration([{ id: "support" }])] },
  stash: [narration([{ id: "stash" }])],
};
const emptyDocument = { title: "Empty", activeDraft: { blocks: [], supportingItems: [] } };
const receipt = (document) => ({ project: { projectId: "synthetic-project", title: document.title }, head: { document } });
const draftDom = {
  createTextNode: (text) => ({ text }),
  createElementNS: (namespace, tag) => ({
    namespace, tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    set id(value) { this.attrs.id = value; },
    append(...values) { this.children.push(...values); },
  }),
};
const descendants = (element) => [element, ...(element.children ?? []).flatMap(descendants)];

test("footer counts only active spoken tokens and reports unavailable runtime and picture metrics", () => {
  assert.equal(spokenWordCount(savedDocument), 2);
  assert.equal(spokenWordCount(emptyDocument), 0);
  assert.equal(spokenWordCount({ activeDraft: { blocks: [narration([{ spoken: false }])] } }), 0);
  assert.match(footerBindings(savedDocument)["0.3.1.1.0.0:text"], /^2 spoken words · no pace set$/);
  assert.match(footerBindings(emptyDocument)["0.3.1.1.0.0:text"], /^0 spoken words · no pace set$/);
  assert.match(footerBindings(savedDocument)["0.3.0.0.0.0:text"], /unavailable/i);
});

test("both lifted footer variants use explicit slots, and missing bindings fail closed", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const values = footerBindings(savedDocument);
    assert.deepEqual(Object.keys(values).sort(), footerVariants[viewport].slots.map(({ key }) => key).sort());
    for (const key of Object.keys(values)) {
      const incomplete = { ...values };
      delete incomplete[key];
      assert.throws(() => instantiateFooter(draftDom, viewport, incomplete), /Missing text\/attribute binding/);
    }
    const footer = createFooter(draftDom, viewport, receipt(savedDocument));
    assert.equal(footer.attrs.id, "next-footer");
    assert.equal(footer.attrs["data-df-variant"], viewport);
    const button = descendants(footer).find((item) => item.tag === "button");
    assert.equal(button.attrs.type, "button");
    assert.match(button.attrs["aria-label"], /2 spoken words.*Read-only draft/);
    assert.ok(descendants(button).some((item) => item.text === "2 spoken words · no pace set"));
    assert.doesNotMatch(JSON.stringify(footer), /3,117|52 picture changes|150 wpm/);
  }
});

test("page scroller retains five nested locked shells, real labels and an empty row mount", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const document of [savedDocument, emptyDocument]) {
      const { root, rowMount } = createPageScroller(draftDom, viewport, receipt(document));
      assert.equal(root.attrs.id, "next-page-scroller");
      const elements = descendants(root);
      assert.deepEqual(elements.map((item) => item.attrs["data-df-lift"]), [
        "dfz-page-scroller", "dfz-change-shell", "dfz-tabpanel-shell", "dfz-page-shell", "dfz-doc-body-shell",
      ]);
      assert.ok(elements.every((item) => item.attrs["data-df-variant"] === viewport));
      const [, section, panel, sheet] = elements;
      assert.equal(sheet.attrs.id, "next-narration");
      assert.deepEqual(sheet.children, [rowMount]);
      assert.equal(section.attrs["data-change"], "synthetic-project");
      assert.equal(section.attrs["aria-label"], document.title + " — Draft");
      assert.equal(panel.attrs["aria-labelledby"], section.attrs.id);
      assert.equal(rowMount.attrs.id, "next-doc-body");
      assert.deepEqual(rowMount.children, []);
      assert.equal(elements.at(-1), rowMount);
    }
  }
});

test("body row is the locked flex parent with an empty splitter and side panel shell, no children, real labels", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const { row, splitter, panel } = createBodyRow(draftDom, viewport);
    assert.deepEqual([row, splitter, panel].map((item) => item.attrs["data-df-lift"]),
      ["dfz-body-row", "dfz-side-divider", "dfz-side-panel"]);
    assert.ok([row, splitter, panel].every((item) => item.attrs["data-df-variant"] === viewport));
    assert.deepEqual([row.tag, splitter.tag, panel.tag], ["div", "span", "aside"]);
    assert.equal(row.attrs.id, "next-body-row");
    assert.equal(splitter.attrs.role, "separator");
    assert.equal(splitter.attrs["aria-orientation"], "vertical");
    assert.equal(panel.attrs.id, "next-side-panel");
    assert.equal(panel.attrs["data-cmt-sidebar"], "1");
    for (const item of [row, splitter, panel]) assert.deepEqual(item.children, []);
    assert.doesNotMatch(JSON.stringify([row, splitter, panel]), /Library|cmt-sidebar"[^,]*sidebar/);
  }
});
