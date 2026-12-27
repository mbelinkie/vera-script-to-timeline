/* global document, getComputedStyle, URL, location */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { assertReceipt, holdCommentRefresh, measureReference, recordNextRequests, withViewerSession } from "./measure-seed.mjs";
import { execFileSync } from "node:child_process";
import { bracketEndpoints } from "../../packages/project-service-host/browser/next/z22-data.js";
import { primaryOrdinals } from "../../packages/project-service-host/browser/next/z22-annotations.js";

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

async function assertSavedProse(next, saved, camera, state, viewport, { viewer = false } = {}) {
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
        role: el.getAttribute("role"), multiline: el.getAttribute("aria-multiline"),
        contenteditable: el.getAttribute("contenteditable"), tabIndex: el.tabIndex,
        focused: el.contains(document.activeElement),
        anchored: [...el.querySelectorAll("span[data-w]")].map(leaf => ({
          id: leaf.dataset.w,
          nested: leaf.childNodes.length === 1 && leaf.firstChild?.nodeName === "SPAN" &&
            leaf.firstChild.childNodes.length === 1 && leaf.firstChild.firstChild?.nodeType === 3,
          text: leaf.textContent,
        })),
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
            nested: word.nodeName === "SPAN" && word.parentElement.nodeName === "SPAN" &&
              word.parentElement.firstChild === word && word.firstChild === node &&
              word.childNodes.length === 1 && word.parentElement.childNodes.length === 1,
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
  if (viewer) assert.equal(writable, false, "Viewer has no edit controller");
  for (const [index, row] of rows.entries()) {
    const observed = actual[index];
    assert.equal(observed.left, row.id);
    assert.equal(observed.mount, "left");
    assert.equal(observed.rightProse, false);
    assert.equal(observed.block, row.id);
    assert.equal(observed.strip, row.id);
    const editable = writable && row.type === "narration" && row.state === "active" && row.plainDirection !== true;
    if (viewer) {
      for (const attr of ["readOnly", "label", "role", "multiline", "contenteditable"]) {
        assert.equal(observed[attr], null, "Viewer " + row.id + ": " + attr);
      }
      assert.equal(observed.tabIndex, -1, "Viewer paragraph is not focusable");
      assert.equal(observed.focused, false, "Viewer paragraph cannot receive editing focus");
      for (const anchor of observed.anchored) {
        assert.ok(anchor.nested, "Viewer anchored word retains span[data-w] > span > text: " + anchor.id);
        assert.equal(anchor.text, row.tokens?.find(token => token.id === anchor.id)?.value, anchor.id);
      }
    } else {
      assert.equal(observed.readOnly, editable ? null : "true");
      const kind = row.type === "direction" || row.plainDirection ? "Stage direction" : "Narration";
      assert.match(observed.label, new RegExp("^" + kind + (editable ? ", editable" : "") + ": .", "u"));
    }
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
      if (viewer) assert.ok(observed.words[i].nested, "Viewer saved run nesting " + token.id);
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
    const { caretOffset, inputRange, placeCaret } = await import("/next/z50-typing.js");
    const mount = document.createElement("div");
    document.querySelector("#next-doc-body").append(mount);
    const text = "A  B\nC";
    try {
      const tokens = ["A", "B", "C"].map((value, index) => {
        const startOffset = [0, 3, 5][index];
        return { id: "probe-" + index, value, startOffset, endOffset: startOffset + 1, spoken: true };
      });
      const rows = [
        { type: "narration", id: "whitespace-probe", text, tokens },
        { type: "direction", id: "direction-probe", text },
        { type: "narration", id: "editable-whitespace-probe", state: "active", text, tokens },
      ];
      const template = narrationTemplate(new URL(location.href).searchParams);
      for (const row of rows) mount.append(createNarrationRow(document, row, size, template, { editable: true }));
      const whitespace = [...mount.querySelectorAll("[data-prose]")].map(paragraph => {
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
        let selectionProbe = null;
        if (paragraph.isContentEditable) {
          const selection = document.getSelection();
          placeCaret(paragraph, 1);
          const start = [selection.anchorNode, selection.anchorOffset];
          placeCaret(paragraph, 6);
          selection.setBaseAndExtent(...start, selection.focusNode, selection.focusOffset);
          selectionProbe = { text: selection.getRangeAt(0).toString(), range: inputRange(paragraph, {}),
            caret: caretOffset(paragraph, selection) };
          selection.removeAllRanges();
          paragraph.blur();
        }
        return { text: paragraph.textContent, characters, editable: paragraph.isContentEditable, selectionProbe };
      });
      // Same width, different amounts of text: no fixed paragraph height.
      mount.style.width = "180px";
      const heights = [1, 40].map(count => {
        const text = Array(count).fill("word").join(" ");
        const tokens = Array.from({ length: count }, (_, i) => ({
          id: "length-" + i, value: "word", startOffset: i * 5, endOffset: i * 5 + 4, spoken: true,
        }));
        const paragraph = createNarrationRow(document, {
          type: "narration", state: "active", id: "length-" + count, text, tokens,
        }, size, template, { editable: true });
        mount.append(paragraph);
        return paragraph.getBoundingClientRect().height;
      });
      return { whitespace, heights };
    } finally { mount.remove(); }
  }, viewport);
  assert.equal(observed.whitespace.length, 3);
  assert.ok(observed.heights[0] > 0 && observed.heights[1] > observed.heights[0] * 2,
    "prose height grows with actual text");
  assert.deepEqual(observed.whitespace.map(row => row.editable), [false, false, true]);
  assert.deepEqual(observed.whitespace[2].selectionProbe, { text: "  B\nC", range: { start: 1, end: 6 }, caret: 6 });
  for (const row of observed.whitespace) {
    assert.equal(row.text, "A  B\nC");
    assert.equal(row.characters.map(character => character.text).join(""), row.text);
    for (const character of row.characters.filter(character => /\s/u.test(character.text))) {
      assert.ok(["preserve", "break-spaces"].includes(character.collapse), JSON.stringify(character));
    }
    assert.ok(row.characters[1].width > 0 && row.characters[2].width > 0, "both literal spaces occupy layout width");
    assert.ok(row.characters[5].top > row.characters[3].top, "literal newline moves following text onto another line");
  }
}

