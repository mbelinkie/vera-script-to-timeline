/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { seedId } from "../seed-design-script.mjs";
import { projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";
import { measureReference } from "./measure-seed.mjs";
import { measureRegions } from "./seed-measure.mjs";
import { withMeasurementState } from "./measure-region.mjs";
import { stateHook, z35RegionPrefix } from "./z35-visual-chrome.measure-state.mjs";

const owned = "[data-z35-return], [data-z35-addzone]";
const shape = cards => cards.filter(card => card.compact).map(card => ({
  slot: card.slotId, kind: card.kind, framing: card.framing,
  start: card.startTokenIndex, end: card.endTokenIndexExclusive, ordinal: card.humanOrdinal,
}));

function oracle(saved) {
  const rows = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8"))).rows));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
  const blocks = saved.document.activeDraft.blocks;
  const byId = new Map(rows.map(row => [row.blockId, row]));
  const result = [];
  for (const block of blocks) {
    const eligible = (block.type === "narration" && block.state === "active" && !block.plainDirection) ||
      (block.type === "visual_only" && block.state !== "excluded");
    const canonical = byId.get(block.id);
    const cards = canonical?.renderable ? shape(canonical.cards) : [];
    if (block.type === "narration") {
      assert.deepEqual(shape(projectReturnCards(block, blocks).cards), cards,
        "saved compact appearance parity: " + block.id);
    }
    if (eligible) result.push({ id: block.id, cards });
    else assert.equal(cards.length, 0, "ineligible row cannot own a resumption");
  }
  return { expected: result, cardOrder: expectedCardOrder(blocks, byId) };
}

// Independent saved-document oracle: use canonical appearances for camera
// coalescing and returns, and canonical primary/overlay positions for order.
function expectedCardOrder(blocks, byId) {
  const owner = (payload, pin = payload?.researchClip, event) => {
    if (payload?.kind === "on_camera") return event ? null : "z30";
    if (payload?.kind === "undefined") return event ? null : "z32";
    if (payload?.kind !== "visual") return null;
    if (payload.pictureKind === "graphic") return "z33";
    if (event && (event.lowerThird || event.quoteBox || event.table)) return null;
    if (payload.pictureKind === "clip" || payload.pictureKind === "unresolved_visual" &&
        pin?.researchProjectId && pin?.clipId) return "z31";
    if (event || payload.researchQuotePicture) return null;
    if (payload.pictureKind === "unresolved_visual" && payload.source?.kind === "unresolved_visual" &&
        payload.source.wantedPictureKind !== undefined) {
      return ["image", "capture"].includes(payload.source.wantedPictureKind) ? "z32" : null;
    }
    return ["image", "capture", "intentional_placeholder", "unresolved_visual"].includes(payload.pictureKind) ? "z32" : null;
  };
  return blocks.filter(block => ["narration", "visual_only"].includes(block.type)).map(block => {
    const cards = [];
    if (block.type === "visual_only") {
      [block, ...(block.additionalVisuals ?? [])].forEach((item, index) => {
        const kind = owner(item.payload, item.researchClip);
        if (kind) cards.push({ id: index ? item.payload.payloadId : block.id, owner: kind });
      });
    } else {
      const canonical = byId.get(block.id);
      const slots = block.primaryVisualSequence.slots;
      const positioned = [];
      for (const card of canonical?.cards ?? []) {
        const slot = slots.find(item => item.id === card.slotId);
        if (!slot || card.startTokenIndex === null) continue;
        const kind = card.compact ? "z35" : owner(slot.payload);
        if (!kind) continue;
        const resumption = card.compact && canonical.returns.find(item =>
          item.parentSlotId === card.slotId && item.startTokenIndex === card.startTokenIndex);
        const anchor = resumption ? slots.find(item => item.id === resumption.returnSlotId)?.inpoint : slot.boundaryBefore?.anchor;
        positioned.push({ id: resumption ? resumption.returnSlotId : slot.id, owner: kind,
          order: card.startTokenIndex - (anchor?.affinity === "after" ? 0.5 : 0), primary: true });
      }
      for (const event of block.overlayEvents ?? []) {
        const kind = owner(event.payload, event.payload?.researchClip, event);
        if (!kind) continue;
        const projected = canonical?.overlays.find(item => item.overlayEventId === event.id);
        assert.ok(Number.isInteger(projected?.startTokenIndex), "seeded overlay has a canonical word start: " + event.id);
        positioned.push({ id: event.id, owner: kind, primary: false,
          order: projected.startTokenIndex + (event.timing.start.anchor?.affinity === "after" ? 0.5 : 0) });
      }
      positioned.sort((a, b) => a.order - b.order || Number(b.primary) - Number(a.primary) || a.id.localeCompare(b.id));
      cards.push(...positioned.map(({ id, owner }) => ({ id, owner })));
      for (const item of block.unattachedVisuals ?? []) {
        const kind = owner(item.payload);
        if (kind) cards.push({ id: item.slotId, owner: kind });
      }
    }
    return { id: block.id, cards };
  });
}

async function assertRightOrder(next, expected, viewport) {
  const actual = await next.locator('#z20-script > [data-z20-kind="row"] > [data-z20-mount="right"]').evaluateAll(cells =>
    cells.map(cell => ({
      id: cell.getAttribute("data-rowid"),
      cards: [...cell.children].filter(node => node.hasAttribute("data-slot") ||
        node.hasAttribute("data-z35-return") || node.hasAttribute("data-next-card-slot")).map(node => ({
        id: node.getAttribute("data-next-card-slot"),
        owner: node.hasAttribute("data-z30-card") ? "z30" : node.hasAttribute("data-z31-footage") ? "z31" :
          node.hasAttribute("data-z32-occurrence") ? "z32" : node.hasAttribute("data-z33-card") ? "z33" :
          node.hasAttribute("data-z35-return") ? "z35" : null,
        declared: node.getAttribute("data-next-card-owner"),
      })),
    })));
  const byId = new Map(expected.map(row => [row.id, row.cards]));
  assert.ok(expected.every(row => actual.some(cell => cell.id === row.id)), "every saved visual row is mounted");
  for (const row of actual) {
    assert.equal(new Set(row.cards.map(card => card.id)).size, row.cards.length, "no duplicate slot: " + row.id);
    assert.ok(row.cards.every(card => card.id && card.owner === card.declared), "every card has its single owner: " + row.id);
    assert.deepEqual(row.cards.map(({ id, owner }) => ({ id, owner })), byId.get(row.id) ?? [], "saved card order: " + row.id);
  }
  console.log("Z20 shared card order verified:", viewport, actual.length, "rows,", actual.reduce((n, row) => n + row.cards.length, 0), "cards");
}

// r36's chip label (buildItem): SHORT_NAME of the resumed visual and its ordinal.
export const labelFor = (block, card) => {
  if (card.kind === "on_camera") return "↩ OC resumes";
  const payload = block.primaryVisualSequence.slots.find(slot => slot.id === card.slot).payload;
  const pin = payload.researchClip;
  const validId = id => typeof id === "string" && id.length > 0;
  let name = "Visual";
  if (card.kind === "undefined") name = "Undefined";
  else if (payload.kind === "visual") {
    const picture = payload.pictureKind;
    if (picture === "clip" || (picture === "unresolved_visual" &&
        validId(pin?.researchProjectId) && validId(pin?.clipId))) name = "Footage";
    else if (picture === "graphic") name = "Graphic";
    else if (!payload.researchQuotePicture) {
      if (picture === "unresolved_visual" && payload.source?.kind === "unresolved_visual" &&
          payload.source.wantedPictureKind !== undefined) {
        name = new Map([["image", "Still Image"], ["capture", "Web Capture"]])
          .get(payload.source.wantedPictureKind) ?? "Visual";
      } else {
        name = new Map([["image", "Still Image"], ["capture", "Web Capture"],
          ["intentional_placeholder", "Placeholder"], ["unresolved_visual", "Need to Find"]])
          .get(picture) ?? "Visual";
      }
    }
  }
  return "↩ " + name + " " + (card.ordinal || "") + " resumes";
};

// The seeded session is a producer, so the chrome is the editable default.
async function assertChrome(next, saved, expected, viewport) {
  const variant = "default";
  // The explicit words-only capture fixture uses r36's zero-thumbnail insertion
  // zone (6 CSS px); all other states retain the normal 10 CSS px zone.
  const expectedGapHeight = new URL(next.url()).searchParams.get("thumbs") === "0" ? 6 : 10;
  const actual = await next.locator('#z20-script > [data-z20-kind="row"] > [data-z20-mount="right"]').evaluateAll(cells =>
    cells.map(cell => {
      const direct = [...cell.children];
      const returns = direct.filter(node => node.hasAttribute("data-z35-return"));
      const zones = direct.filter(node => node.hasAttribute("data-z35-addzone"));
      const visual = node => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === "visible" &&
          getComputedStyle(node).display !== "none";
      };
      const controls = node => [...node.querySelectorAll("button")].map(button => ({
        type: button.type, disabled: button.getAttribute("aria-disabled"), tab: button.getAttribute("tabindex"),
        popup: button.getAttribute("aria-haspopup"), frame: button.getAttribute("data-frame"),
        pressed: button.getAttribute("aria-pressed"), text: button.textContent.trim(),
        label: button.getAttribute("aria-label"), unwired: button.getAttribute("data-z35-unwired"),
        note: getComputedStyle(button, "::after").display,
      }));
      return {
        id: cell.getAttribute("data-rowid"),
        block: cell.parentElement.getAttribute("data-z20-block"),
        strip: direct[0]?.getAttribute("data-rowstrip"),
        returns: returns.map(node => ({
          key: node.getAttribute("data-z35-return"), anchor: node.getAttribute("data-anchor"),
          row: node.getAttribute("data-z35-row"), slot: node.getAttribute("data-z35-slot"),
          kind: node.getAttribute("data-z35-kind"), framing: node.getAttribute("data-z35-framing"),
          start: Number(node.getAttribute("data-z35-start")), end: Number(node.getAttribute("data-z35-end")),
          label: node.getAttribute("aria-label"), text: node.textContent,
          chipText: [...(node.children[1]?.children ?? [])].find(child => child.textContent.startsWith("↩"))?.textContent,
          thumb: node.querySelector('[role="img"]')?.getAttribute("aria-label") ?? null,
          group: node.querySelector('[role="group"]')?.getAttribute("aria-label") ?? null,
          template: node.getAttribute("data-df-lift"), variant: node.getAttribute("data-df-variant"),
          gap: node.firstElementChild?.getAttribute("data-z35-gap"),
          gapCount: node.querySelectorAll("[data-z35-gap]").length,
          gapHeight: node.firstElementChild?.getBoundingClientRect().height,
          childCount: node.children.length, visible: visual(node),
          controls: controls(node), order: direct.indexOf(node),
        })),
        zones: zones.map(node => ({
          row: node.getAttribute("data-z35-addzone"), bound: node.getAttribute("data-addzone"),
          template: node.getAttribute("data-df-lift"), variant: node.getAttribute("data-df-variant"),
          visible: visual(node), controls: controls(node), last: direct.at(-1) === node,
          buttonRow: node.querySelector("button")?.getAttribute("data-addvisual") ?? null,
        })),
        gaps: direct.flatMap((node, index) => node.hasAttribute("data-next-card-slot") &&
          node.getAttribute("data-next-card-owner") !== "z35" ? [{
            slot: node.getAttribute("data-next-card-slot"),
            gap: direct[index - 1]?.getAttribute("data-z35-card-gap") ?? null,
            // r36's document-body zoom (&text=small, DF-34) scales the
            // insertion zone's rendered box; divide that scale back out.
            height: direct[index - 1] ? Math.round(direct[index - 1].getBoundingClientRect().height /
              (direct[index - 1].currentCSSZoom || 1) * 1000) / 1000 : null,
          }] : []),
        name: cell.parentElement.querySelector("[data-rowmenu]")?.getAttribute("aria-label")
          ?.match(/^Row actions for (“.*”): /)?.[1] ?? null,
        anchors: direct.flatMap((node, index) => node.hasAttribute("data-next-card-start") && !node.hasAttribute("data-z35-return")
          ? [{ start: Number(node.getAttribute("data-next-card-start")), index }] : []),
      };
    }));
  const expectedById = new Map(expected.map(row => [row.id, row]));
  const blocks = new Map(saved.document.activeDraft.blocks.map(block => [block.id, block]));
  assert.deepEqual(actual.filter(row => row.zones.length).map(row => row.id), expected.map(row => row.id),
    "addzone order equals saved eligible row order");
  assert.equal(await next.locator(owned).count(), expected.reduce((sum, row) => sum + 1 + row.cards.length, 0));
  assert.equal(await next.locator('[data-z20-mount="left"] :is([data-z35-return], [data-z35-addzone])').count(), 0);
  const keys = new Set();
  const editable = true;
  // Not wired yet: r36's semantics and look, a note only on hover or focus.
  const assertUnwired = buttons => {
    for (const button of buttons) {
      assert.equal(button.type, "button");
      assert.equal(button.disabled, null);
      assert.equal(button.unwired, "");
      assert.equal(button.note, "none", "the note is hidden at rest");
    }
  };
  for (const row of actual) {
    assert.equal(row.block, row.id);
    assert.equal(row.strip, row.id);
    const reference = expectedById.get(row.id);
    if (!reference) {
      assert.deepEqual(row.returns, []);
      assert.deepEqual(row.zones, []);
      continue;
    }
    assert.deepEqual(row.returns.map(({ slot, kind, framing, start, end }) => ({ slot, kind, framing, start, end })),
      reference.cards.map(({ slot, kind, framing, start, end }) => ({ slot, kind, framing, start, end })), row.id);
    assert.equal(row.zones.length, 1, row.id);
    const zone = row.zones[0];
    assert.equal(zone.row, row.id);
    assert.equal(zone.bound, row.id);
    assert.equal(zone.last, true);
    assert.equal(zone.variant, viewport);
    assert.equal(zone.template, "z35-addzone-default");
    assert.equal(zone.visible, true);
    assert.equal(zone.controls.length, editable ? 1 : 0);
    assert.equal(zone.buttonRow, editable ? row.id : null);
    if (editable) {
      assert.equal(zone.controls[0].text, "+ Visual");
      assert.equal(zone.controls[0].popup, "menu");
      assert.equal(zone.controls[0].tab, null);
      assert.equal(zone.controls[0].label, "Add a visual to " + row.name + ". Opens the visual types, Footage first");
    }
    // DF-51 wires + Visual in a writable session (z51-visual-menus.js): no note, opens its menu.
    for (const control of zone.controls) assert.equal(control.unwired, null);
    // Check the exact r36 insertion gap for the requested fixture state.
    for (const gap of row.gaps) {
      assert.equal(gap.gap, gap.slot, "insertion gap before card " + gap.slot);
      assert.equal(gap.height, expectedGapHeight, "insertion gap height before card " + gap.slot);
    }
    for (const [index, chip] of row.returns.entries()) {
      const card = reference.cards[index];
      const key = JSON.stringify([row.id, card.slot, card.start]);
      assert.equal(chip.key, key);
      assert.equal(chip.anchor, key);
      assert.equal(chip.gap, key);
      assert.equal(chip.gapCount, 1);
      assert.equal(chip.row, row.id);
      assert.equal(keys.has(key), false);
      keys.add(key);
      assert.equal(chip.label, null);
      assert.equal(chip.chipText, labelFor(blocks.get(row.id), card));
      assert.equal(chip.thumb, card.kind === "on_camera"
        ? "Configured presenter, " + (card.framing === "tight" ? "Tight" : "Wide") + " framing" : null);
      assert.equal(chip.template, "z35-return-" + variant);
      assert.equal(chip.variant, viewport);
      assert.ok(chip.visible && chip.gapHeight > 0 && chip.childCount === 2 && chip.order > 0);
      assert.ok(index === 0 || chip.order > row.returns[index - 1].order);
      for (const anchor of row.anchors) {
        if (anchor.start < chip.start) assert.ok(anchor.index < chip.order);
        if (anchor.start > chip.start) assert.ok(anchor.index > chip.order);
      }
      assert.equal(chip.controls.length, editable && card.kind === "on_camera" ? 2 : 0);
      assertUnwired(chip.controls);
      if (chip.controls.length) {
        assert.equal(chip.group, "Camera framing for " + row.name +
          " On Camera resumes — picture only, the presenter recording and dialogue continue");
        assert.deepEqual(chip.controls.map(button => [button.frame, button.pressed, button.tab, button.label, button.text]),
          [["wide", "Wide"], ["tight", "Tight"]].map(([frame, label]) => [row.id + ":" + card.slot + ":returnFrame:" + frame,
            String(frame === card.framing), frame === card.framing ? "0" : "-1", label,
            (frame === card.framing ? "✓ " : "") + label]));
      } else if (card.kind === "on_camera") {
        assert.match(chip.text, card.framing === "tight" ? /Framing:\s*Tight/ : /Framing:\s*Wide/);
      }
    }
  }
}

