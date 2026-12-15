/* global document */
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { verifyTemplate } from "./measure-region.mjs";
import { historyRegionId, historySelector as selector, darkSelectors } from "./z62-history.measure-state.mjs";

const allFloats = selector + ", " + darkSelectors;
const historyPath = url => /\/authoring\/projects\/[^/]+\/(?:history|checkpoints)(?:\/|$)/u.test(new URL(url).pathname);
const hash = /^sha256:[0-9a-f]{64}$/u;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const isRevision = n => Number.isSafeInteger(n) && n >= 0;
const attributed = r => "Revision " + r.revision + " · " + r.actorId + " · " + r.createdAt;

// Independent oracle from the real HTTP response, never the product reader or
// renderer. Reject partial/malformed receipts without inventing sample records.
export async function historyOracle(responses, url, saved) {
  const history = responses.filter(res => new URL(res.url).pathname.endsWith("/history"));
  assert.deepEqual(history.map(res => res.url), [url], "one actual history response");
  const res = history[0];
  const unavailable = reason => ({ status: "unavailable", reason, rows: [] });
  if (res.status < 200 || res.status >= 300) return unavailable("History read returned HTTP " + res.status);
  let body;
  try { body = await res.response.json(); }
  catch { return unavailable("History response was not JSON"); }
  if (body?.projectId !== saved.projectId || !Array.isArray(body.revisions) ||
      body.revisions.length > 20 || !(body.nextBeforeRevision === null || isRevision(body.nextBeforeRevision))) {
    return unavailable("Invalid history receipt");
  }
  for (const [index, row] of body.revisions.entries()) {
    if (!row || row.revision !== saved.revision - index || !isRevision(row.revision) ||
        row.expectedRevision !== (row.revision === 0 ? null : row.revision - 1) ||
        typeof row.actorId !== "string" || !row.actorId.trim() ||
        typeof row.clientMutationId !== "string" || !row.clientMutationId.trim() ||
        typeof row.digest !== "string" || !hash.test(row.digest) ||
        typeof row.createdAt !== "string" || !Number.isFinite(Date.parse(row.createdAt))) {
      return unavailable("Invalid or inconsistent history revision");
    }
    if (index === 0 && row.digest !== saved.digest) return unavailable("History does not match saved head");
    if (row.restoreOrigin !== null) {
      const restore = row.restoreOrigin;
      if (!restore || typeof restore.checkpointId !== "string" || !uuid.test(restore.checkpointId) ||
          !isRevision(restore.sourceRevision) || restore.sourceRevision >= row.revision ||
          restore.sourceDigest !== row.digest) return unavailable("Invalid restore attribution");
    }
  }
  if (body.nextBeforeRevision !== null && (body.revisions.length !== 20 ||
      body.nextBeforeRevision !== body.revisions.at(-1)?.revision || body.nextBeforeRevision === 0)) {
    return unavailable("Invalid history cursor");
  }
  return { status: "available", rows: body.revisions.map(row => ({
    revision: String(row.revision),
    text: attributed(row),
    detail: row.restoreOrigin ? "Restored from revision " + row.restoreOrigin.sourceRevision : "Saved revision",
  })) };
}

// Separate independent checkpoint oracle: summaries have page-level project identity.
export async function checkpointOracle(responses, url, saved) {
  const matches = responses.filter(res => new URL(res.url).pathname.endsWith("/checkpoints"));
  assert.deepEqual(matches.map(res => res.url), [url], "one actual checkpoint response");
  assert.equal(matches[0].status, 200);
  const body = await matches[0].response.json();
  assert.equal(body.projectId, saved.projectId);
  assert.ok(Array.isArray(body.checkpoints));
  assert.ok(body.checkpoints.length <= 20);
  assert.equal(body.nextBeforeCheckpointId, null, "seed checkpoint list fits one page");
  return body.checkpoints.map(row => {
    assert.match(row.checkpointId, uuid);
    assert.equal(row.documentId, saved.document.id);
    assert.ok(isRevision(row.sourceRevision) && row.sourceRevision <= saved.revision);
    assert.match(row.sourceDigest, hash);
    return { id: row.checkpointId, name: row.name,
      attribution: "Revision " + row.sourceRevision + " · " + row.createdBy + " · " + row.createdAt,
      approval: row.approval ? "Approved by " + row.approval.approvedBy + " · " + row.approval.approvedAt : "Not approved" };
  });
}