// Use the existing reference selector, not a special fixture or a forced
// paragraph height. Inspect real text rectangles and the native editable focus.
async function assertProseGeometry(next, region, state, viewport) {
  const target = next.locator(region.app.selector);
  assert.equal(await target.count(), 1);
  const observed = await target.evaluate(async paragraph => {
    const { caretOffset, inputRange, placeCaret } = await import("/next/z50-typing.js");
    const style = getComputedStyle(paragraph);
    const box = paragraph.getBoundingClientRect();
    const zoom = paragraph.currentCSSZoom;
    const walker = document.createTreeWalker(paragraph, 4);
    const lines = new Set();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) if (rect.width > 0) lines.add(Math.round(rect.top));
    }
    const wrap = style.textWrapStyle;
    const font = parseFloat(style.fontSize) * zoom;
    const text = paragraph.textContent;
    const cap = paragraph.querySelector('[data-z22-cap="start"][data-z52-drag]');
    let selectionProbe = null, outline = null;
    if (paragraph.isContentEditable && cap) {
      const selection = document.getSelection();
      const prefix = document.createRange();
      prefix.selectNodeContents(paragraph);
      prefix.setEndBefore(cap);
      const at = prefix.toString().length;
      const start = Math.max(0, at - 1), end = Math.min(text.length, at + 1);
      paragraph.focus({ preventScroll: true });
      outline = getComputedStyle(paragraph).outlineWidth;
      placeCaret(paragraph, start);
      const from = [selection.anchorNode, selection.anchorOffset];
      placeCaret(paragraph, end);
      selection.setBaseAndExtent(...from, selection.focusNode, selection.focusOffset);
      selectionProbe = { text: selection.getRangeAt(0).toString(), expected: text.slice(start, end),
        range: inputRange(paragraph, {}), start, end, caret: caretOffset(paragraph, selection) };
      selection.removeAllRanges();
      paragraph.blur();
    }
    return { width: box.width, height: box.height, lines: [...lines], zoom, wrap, font, outline,
      selectionProbe, unchanged: paragraph.textContent === text };
  });
  console.log("Z21 authoring prose geometry:", state, viewport, JSON.stringify(observed));
  assert.ok(observed.unchanged);
  assert.ok(observed.selectionProbe, "real editable representative has a wired visual start");
  const selection = observed.selectionProbe;
  assert.equal(selection.text, selection.expected);
  assert.deepEqual(selection.range, { start: selection.start, end: selection.end });
  assert.equal(selection.caret, selection.end);
  assert.ok(observed.lines.length > 1, "representative prose wraps naturally");
  if (state !== "default") assert.equal(observed.wrap, "auto", "authoring greedy wrap");
  if (state !== "default") {
    const [width, height, lines] = viewport === "1280x800" ? [502, 157, 6] : [387, 183, 7];
    const label = state === "text-small" ? "small" : "thumbs-off";
    assert.ok(Math.abs(observed.width - width) <= 2, label + " prose width: " + JSON.stringify(observed));
    assert.ok(Math.abs(observed.height - height) <= 2, label + " prose height: " + JSON.stringify(observed));
    assert.equal(observed.lines.length, lines, label + " prose line count: " + JSON.stringify(observed));
    assert.ok(Math.abs(observed.font - 14.5) < 0.1, label + " prose font: " + JSON.stringify(observed));
  }
  if (state === "text-small") {
    assert.ok(Math.abs(parseFloat(observed.outline) - 3) <= 0.5, "small prose focus: " + JSON.stringify(observed));
  }
}