// The note shows on hover and on keyboard focus, and + Visual comes to full strength.
async function assertNotes(next) {
  const note = locator => locator.evaluate(node => [getComputedStyle(node, "::after").display,
    getComputedStyle(node, "::after").content, getComputedStyle(node).opacity]);
  // + Visual is wired by DF-51 in a writable session: full strength on hover, and no note.
  const add = next.locator("[data-z35-addzone] [data-addvisual]").first();
  await add.scrollIntoViewIfNeeded();
  await add.hover();
  const [, content, opacity] = await note(add);
  assert.notEqual(content, '"Not available yet"');
  assert.equal(opacity, "1");
  await next.mouse.move(0, 0);
  for (const selector of ["[data-z35-return] [data-frame]"]) {
    const button = next.locator(selector).first();
    await button.scrollIntoViewIfNeeded();
    await button.hover();
    assert.deepEqual(await note(button), ["block", '"Not available yet"', "1"], "hover note: " + selector);
    await next.mouse.move(0, 0);
    assert.equal((await note(button))[0], "none");
    await next.keyboard.press("Shift");
    await button.focus();
    assert.deepEqual(await note(button), ["block", '"Not available yet"', "1"], "focus note: " + selector);
    await button.blur();
    assert.equal((await note(button))[0], "none");
  }
  assert.equal(await next.locator("[data-z35-addzone] [data-addvisual]").first().evaluate(node =>
    getComputedStyle(node).opacity), "0.24", "+ Visual rests at 24%");
}

