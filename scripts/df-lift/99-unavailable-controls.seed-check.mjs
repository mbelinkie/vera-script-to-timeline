/* global document */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { VIEWPORTS, REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { loadCompositionCoverage } from "./composition-coverage.mjs";
import { provisionAtlasFixture } from "./panel-atlas-fixture.mjs";
import { provisionZ77Base } from "./z77-prompter-fixture.mjs";
import { readSeedComments } from "./98-z58-discussion.seed-check.mjs";
import { selectText } from "./select-text.mjs";
import { collectUnavailable, matchUnavailable, runtimeSummary, runtimeRoleLabels, requiredRouteWitnesses } from "./unavailable-runtime.mjs";

const ready = '#next-frame[data-state="ready"]';
const script = "#z20-script [data-z20-block]";
const menu = "#next-frame > [data-menu-pop]";
const panel = "#next-side-panel";
const stash = '[data-df-family="z44-stash"][data-cmt-stash]';
const extras = '[data-df-family="z68-extras"][data-cmt-stash]';
const settings = "#highlight-appearance-dialog";
const comments = "[data-z45-comments-panel]";
const address = (origin, project, params = {}) => {
  const url = new URL("/", origin);
  url.search = new URLSearchParams({ project, ...params }).toString();
  return url.href;
};

async function open(page, origin, project, size, params = {}) {
  await page.setViewportSize(size);
  await page.goto(address(origin, project, params));
  await page.locator(ready).waitFor({ timeout: 90_000 });
  assert.equal(new URL(page.url()).pathname, "/", "real root entry");
  assert.equal(await page.locator(ready).getAttribute("data-project-id"), project);
}

async function capture(page, role, viewport, route, selectors, manifest, folder) {
  const witnesses = [];
  for (const selector of new Set([requiredRouteWitnesses[route], ...selectors])) {
    const nodes = page.locator(selector).filter({ visible: true });
    await nodes.first().waitFor();
    witnesses.push({ selector, count: await nodes.count() });
  }
  const actualRole = await page.locator("[data-topline1] [data-chip]").textContent();
  assert.equal(actualRole, runtimeRoleLabels[role]);
  const artifact = `${role}-${viewport}-${route}.png`;
  await page.screenshot({ path: path.join(folder, artifact), fullPage: false, animations: "disabled" });
  const controls = matchUnavailable(await page.evaluate(collectUnavailable), manifest, [role, viewport, route].join("/"));
  return { role, actualRole, viewport, route, witnesses, controls, artifact };
}

async function negative(page, manifest, viewport) {
  const gear = page.locator("[data-gear]");
  assert.equal(await gear.count(), 1);
  const before = await gear.evaluate(el => ({
    marker: el.getAttribute("data-z999-unwired"),
    debt: el.getAttribute("data-unavailable-control"),
    condition: el.getAttribute("data-unavailable-condition"),
  }));
  assert.deepEqual(before, { marker: null, debt: null, condition: null });
  const baseline = await page.evaluate(collectUnavailable);
  matchUnavailable(baseline, manifest, viewport + "/before-negative");
  try {
    await gear.evaluate(el => el.setAttribute("data-z999-unwired", ""));
    const marked = await page.evaluate(collectUnavailable);
    assert.throws(() => matchUnavailable(marked, manifest, viewport), /data-z999-unwired: exactly one stable unavailable identity required/u);
  } finally {
    await gear.evaluate(el => el.removeAttribute("data-z999-unwired"));
  }
  // Also prove the scanner cannot silently accept an unknown stable ID.
  try {
    await gear.evaluate(el => {
      el.setAttribute("data-z999-unwired", "");
      el.setAttribute("data-unavailable-control", "test.unknown-control");
    });
    const marked = await page.evaluate(collectUnavailable);
    assert.throws(() => matchUnavailable(marked, manifest, viewport), /unlisted unavailable control test\.unknown-control/u);
  } finally {
    await gear.evaluate(el => {
      el.removeAttribute("data-z999-unwired");
      el.removeAttribute("data-unavailable-control");
    });
  }
  // A known contextual ID is not a permission to hide an unrelated control.
  // The selected Library tab is a real positive; the actual wired Undo is a
  // stronger negative than merely inventing an unknown identity.
  const selected = baseline.filter(item => item.condition === "header.toolbar.library.current-or-restricted");
  assert.ok(selected.length && selected.every(item => item.predicate?.control && item.predicate?.unavailable),
    "selected Library has a true contextual predicate");
  const undo = page.locator("[data-undo]");
  assert.equal(await undo.count(), 1);
  assert.equal(await undo.getAttribute("data-audit-controller"), "true");
  assert.equal(await undo.getAttribute("data-z11-unwired"), null);
  assert.equal(await undo.getAttribute("data-unavailable-condition"), "header.toolbar.undo.no-controller");
  try {
    await undo.evaluate(el => el.setAttribute("data-z999-unwired", ""));
    const marked = await page.evaluate(collectUnavailable);
    assert.throws(() => matchUnavailable(marked, manifest, viewport), /unproved unavailable condition header\.toolbar\.undo\.no-controller/u);
  } finally {
    await undo.evaluate(el => el.removeAttribute("data-z999-unwired"));
  }
  try {
    await gear.evaluate(el => {
      el.setAttribute("data-z999-unwired", "");
      el.setAttribute("data-unavailable-condition", "header.toolbar.undo.no-controller");
    });
    const marked = await page.evaluate(collectUnavailable);
    assert.throws(() => matchUnavailable(marked, manifest, viewport), /unproved unavailable condition header\.toolbar\.undo\.no-controller/u);
  } finally {
    await gear.evaluate(el => {
      el.removeAttribute("data-z999-unwired");
      el.removeAttribute("data-unavailable-condition");
    });
  }
  const restored = await page.evaluate(collectUnavailable);
  matchUnavailable(restored, manifest, viewport + "/restored");
  assert.deepEqual(restored, baseline, "negative control restored exact inventory");
  return ["missing-id-rejected", "unknown-id-rejected", "true-condition-accepted", "false-known-condition-rejected", "unrelated-known-condition-rejected", "restored"];
}

async function enrolledWalk(page, ctx, viewport, size, manifest, receipts, fixture, prompter, folder) {
  const { origin, projectId, saved } = ctx;
  const load = (params = {}, project = projectId) => open(page, origin, project, size, params);
  const record = async (route, ...selectors) => receipts.push(await capture(page, "enrolled", viewport, route, selectors, manifest, folder));
  await load();
  await record("script", script, "[data-topline2]", "#next-footer");
  const proof = await negative(page, manifest, viewport);
  // The real root wires Home to the local chooser. The non-root front-door
  // debt remains in the source inventory, but must not masquerade as root debt.
  const home = page.locator("[data-vera-home]");
  assert.equal(await home.getAttribute("href"), `/?open=${encodeURIComponent(projectId)}`);
  assert.equal(await home.getAttribute("aria-disabled"), null);
  await home.hover();
  assert.equal(await home.getAttribute("aria-describedby"), null);
  await record("home-wired");
  await page.locator('[data-mode="research"]').hover();
  await record("research-tip", "#na-tip");
  const row = saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
    block.primaryVisualSequence?.slots.some(slot => slot.payload?.kind === "on_camera") &&
    block.primaryVisualSequence.slots.some(slot => slot.payload?.researchClip));
  assert.ok(row);
  const rowRoot = page.locator(`#z20-script [data-rowid="${row.id}"]`);
  await rowRoot.locator("[data-vmore]").first().click();
  await record("card-menu", menu + " [role=menuitem]");
  await page.keyboard.press("Escape");
  await rowRoot.locator("[data-vmore]").nth(1).click();
  await record("clip-menu", menu + " [role=menuitem]");
  await page.keyboard.press("Escape");
  const still = saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
    block.primaryVisualSequence?.slots[0]?.payload?.pictureKind === "image" && !block.primaryVisualSequence.slots[0].payload.researchClip);
  assert.ok(still, "seeded standalone Still Image");
  await page.locator(`#z20-script [data-rowid="${still.id}"] [data-vmore]`).first().click();
  await record("still-menu", menu + " [role=menuitem]");
  await page.keyboard.press("Escape");
  // On Camera always offers Change type; a still pinned from Research does not.
  await rowRoot.locator("[data-vmore]").first().click();
  await page.locator(menu + ' [data-z51-action="type"]').click();
  await record("change-menu", menu + '[aria-label="Change type"] [role=menuitem]');
  await page.keyboard.press("Escape");
  await rowRoot.locator("[data-addvisual]").click();
  await record("add-menu", menu + " [role=menuitem]");
  await page.locator(menu + ' [data-z51-action="pick:clip"]').click();
  await page.locator("[data-z51-library-picker] [data-z51-picker-row]").first().waitFor();
  await record("footage-picker");
  // This page isn't at VERA's own address, so the picker says why instead of linking to Research (#2460).
  assert.equal(await page.locator("[data-z51-picker-research] span").textContent(), "Research isn’t connected to this page");
  await page.keyboard.press("Escape");
  await page.locator("[data-z51-library-picker]").waitFor({ state: "detached" });
  const wordless = saved.document.activeDraft.blocks.find(block => block.type === "visual_only" && block.state !== "excluded");
  assert.ok(wordless, "seeded wordless Add visual");
  await page.locator(`#z20-script [data-addvisual="${wordless.id}"]`).click();
  await record("wordless-add", menu + " [role=menuitem]");
  await page.keyboard.press("Escape");
  const words = row.tokens.filter(token => token.spoken !== false);
  assert.ok(words.length >= 3);
  await selectText(page, page.locator(`[data-prose="${row.id}"]`), words[1].startOffset + 1, words[2].endOffset - 1);
  await record("selection-toolbar", "[data-cmt-selbar] [data-cmt-selbtn]");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await record("selection-menu", menu + " [role=menuitem]");
  await page.locator(menu + ' [data-z51-action="select:graphic"]').click();
  await record("graphic-menu", "[data-z73-graphic-menu] [role=menuitem]");

  await load({ "z56-state": "sorting" });
  await record("sorting", "#next-sort-toolbar", "#next-sort-body [data-ohead]", "#next-sort-body [data-orow]");
  await load({ panel: "library" });
  await page.locator(panel + " [data-z41-card]").first().waitFor();
  await page.locator(panel + " [data-z42-card]").first().waitFor();
  await record("library-all", panel + " [data-z41-card]", panel + " [data-z42-card]");
  for (const [kind, card] of [["footage", "[data-z41-card]"], ["quotes", "[data-z42-card]"], ["all", null]]) {
    await page.locator(`[data-q30kind="${kind}"]`).click();
    if (card) await record("library-" + kind, `[data-q30kind="${kind}"][aria-checked="true"]`, panel + " " + card);
  }
  for (const use of ["used", "unused"]) {
    await page.locator(`[data-fp-use="${use}"]`).click();
    await record("library-" + use, `[data-fp-use="${use}"][aria-checked="true"]`, panel + " :is([data-z41-card], [data-z42-card])");
  }
  await load({ panel: "stash" });
  await record("stash", stash + " [data-sitem]");
  await page.locator(stash + " [data-more]:not([data-z44-unwired])").first().click();
  await record("stash-menu", "[data-smenu] button");
  await load({ panel: "stash", "stash-view": "script" }, fixture.projectId);
  await record("extras", extras + " [data-sitem]");
  assert.deepEqual(await fixture.readSaved(), fixture.saved, "read-only atlas walk");
  await load();
  await page.locator("[data-vs-btn]").click();
  await record("view-settings", "#r33-view [data-topaa]", "#r33-view [data-topthumb]");
  await page.keyboard.press("Escape");
  await page.locator("[data-gear]").click();
  for (const section of ["members", "general", "paid", "script", "video", "delivery"]) {
    await page.locator(settings + ` [data-set-nav="${section}"]`).click();
    await record("settings-" + section, settings + ` [data-set-nav="${section}"][aria-current="true"]`,
      settings + " [data-set-body] :is(input, button, select, textarea)");
    if (section === "paid") {
      for (const [control, id] of [["svc-asr", "paid-transcription"], ["svc-mt", "paid-translation"],
        ["monthly-limit", "monthly-limit"], ["no-limit", "no-limit"]]) {
        const field = page.locator(settings + ` [data-catalog-control="${control}"]`);
        assert.equal(await field.count(), 1);
        assert.equal(await field.locator("xpath=ancestor::*[@data-audit-catalog-client][1]").getAttribute("data-audit-catalog-client"), "false");
        assert.equal(await field.getAttribute("data-unavailable-condition"), "settings.catalog." + id + ".no-client");
        assert.equal(await field.getAttribute("data-unavailable-control"), null);
        assert.ok(receipts.at(-1).controls.some(item => item.id === "settings.catalog." + id + ".no-client" &&
          item.predicate?.control && item.predicate?.unavailable), "local paid fallback is witnessed: " + id);
      }
    }
  }
  await page.locator(settings + " [data-set-close]").click();
  await load({ float: "music" });
  await record("audio-trim", "[data-z70-dark-panel] [data-z71-music-body]", '[data-z70-dark-panel] button[data-f="play"]');
  await load({ float: "prompter" }, prompter.projectId);
  await record("prompter", '[data-z77-prompter="base"] .z77-row');
  return proof;
}

