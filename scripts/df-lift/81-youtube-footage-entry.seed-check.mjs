/* global document, URL */
import assert from "node:assert/strict";
import { AppSession, seedId, startHost } from "../seed-design-script.mjs";

const timeout = 125_000;
const panelSelector = "[data-next-occurrence-footage]";
const ready = "[data-next-occurrence-footage] [data-youtube-presentation-entry] input:not(:disabled)";
const editReady = "[data-next-occurrence-footage] [data-youtube-presentation-entry] button:not(:disabled)";

function presentationRead(response, origin, owner, after = -1) {
  const req = response.request();
  if (req.method() !== "POST" || req.url() !== origin + "/authoring/research-media") return false;
  const body = req.postDataJSON();
  return body?.action === "presentation" && body.timelineProjectId === owner.projectId &&
    body.rowId === owner.rowId && body.payloadId === owner.payloadId && body.expectedRevision > after;
}

async function projectionOf(response, owner) {
  assert.equal(response.status(), 200, "authorized presentation read");
  const body = response.request().postDataJSON();
  const projection = await response.json();
  assert.deepEqual([projection.identity.projectId, projection.identity.rowId, projection.identity.payloadId],
    [owner.projectId, owner.rowId, owner.payloadId]);
  assert.deepEqual([projection.identity.revision, projection.identity.digest, projection.identity.rowEditRevision],
    [body.expectedRevision, body.expectedDigest, body.expectedRowEditRevision]);
  assert.equal(projection.timing.status, "word");
  assert.ok(projection.timeline.words.some(word => word.text === "Again"));
  return projection;
}

