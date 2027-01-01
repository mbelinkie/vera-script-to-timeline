import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import type { CheckpointCreateReceipt } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const wait = { timeout: 15_000 };
const history = (page: Page) => page.locator("#history-panel");
const endpoint = (h: Fixture, suffix: string) => "/authoring/projects/" + h.projectId + "/" + suffix;
const list = (page: Page, kind: "revision" | "checkpoint-id") => history(page).locator("[data-" + kind + "]");
const checkpointId = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");

async function actor(browser: Browser, h: Fixture, who: string, width: number) {
  const context = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 800 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(h.origin + "/classic?project=" + h.projectId);
  await expect.poll(() => page.locator("#save-status").innerText(), wait).toBe("Saved");
  await expect.poll(() => page.locator("#open-history").isVisible(), wait).toBe(true);
  return { page, errors };
}
async function openHistory(page: Page) {
  await page.locator("#open-history").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.locator("#history-sidebar").isVisible(), wait).toBe(true);
  expect(await page.locator("#close-history").evaluate(el => document.activeElement === el)).toBe(true);
}
async function assertFits(page: Page) {
  expect(await page.locator("#history-sidebar").evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 &&
      box.bottom <= innerHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
}

it("#790/#777 mount paginated History, checkpoints and exact saved comparisons for all three account roles", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    // 21 real stored revisions and 21 frozen checkpoints force both cursors.
    let revision = 0;
    for (let i = 1; i <= 21; i++) {
      const receipt = await h.documents.putDocument(h.projectId, h.actors.owner!, {
        expectedRevision: revision, clientMutationId: randomUUID(),
        document: { ...h.document, title: "Generated revision " + i, activeDraft: {
          ...h.document.activeDraft, blocks: h.document.activeDraft.blocks.map(row => {
            if (row.type !== "narration") return row;
            const text = "word" + String(i).padStart(2, "0");
            return { ...row, text, tokens: [{ ...row.tokens[0]!, value: text, startOffset: 0, endOffset: text.length }] };
          }),
        } },
      });
      revision = receipt.revision;
      await h.documents.createCheckpoint(h.projectId, h.actors.editor!, {
        checkpointId: checkpointId(i), clientMutationId: randomUUID(), name: "Generated cut " + i,
        sourceRevision: revision,
      });
    }
    await h.documents.approveCheckpoint(h.projectId, h.actors.owner!, checkpointId(1), { clientMutationId: randomUUID() });
    const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const originalCut = await h.documents.getCheckpoint(h.projectId, h.actors.owner!, checkpointId(1));
    browser = await chromium.launch();
    const viewer = await actor(browser, h, "viewer", 1024);
    const editor = await actor(browser, h, "editor", 1280);
    const producer = await actor(browser, h, "owner", 1024);
    for (const { page } of [viewer, editor, producer]) {
      await openHistory(page);
      await expect.poll(() => list(page, "checkpoint-id").count(), wait).toBe(20);
      await expect.poll(() => list(page, "revision").count(), wait).toBe(20);
      await assertFits(page);
      await expect.poll(() => history(page).getByRole("button", { name: "Compare with now" }).count(), wait).toBe(20);
      const undo = await page.locator("#undo").isEnabled();
      const undoHistory = await page.locator("#undo-history").textContent();
      const compare = history(page).locator(".history-compare");
      const requested = page.waitForResponse(r => r.url().endsWith(endpoint(h, "history/compare?fromRevision=2&toRevision=" + head.revision)));
      await history(page).locator('[data-checkpoint-id="' + checkpointId(2) + '"]').getByRole("button", { name: "Compare with now" }).click();
      expect((await requested).status()).toBe(200);
      await expect.poll(() => compare.innerText(), wait).toContain("word02");
      expect(await compare.innerText()).toContain("word21");
      const picker = compare.getByRole("combobox");
      expect(await picker.locator("option").count()).toBe(21);
      await picker.focus();
      await picker.selectOption(checkpointId(1));
      await expect.poll(() => compare.innerText(), wait).toContain("Before: word01");
      expect(await compare.innerText()).toContain("After: word21");
      expect(await compare.innerText()).toContain("Approved by " + h.actors.owner!.principalId);
      expect(await picker.evaluate(el => document.activeElement === el)).toBe(true);
      await picker.selectOption(checkpointId(21));
      await expect.poll(() => compare.innerText(), wait).toContain("No changes between these saved revisions.");
      expect(await compare.innerText()).toContain("Not approved");
      await assertFits(page);
      expect(await page.locator("#undo").isEnabled()).toBe(undo);
      expect(await page.locator("#undo-history").textContent()).toBe(undoHistory);
      await history(page).getByRole("button", { name: "Refresh history" }).click();
      await expect.poll(() => list(page, "checkpoint-id").count(), wait).toBe(20);
      expect(await compare.count()).toBe(0);
      expect(await history(page).getByRole("button", { name: "Restore", exact: true }).count()).toBe(page === viewer.page ? 0 : 20);
    }
    expect(await history(viewer.page).getByRole("textbox").count()).toBe(0);
    expect(await history(viewer.page).getByRole("button", { name: "Approve", exact: true }).count()).toBe(0);
    expect(await history(editor.page).getByRole("button", { name: "Approve", exact: true }).count()).toBe(0);
    const moreRevisions = viewer.page.waitForResponse(r => r.url().includes(endpoint(h, "history?")) &&
      new URL(r.url()).searchParams.get("beforeRevision") === "2");
    await history(viewer.page).getByRole("button", { name: "Load more revisions" }).click();
    expect((await moreRevisions).status()).toBe(200);
    await expect.poll(() => list(viewer.page, "revision").count(), wait).toBe(22);
    const moreCheckpoints = viewer.page.waitForResponse(r => r.url().includes(endpoint(h, "checkpoints?")) &&
      new URL(r.url()).searchParams.get("beforeCheckpointId") === checkpointId(2));
    await history(viewer.page).getByRole("button", { name: "Load more checkpoints" }).click();
    expect((await moreCheckpoints).status()).toBe(200);
    await expect.poll(() => list(viewer.page, "checkpoint-id").count(), wait).toBe(21);
    const selected = viewer.page.waitForResponse(r => r.url().endsWith(endpoint(h, "checkpoints/" + checkpointId(1))));
    await history(viewer.page).getByRole("button", { name: "View Generated cut 1", exact: true }).click();
    expect((await selected).status()).toBe(200);
    await expect.poll(() => history(viewer.page).getByRole("region", { name: "Selected checkpoint" }).innerText(), wait)
      .toContain("Saved revision 1");
    // Refresh must invalidate the detail as well as the paginated summaries.
    // Another Producer may have approved the selected checkpoint meanwhile.
    await history(viewer.page).getByRole("button", { name: "Refresh history" }).click();
    await expect.poll(() => list(viewer.page, "checkpoint-id").count(), wait).toBe(20);
    expect(await history(viewer.page).getByRole("region", { name: "Selected checkpoint" }).count()).toBe(0);
    await viewer.page.keyboard.press("Escape");
    expect(await viewer.page.locator("#history-sidebar").isVisible()).toBe(false);
    expect(await viewer.page.locator("#open-history").evaluate(el => document.activeElement === el)).toBe(true);

    const form = history(editor.page).getByRole("textbox");
    await expect.poll(() => form.isEnabled(), wait).toBe(true);
    await form.fill("Exact saved cut");
    await editor.page.locator("#close-history").click();
    await openHistory(editor.page);
    expect(await form.inputValue()).toBe("Exact saved cut");
    // A failed create retains the draft until its successful retry.
    await editor.page.route("**" + endpoint(h, "checkpoints"), async route => {
      await route.fulfill({ status: 503, json: { error: "unavailable" } });
    }, { times: 1 });
    await history(editor.page).getByRole("button", { name: "Save checkpoint" }).click();
    await expect.poll(() => history(editor.page).innerText(), wait).toContain("Couldn’t save checkpoint");
    expect(await form.inputValue()).toBe("Exact saved cut");
    const created = editor.page.waitForResponse(r => r.url().endsWith(endpoint(h, "checkpoints")) && r.request().method() === "POST");
    await history(editor.page).getByRole("button", { name: "Try again", exact: true }).click();
    const createResponse = await created;
    expect(createResponse.status()).toBe(201);
    const receipt = await createResponse.json() as CheckpointCreateReceipt;
    expect(createResponse.request().postDataJSON()).toEqual({
      checkpointId: receipt.checkpointId, clientMutationId: receipt.clientMutationId,
      name: "Exact saved cut", sourceRevision: head.revision,
    });
    expect(receipt.sourceDigest).toBe(head.digest);
    await expect.poll(() => form.inputValue(), wait).toBe("");
    await history(producer.page).getByRole("button", { name: "Refresh history" }).click();
    const newCut = history(producer.page).locator('[data-checkpoint-id="' + receipt.checkpointId + '"]');
    await expect.poll(() => newCut.isVisible(), wait).toBe(true);
    const producerForm = history(producer.page).getByRole("textbox");
    await producerForm.fill("Unsubmitted checkpoint name");
    await producer.page.route("**" + endpoint(h, "checkpoints/" + receipt.checkpointId + "/approve"), async route => {
      await route.fulfill({ status: 503, json: { error: "unavailable" } });
    }, { times: 1 });
    await newCut.getByRole("button", { name: "Approve", exact: true }).click();
    await expect.poll(() => history(producer.page).innerText(), wait).toContain("Couldn’t approve checkpoint");
    expect(await producerForm.inputValue()).toBe("Unsubmitted checkpoint name");
    const approved = producer.page.waitForResponse(r => r.url().endsWith(endpoint(h, "checkpoints/" + receipt.checkpointId + "/approve")));
    await history(producer.page).getByRole("button", { name: "Try again", exact: true }).click();
    const approveResponse = await approved;
    expect(approveResponse.status()).toBe(201);
    expect(Object.keys(approveResponse.request().postDataJSON() as object)).toEqual(["clientMutationId"]);
    await expect.poll(() => newCut.innerText(), wait).toContain("Approved · " + h.actors.owner!.principalId);
    await expect.poll(() => producerForm.isEnabled(), wait).toBe(true);
    expect(await producerForm.inputValue()).toBe("Unsubmitted checkpoint name");
    await viewer.page.reload();
    await expect.poll(() => viewer.page.locator("#open-history").isVisible(), wait).toBe(true);
    await openHistory(viewer.page);
    const reopened = history(viewer.page).locator('[data-checkpoint-id="' + receipt.checkpointId + '"]');
    await expect.poll(() => reopened.innerText(), wait).toContain("Approved · " + h.actors.owner!.principalId);
    const frozen = await h.documents.getCheckpoint(h.projectId, h.actors.viewer!, receipt.checkpointId);
    expect(frozen.sourceRevision).toBe(head.revision);
    expect(frozen.sourceDigest).toBe(head.digest);
    expect(frozen.document).toEqual(head.document);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).revision).toBe(head.revision);
    expect((await h.request(endpoint(h, "history?limit=20"), "outsider")).status).toBe(403);
    expect((await h.request(endpoint(h, "checkpoints/" + receipt.checkpointId + "/approve"), "editor", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientMutationId: randomUUID() }),
    })).status).toBe(403);
    expect((await h.request(endpoint(h, "history?unscoped=1"))).status).toBe(400);
    expect((await h.request(endpoint(h, "history/compare?fromRevision=1&toRevision=2"), "viewer")).status).toBe(200);
    expect((await h.request(endpoint(h, "history/1"), "viewer")).status).toBe(200);
    expect((await h.request(endpoint(h, "history/compare?fromRevision=1"), "viewer")).status).toBe(400);
    expect((await h.request(endpoint(h, "history/compare?fromRevision=1&toRevision=2"), "outsider")).status).toBe(403);
    expect((await h.request(endpoint(h, "history/1"), "outsider")).status).toBe(403);
    expect(await h.documents.getCheckpoint(h.projectId, h.actors.owner!, checkpointId(1))).toEqual(originalCut);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(head);
    expect(viewer.errors.concat(editor.errors, producer.errors)).toEqual([]);
  } finally { await browser?.close(); await h.stop(); }
}, 180_000);