async function fixtureRequest(page, pathname, method, body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}

async function provisionLostDiscussions(ctx) {
  const { page, origin, editor, people } = ctx;
  const fixture = await provisionAtlasFixture(page);
  const base = "/authoring/projects/" + fixture.projectId;
  const actor = Object.values(people).find(person => person.actorId === editor.actorId) ?? Object.values(people)[0];
  assert.ok(actor?.bearer && actor.actorId && editor.actorId, "synthetic discussion fixture actors");
  for (const id of new Set([actor.actorId, editor.actorId])) {
    await fixtureRequest(page, base + "/members/" + id, "PATCH", { role: "editor" });
  }
  const comments = async (operation) => {
    const response = await fetch(origin + "/v1/projects/" + fixture.projectId + "/comments" + (operation ? "/operations" : ""), {
      method: operation ? "POST" : "GET", headers: { Authorization: actor.bearer, ...(operation && { "Content-Type": "application/json" }) },
      body: operation && JSON.stringify(operation),
    });
    assert.ok(response.ok, "synthetic discussion fixture: " + response.status);
    return response.json();
  };
  const [first, second] = fixture.saved.document.activeDraft.blocks.filter(block => block.type === "narration");
  assert.ok(first && second);
  const token = first.tokens[1];
  const anchors = [
    { kind: "text", blockId: first.id, startTokenId: token.id, endTokenId: token.id },
    { kind: "block", blockId: second.id },
  ];
  const ids = [];
  for (const anchor of anchors) {
    const threadId = randomUUID();
    ids.push(threadId);
    await comments({ expectedCommentRevision: (await comments()).commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Synthetic inventory discussion",
        mentionActorIds: [], anchor, anchorCapture: { projectId: fixture.projectId, documentRevision: fixture.saved.revision, anchor } } });
  }
  const edit = await fixtureRequest(page, "/authoring/command", "POST", { document: fixture.saved.document,
    command: { kind: "edit_narration_text", rowId: first.id, startOffset: token.startOffset, endOffset: token.endOffset,
      insertedText: "harbor", editId: randomUUID() } });
  assert.equal(edit.ok, true);
  const stashed = await fixtureRequest(page, "/authoring/command", "POST", { document: edit.document,
    command: { kind: "stash_rows", rowIds: [second.id], bundleId: randomUUID() } });
  assert.equal(stashed.ok, true);
  await fixtureRequest(page, base + "/document", "PUT", { expectedRevision: fixture.saved.revision,
    clientMutationId: randomUUID(), document: stashed.document });
  const head = await fixture.readSaved();
  const threads = await comments();
  assert.equal(threads.threads.find(t => t.id === ids[0])?.attachment.status, "stale");
  assert.ok(head.document.stash.some(bundle => bundle.rows.some(row => row.id === second.id)));
  return { ...fixture, saved: head, lost: ids[0], stashed: ids[1] };
}

