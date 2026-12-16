import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import type { CheckpointCreateReceipt, MutationReceipt } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

const wait = { timeout: 15_000 };
const panel = (page: Page) => page.locator("#history-panel");
const narration = (page: Page) => page.locator("[data-narration-editor]").first();
const ready = (page: Page) => expect.poll(() => page.locator("#open-prompter").isEnabled(), wait).toBe(true);

async function openHistory(page: Page) {
  await page.locator("#open-history").click();
  await expect.poll(() => page.locator("#history-sidebar").isVisible(), wait).toBe(true);
  await expect.poll(() => panel(page).getByRole("button", { name: "Save checkpoint" }).isEnabled(), wait).toBe(true);
}

async function edit(page: Page, text: string) {
  await narration(page).fill(text);
  await narration(page).blur();
  await ready(page);
}

// The M3 parent gate is one person's workflow. The three-role walkthrough
// belongs to #896; API isolation and disk-backed restart belong to #894/#895.
it("#75 a Producer can save, name, approve, compare and restore one cut without losing later history", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "America/New_York",
    });
    await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const owner = h.actors.owner!;
    const getHead = () => h.documents.getDocument(h.projectId, owner);
    const getHistory = () => h.documents.listDocumentRevisions(h.projectId, owner);
    const getRevision = (revision: number) => h.documents.getDocumentRevision(h.projectId, owner, revision);
    const endpoint = "/authoring/projects/" + h.projectId + "/checkpoints";

    await page.goto(h.origin + "/?project=" + h.projectId);
    await ready(page);
    const initial = await getHead();
    const original = await narration(page).innerText() + " First saved cut.";
    await edit(page, original);
    await expect.poll(async () => (await getHead()).revision, wait).toBeGreaterThan(initial.revision);
    const source = await getHead();
    await openHistory(page);
    await expect.poll(() => panel(page).innerText(), wait).toContain("Saved revision " + source.revision);
    await panel(page).getByRole("textbox").fill("M3 named cut");
    const creating = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST");
    await panel(page).getByRole("button", { name: "Save checkpoint" }).click();
    const created = await creating;
    expect(created.status()).toBe(201);
    const cut = await created.json() as CheckpointCreateReceipt;
    expect(cut).toMatchObject({ sourceRevision: source.revision, sourceDigest: source.digest,
      name: "M3 named cut", createdBy: owner.principalId, approval: null });
    expect(cut.document).toEqual(source.document);
    const row = panel(page).locator('[data-checkpoint-id="' + cut.checkpointId + '"]');
    await expect.poll(() => row.innerText(), wait).toContain("Not approved");
    const approving = page.waitForResponse(r => r.url().endsWith(endpoint + "/" + cut.checkpointId + "/approve"));
    await row.getByRole("button", { name: "Approve", exact: true }).click();
    expect((await approving).status()).toBe(201);
    await expect.poll(() => row.innerText(), wait).toContain("Approved · " + owner.principalId);
    const frozen = await h.documents.getCheckpoint(h.projectId, owner, cut.checkpointId);
    expect(frozen.approval?.approvedBy).toBe(owner.principalId);
    expect(await getHead()).toEqual(source);

    await page.locator("#close-history").click();
    const later = original + " A later saved edit.";
    await edit(page, later);
    await expect.poll(async () => (await getHead()).revision, wait).toBeGreaterThan(source.revision);
    const before = await getHead();
    const retained = await getHistory();
    expect(retained.nextBeforeRevision).toBeNull();
    await openHistory(page);
    await expect.poll(() => panel(page).innerText(), wait).toContain("Saved revision " + before.revision);
    const revisionRow = panel(page).locator('[data-revision="' + before.revision + '"]');
    await expect.poll(() => revisionRow.innerText(), wait).toContain(owner.principalId);
    const createdAt = (await getRevision(before.revision)).attribution.createdAt;
    expect(new Date(createdAt).toISOString()).toBe(createdAt);
    const displayed = await page.evaluate(instant => new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short",
    }).format(new Date(instant)), createdAt);
    expect(await revisionRow.innerText()).toContain(displayed);
    await row.getByRole("button", { name: "Compare with now" }).click();
    const comparison = panel(page).locator(".history-compare");
    await expect.poll(() => comparison.innerText(), wait).toContain("Before: " + original);
    expect(await comparison.innerText()).toContain("After: " + later);
    expect(await comparison.innerText()).toContain("Approved by " + owner.principalId);
    expect(await comparison.getByRole("combobox").inputValue()).toBe(cut.checkpointId);
    expect(await getHead()).toEqual(before);
    expect(await h.documents.getCheckpoint(h.projectId, owner, cut.checkpointId)).toEqual(frozen);

    const restoring = page.waitForResponse(r => r.url().endsWith(endpoint + "/" + cut.checkpointId + "/restore"));
    await row.getByRole("button", { name: "Restore", exact: true }).click();
    const response = await restoring;
    expect(response.status()).toBe(200);
    const restored = await response.json() as MutationReceipt;
    expect(restored).toMatchObject({ projectId: h.projectId, revision: before.revision + 1,
      digest: source.digest, duplicateDelivery: false });
    expect(response.request().postDataJSON()).toMatchObject({ expectedRevision: before.revision,
      clientMutationId: restored.clientMutationId, liveHead: { digest: before.digest } });
    await expect.poll(() => narration(page).innerText(), wait).toBe(original);
    await ready(page);
    await expect.poll(() => panel(page).innerText(), wait).toContain("Checkpoint restored as revision " + restored.revision);
    expect(await getHead()).toMatchObject({ revision: restored.revision, digest: source.digest, document: source.document });
    const restoredView = await getRevision(restored.revision);
    expect(restoredView.attribution).toMatchObject({ actorId: owner.principalId, restoreOrigin: {
      checkpointId: cut.checkpointId, sourceRevision: source.revision, sourceDigest: source.digest,
    } });
    expect((await getHistory()).revisions).toEqual([restoredView.attribution, ...retained.revisions]);
    expect((await getRevision(before.revision)).document).toEqual(before.document);
    expect(await h.documents.getCheckpoint(h.projectId, owner, cut.checkpointId)).toEqual(frozen);

    await page.reload();
    await ready(page);
    expect(await narration(page).innerText()).toBe(original);
    await openHistory(page);
    await expect.poll(() => row.innerText(), wait).toContain("Approved · " + owner.principalId);
    await expect.poll(() => panel(page).locator('[data-revision="' + restored.revision + '"]').innerText(), wait)
      .toContain("Restored checkpoint " + cut.checkpointId);
    await row.getByRole("button", { name: "Compare with now" }).click();
    await expect.poll(() => comparison.innerText(), wait).toContain("No changes between these saved revisions.");
    expect(await getHead()).toMatchObject({ revision: restored.revision, digest: source.digest });
    expect(errors).toEqual([]);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);