// Real Viewer capture: identify the representative clip from the saved primary
// sequence, not a hardcoded slot UUID, text match, or overlay cap.
async function assertViewerClipCaps(page, region, saved) {
  const target = page.locator(region.app.selector);
  assert.equal(await target.count(), 1);
  assert.equal(await target.evaluate(node => getComputedStyle(node).cursor), "text");
  for (const selector of [":scope > span", ":scope > span > span"]) {
    const cursors = await target.locator(selector).evaluateAll(nodes => nodes.map(node => getComputedStyle(node).cursor));
    assert.deepEqual([...new Set(cursors)], ["text"], "Viewer prose cursor on " + selector);
  }
  const rowId = await target.getAttribute("data-prose");
  const row = saved.document.activeDraft.blocks.find(block => block.id === rowId);
  assert.ok(row, "representative prose belongs to a saved row");
  const clips = row.primaryVisualSequence.slots.filter(slot =>
    slot.kind === "content" && slot.relation.kind === "cutaway" &&
    slot.payload.kind === "visual" && slot.payload.pictureKind === "clip");
  assert.equal(clips.length, 1, "representative row contains one primary clip cutaway");
  const slot = clips[0];
  const bracket = bracketEndpoints(row).find(item => item.slotId === slot.id);
  assert.ok(bracket, "saved clip has both structural endpoints");
  const ordinal = primaryOrdinals(row, saved.document).get(slot.id);
  assert.ok(Number.isInteger(ordinal) && ordinal > 0);
  const caps = await target.locator("[data-z22-cap]").evaluateAll(nodes => nodes.map(node => {
    const glyph = getComputedStyle(node, "::after");
    return {
      edge: node.dataset.z22Cap, slot: node.dataset.z22Slot, token: node.dataset.z22Token,
      ordinal: Number(node.dataset.z22Ordinal), glyph: glyph.content,
      font: glyph.fontFamily, size: glyph.fontSize, weight: glyph.fontWeight,
      color: glyph.color, align: glyph.textAlign, lineHeight: glyph.lineHeight,
      tag: node.tagName, focusable: node.tabIndex >= 0,
      pointer: getComputedStyle(node).pointerEvents, cursor: getComputedStyle(node).cursor,
    };
  }));
  assert.deepEqual(caps.map(({edge,slot,token,ordinal,glyph}) => ({edge,slot,token,ordinal,glyph})), [
    {edge:"start",slot:slot.id,token:bracket.startTokenId,ordinal,glyph:'""'},
    {edge:"end",slot:slot.id,token:bracket.lastTokenId,ordinal,glyph:JSON.stringify(ordinal+"⟧")},
  ], "only the closing glyph is visible; both cap identities remain");
  assert.ok(caps.every(cap => cap.tag === "SPAN" && !cap.focusable && cap.pointer === "none"),
    "Viewer caps remain inert");
  assert.ok(caps.every(cap => cap.cursor === "default"), "Viewer caps have no drag cursor");
  const close = caps[1];
  assert.match(close.font, /monospace|Menlo/iu, "actual closing glyph uses lifted monospace");
  assert.equal(close.size, "13.5px");
  assert.equal(close.weight, "600");
  assert.equal(close.lineHeight, "13.5px");
  assert.equal(close.color, "rgb(36, 79, 105)");
  assert.equal(close.align, "center");
}