// Only the separately enrolled project is writable. The shared seed stays
// read-only and its traffic, head, viewport and page are untouched.
async function exerciseEditor(browser, size) {
  const host = await startHost({ VERA_FIDELITY_YOUTUBE_PRESENTATION: "1" });
  let context;
  try {
    context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, locale: "en-US",
      timezoneId: "America/New_York", reducedMotion: "reduce" });
    const fixture = await context.newPage();
    await fixture.goto(host.origin + "/#launch=" + host.launchCode);
    await fixture.waitForFunction(() => Boolean(globalThis.localStorage.getItem("vera.authoring.sessionProof")));
    const session = new AppSession(fixture, host.origin);
    const doc = host.presentationDocument;
    const { projectId } = doc;
    const row = doc.activeDraft.blocks.find(block => block.type === "visual_only");
    const narration = doc.activeDraft.blocks.find(block => block.type === "narration");
    const owner = { projectId, rowId: row.id, payloadId: row.payload.payloadId };
    const docPath = "/authoring/projects/" + projectId + "/document";
    await session.request("/authoring/projects", "POST", { projectId, title: doc.title,
      clientRequestId: seedId("youtube-presentation-create", projectId), document: doc });
    const initial = await session.request(docPath);
    const page = await context.newPage();
    const writes = [];
    const reads = [];
    const remote = [];
    page.on("request", req => {
      if (new URL(req.url()).origin !== host.origin && !req.url().startsWith("blob:")) remote.push(req.url());
      if (req.method() === "GET") return;
      const body = req.postDataJSON();
      if (req.url() === host.origin + "/authoring/research-media" && ["presentation", "describe", "frame"].includes(body?.action)) {
        reads.push(body);
      } else writes.push({ method: req.method(), path: new URL(req.url()).pathname, body });
    });
    await page.goto(host.origin + "/next/?project=" + projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const card = page.locator('[data-z31-row="' + row.id + '"][data-z31-placement="' + row.id + '"][data-z31-payload="' + owner.payloadId + '"]');
    assert.equal(await card.count(), 1);
    const panel = page.locator(panelSelector);
    assert.equal(await panel.count(), 0, "fresh isolated project has no Footage panel");
    const toggle = panel.getByRole("checkbox", { name: "Present on YouTube page" });
    const edit = panel.getByRole("button", { name: "Edit presentation" });
    const [first] = await Promise.all([
      page.waitForResponse(res => presentationRead(res, host.origin, owner), { timeout }),
      card.click(),
    ]);
    const before = await projectionOf(first, owner);
    assert.equal(before.identity.revision, initial.revision);
    assert.equal(before.saved, null);
    assert.equal(before.canEnable, true);
    assert.equal(before.captureStatus, "unavailable", "no raster until the trusted enable save");
    await page.locator(ready).waitFor({ timeout });
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await edit.isDisabled(), true);
    // The checkbox deliberately clears while the trusted save is pending.
    // check() requires immediate checked state, which is not the saved state.
    // Perform the real gesture and require the new acknowledged projection
    // and checked/enabled controls below instead. Handle both promises now
    // so a gesture failure is not masked by a waiter rejected during cleanup.
    const [enabledRead] = await Promise.all([
      page.waitForResponse(res => presentationRead(res, host.origin, owner, initial.revision), { timeout }),
      toggle.click(),
    ]);
    const enabled = await projectionOf(enabledRead, owner);
    assert.equal(enabled.saved.enabled, true);
    assert.equal(enabled.captureStatus, "ready");
    await page.locator(editReady).waitFor({ timeout });
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await card.getAttribute("aria-expanded"), "true");

    // Real keyboard typing in the script with the Footage panel still open.
    // Require a new projection for the acknowledged revision before leaving
    // the prose or interacting with the card again (mount-only reads fail).
    const prose = page.locator('[data-prose="' + narration.id + '"][contenteditable=true]');
    const typedProse = await prose.elementHandle();
    const openPanel = await panel.elementHandle();
    await prose.focus();
    await prose.press("End");
    // One input event avoids accidentally accepting an intermediate saved
    // revision while the second character is still queued.
    const [refreshedRead] = await Promise.all([
      page.waitForResponse(res => presentationRead(res, host.origin, owner, enabled.identity.revision), { timeout }),
      page.keyboard.type("x"),
    ]);
    const refreshed = await projectionOf(refreshedRead, owner);
    assert.equal(refreshed.saved.enabled, true);
    assert.equal(refreshed.captureStatus, "ready");
    await page.locator(editReady).waitFor({ timeout });
    await page.waitForFunction(async ({ rowId, expectedText, revision }) => {
      const state = (await import("/next/app.js")).currentEdits();
      return state?.save === "saved" && state.revision === revision &&
        state.document.activeDraft.blocks.find(block => block.id === rowId)?.text === expectedText;
    }, { rowId: narration.id, expectedText: narration.text + "x", revision: refreshed.identity.revision }, { timeout });
    assert.equal(await typedProse.evaluate(el => el.isConnected && document.activeElement === el), true,
      "the same prose retains typing focus");
    assert.equal(await openPanel.evaluate(el => el.isConnected && !el.hidden), true,
      "the same Footage panel stays open without a remount");
    assert.equal(await panel.isVisible(), true);
    assert.equal(await card.getAttribute("aria-expanded"), "true");
    assert.equal(await toggle.isEnabled(), true);
    assert.equal(await toggle.isChecked(), true);
    const acknowledged = await session.request(docPath);
    assert.equal(acknowledged.revision, refreshed.identity.revision);
    assert.equal(acknowledged.digest, refreshed.identity.digest);
    assert.deepEqual(acknowledged.document.activeDraft.blocks.find(b => b.id === row.id).payload.youtubePresentation, enabled.saved);

    const dialog = page.getByRole("dialog", { name: "YouTube presentation editor" });
    await edit.click();
    await dialog.waitFor({ state: "visible", timeout });
    await dialog.getByRole("heading", { name: "Source page" }).waitFor();
    await dialog.getByRole("img", { name: "Static audience camera view" }).waitFor({ timeout });
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached" });
    await panel.waitFor({ state: "visible" });
    assert.equal(await card.getAttribute("aria-expanded"), "true");
    assert.equal(await toggle.isChecked(), true);
    await panel.getByRole("button", { name: "Close occurrence footage" }).click();
    await panel.waitFor({ state: "hidden" });
    assert.equal(await card.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await session.request(docPath), acknowledged, "Edit and Done never save");
    assert.deepEqual(remote, [], "synthetic page is same-origin only");
    assert.ok(reads.filter(body => body.action === "presentation").length >= 3);
    assert.ok(reads.every(body => body.timelineProjectId === projectId &&
      (body.action === "presentation" ? body.rowId === row.id && body.payloadId === owner.payloadId :
        body.clipRowId === row.id)), "all media reads belong to the isolated occurrence");
    assert.equal(writes.filter(write => write.path === "/authoring/youtube-presentation").length, 1);
    const commands = writes.filter(write => write.path === "/authoring/command");
    assert.equal(commands.length, 1);
    assert.equal(commands[0].body.command.kind, "edit_narration_text");
    assert.equal(commands[0].body.command.rowId, narration.id);
    assert.equal(writes.filter(write => write.method === "PUT" && write.path === docPath).length, 1);
    assert.ok(writes.every(write => write.path === "/authoring/youtube-presentation" ||
      write.path === "/authoring/command" || write.method === "PUT" && write.path === docPath),
    "only the enable gesture and typing may write: " + JSON.stringify(writes.map(({ method, path }) => ({ method, path }))));
  } finally {
    try { await context?.close(); } finally { await host.stop(); }
  }
}

export default {
  id: "youtube-footage-entry",
  async afterLoad({ next }) {
    assert.ok(await next.locator("[data-z31-footage]:not([data-z31-unwired])").count() > 0, "clip-backed cards are wired");
    // Visible only: an earlier check on this page can leave a closed panel in the DOM.
    assert.equal(await next.locator("[data-next-occurrence-footage]:visible").count(), 0);
    assert.equal(await next.locator('[data-z31-footage][aria-expanded="true"]').count(), 0);
  },
  async perViewportStates({ browser, size }) {
    await exerciseEditor(browser, size);
  },
};