// The actual pointer-opened menu leaves its trigger focused, not necessarily
// focus-visible. Both input modalities must draw the r36 gold ring.
async function assertAddVisualStates(next) {
  const rows = "#z20-script [data-rowband]";
  const standalone = ':has(> [data-z20-mount="right"] > [data-z31-footage][data-z31-kind="visual_only"])';
  const button = "[data-z35-addzone] [data-addvisual]";
  const portal = next.locator('#next-frame > [data-menu-pop][aria-label="Add a visual"]');
  const tint = row => row.evaluate(node => getComputedStyle(node).backgroundColor);
  const appearance = add => add.evaluate(node => {
    const style = getComputedStyle(node);
    return { opacity: style.opacity, color: style.outlineColor, style: style.outlineStyle,
      width: style.outlineWidth, offset: style.outlineOffset, focused: node === document.activeElement };
  });
  const gold = { opacity: "1", color: "rgb(196, 155, 80)", style: "solid",
    width: "2px", offset: "2px", focused: true };
  const assertRest = async add => {
    const rest = await appearance(add);
    assert.equal(rest.opacity, "0.24", "+ Visual rests at 24%");
    assert.equal(rest.style, "none", "+ Visual has no resting outline");
    assert.equal(rest.focused, false);
  };
  // Exercise real row hover both with and without a standalone footage card.
  await next.evaluate(() => document.activeElement?.blur());
  await next.mouse.move(0, 0);
  for (const suffix of [":not(" + standalone + ")", standalone]) {
    const row = next.locator(rows + suffix).filter({ has: next.locator(button) }).first();
    const add = row.locator(button);
    await add.scrollIntoViewIfNeeded();
    await next.mouse.move(0, 0);
    assert.equal(await tint(row), "rgba(0, 0, 0, 0)", "row is transparent at rest: " + suffix);
    await add.hover();
    assert.equal(await tint(row), "rgb(253, 253, 252)", "hovered row tint: " + suffix);
    assert.equal((await appearance(add)).opacity, "1");
    await next.mouse.move(0, 0);
    assert.equal(await tint(row), "rgba(0, 0, 0, 0)", "row clears on pointer leave: " + suffix);
    await assertRest(add);
  }
  const add = next.locator(rows + ":not(" + standalone + ")").filter({ has: next.locator(button) }).first().locator(button);
  await add.scrollIntoViewIfNeeded();
  await add.click();
  await portal.waitFor({ state: "visible" });
  assert.deepEqual(await appearance(add), gold, "real mouse click draws the focused gold ring");
  await next.mouse.move(0, 0);
  assert.deepEqual(await appearance(add), gold, "focus retains the ring and opacity without hover");
  await next.keyboard.press("Escape");
  await portal.waitFor({ state: "detached" });
  await next.evaluate(() => document.activeElement?.blur());
  await assertRest(add);

  // Navigate away and back with the real keyboard; no synthetic focus event.
  await add.focus();
  await next.keyboard.press("Shift+Tab");
  await next.keyboard.press("Tab");
  assert.equal(await add.evaluate(node => node.matches(":focus-visible")), true, "keyboard focus");
  assert.deepEqual(await appearance(add), gold, "keyboard focus matches mouse focus");
  await add.blur();
  await assertRest(add);
}