async function ready(next, frame, saved) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

async function noHistory(next, requests = []) {
  assert.equal(await next.locator(selector + ", #r32-history, [data-r32hist]").count(), 0);
  assert.deepEqual(requests.filter(req => historyPath(req.url)), [], "History read is gated by float=history");
}

async function paint(next) {
  await next.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
  });
}

async function verify(next, viewport, saved, expected) {
  const root = next.locator(selector);
  await verifyTemplate({ page: next, viewport, selector, template: "z62-history" });
  assert.equal(await next.locator(allFloats).count(), 1);
  assert.equal(await next.locator("#next-frame > [data-z62-anchor] > #r32-history[data-r32hist]").count(), 1);
  assert.ok(await root.isVisible());
  assert.equal(await root.getAttribute("role"), "dialog");
  assert.equal(await root.getAttribute("aria-label"), "History");
  assert.equal(await root.getAttribute("data-z62-history"), expected.status);
  assert.equal(await root.locator("[data-r32revs]").count(), 1);
  assert.deepEqual(await root.locator("[data-z62-revision]").evaluateAll(rows => rows.map(row => ({
    revision: row.getAttribute("data-z62-revision"),
    text: row.querySelector('[data-df-node="0.7.0.0.0"]').textContent,
    detail: row.querySelector('[data-df-node="0.7.0.1.0"]').textContent,
  }))), expected.rows);
  assert.equal(await root.locator("[data-r32head]").textContent(),
    "Current: " + (expected.rows[0]?.text ?? "revision " + saved.revision));
  const statuses = [];
  if (expected.status === "available" && !expected.checkpoints.length) statuses.push("No named checkpoints.");
  if (expected.status === "unavailable") statuses.push("History unavailable in this session.");
  else if (!expected.rows.length) statuses.push("No saved revisions.");
  assert.deepEqual(await root.locator('[role="status"]').allTextContents(), statuses);
  assert.deepEqual(await root.locator("[data-r32cp]").evaluateAll(cards => cards.map(card => ({
    id: card.getAttribute("data-r32cp"),
    name: card.querySelector('[data-df-node="0.4.0.0"]').textContent,
    attribution: card.querySelector('[data-df-node="0.4.1.0"]').textContent,
    approval: card.querySelector('[data-df-node="0.4.2.0"]').textContent,
  }))), expected.checkpoints);
  await verifyTemplate({ page: next, viewport, selector: selector + " label", template: "z62-checkpoint-label" });
  await verifyTemplate({ page: next, viewport, selector: selector + ' [data-df-lift="z62-checkpoint-controls"]', template: "z62-checkpoint-controls" });
  for (const control of ["[data-r32hist-close]", "#r32-cp-name", "[data-r32cp-save]"]) {
    assert.equal(await root.locator(control).count(), 1, control);
  }
  assert.equal(await root.locator("form, a[href], [contenteditable]").count(), 0);
  assert.equal(await root.locator("button, input").count(), 3 + 2 * expected.checkpoints.length);
  assert.ok(await root.locator("button, input").evaluateAll(controls => controls.every(control =>
    control.hasAttribute("data-r32hist-close") ? !control.disabled :
      control.disabled && control.getAttribute("aria-disabled") === "true" && control.tabIndex === -1)));
}