async function accountWalk(page, ctx, viewport, size, manifest, receipts, lostFixture, folder) {
  const { editor, projectId, saved } = ctx;
  await open(page, editor.origin, projectId, size);
  const record = async (route, ...selectors) => receipts.push(await capture(page, "editor", viewport, route, selectors, manifest, folder));
  await record("script", script);
  await open(page, editor.origin, projectId, size, { panel: "comments" });
  const read = () => page.evaluate(readSeedComments, "/authoring/projects/" + projectId + "/comments");
  const before = await read();
  const active = before.threads.filter(t => !t.resolved && t.attachment.status === "attached");
  assert.ok(active.length > 0, "real signed-in threads");
  await record("comments", comments + ' [data-cmt-group="active"] [data-cmt-item]');
  const thread = page.locator(comments + ' [data-cmt-group="active"] [data-cmt-item]').first();
  const id = await thread.getAttribute("data-cmt-item");
  assert.ok(active.some(t => t.id === id));
  await thread.click();
  await record("discussion", "[data-cmt-panel] [data-cmt-composer]");
  await page.locator("[data-cmt-close]").click();
  assert.deepEqual(await read(), before, "no comment writes");
  await open(page, editor.origin, projectId, size, { float: "history" });
  await record("history", '[data-z62-history="available"] [data-z62-revision]');
  assert.equal(await page.locator(ready).getAttribute("data-revision"), String(saved.revision));

  await open(page, editor.origin, lostFixture.projectId, size, { panel: "comments" });
  const readLost = () => page.evaluate(readSeedComments, "/authoring/projects/" + lostFixture.projectId + "/comments");
  const initialLost = await readLost();
  const group = page.locator('[data-cmt-grp="orph"]');
  await group.waitFor();
  await group.click();
  for (const [route, id, action] of [["discussion-lost", lostFixture.lost, "show-row"], ["discussion-stashed", lostFixture.stashed, "show-stash"]]) {
    const item = page.locator(`[data-cmt-item="${id}"]`);
    if (!(await item.isVisible())) await group.click();
    await item.click();
    await record(route, "[data-cmt-loc]", `[data-cmt-loc] [data-cmt-act="${action}"]`);
    await page.locator("[data-cmt-close]").click();
  }
  assert.deepEqual(await readLost(), initialLost, "opening orphaned threads does not write comments");
  assert.deepEqual(await lostFixture.readSaved(), lostFixture.saved, "opening orphaned threads does not write script");
}

