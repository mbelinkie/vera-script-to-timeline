/* global document */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

// Use the canonical contracts projection as the independent oracle rather
// than the browser model. Phase 3 extends this owner with fidelity evidence.
function expectedCards(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { listSavedResearchClipOccurrencesV2, projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const doc = JSON.parse(readFileSync(0, "utf8"));
    const projection = projectPrimarySequenceV2(doc);
    const cards = listSavedResearchClipOccurrencesV2(doc).filter(o =>
      o.surface === "script" && o.location.kind !== "attached" && o.pictureKind === "clip");
    console.log(JSON.stringify(cards.map(o => {
      const { rowId, placementId, kind } = o.location;
      const row = projection.rows.find(r => r.blockId === rowId);
      const slot = row?.cards.find(c => c.slotId === placementId && !c.compact);
      if (kind === "primary" && row?.renderable && !slot) throw Error("Missing canonical primary card");
      return { rowId, placementId, kind, payloadId: o.payloadId, clipId: o.snapshot.clipId,
        clipVersion: String(o.snapshot.clipVersion), startFrame: String(o.selectedSourceRange.startFrame),
        endFrame: String(o.selectedSourceRange.startFrame + o.selectedSourceRange.durationFrames),
        repeatCount: String(cards.filter(c => c.snapshot.clipId === o.snapshot.clipId &&
          c.snapshot.researchProjectId === o.snapshot.researchProjectId).length) };
    })));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

async function assertCards(next, saved, viewport, expected) {
  const actual = await next.locator("[data-z31-footage]").evaluateAll(elements => elements.map(el => ({
    rowId: el.getAttribute("data-z31-row"), placementId: el.getAttribute("data-z31-placement"),
    payloadId: el.getAttribute("data-z31-payload"), kind: el.getAttribute("data-z31-kind"),
    clipId: el.getAttribute("data-z31-clip"), clipVersion: el.getAttribute("data-z31-clip-version"),
    startFrame: el.getAttribute("data-z31-start-frame"), endFrame: el.getAttribute("data-z31-end-frame"),
    repeatCount: el.getAttribute("data-z31-repeat-count"),
    slot: el.getAttribute("data-slot"), right: el.parentElement.getAttribute("data-rowid"),
    mount: el.parentElement.getAttribute("data-z20-mount"), variant: el.getAttribute("data-df-variant"),
    media: el.getAttribute("data-z31-media"),
    inert: el.getAttribute("aria-disabled") === "true" &&
      [...el.querySelectorAll("button")].every(b => b.type === "button" && b.getAttribute("aria-disabled") === "true"),
    remote: !!el.querySelector("img[src], video, audio, a[href], iframe"),
    strip: el.parentElement.querySelector(":scope > [data-rowstrip]")?.getAttribute("data-rowstrip"),
  })));
  assert.deepEqual(actual.map(({ slot, right, mount, variant, media, inert, remote, strip, ...fields }) => fields), expected);
  for (const card of actual) {
    assert.equal(card.slot, card.placementId);
    assert.equal(card.right, card.rowId);
    assert.equal(card.strip, card.rowId);
    assert.equal(card.mount, "right");
    assert.equal(card.variant, viewport);
    assert.equal(card.media, "unavailable");
    assert.equal(card.inert, true);
    assert.equal(card.remote, false);
  }
  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head, saved);
}

export default {
  id: "z31-footage",
  async setup({ saved, report }) {
    const expected = expectedCards(saved);
    assert.equal(expected.length, 6);
    assert.deepEqual(new Set(expected.map(c => c.rowId)),
      new Set(["nrq30", "k1", "k2", "fpr1", "fpr2", "fpr3"].map(key => report.allRows[key])));
    return expected;
  },
  async afterLoad({ next, saved, viewport }, expected) {
    await assertCards(next, saved, viewport, expected);
    const card = next.locator("[data-z31-footage]").first();
    await card.dispatchEvent("click");
    assert.equal(await card.getAttribute("aria-expanded"), "false");
  },
  async resized({ next, saved, viewport }, expected) {
    await assertCards(next, saved, viewport, expected);
  },
  async empty({ next }) {
    assert.equal(await next.locator("[data-z31-footage]").count(), 0);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("[data-z31-footage]").count(), 0);
  },
};
