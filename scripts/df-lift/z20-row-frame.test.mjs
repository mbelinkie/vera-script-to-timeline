import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

test("Z20 generated shells have both responsive variants, no sample children and explicit role chrome", async () => {
  const templates = ["section", "row", "rowstrip", "section-viewer", "rowstrip-viewer"];
  for (const name of templates) {
    const base = new URL("../../packages/project-service-host/browser/next/z20-" + name + ".generated", import.meta.url);
    const { variants } = await import(base.href + ".js");
    const css = await readFile(new URL(base.href + ".css"), "utf8");
    assert.deepEqual(Object.keys(variants), ["1280x800", "1024x768"]);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const variant of Object.values(variants)) {
      const slots = new Set(variant.slots.map((s) => s.key));
      assert.ok(!variant.slots.some((s) => s.kind.startsWith("media")));
      const visit = (node) => {
        if (Object.hasOwn(node, "whitespace")) {
          assert.match(node.whitespace, /^\s*$/u);
          return;
        }
        if (node.slot) {
          assert.ok(slots.has(node.slot));
          return;
        }
        assert.equal(node.supported, true);
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (attr.startsWith("data-") || ["id", "aria-label"].includes(attr)) {
            assert.ok(slots.has(value.slot), "expected caller-owned value for " + attr);
          }
        }
        for (const child of node.children) visit(child);
      };
      visit(variant.tree);
      if (name === "row") {
        assert.deepEqual(variant.tree.children.map((child) => Object.keys(child.attrs)), [["data-leftcell"], ["data-rowid"]]);
        assert.ok(variant.tree.children.every((child) => child.boundary && child.children.length === 0));
        assert.equal(variant.slots.length, 3);
      } else {
        const menu = name.startsWith("section") ? "data-secmore" : "data-rowmenu";
        assert.equal(variant.slots.some((s) => s.kind === menu), !name.endsWith("-viewer"));
      }
    }
  }
});

test("Z20 projects active blocks in saved order, including empty and trailing sections", async () => {
  const { z20Blocks } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const blocks = [
    { id: "r0", type: "narration", text: "before any heading" },
    { id: "h1", type: "section", title: "Repeated" },
    { id: "h2", type: "section", title: "Repeated" },
    { id: "r1", type: "direction", text: "<script>not markup</script>" },
    { id: "r2", type: "visual_only", clearedNarration: true },
    { id: "r3", type: "note_draft", text: "" },
    { id: "h3", type: "section", title: "Trailing" },
  ];
  const document = { activeDraft: { blocks, supportingItems: [{ id: "support" }] }, stash: [{ id: "parked" }] };
  const before = JSON.stringify(document);
  const actual = z20Blocks(document);
  assert.deepEqual(actual.map((item) => item.id), blocks.map((item) => item.id));
  assert.deepEqual(actual.filter((item) => item.kind === "heading").map((item) => item.title),
    ["Repeated", "Repeated", "Trailing"]);
  assert.deepEqual(actual.filter((item) => item.kind === "row").map((item) => [item.type, item.sectionId, item.label]),
    [["narration", null, "before any heading"], ["direction", "h2", "<script>not markup</script>"],
      ["visual_only", "h2", "Visual-only row"], ["note_draft", "h2", "Empty draft note"]]);
  assert.equal(JSON.stringify(document), before);
  assert.throws(() => z20Blocks({ activeDraft: { blocks: [blocks[0], blocks[0]] } }), /duplicate/);
  assert.deepEqual(z20Blocks({ activeDraft: { blocks: [{ type: "unknown", id: "future" }] } }), []);
  assert.equal(z20Blocks({ activeDraft: { blocks: [{ type: "section", id: "h" }] } })[0].title, "Untitled section");
});

test("Z20 generated shell bindings are literal saved values and stable mounts at both sizes", async () => {
  const { createZ20Block } = await import("../../packages/project-service-host/browser/next/z20-row-frame.js");
  const names = ["section", "section-viewer", "row", "rowstrip", "rowstrip-viewer"];
  for (const name of names) {
    const { variants } = await import("../../packages/project-service-host/browser/next/z20-" + name + ".generated.js");
    // In-place responsive switching relies on identical tree and slot schemas.
    assert.deepEqual(variants["1280x800"].tree, variants["1024x768"].tree);
    assert.deepEqual(variants["1280x800"].slots, variants["1024x768"].slots);
  }
  const document = {
    createTextNode: (text) => ({ text }),
    createElementNS: (namespace, tag) => ({ namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; }, append(...children) { this.children.push(...children); } }),
  };
  const title = "<img src=x onerror=alert(1)>";
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const role of [undefined, "viewer"]) {
      const heading = createZ20Block(document, { kind: "heading", id: "h", title }, viewport, role);
      assert.equal(heading.attrs["data-z20-block"], "h");
      assert.equal(heading.children[0].children[0].children[0].text, title);
      assert.equal(heading.children.length, role === "viewer" ? 2 : 3);
      const row = createZ20Block(document, { kind: "row", id: "r", type: "direction", sectionId: "h", label: title }, viewport, role);
      assert.equal(row.attrs["data-z20-row-kind"], "direction");
      assert.equal(row.attrs["aria-label"], title);
      assert.equal(row.attrs["data-z20-section-id"], "h");
      assert.equal(row.children[0].attrs["data-z20-mount"], "left");
      assert.equal(row.children[0].attrs["data-leftcell"], "r");
      assert.equal(row.children[1].attrs["data-z20-mount"], "right");
      assert.equal(row.children[1].attrs["data-rowid"], "r");
      const strip = row.children[1].children[0];
      assert.equal(strip.attrs["data-df-variant"], viewport);
      assert.equal(strip.children.length, role === "viewer" ? 1 : 2);
      if (role !== "viewer") {
        assert.equal(strip.children[1].attrs.type, "button");
        assert.equal(strip.children[1].attrs.id, "z20-row-menu-r");
      }
    }
  }
});

test("Z20 seeded measurement logs bounded differences and preserves full evidence", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { default: owner } = await import("./20-z20-rows.seed-check.mjs");
  const evidence = await mkdtemp(join(tmpdir(), "df-z20-measure-"));
  t.after(() => rm(evidence, { recursive: true, force: true }));
  const viewport = "1280x800";
  const regions = [{ id: "section" }, { id: "row-frame" }];
  const differences = Array.from({ length: 12 }, (_, index) => ({ index }));
  const capture = async (region) => ({
    region: region.id, viewport, structure: { differenceCount: differences.length, differences },
    pixels: { geometryMatch: false, pixelIdentical: false },
  });
  const log = t.mock.method(console, "log", () => {});
  await owner.measureDefault({ capture, viewport, evidence }, { z20Regions: regions });
  assert.equal(log.mock.callCount(), regions.length);
  for (const [index, region] of regions.entries()) {
    const expected = await capture(region);
    assert.deepEqual(JSON.parse(await readFile(join(evidence, region.id + "-" + viewport + ".json"), "utf8")), expected);
    const [label, body] = log.mock.calls[index].arguments;
    assert.equal(label, "Seeded Z20 region measurement:");
    assert.deepEqual(JSON.parse(body), { ...expected, structure: { ...expected.structure, differences: differences.slice(0, 10) } });
  }
});