async function assertInertClicks(next, requests) {
  const before = requests.length;
  const url = next.url();
  // + Visual opens DF-51's menu in a writable session; only the return chip stays inert.
  const controls = next.locator("[data-z35-return] button");
  await controls.evaluateAll(nodes => nodes.forEach(node => node.click()));
  // Exercise actual keyboard events on one of each rendered control type.
  for (const selector of ["[data-z35-return] button"]) {
    const button = next.locator(selector).first();
    if (await button.count()) {
      await button.press("Enter");
      await button.press("Space");
      assert.equal(await button.evaluate(node => node === document.activeElement && node.matches(":focus-visible")), true);
      assert.equal(await button.getAttribute("data-z35-unwired"), "");
    }
  }
  assert.equal(next.url(), url);
  assert.equal(requests.length, before, "inert controls perform no request");
  assert.equal(await next.locator("[data-menu-pop], [data-addmenu]").count(), 0);
  // Pressing focused a control; leave nothing focused or hovered for what follows.
  await next.evaluate(() => document.activeElement?.blur());
  await next.mouse.move(0, 0);
}

async function ready(next, frame) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  await next.evaluate(() => document.fonts.ready);
}

export default {
  id: "z35-visual-chrome",
  async setup({ saved, report, inputs }) {
    const { expected, cardOrder } = oracle(saved);
    const first = expected.find(row => row.id === report.allRows.nrq30);
    assert.equal(first?.id, seedId("row", "nrq30"));
    assert.equal(first.cards.length, 1, "real first-row cutaway has exactly one compact resumption");
    assert.equal(first.cards[0].slot, seedId("slot", "nrq30", "base"));
    assert.equal(first.cards[0].kind, "on_camera");
    assert.equal(first.cards[0].framing, "tight");
    assert.equal(first.cards[0].start, 50);
    const regions = inputs.regions.regions.filter(region => stateHook.matches(region));
    assert.deepEqual(regions.map(region => region.id), [
      "return.default", "addzone.default", "return.role-viewer", "addzone.role-viewer", "addzone.add-visual",
    ].map(id => z35RegionPrefix + id));
    // Both chips and both at-rest add zones are locked; the open menu stays pending.
    assert.deepEqual(regions.map(region => region.status),
      ["locked", "locked", "locked", "locked", "pending"]);
    console.log("Z35 canonical saved all-row compact appearances:", JSON.stringify(expected));
    return { expected, cardOrder, regions, first: first.id };
  },
  async afterLoad({ next, saved, viewport, requests, receipt }, { expected, cardOrder }) {
    assert.ok(["producer", "editor"].includes(receipt.headerContext.role));
    await assertChrome(next, saved, expected, viewport);
    await assertRightOrder(next, cardOrder, viewport);
    await assertInertClicks(next, requests);
    await assertNotes(next);
    await assertAddVisualStates(next);
    await assertChrome(next, saved, expected, viewport);
  },
  async beforeResize({ next }) {
    return next.locator(owned).elementHandles();
  },
  async resized({ next, saved, viewport }, { expected, cardOrder }, handles) {
    await next.locator('[data-z35-return][data-df-variant="' + viewport + '"]').first().waitFor();
    for (const handle of handles) assert.ok(await handle.evaluate(node => node.isConnected &&
      node.parentElement.getAttribute("data-z20-mount") === "right"));
    await assertChrome(next, saved, expected, viewport);
    await assertRightOrder(next, cardOrder, viewport);
  },
  async afterResize(_context, _state, handles) {
    for (const handle of handles) await handle.dispose();
  },
  async perViewportStates({ next, saved, viewport, url, frame, requests, origin,
    browser, server, inputs, staged, evidence }, { expected, regions }) {
    const capture = region => {
      const plan = stateHook.plan(region);
      return withMeasurementState(plan, { page: next, viewport }, () =>
        measureReference({ browser, server, inputs, staged, page: next, region, viewport, fixture: plan.label }));
    };
    try {
      // Locally equivalent states still exercise real saved rows, rather than
      // inventing separate templates or treating missing action menus as pixels.
      for (const query of ["&text=small", "&thumbs=0"]) {
        await next.goto(url + query);
        await ready(next, frame);
        await assertChrome(next, saved, expected, viewport);
      }
      // Viewer chrome follows only the real role (the seed is a producer).
      // The open zone is exercised via the same hook as standalone measurement.
      for (const state of ["default", "add-visual"]) {
        const selected = regions.filter(region => region.state === "s03." + state);
        const plan = stateHook.plan(selected[0]);
        const target = new URL(url);
        for (const [key, value] of Object.entries(plan.query)) target.searchParams.set(key, value);
        requests.length = 0;
        for (const reload of [false, true]) {
          if (reload) await next.reload();
          else await next.goto(target.href);
          await ready(next, frame);
          await assertChrome(next, saved, expected, viewport);
          await assertInertClicks(next, requests);
          const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
          assert.deepEqual(receipt.head, saved);
        }
        for (const region of selected) {
          assert.ok(await next.locator(region.app.selector).isVisible());
        }
        await measureRegions(capture, selected, viewport, evidence, "Z35 seeded regional measurement:");
        const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
        assert.deepEqual(receipt.head, saved, "capture and restore leave the saved revision unchanged");
        assert.equal(await next.locator("[data-menu-pop]").count(), 0, "capture restores the closed menu");
        if (state === "add-visual") {
          assert.equal(await next.locator(selected[0].app.selector + " [data-addvisual]").evaluate(node =>
            getComputedStyle(node).opacity), "0.24", "+ Visual returns to rest");
        }
        assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      }
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async empty({ next }) {
    assert.equal(await next.locator(owned).count(), 0);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(owned).count(), 0);
  },
};
