import { randomUUID } from "node:crypto";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect, it } from "vitest";
import { commentDesignFixture, openThread, ready, SIZES, type Size } from "./comment-design.js";

// #2230: real account host and persisted orphaned attachments, not route mocks.
async function inFixture(work: (f: Awaited<ReturnType<typeof commentDesignFixture>>, browser: Browser) => Promise<void>) {
  const f = await commentDesignFixture();
  try {
    const browser = await chromium.launch();
    try { await work(f, browser); } finally { await browser.close(); }
  } finally { await f.h.stop(); }
}
const focused = (target: Locator) => expect.poll(() => target.evaluate(node => document.activeElement === node)).toBe(true);
const marked = (page: Page) => page.locator("[data-comment-destination]");
const usefulView = (target: Locator, selector: string) => target.evaluate((node, selector) => {
  const root = node.closest(selector);
  if (!root) return false;
  const box = node.getBoundingClientRect(), frame = root.getBoundingClientRect();
  return box.top < Math.min(frame.bottom, window.innerHeight) && box.bottom > Math.max(frame.top, 0);
}, selector);

it.each(Object.keys(SIZES) as Size[])("Show original row reads the exact surviving row without editing at %s", async size => {
  await inFixture(async (f, browser) => {
    const before = await f.read(), document = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    for (const who of ["editor", "viewer"] as const) {
      const page = await f.open(browser, who, size);
      try {
        const panel = await openThread(page, f.threads.t10!);
        const row = page.locator(`#z20-script [data-z20-block="${f.rows.s05!.id}"]`);
        await page.locator("#next-page-scroller").evaluate(node => { node.scrollTop = 0; });
        const action = panel.getByRole("button", { name: "Show original row" });
        await action.focus();
        await action.press("Enter");
        await focused(row);
        expect(await marked(page).count()).toBe(1);
        expect(await marked(page).getAttribute("data-z20-block")).toBe(f.rows.s05!.id);
        expect(await usefulView(row, "#next-page-scroller")).toBe(true);
        expect(await f.read()).toEqual(before);
        expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(document);
        await panel.locator("[data-cmt-close]").focus();
        expect(await marked(page).count()).toBe(0);
      } finally { await page.context().close(); }
    }
  });
}, 120_000);

it.each(Object.keys(SIZES) as Size[])("Show in Stash reveals the exact parked item, not From the script, at %s", async size => {
  await inFixture(async (f, browser) => {
    const head = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const sectionId = randomUUID(), rowId = f.rows.s04!.id;
    const section = applyRowEditV2(head.document, head.document.rowEditRevision ?? 0,
      {kind: "create_stash_section", sectionId, title: "Parked rows"});
    expect(section.ok).toBe(true);
    const parked = applyRowEditV2(section.document, section.document.rowEditRevision ?? 0,
      {kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID(),
        destination: {sectionId, parentRowId: null, afterRowId: null, beforeRowId: null}});
    expect(parked.ok).toBe(true);
    await f.h.documents.putDocument(f.h.projectId, f.h.actors.owner!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document: parked.document});
    const before = await f.read(), document = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    const page = await f.open(browser, "editor", size, "&panel=comments&stash-view=script");
    try {
      const panel = await openThread(page, f.threads.t12!);
      await panel.getByRole("button", {name: "Show in Stash"}).click();
      await ready(page);
      const item = page.locator(`#next-side-panel [data-sitem="${rowId}"]`);
      await focused(item);
      expect(await marked(page).count()).toBe(1);
      expect(await marked(page).getAttribute("data-sitem")).toBe(rowId);
      expect(new URL(page.url()).searchParams.get("panel")).toBe("stash");
      expect(new URL(page.url()).searchParams.has("stash-view")).toBe(false);
      expect(await usefulView(item, "#next-side-panel")).toBe(true);
      expect(await f.read()).toEqual(before);
      expect(await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!)).toEqual(document);
    } finally { await page.context().close(); }
    const viewer = await f.open(browser, "viewer", size);
    try {
      const panel = await openThread(viewer, f.threads.t12!);
      expect(await panel.getByRole("button", {name: "Show in Stash"}).count()).toBe(0);
      expect(await panel.getByRole("button", {name: "Show original row"}).count()).toBe(0);
    } finally { await viewer.context().close(); }
  });
}, 120_000);
