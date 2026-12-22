import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasPostgres } from "./disposable-postgres.js";
import { sharedNextHost, type SharedNextHost } from "./shared-next-host.js";

// #1170 with #1256: the Members section when the VERA catalog holds the members.
describe.skipIf(!hasPostgres)("Project settings for people from the VERA catalog", () => {
  let h: SharedNextHost;
  beforeAll(async () => { h = await sharedNextHost(); }, 120_000);
  afterAll(async () => { await h?.stop(); }, 60_000);

  it("lists the catalog's members by name and role to its owner and administrators only", async () => {
    for (const who of ["owner", "administrator"] as const) {
      const page = await h.open(who);
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="members"]').click();
      const you = (person: string) => "Synthetic " + person + (person === who ? " (you)" : "");
      const names = (title: string) => page.locator(`.ps-people[aria-label^="${title}"] .ps-person-name`).allInnerTexts();
      await expect.poll(async () => (await names("Producers")).sort()).toEqual([you("administrator"), you("owner")]);
      expect(await names("Editors")).toEqual([you("editor")]);
      expect(await names("Researchers")).toEqual([you("researcher")]);
      expect(await names("Viewers")).toEqual([you("viewer")]);
      expect(await page.locator("[data-set-body] .ps-about").first().innerText()).toBe("5 members · 3 can write the script");
      await page.context().close();
    }
    for (const who of ["editor", "researcher", "viewer"] as const) {
      const page = await h.open(who);
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="members"]').click();
      expect(await page.locator("[data-set-body] .ps-about").first().innerText()).toBe("Only Producers manage members.");
      expect(await page.locator(".ps-person").count(), who).toBe(0);
      await page.context().close();
    }
    expect(h.errors).toEqual([]);
  }, 90_000);
});
