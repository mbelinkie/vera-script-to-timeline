/* global document, getComputedStyle */
import { URL } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { selectText } from "./select-text.mjs";
import { stateHook } from "./z41-library-footage.measure-state.mjs";

const selector = "[data-z41-card]";
// The logged note is the card title (DF-41), as r36's f.title.
const title = clip => clip.notes?.trim() || clip.video.title.trim();
function expectedUsage(saved) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { indexResearchClipUsageV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(indexResearchClipUsageV2(JSON.parse(readFileSync(0, "utf8")))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
}
// Only a clip placed and bound in the script has a verified cut in the seed. The others ask for
// a YouTube thumbnail, which the capture browser cannot reach, so they stay without a picture.
const cutClips = saved => new Set(saved.document.activeDraft.blocks.flatMap(block => [
  ...(block.frameBinding ? [block.researchClip?.clipId] : []),
  ...(block.primaryVisualSequence?.slots ?? []).filter(slot => slot.payload?.frameBinding)
    .map(slot => slot.payload.researchClip?.clipId),
]));
async function assertCards(next, viewport, expected, cut = new Set()) {
  for (const card of expected.filter(c => cut.has(c.id))) {
    await next.locator(cardSelector(card.id) + '[data-z41-media="frame"]').waitFor({ state: "attached", timeout: 60_000 });
  }
  const actual = await next.locator(selector).evaluateAll(nodes => Promise.all(nodes.map(async node => {
    // A card may say "frame" only with a picture this browser can decode in its thumbnail.
    let painted = node.querySelector("[data-fthumb]").style.backgroundImage;
    const source = /^url\("(data:image\/png;base64,[^"]+)"\)$/u.exec(painted)?.[1];
    if (source) {
      const image = new globalThis.Image();
      image.src = source;
      await image.decode();
      painted = image.naturalWidth > 0 && image.naturalHeight > 0;
    }
    return { painted,
    id: node.getAttribute("data-z41-card"), projectId: node.getAttribute("data-z41-project"),
    version: Number(node.getAttribute("data-z41-version")),
    title: node.querySelector("[data-ftitle]").textContent.trim(),
    labels: [...node.querySelectorAll("[data-flabfilter]")].map(l => l.textContent.trim()),
    transcript: node.querySelector("[data-ftr]").textContent.trim(),
    start: Number(node.getAttribute("data-z41-start-ms")), end: Number(node.getAttribute("data-z41-end-ms")),
    scriptCount: Number(node.getAttribute("data-z41-script-count")), stashCount: Number(node.getAttribute("data-z41-stash-count")),
    variant: node.getAttribute("data-df-variant"), media: node.getAttribute("data-z41-media"),
    owner: node.parentElement.getAttribute("aria-label"),
    // DF-71: a clip with a saved range can be placed as sound only.
    soundOnly: [...node.querySelectorAll("[data-z71-place-audio]")].map(b => [b.textContent, b.disabled]),
    // #2518: the same sound can go to Stash without selecting words.
    stashSound: [...node.querySelectorAll("[data-z44-capture-audio]")].map(b => [b.textContent, b.disabled]),
    // Uses, placement and labels are wired (#2227); a preview is too, for a clip with a saved range.
    inert: [...node.querySelectorAll("button:not([data-z71-place-audio], [data-z44-capture-audio])")].every(b => !b.disabled &&
      b.hasAttribute("data-z41-unwired") !== ((node.hasAttribute("data-z55-preview") &&
        (b.hasAttribute("data-fthumb") || b.hasAttribute("data-ftitle"))) ||
        ["data-fpill", "data-fplace", "data-flabfilter", "data-flabadd", "data-flabrm"].some(name => b.hasAttribute(name)))),
    unsafe: !!node.querySelector("img, video, audio, a[href], iframe, [draggable=true]") ||
      node.querySelector("[data-ftrmark]").textContent !== "",
    };
  })));
  assert.deepEqual(actual, expected.map(card => ({ ...card, variant: viewport, media: cut.has(card.id) ? "frame" : "unavailable",
    painted: cut.has(card.id) ? true : "",
    owner: "Project footage", soundOnly: [["Place audio only", false]],
    stashSound: [["Add audio only to Stash", false]], inert: true, unsafe: false })));
}
async function assertLayout(next, viewport) {
  const errors = await next.locator(selector).evaluateAll(async nodes => {
    const failures = [];
    // Fractional DOM geometry only, not a pixel-comparison tolerance.
    const epsilon = 1;
    const bounds = node => node.getBoundingClientRect();
    const insideX = (inner, outer) => inner.left >= outer.left - epsilon && inner.right <= outer.right + epsilon;
    const insideY = (inner, outer) => inner.top >= outer.top - epsilon && inner.bottom <= outer.bottom + epsilon;
    const textRects = node => {
      const walker = document.createTreeWalker(node, 4); // SHOW_TEXT
      const rects = [];
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!text.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const rect of range.getClientRects()) {
          if (rect.width && rect.height) rects.push({ rect, parent: text.parentElement });
        }
      }
      return rects;
    };
    function inspect(card, probe = false) {
      const check = (ok, message) => {
        if (!ok) failures.push(card.getAttribute("data-z41-title") + ": " + message);
      };
      const head = card.querySelector("[data-fhead]");
      const title = card.querySelector("[data-ftitle]");
      const meta = card.querySelector('[data-df-node="0.0.1.1"]');
      const labels = card.querySelector("[data-flabs]");
      const summary = card.querySelector("[data-ftr]");
      const footer = card.querySelector("[data-ffoot]");
      check(insideX(bounds(head), bounds(card)) && insideX(bounds(labels), bounds(head)),
        "label row extends beyond header/card");
      check(insideX(bounds(summary), bounds(card)), "summary extends beyond card");
      check(bounds(title).bottom <= bounds(meta).top + epsilon, "date overlaps title");
      // A logger's name can wrap the details: each further line is a whole 15px, so the cards below stay on their pixels.
      const margins = getComputedStyle(meta), taken = bounds(meta).height + parseFloat(margins.marginTop) + parseFloat(margins.marginBottom);
      const further = (taken - 14.85) / 15;
      check(Math.abs(further - Math.round(further)) < 0.01, "details line leaves the cards below between pixels: " + taken);
      check(bounds(meta).bottom <= bounds(labels).top + epsilon, "date overlaps labels");
      check(bounds(head).bottom <= bounds(summary).top + epsilon, "summary overlaps header");
      check(bounds(summary).bottom <= bounds(footer).top + epsilon, "summary overlaps footer");
      for (const element of [meta, summary]) {
        const runs = textRects(element);
        check(runs.length > 0, "missing date/summary text geometry");
        for (const { rect, parent } of runs) {
          check(insideX(rect, bounds(element)) && insideY(rect, bounds(element)), "date/summary text outside its block");
          // Ignore the scrolling list and viewport: off-screen cards are valid.
          for (let ancestor = parent; ancestor && card.contains(ancestor); ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            const outer = bounds(ancestor);
            if (style.overflowX !== "visible") check(insideX(rect, outer), "date/summary horizontally clipped");
            if (style.overflowY !== "visible") check(insideY(rect, outer), "date/summary vertically clipped");
          }
        }
      }
      const chips = [...labels.querySelectorAll("[data-flab]")];
      for (const [index, chip] of chips.entries()) {
        const filter = chip.querySelector("[data-flabfilter]");
        const remove = chip.querySelector("[data-flabrm]");
        const dot = chip.firstElementChild;
        const outer = bounds(chip);
        check(insideX(outer, bounds(labels)) && insideY(outer, bounds(labels)), "label outside row");
        for (const part of [filter, remove, dot]) {
          check(insideX(bounds(part), outer) && insideY(bounds(part), outer), "label control outside chip");
        }
        check([bounds(dot).width, bounds(dot).height].every(size => Math.abs(size - 8) <= epsilon) &&
          [bounds(remove).width, bounds(remove).height].every(size => Math.abs(size - 18) <= epsilon),
          "dot or remove control compressed");
        check(bounds(dot).right <= bounds(filter).left + epsilon &&
          bounds(filter).right <= bounds(remove).left + epsilon, "overlapping label controls");
        const runs = textRects(filter);
        check(runs.length > 0, "label text has no geometry");
        for (const { rect } of runs) {
          check(insideX(rect, bounds(filter)) && insideY(rect, outer), "label text outside chip");
        }
        if (runs.length === 1) check(Math.abs(outer.height - 22) <= epsilon, "one-line chip changed height");
        if (probe && index === 0) check(runs.length === 1, "short label wrapped");
        if (probe && index > 0) check(runs.length > 1 && outer.height > 22, "long label did not wrap/grow");
      }
      const add = labels.querySelector("[data-flabadd]");
      check(insideX(bounds(add), bounds(labels)) && insideY(bounds(add), bounds(labels)), "add-label outside row");
    }
    for (const node of nodes) inspect(node);
    // Exercise a long word and a multiword label on each mounted template.
    // Use the real renderer and CSS, never a persisted catalog/seed change.
    const { renderFootageCard, ownedLibraryCard } = await import("/next/z41-library-footage.js");
    const seen = new Set();
    for (const node of nodes) {
      const template = node.getAttribute("data-df-lift");
      if (seen.has(template)) continue;
      seen.add(template);
      const card = ownedLibraryCard(node);
      const probe = renderFootageCard(document, node.getAttribute("data-df-variant"), {
        ...card, clipId: "z41-layout-probe-" + seen.size, title: "Label wrapping probe",
        labels: ["Tide", "A long descriptive label with several words ".repeat(4).trim(), "LongUnbrokenLabel".repeat(12)],
      });
      const list = node.parentElement;
      const { scrollTop, scrollLeft } = list;
      try {
        list.append(probe);
        inspect(probe, true);
      } finally {
        probe.remove();
        list.scrollTop = scrollTop;
        list.scrollLeft = scrollLeft;
      }
    }
    return failures;
  });
  assert.deepEqual(errors, [], "Z41 date, summary and chip geometry at " + viewport);
}
const cardSelector = id => selector + '[data-z41-card="' + id + '"]';
const unavailable = '"Not available yet"';
const controlStyle = locator => locator.evaluate(node => {
  const style = getComputedStyle(node);
  return { active: document.activeElement === node, keyboard: node.matches(":focus-visible"),
    ring: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor,
    note: getComputedStyle(node, "::after").content, height: node.getBoundingClientRect().height };
});
async function assertRest(next) {
  const resting = await next.locator(selector + " button").evaluateAll(nodes => nodes.map(node => ({
    name: node.getAttribute("aria-label"), focus: node.matches(":focus-visible"),
    ring: getComputedStyle(node).outlineStyle, note: getComputedStyle(node, "::after").content,
    place: node.hasAttribute("data-fplace") ? { width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height,
      display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility,
      opacity: getComputedStyle(node).opacity, clip: getComputedStyle(node).clip } : null,
  })));
  assert.ok(resting.length);
  for (const control of resting) {
    assert.equal(control.focus, false, control.name);
    assert.equal(control.ring, "none", control.name);
    assert.equal(control.note, "none", control.name);
    if (control.place) {
      assert.equal(control.place.width, 158, control.name);
      assert.equal(control.place.height, 28, control.name);
      assert.notEqual(control.place.display, "none", control.name);
      assert.equal(control.place.visibility, "visible", control.name);
      assert.equal(control.place.opacity, "1", control.name);
      assert.equal(control.place.clip, "auto", control.name);
    }
  }
}
// Compare all card and footer controls relative to their own card so native
// script selection/scroll cannot hide a change in Library geometry.
async function placementGeometry(next) {
  const cards = await next.locator(selector).evaluateAll(nodes => nodes.map(card => {
    const bounds = card.getBoundingClientRect();
    const footer = card.querySelector("[data-ffoot]");
    const button = footer.querySelector("[data-fplace]");
    const pill = footer.querySelector("[data-fpill]");
    const fr = footer.getBoundingClientRect(), br = button.getBoundingClientRect();
    const pr = pill?.getBoundingClientRect();
    const style = getComputedStyle(button);
    const rect = node => { const r = node.getBoundingClientRect(); return [r.x - bounds.x, r.y - bounds.y, r.width, r.height]; };
    return { id: card.getAttribute("data-z41-card"), button: [br.width, br.height],
      right: fr.right - br.right, gap: pr ? br.left - pr.right : null,
      statusWidth: pr?.width ?? null, visibility: style.visibility, clip: style.clip,
      opacity: style.opacity, display: style.display, text: button.textContent,
      geometry: [bounds.width, bounds.height, ...[...card.querySelectorAll("[data-ffoot], button")].map(rect)] };
  }));
  assert.ok(cards.length, "placement geometry covers the live catalog");
  for (const card of cards) {
    assert.deepEqual(card.button, [158, 28], card.id + " visible placement footprint");
    assert.equal(card.right, 0, card.id + " right-aligned placement");
    assert.equal(card.visibility, "visible", card.id);
    assert.equal(card.clip, "auto", card.id);
    assert.equal(card.opacity, "1", card.id);
    assert.notEqual(card.display, "none", card.id);
    if (card.statusWidth !== null) {
      assert.equal(card.statusWidth, 96, card.id + " fixed usage slot");
      assert.ok(card.gap >= 5, card.id + " nonoverlapping footer slots");
    }
  }
  return cards;
}
async function assertPlacementSelection(next, saved) {
  const before = await placementGeometry(next);
  assert.ok(before.every(card => card.text === "Place in script…"), "unselected labels");
  const row = saved.document.activeDraft.blocks.find(block => block.tokens?.filter(token => token.spoken !== false).length >= 3);
  assert.ok(row, "seeded narration for placement selection");
  const words = row.tokens.filter(token => token.spoken !== false);
  const prose = next.locator(`[data-prose="${row.id}"]`);
  await selectText(next, prose, words[1].startOffset, words[2].endOffset);
  await next.waitForFunction(() => [...document.querySelectorAll("[data-z41-card] [data-fplace]")]
    .every(button => button.getAttribute("data-library-selected") === "true"));
  const selected = await placementGeometry(next);
  assert.ok(selected.every(card => card.text === "Add to selected words" || /^⚠ Add · [\d.]+s too short$/u.test(card.text)), "selected labels");
  const geometry = cards => cards.map(({ text: _text, ...card }) => card);
  assert.deepEqual(geometry(selected), geometry(before), "selecting narration does not move any Library control");
  // A native caret gesture clears the retained selection without writing.
  const assertCleared = async () => {
    await next.waitForFunction(rowId => {
      const selection = document.getSelection();
      return selection?.rangeCount === 1 && selection.isCollapsed &&
        document.activeElement?.closest("[data-prose]")?.getAttribute("data-prose") === rowId &&
        [...document.querySelectorAll("[data-z41-card] [data-fplace]")].every(button =>
          button.textContent === "Place in script…" && !button.hasAttribute("data-library-selected"));
    }, row.id);
    assert.deepEqual(await placementGeometry(next), before, "clearing selection restores labels only");
  };
  await selectText(next, prose, words[1].startOffset, words[1].startOffset);
  await assertCleared();
  // The same words can be selected anew, and an unmodified navigation key
  // also clears them without shifting any control.
  await selectText(next, prose, words[1].startOffset, words[2].endOffset);
  await next.waitForFunction(() => [...document.querySelectorAll("[data-z41-card] [data-fplace]")]
    .every(button => button.getAttribute("data-library-selected") === "true"));
  assert.deepEqual(await placementGeometry(next), selected, "native reselection restores the same labels and geometry");
  await next.keyboard.press("ArrowRight");
  await assertCleared();
}
async function assertKeyboard(control) {
  const style = await controlStyle(control);
  assert.ok(style.active && style.keyboard, "real keyboard focus: " + await control.getAttribute("aria-label"));
  assert.equal(style.ring, "solid");
  assert.equal(style.width, "2px");
  assert.equal(style.color, "rgb(196, 155, 80)");
  const unwired = await control.getAttribute("data-z41-unwired") !== null;
  assert.equal(style.note, unwired ? unavailable : "none");
  if (await control.getAttribute("data-fplace") !== null) assert.equal(style.height, 28, "Place keeps its visible height on focus");
  return unwired;
}
async function exerciseKeyboard(next, card, expected) {
  const thumb = card.locator("[data-fthumb]");
  assert.equal(await thumb.getAttribute("tabindex"), "-1");
  await thumb.hover();
  const preview = await card.getAttribute("data-z55-preview") !== null;
  assert.equal((await controlStyle(thumb)).note, preview ? "none" : unavailable);
  // Z55 owns playback activation. Establish the same pointer focus starting
  // position here without starting a media request in the card-only test.
  if (preview) {
    // Pointer-down establishes native pointer focus; release outside the card
    // to leave activation to the dedicated Z55 playback test.
    await next.mouse.down();
    await next.mouse.move(0, 0);
    await next.mouse.up();
  } else await thumb.click();
  await next.mouse.move(0, 0);
  const pointer = await controlStyle(thumb);
  assert.equal(pointer.keyboard, false);
  assert.equal(pointer.ring, "none");
  assert.equal(pointer.note, "none");
  // The pointer establishes a starting position; all subsequent focus is native Tab.
  const controls = [card.locator("[data-ftitle]")];
  for (let i = 0; i < expected.labels.length; i++) {
    controls.push(card.locator("[data-flabfilter]").nth(i), card.locator("[data-flabrm]").nth(i));
  }
  controls.push(card.locator("[data-flabadd]"));
  if (expected.scriptCount) controls.push(card.locator("[data-fpill]"));
  controls.push(card.locator("[data-fplace]"));
  for (const control of controls) {
    await next.keyboard.press("Tab");
    if (await assertKeyboard(control)) {
      // Trusted keyboard activation, not a dispatched synthetic keydown.
      for (const key of ["Enter", "Space"]) {
        await next.keyboard.press(key);
        await assertKeyboard(control);
      }
    }
  }
  for (const control of controls.slice(0, -1).reverse()) {
    await next.keyboard.press("Shift+Tab");
    await assertKeyboard(control);
  }
  await next.evaluate(() => document.activeElement?.blur());
  await assertRest(next);
}
async function exerciseJump(next, expected, usage) {
  // A single saved use may be audio or a hidden attachment. Require a real
  // rendered Z31 occurrence, and verify its row and placement against the receipt.
  let destination;
  for (const clip of expected.filter(c => c.scriptCount === 1)) {
    const use = usage.find(u => u.clipId === clip.id && u.researchProjectId === clip.projectId)?.scriptUses[0];
    if (!use) continue;
    const target = next.locator('[data-z31-footage][data-z31-clip="' + clip.id + '"]');
    if (await target.count() === 1 &&
        await target.getAttribute("data-z31-row") === use.rowId &&
        await target.getAttribute("data-z31-placement") === use.placementId) {
      destination = { clip, use, target };
      break;
    }
  }
  assert.ok(destination, "seed must contain a reachable once-used Z31 clip");
  const { clip, use, target } = destination;
  const pill = next.locator(cardSelector(clip.id) + " [data-fpill]");
  await pill.scrollIntoViewIfNeeded();
  const start = await target.evaluate(node => {
    const pane = node.closest("[data-scroller]");
    const max = pane.scrollHeight - pane.clientHeight;
    const ideal = Math.min(max, Math.max(0, pane.scrollTop +
      node.getBoundingClientRect().top - pane.getBoundingClientRect().top - 90));
    pane.scrollTop = ideal > max / 2 ? 0 : max;
    return pane.scrollTop;
  });
  await next.evaluate(() => {
    globalThis.__z41JumpEvents = [];
    document.addEventListener("vera:footage-jump", event => globalThis.__z41JumpEvents.push(event.detail), { once: true });
  });
  await pill.click();
  assert.deepEqual(await next.evaluate(() => {
    const seen = globalThis.__z41JumpEvents;
    delete globalThis.__z41JumpEvents;
    return seen;
  }), [{ use: { projectId: clip.projectId, clipId: clip.id,
    version: Number(await target.getAttribute("data-z31-clip-version")), rowId: use.rowId, placementId: use.placementId, surface: "script" } }]);
  await next.waitForFunction(id => {
    const card = document.querySelector('[data-z31-footage][data-z31-clip="' + id + '"]');
    return card?.getAnimations().length === 1;
  }, clip.id);
  const landing = await target.evaluate(node => {
    const pane = node.closest("[data-scroller]");
    const card = node.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
    return { top: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight,
      offset: card.top - bounds.top, visible: card.bottom > bounds.top && card.top < bounds.bottom };
  });
  assert.notEqual(landing.top, start, "real jump moves the script pane");
  assert.ok(landing.visible && (Math.abs(landing.offset - 90) < 1 ||
    (landing.top <= 1 && landing.offset <= 90) ||
    (landing.top >= landing.max - 1 && landing.offset >= 90)), JSON.stringify(landing));
  console.log("Z41 live jump destination:", JSON.stringify({ clipId: clip.id, ...use, landing }));
  await target.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
}
export default {
  id: "z41-library-footage",
  async setup({ saved, report, inputs }) {
    assert.ok(report.research?.projectId);
    const usage = expectedUsage(saved);
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.equal(regions.filter(r => r.id.startsWith("s03.dfz-z41-footage-")).length, 9);
    return { usage, regions, projectId: report.research.projectId,
      identities: Object.values(report.research.clips).map(c => c.id) };
  },
  async afterLoad({ next, receipt, saved, responses, requests, frames, origin, projectId, viewport }, state) {
    const base = origin + "/authoring/research/" + projectId + "/projects";
    const projectResponse = responses.find(r => r.url === base && r.status === 200);
    assert.ok(projectResponse, "authorized Research project list");
    const { projects } = await projectResponse.response.json();
    assert.ok(projects.some(p => p.id === state.projectId));
    const listResponse = responses.find(r => r.url === base + "/" + state.projectId + "/clips" && r.status === 200);
    assert.ok(listResponse, "authorized Research clip list");
    const { clips } = await listResponse.response.json();
    assert.deepEqual(new Set(clips.map(c => c.id)), new Set(state.identities));
    const ordered = [...clips].sort((a,b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0) ||
      title(a).localeCompare(title(b), undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
    const expected = ordered.map(c => {
      assert.equal(c.projectId, state.projectId);
      const usage = state.usage.find(u => u.clipId === c.id && u.researchProjectId === c.projectId);
      return { id: c.id, projectId: c.projectId, version: c.version,
        title: title(c), labels: c.tags ?? [], transcript: c.englishText?.trim() || c.selection.text?.trim() || "No saved transcript",
        start: c.selection.exportStartMs, end: c.selection.exportEndMs,
        scriptCount: usage?.scriptCount ?? 0, stashCount: usage?.stashCount ?? 0 };
    });
    assert.ok(expected.some(c => c.scriptCount === 0 && c.stashCount === 0), "unplaced catalog clip");
    assert.ok(expected.some(c => c.scriptCount > 1), "multiple saved uses");
    assert.ok(expected.some(c => c.labels.length > 1), "several labels");
    const cut = cutClips(saved);
    assert.ok(expected.some(c => cut.has(c.id)) && expected.some(c => !cut.has(c.id)), "cut and uncut clips");
    await assertCards(next, viewport, expected, cutClips(saved));
    const before = requests.length, framesBefore = frames.length, url = next.url();
    await assertLayout(next, viewport);
    const cards = next.locator(selector);
    // Restore native scroll positions before the shared frame/region captures.
    const scrollOwners = await cards.first().evaluateHandle(node => {
      const owners = [document.querySelector("#next-page-scroller")];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) owners.push(parent);
      return [...new Set(owners.filter(Boolean))].map(owner => ({ owner, top: owner.scrollTop, left: owner.scrollLeft }));
    });
    await next.mouse.move(0, 0);
    await next.evaluate(() => document.activeElement?.blur());
    try {
      await assertRest(next);
      await assertPlacementSelection(next, saved);
      const labelled = expected.find(c => c.labels.length > 1);
      const repeated = expected.find(c => c.scriptCount > 1);
      const once = expected.find(c => c.scriptCount === 1);
      assert.ok(once, "one saved use");
      for (const clip of new Set([labelled, repeated, once])) {
        await exerciseKeyboard(next, next.locator(cardSelector(clip.id)), clip);
      }
      // Preserve coverage of every unwired control, including other variants.
      await cards.locator("button[data-z41-unwired]").evaluateAll(nodes => nodes.forEach(node => {
        node.click();
        node.dispatchEvent(new node.ownerDocument.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      }));
      await exerciseJump(next, expected, state.usage);
    } finally {
      await next.mouse.move(0, 0);
      await next.evaluate(() => document.activeElement?.blur());
      await scrollOwners.evaluate(owners => {
        for (const { owner, top, left } of owners) { owner.scrollTop = top; owner.scrollLeft = left; }
      });
      await scrollOwners.dispose();
    }
    await assertRest(next);
    await assertCards(next, viewport, expected, cutClips(saved));
    assert.equal(next.url(), url);
    assert.equal(requests.length, before, "keyboard, pointer and jump make no requests");
    assert.equal(frames.length, framesBefore, "no new frame reads");
    assert.deepEqual(receipt.head, saved);
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    assert.ok(requests.every(r => r.method === "GET" && new URL(r.url).origin === origin));
    state.expected = expected;
    state.cut = cutClips(saved);
  },
  async resized({ next, viewport }, state) {
    // setViewportSize can resolve before the matchMedia change dispatch. Wait
    // for the actual new card mount, then verify the entire catalog as before.
    await next.locator(selector + '[data-df-variant="' + viewport + '"]').first().waitFor({ state: "attached" });
    await assertCards(next, viewport, state.expected, state.cut);
    await assertLayout(next, viewport);
  },
  async empty({ next, emptySaved }) {
    assert.equal(await next.locator(selector).count(), 0, "ambiguous catalog does not fall through to another project");
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.deepEqual(receipt.head, emptySaved);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
