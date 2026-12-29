import { expect, it } from "vitest";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { researchRangeFixture } from "./research-range-fixture.js";
import { opened, prose, undoFocused } from "./next-live-studio.js";

const out = process.env.VERA_2229_CAPTURE_DIR;
it.skipIf(!out)("#2229 screenshot evidence: changed-range notice at both approved sizes", async () => {
  for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
    const f = await researchRangeFixture({ signedIn: true });
    await opened(f.host, async ({ open }) => {
      const a = await open("owner", "&panel=stash&stash-view=script", page => page.setViewportSize(size));
      await prose(a, f.rowId).hover();
      await a.locator(`[data-rowmenu="${f.rowId}"]`).click();
      await a.locator('[data-cmt-rm-item="stash"]').click();
      await undoFocused(a);
      const restore = a.locator(`[data-xrestore="${f.rowId}"]`);
      await restore.waitFor();
      await expect.poll(async () => (await f.head()).document.stash?.some(bundle => bundle.rows.some(row => row.id === f.rowId))).toBe(true);
      const saved = await f.head();
      f.change();
      await restore.click();
      const notice = a.locator("[data-z68-research-notice]");
      await notice.waitFor();
      expect(await notice.innerText()).toMatch(/Research now logs 02:14–02:22. Stash keeps 00:24–00:32/u);
      expect(await notice.locator('[data-z68-research-choice="update"]').isVisible()).toBe(true);
      expect(await notice.locator('[data-z68-research-choice="keep"]').isVisible()).toBe(true);
      const dir = path.join(out!, size.width + "x" + size.height);
      await mkdir(dir, { recursive: true });
      await a.screenshot({ path: path.join(dir, "changed-range-notice.png"), animations: "disabled", caret: "hide", scale: "css" });
      await notice.locator('[data-z68-research-choice="cancel"]').click();
      expect(await f.head()).toEqual(saved);
    });
  }
}, 120_000);