export default {
  id: "z62-history",
  setup({ inputs }) {
    const regions = inputs.regions.regions.filter(region => region.id.includes("dfz-z62-"));
    assert.deepEqual(regions.map(region => region.id), [historyRegionId]);
    const [region] = regions;
    assert.equal(region.state, "s03.history");
    assert.equal(region.authority, "s03-r36");
    assert.equal(region.app.selector, selector);
    return region;
  },
  async afterLoad({ next, requests }) { await noHistory(next, requests); },
  async resized({ next, requests }) { await noHistory(next, requests); },
  async perViewportStates({ next, url, frame, saved, viewport, size, requests, frames, responses, origin, projectId }, region) {
    const historyURL = origin + "/authoring/projects/" + projectId + "/history?limit=20";
    const checkpointURL = origin + "/authoring/projects/" + projectId + "/checkpoints?limit=20";
    try {
      for (const [query, other] of [
        ["unknown", null], ["History", null], ["music", "[data-z70-dark-panel]"], ["lower-third", "[data-z72-panel]"],
      ]) {
        const start = requests.length;
        await next.goto(url + "&float=" + query);
        await ready(next, frame, saved);
        await noHistory(next, requests.slice(start));
        assert.equal(await next.locator(allFloats).count(), other ? 1 : 0);
        if (other) assert.equal(await next.locator(other).count(), 1);
      }
      const start = requests.length, responseStart = responses.length;
      await next.goto(url + "&float=history");
      await ready(next, frame, saved);
      assert.deepEqual(requests.slice(start).filter(req => historyPath(req.url)),
        [{ method: "GET", url: historyURL }, { method: "GET", url: checkpointURL }]);
      const expected = await historyOracle(responses.slice(responseStart), historyURL, saved);
      expected.checkpoints = expected.status === "available" ? await checkpointOracle(responses.slice(responseStart), checkpointURL, saved) : [];
      console.log("Z62 real history evidence:", JSON.stringify({ viewport, status: expected.status,
        reason: expected.reason ?? null, revisions: expected.rows.length }));
      await verify(next, viewport, saved, expected);
      await paint(next);
      const before = requests.length, frameCount = frames.length, panelURL = next.url();
      await next.locator(selector + " button, " + selector + " input").evaluateAll(controls => {
        for (const control of controls) {
          if (control.hasAttribute("data-r32hist-close")) continue;
          control.focus();
          if (document.activeElement === control) throw Error("Disabled History control acquired focus");
          control.click();
        }
      });
      await paint(next);
      assert.equal(next.url(), panelURL);
      await verify(next, viewport, saved, expected);
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      for (const target of [alternate, viewport]) {
        await next.setViewportSize(VIEWPORTS[target]);
        await next.locator(selector + '[data-df-variant="' + target + '"]').waitFor();
        await paint(next);
        await verify(next, target, saved, expected);
      }
      await ready(next, frame, saved);
      assert.equal(requests.length, before, "History controls and resize send no requests");
      assert.equal(frames.length, frameCount, "History controls and resize read no frames");
      assert.equal(next.url(), panelURL);
      await next.locator(selector + " [data-r32hist-close]").click();
      await noHistory(next, requests.slice(before));
      assert.equal(new URL(next.url()).searchParams.has("float"), false);
      if (expected.status === "unavailable") {
        assert.ok(region.app.unreachable?.includes(expected.reason),
          "Declare populated History unreachable using real evidence: " + expected.reason);
      } else {
        assert.ok(!region.app.unreachable, "real saved history is reachable");
        assert.ok(expected.rows.length, "populated Harbor Lights has saved revisions");
      }
    } finally {
      const start = requests.length;
      await next.setViewportSize(size);
      await next.goto(url);
      await ready(next, frame, saved);
      await noHistory(next, requests.slice(start));
      assert.equal(await next.locator(allFloats).count(), 0);
    }
  },
  async empty({ next, requests }) { await noHistory(next, requests); },
  async denied({ denied }) { await noHistory(denied); },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    await denied.goto(url + "&float=history");
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
  },
};