export default {
  id: "unavailable-controls",
  async afterLoad() {},
  async afterStates(ctx) {
    const { next, page, browser, editor, viewer, saved, projectId, evidence, inputs, readSaved } = ctx;
    assert.ok(editor?.storageState && viewer?.storageState, "separate real Editor and Viewer fixtures required");
    const manifest = await loadCompositionCoverage(inputs.regions.regions);
    const folder = path.join(evidence, "composition");
    await mkdir(folder, { recursive: true });
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPOSITORY_ROOT, encoding: "utf8" }).trim();
    const receipt = { sha, prHead: process.env.VERA_COMPOSITION_PR_HEAD || null, renderer: "/", routes: [], negatives: [], status: "FAIL" };
    const enrolled = await next.context().newPage();
    const accountContext = await browser.newContext({ storageState: editor.storageState });
    const viewerContext = await browser.newContext({ storageState: viewer.storageState });
    try {
      const accountPage = await accountContext.newPage();
      const viewerPage = await viewerContext.newPage();
      const fixture = await provisionAtlasFixture(page);
      const prompter = await provisionZ77Base(page, { baseProjectId: projectId });
      const lostFixture = await provisionLostDiscussions(ctx);
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        receipt.negatives.push({ viewport, checks: await enrolledWalk(enrolled, ctx, viewport, size, manifest, receipt.routes, fixture, prompter, folder) });
        await accountWalk(accountPage, ctx, viewport, size, manifest, receipt.routes, lostFixture, folder);
        await open(viewerPage, viewer.origin, projectId, size);
        receipt.routes.push(await capture(viewerPage, "viewer", viewport, "script", [script], manifest, folder));
      }
      assert.deepEqual(await readSaved(), saved, "runtime inventory never edits the saved script");
      Object.assign(receipt, runtimeSummary(receipt.routes, manifest));
      receipt.status = "PASS-observed-inventory";
    } finally {
      await writeFile(path.join(folder, "unavailable-controls.json"), JSON.stringify(receipt, null, 2) + "\n");
      await enrolled.close();
      await accountContext.close();
      await viewerContext.close();
    }
  },
};