it("#790 rejects wrong-project and delayed revoked History responses without replacing an editor draft", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  let release = () => {};
  try {
    const seeded = await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
      checkpointId: checkpointId(1), clientMutationId: randomUUID(), name: "Private generated cut", sourceRevision: 0,
    });
    // A second Producer can hold an unsaved project-name draft and still
    // have their membership revoked by the fixture's original Producer.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    browser = await chromium.launch();
    const { page, errors } = await actor(browser, h, "editor", 1280);
    const routePattern = /\/checkpoints\?limit=/u;
    // Wrong project is rejected even if the HTTP status is 200.
    await page.route(routePattern, route => route.fulfill({ json: {
      projectId: randomUUID(), checkpoints: [seeded], nextBeforeCheckpointId: null,
    } }));
    await openHistory(page);
    await expect.poll(() => history(page).innerText(), wait).toContain("Couldn’t load checkpoints");
    expect(await list(page, "checkpoint-id").count()).toBe(0);
    await page.unroute(routePattern);
    await history(page).getByRole("button", { name: "Refresh history" }).click();
    await expect.poll(() => list(page, "checkpoint-id").count(), wait).toBe(1);
    await page.route(routePattern, route => route.fulfill({ status: 403, json: { error: "forbidden" } }));
    await history(page).getByRole("button", { name: "Refresh history" }).click();
    await expect.poll(() => history(page).innerText(), wait).toContain("History unavailable.");
    expect(await list(page, "checkpoint-id").count()).toBe(0);
    await page.unroute(routePattern);
    await page.locator("#close-history").click();
    await openHistory(page);
    await expect.poll(() => list(page, "checkpoint-id").count(), wait).toBe(1);
    // A comparison response held across close must never paint on reopening.
    const compareRoute = /\/history\/compare\?/u;
    const heldComparison = new Promise<void>(resolve => { release = resolve; });
    let comparisonFetched = false;
    await page.route(compareRoute, async route => {
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      comparisonFetched = true;
      await heldComparison;
      await route.fulfill({ response }).catch(() => {});
    });
    await history(page).getByRole("button", { name: "Compare with now" }).click();
    await expect.poll(() => comparisonFetched, wait).toBe(true);
    await page.locator("#close-history").click();
    release();
    await page.unroute(compareRoute);
    expect(await history(page).locator(".history-compare").count()).toBe(0);
    await openHistory(page);
    await expect.poll(() => list(page, "checkpoint-id").count(), wait).toBe(1);
    await history(page).getByRole("button", { name: "Compare with now" }).click();
    await expect.poll(() => history(page).locator(".history-compare").innerText(), wait).toContain("No changes between these saved revisions.");
    const title = page.locator("#project-title");
    await title.fill("");
    await expect.poll(() => history(page).getByRole("button", { name: "Save checkpoint" }).isDisabled(), wait).toBe(true);
    expect(await title.inputValue()).toBe("");
    expect(await history(page).locator(".history-compare").count()).toBe(0);
    const held = new Promise<void>(resolve => { release = resolve; });
    let fetched = false;
    await page.route(routePattern, async route => {
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      fetched = true;
      await held;
      // Revocation aborts the old project lifetime; the response may already
      // have been canceled by Chromium. Either way it must not paint.
      await route.fulfill({ response }).catch(() => {});
    });
    await history(page).getByRole("button", { name: "Refresh history" }).click();
    await expect.poll(() => fetched, wait).toBe(true);
    expect(await title.inputValue()).toBe("");
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect((await h.request(endpoint(h, "checkpoints?limit=20"), "editor")).status).toBe(403);
    await expect.poll(() => page.locator("#account-access-ended").isVisible(), wait).toBe(true);
    release();
    await page.unrouteAll({ behavior: "wait" });
    expect(await list(page, "checkpoint-id").count()).toBe(0);
    expect(await page.locator("#history-sidebar").isVisible()).toBe(false);
    expect(await title.inputValue()).toBe("");
    expect(errors).toEqual([]);
  } finally { release(); await browser?.close(); await h.stop(); }
}, 120_000);