async function assertAuthoringStartCaps(next) {
  const caps = await next.locator('[data-prose][role="textbox"] [data-z22-cap="start"]').evaluateAll(nodes => nodes.map(node => {
    const shell = getComputedStyle(node), glyph = getComputedStyle(node, "::after");
    return { kind: node.dataset.dfFamily, drag: node.hasAttribute("data-z52-drag"),
      glyph: glyph.content, ordinal: node.dataset.z22Ordinal, text: node.textContent,
      font: [shell.fontFamily, glyph.fontFamily], color: [shell.color, glyph.color],
      cursor: [shell.cursor, glyph.cursor], pointer: [shell.pointerEvents, glyph.pointerEvents] };
  }));
  assert.ok(caps.some(cap => cap.kind === "z22-cap-open" && cap.drag), "seed has a wired still start");
  assert.ok(caps.some(cap => cap.kind === "z22-clip-cap-open" && cap.drag), "seed has a wired clip start");
  for (const cap of caps) {
    assert.equal(cap.glyph, JSON.stringify("⟦" + cap.ordinal));
    assert.equal(cap.text, "", "glyph never enters saved text");
    for (const font of cap.font) assert.match(font, /monospace/iu);
    assert.deepEqual(cap.color, Array(2).fill("rgb(36, 79, 105)"), "authoring start blue");
    assert.deepEqual(cap.cursor, Array(2).fill(cap.drag ? "ew-resize" : "default"));
    assert.deepEqual(cap.pointer, Array(2).fill(cap.drag ? "auto" : "none"));
  }
}

// Overlay caps are independent lifted chrome, not prose text runs. Their
// actual glyph must retain its own font and tracking in both authoring states.
async function assertOverlayCapTypography(next) {
  const caps = await next.locator('[data-prose][role="textbox"] [data-z34-cap] [data-z34-glyph]').evaluateAll(nodes =>
    nodes.map(node => {
      const style = getComputedStyle(node), glyph = getComputedStyle(node, "::after");
      return { edge: node.closest("[data-z34-cap]").dataset.overlayCap,
        size: [style.fontSize, glyph.fontSize], tracking: [style.letterSpacing, glyph.letterSpacing] };
    }));
  assert.ok(caps.some(cap => cap.edge === "open") && caps.some(cap => cap.edge === "close"),
    "seed includes both actual graphic overlay markers");
  for (const cap of caps) {
    assert.deepEqual(cap.size, ["13.5px", "13.5px"], "overlay glyph retains lifted font");
    assert.deepEqual(cap.tracking, ["normal", "normal"], "overlay glyph retains lifted tracking");
  }
}

// Remove actual local declarations from the mounted stylesheet, exercise the
// same positive assertions, and restore their exact CSSOM representation before
// taking any evidence. No source files, saved documents or fixtures are changed.
async function assertStyleMutation(next, kind, check, failure) {
  const changed = await next.evaluate(kind => {
    const mutations = {
      marker: ["data-z22-cap", "data-z22-slot", "role", ["color"]],
      wrap: ["z21-prose-thumbs-off", "z21-prose-text-small", "role", ["text-wrap-style"]],
      small: ["z21-prose-text-small", "data-prose", "role", ["inline-size", "font-size"]],
      compact: ["z21-prose-text-small", "1024x768", "role", ["letter-spacing"]],
      "compact-thumbs": ["z21-prose-thumbs-off", "1024x768", "role", ["letter-spacing"]],
      focus: ["z21-prose-text-small", "data-prose", ":focus", ["outline-width"]],
    };
    const [a, b, c, properties] = mutations[kind];
    return document.adoptedStyleSheets.flatMap((sheet, sheetIndex) =>
      [...sheet.cssRules].flatMap((rule, ruleIndex) => {
        const selector = rule.selectorText ?? "";
        if (![a, b, c].every(value => selector.includes(value)) ||
            !properties.some(property => rule.style.getPropertyValue(property))) return [];
        const original = rule.style.cssText;
        for (const property of properties) rule.style.removeProperty(property);
        return [{ sheetIndex, ruleIndex, original }];
      }));
  }, kind);
  try {
    assert.ok(changed.length > 0, "mutation found actual local declarations: " + kind);
    await assert.rejects(check, error => error.code === "ERR_ASSERTION" && failure.test(error.message));
    console.log("Z21 style negative control rejected:", kind);
  } finally {
    assert.ok(await next.evaluate(changed => changed.every(({ sheetIndex, ruleIndex, original }) => {
      const style = document.adoptedStyleSheets[sheetIndex].cssRules[ruleIndex].style;
      style.cssText = original;
      return style.cssText === original;
    }), changed), "style mutation restored exactly: " + kind);
  }
  await check();
}

