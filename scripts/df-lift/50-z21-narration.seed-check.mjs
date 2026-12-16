/* global document, getComputedStyle, URL, location */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { measureReference } from "./measure-seed.mjs";
import { execFileSync } from "node:child_process";

const z21States = [["default", ""], ["text-small", "&text=small"], ["thumbs-off", "&thumbs=0"]];

// Canonical projection runs in Node with the same locked TS loader as the
// synthetic host, never in the browser or through a write-capable endpoint.
function canonicalCamera(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const projection = projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify(Object.fromEntries(projection.rows.map(row => [
      row.blockId, row.tokens.filter(token => token.hostState === "on_camera").map(token => token.tokenId)
    ]))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

async function assertSavedProse(next, saved, camera, state, viewport) {
  const rows = saved.document.activeDraft.blocks.filter(block =>
    block.type === "narration" || block.type === "direction");
  const actual = await next.locator("#next-narration [data-prose]").evaluateAll(async (elements,rows) => {
    const { locateWord } = await import("/next/narration-region.js");
    return elements.map((el,index) => {
      const row = rows[index];
      const tokens = row.type === "direction" || row.plainDirection ? [] : row.tokens;
      // Lifted prose has transparent wrappers. Check the actual opaque surface
      // behind each text run, rather than merely whether its DOM box is visible.
      const contrast = element => {
        const rgb = value => value.match(/[\d.]+/g).map(Number);
        const luminance = channels => channels.slice(0, 3).map(value => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
        for (let parent = element; parent; parent = parent.parentElement) {
          const background = rgb(getComputedStyle(parent).backgroundColor);
          if (background.length === 4 && background[3] === 0) continue;
          if (background.length === 4 && background[3] !== 1) return 0;
          const fg = luminance(rgb(getComputedStyle(element).color));
          const bg = luminance(background);
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        }
        return 0;
      };
      return {
        id: el.getAttribute("data-prose"), text: el.textContent,
        left: el.parentElement.getAttribute("data-leftcell"),
        mount: el.parentElement.getAttribute("data-z20-mount"),
        block: el.parentElement.parentElement.getAttribute("data-z20-block"),
        strip: el.parentElement.parentElement.querySelector(':scope > [data-z20-mount="right"] > [data-rowstrip]')?.getAttribute("data-rowstrip"),
        rightProse: el.parentElement.parentElement.querySelector(':scope > [data-z20-mount="right"] [data-prose]') !== null,
        readOnly: el.getAttribute("aria-readonly"), label: el.getAttribute("aria-label"),
        variant: el.getAttribute("data-df-variant"), template: el.getAttribute("data-df-lift"),
        editable: el.isContentEditable || !!el.querySelector("[contenteditable], button, input"),
        contrast: contrast(el),
        whitespace: getComputedStyle(el).getPropertyValue("white-space-collapse"),
        whitespaceRuns: [...el.querySelectorAll("span")].flatMap(span =>
          [...span.childNodes].filter(node => node.nodeType === 3 && /[\t\n ]/u.test(node.textContent))
            .map(node => ({ text: node.textContent, collapse: getComputedStyle(span).getPropertyValue("white-space-collapse") }))),
        runContrasts: [...el.querySelectorAll("span")].filter(span =>
          [...span.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()))
          .map(span => contrast(span)),
        words: tokens.map(({id,value}) => {
          const {node,offset} = locateWord(el,id);
          const word = node.parentElement;
          const end = offset + value.length;
          // The text sits in r36's text span inside the word span; a split word's
          // trailing space is the word span's next sibling.
          const gap = word.parentElement.nextElementSibling;
          const space = node.data[end] === " " ? getComputedStyle(word) :
            gap && /^ +$/u.test(gap.textContent) ? getComputedStyle(gap) : null;
          return {
            id, text: node.data.slice(offset,end),
            weight: getComputedStyle(word).fontWeight, style: getComputedStyle(word).fontStyle,
            space: space && [space.fontWeight, space.fontStyle],
          };
        }),
      };
    });
  }, rows);
  assert.deepEqual(actual.map(row => [row.id, row.text]), rows.map(row => [row.id, row.text]));
  // DF-50: a writable session's narration rows are r36's editable textboxes.
  const writable = await next.evaluate(async () => !!(await import("/next/app.js")).currentEdits());
  for (const [index, row] of rows.entries()) {
    const observed = actual[index];
    assert.equal(observed.left, row.id);
    assert.equal(observed.mount, "left");
    assert.equal(observed.rightProse, false);
    assert.equal(observed.block, row.id);
    assert.equal(observed.strip, row.id);
    const editable = writable && row.type === "narration" && row.state === "active" && row.plainDirection !== true;
    assert.equal(observed.readOnly, editable ? null : "true");
    const kind = row.type === "direction" || row.plainDirection ? "Stage direction" : "Narration";
    assert.match(observed.label, new RegExp("^" + kind + (editable ? ", editable" : "") + ": .", "u"));
    assert.equal(observed.editable, editable);
    assert.ok(["preserve", "break-spaces"].includes(observed.whitespace), "saved paragraph whitespace " + row.id);
    for (const run of observed.whitespaceRuns) {
      assert.ok(["preserve", "break-spaces"].includes(run.collapse), "saved whitespace run " + row.id + ": " + JSON.stringify(run));
    }
    if (row.text.trim()) {
      assert.ok(observed.contrast >= 4.5, "readable prose surface " + row.id);
      assert.ok(observed.runContrasts.length > 0, "actual text runs " + row.id);
      assert.ok(observed.runContrasts.every(ratio => ratio >= 4.5), "readable saved text runs " + row.id);
    }
    assert.equal(observed.variant, viewport);
    assert.equal(observed.template, "z21-prose-" + state);
    const tokens = row.type === "direction" || row.plainDirection ? [] : row.tokens;
    assert.deepEqual(observed.words.map(word => [word.id, word.text]), tokens.map(token => [token.id, token.value]));
    const expectedCamera = new Set(camera[row.id] ?? []);
    for (const [i, token] of tokens.entries()) {
      assert.equal(observed.words[i].style, token.spoken === false ? "italic" : "normal", token.id);
      assert.equal(observed.words[i].weight, token.spoken !== false && expectedCamera.has(token.id) ? "700" : "400", token.id);
      if (observed.words[i].space) assert.deepEqual(observed.words[i].space, [observed.words[i].weight, observed.words[i].style], token.id);
    }
  }
}

async function assertTopology(next) {
  for (const id of ["next-z10-header", "next-z11-row2", "next-narration", "z20-script"]) {
    assert.equal(await next.locator("#" + id).count(), 1, id);
  }
  assert.equal(await next.locator('#next-page-scroller #next-narration[data-df-lift="dfz-page-shell"] > #next-doc-body > #z20-script').count(), 1);
  assert.equal(await next.locator('[data-prose]').count(),
    await next.locator('#z20-script > [data-z20-kind="row"] > [data-z20-mount="left"] > [data-prose]').count());
  assert.equal(await next.locator('[data-z20-mount="right"] [data-prose]').count(), 0);
  assert.ok(await next.locator("#next-narration").evaluate(el => !["auto", "scroll"].includes(getComputedStyle(el).overflowY)));
}

// Exercise the real renderer with a transient synthetic saved-text row. The
// actual Harbor Lights receipt is never changed, and the probe is removed
// before regional measurement. DOM equality alone cannot detect collapsed CSS.
async function assertWhitespaceLayout(next, viewport) {
  const observed = await next.evaluate(async (size) => {
    const { createNarrationRow, narrationTemplate } = await import("/next/narration-region.js");
    const mount = document.createElement("div");
    document.querySelector("#next-narration").append(mount);
    const text = "A  B\nC";
    try {
      const tokens = ["A", "B", "C"].map((value, index) => {
        const startOffset = [0, 3, 5][index];
        return { id: "probe-" + index, value, startOffset, endOffset: startOffset + 1, spoken: true };
      });
      const rows = [
        { type: "narration", id: "whitespace-probe", text, tokens },
        { type: "direction", id: "direction-probe", text },
      ];
      const template = narrationTemplate(new URL(location.href).searchParams);
      for (const row of rows) mount.append(createNarrationRow(document, row, size, template));
      return [...mount.querySelectorAll("[data-prose]")].map(paragraph => {
        const characters = [];
        const leaves = [...paragraph.querySelectorAll("span")].flatMap(span =>
          [...span.childNodes].filter(node => node.nodeType === 3));
        for (const leaf of leaves) {
          for (let offset = 0; offset < leaf.length; offset++) {
            const range = document.createRange();
            range.setStart(leaf, offset);
            range.setEnd(leaf, offset + 1);
            const rect = range.getBoundingClientRect();
            characters.push({ text: leaf.data[offset], width: rect.width, top: rect.top,
              collapse: getComputedStyle(leaf.parentElement).getPropertyValue("white-space-collapse") });
          }
        }
        return { text: paragraph.textContent, characters };
      });
    } finally { mount.remove(); }
  }, viewport);
  assert.equal(observed.length, 2);
  for (const row of observed) {
    assert.equal(row.text, "A  B\nC");
    assert.equal(row.characters.map(character => character.text).join(""), row.text);
    for (const character of row.characters.filter(character => /\s/u.test(character.text))) {
      assert.ok(["preserve", "break-spaces"].includes(character.collapse), JSON.stringify(character));
    }
    assert.ok(row.characters[1].width > 0 && row.characters[2].width > 0, "both literal spaces occupy layout width");
    assert.ok(row.characters[5].top > row.characters[3].top, "literal newline moves following text onto another line");
  }
}

export default {
  id: "z21-narration",
  async setup({ saved, report }) {
    const camera = canonicalCamera(saved);
    assert.ok(camera[report.allRows.nrq30]?.length > 0, "seed has camera words");
    return { camera };
  },
  async afterLoad({ next, saved, viewport }, { camera }) {
    await assertSavedProse(next, saved, camera, "default", viewport);
    await assertTopology(next);
    const savedText = saved.document.activeDraft.blocks
      .filter((block) => block.type === "narration" || block.type === "direction")
      .map((block) => block.text);
    assert.deepEqual(await next.locator("#next-narration [data-prose]").allTextContents(), savedText);
  },
  async beforeResize({ next }) {
    return next.locator("#next-narration [data-prose]").first().elementHandle();
  },
  async resized({ next, saved, viewport }, { camera }, prose) {
    await next.locator('#next-narration [data-prose][data-df-variant="' + viewport + '"]').first().waitFor();
    assert.ok(await prose.evaluate(el => el.isConnected && el.closest("#next-narration") !== null));
    await assertTopology(next);
    await assertSavedProse(next, saved, camera, "default", viewport);
  },
  async afterResize(_context, _state, prose) {
    await prose.dispose();
  },
  async empty({ next }) {
    await assertTopology(next);
    assert.equal(await next.locator("[data-prose]").count(), 0);
  },
  async perViewportStates({ next, saved, inputs, requests, url, frame, viewport, origin, browser, server, staged, evidence }, { camera }) {
    // Compare complete, unedited reference prose in each named state;
    // no synthetic insertion, masking, ignored properties or resizing.
    for (const [state, query] of z21States) {
      const prose = inputs.regions.regions.find(item => item.id === "s03.dfz-z21-prose." + state);
      assert.ok(prose);
      assert.ok(["pending", "locked"].includes(prose.status)); // Exact lock/exception status is pinned in z21-accepted.test.mjs.
      requests.length = 0;
      for (const reload of [false, true]) {
        if (reload) await next.reload();
        else await next.goto(url + query);
        await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
        await next.evaluate(() => document.fonts.ready);
        await assertSavedProse(next, saved, camera, state, viewport);
        await assertTopology(next);
        await assertWhitespaceLayout(next, viewport);
        const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
        assert.deepEqual(receipt.head, saved);
      }
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      assert.ok(await next.locator(prose.app.selector).isVisible(), "saved prose renders");
      const measurement = await measureReference({ browser, server, inputs, staged,
        page: next, region: prose, viewport });
      const result = { ...measurement, structure: { ...measurement.structure,
        differences: measurement.structure.differences.slice(0, 10) } };
      await writeFile(path.join(evidence, prose.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
      console.log("Z21 independent seeded regional measurement:", JSON.stringify(result));
    }
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("#next-narration, [data-prose]").count(), 0);
  },
};