// Exercise the actual account rather than simulating role in the producer page.
async function assertViewerProse({ browser, viewer, origin, projectId, saved, readSaved, viewport, size, reload, inputs }, camera) {
  const region = inputs.regions.regions.find(item => item.id === "s03.dfz-z21-prose.role-viewer");
  assert.equal(region?.status, "pending");
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const page = await session.context.newPage();
    await holdCommentRefresh(page);
    const traffic = recordNextRequests(page, session.origin);
    const errors = [];
    let navigations = 0;
    page.on("pageerror", error => errors.push(error.message));
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++; });
    try {
      await page.setViewportSize(size);
      await page.goto(session.origin + "/next/?project=" + projectId);
      const verify = async () => {
        const receipt = await assertReceipt(page, projectId, saved);
        assert.equal(receipt.headerContext.mode, "account");
        assert.equal(receipt.headerContext.role, "viewer");
        await page.evaluate(() => document.fonts.ready);
        await traffic.settled();
        await assertSavedProse(page, saved, camera, "default", viewport, { viewer: true });
        await assertTopology(page);
        await assertViewerClipCaps(page, region, saved);
      };
      await verify();
      if (reload) { await page.reload(); await verify(); }
      const target = page.locator(region.app.selector);
      assert.equal(await target.count(), 1);
      // The representative saved row has genuine anchor splits. Click the text
      // span of one such word, not a cap, annotation control or insertion gap.
      const text = target.locator("span[data-w] > span").first();
      assert.ok(await text.count(), "representative prose contains a materialized saved word");
      await text.scrollIntoViewIfNeeded();
      await traffic.settled();
      assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin));
      const snapshot = () => ({ url: page.url(), requests: traffic.requests.length,
        frames: traffic.frames.length, navigations });
      const before = snapshot();
      const assertNoEditingFocus = async () => {
        assert.equal(await target.evaluate(el => {
          const active = document.activeElement;
          const selection = document.getSelection();
          const anchor = selection?.anchorNode;
          const selected = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
          return el.contains(active) || !!active?.isContentEditable ||
            !!selected?.isContentEditable;
        }), false, "Viewer cannot focus an editable prose target");
      };
      await text.click();
      await assertNoEditingFocus();
      await page.keyboard.type("VERA_VIEWER_PROSE_SENTINEL_1561");
      await page.keyboard.press("Backspace");
      await assertNoEditingFocus();
      await verify();
      await traffic.settled();
      assert.deepEqual(snapshot(), before, "Viewer typing causes no requests or navigation");
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error("Z21 Viewer interaction traffic:", JSON.stringify([...traffic.requests, ...traffic.frames]
        .map(({ method, url }) => ({ method, path: new URL(url).pathname }))));
      throw error;
    } finally { await page.close(); }
  });
  assert.deepEqual(await readSaved(), saved, "Viewer typing leaves the producer's saved receipt unchanged");
  console.log("Z21 real Viewer prose read-only verified:", viewport, reload ? "reload" : "fresh");
}

export default {
  id: "z21-narration",
  async setup({ saved, report }) {
    const camera = canonicalCamera(saved);
    assert.ok(camera[report.allRows.nrq30]?.length > 0, "seed has camera words");
    return { camera };
  },
  async afterLoad(context, { camera }) {
    const { next, saved, viewport } = context;
    await assertSavedProse(next, saved, camera, "default", viewport);
    await assertTopology(next);
    const savedText = saved.document.activeDraft.blocks
      .filter((block) => block.type === "narration" || block.type === "direction")
      .map((block) => block.text);
    assert.deepEqual(await next.locator("#next-narration [data-prose]").allTextContents(), savedText);
    await assertViewerProse(context, camera);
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
        await assertAuthoringStartCaps(next);
        await assertOverlayCapTypography(next);
        await assertTopology(next);
        await assertWhitespaceLayout(next, viewport);
        await assertProseGeometry(next, prose, state, viewport);
        const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
        assert.deepEqual(receipt.head, saved);
      }
      if (state === "default") {
        await assertStyleMutation(next, "marker", () => assertAuthoringStartCaps(next), /authoring start blue/u);
      } else {
        const check = () => assertProseGeometry(next, prose, state, viewport);
        await assertStyleMutation(next, "wrap", check, /authoring greedy wrap/u);
        if (state === "thumbs-off" && viewport === "1024x768") {
          await assertStyleMutation(next, "compact-thumbs", check, /thumbs-off prose height/u);
        }
        if (state === "text-small") {
          await assertStyleMutation(next, "small", check, /small prose (width|height|font)/u);
          await assertStyleMutation(next, "focus", check, /small prose focus/u);
          if (viewport === "1024x768") {
            await assertStyleMutation(next, "compact", check, /small prose height/u);
          }
        }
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
