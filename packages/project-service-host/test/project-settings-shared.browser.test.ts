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

  // The catalog keeps the project's own name for Research and the home page, and Authoring may not write it.
  it("shows the name but neither offers nor accepts a rename", async () => {
    const names = async () => (await h.admin.query<{ here: string; catalog: string }>(
      "SELECT a.title AS here,p.name AS catalog FROM stt_authoring.stt_projects a JOIN public.projects p ON p.id=a.id WHERE a.id=$1", [h.projectId])).rows[0];
    expect(await names()).toEqual({ here: "Synthetic", catalog: "Synthetic" });
    for (const who of ["owner", "administrator", "editor"] as const) {
      const page = await h.open(who), writes: string[] = [];
      page.on("request", request => { if (request.method() === "PATCH") writes.push(request.url()); });
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="general"]').click();
      const name = page.locator('[data-set-body] [data-sub="name"]'), input = name.locator("input");
      await expect.poll(() => input.inputValue()).toBe("Synthetic");
      expect(await name.locator(".ps-note").innerText()).toBe(
        "The project’s name in Authoring. It can’t be changed here yet, because Research and the home page keep their own copy of it.");
      if (who === "editor") expect(await input.isDisabled()).toBe(true);
      else {
        const tip = page.getByRole("tooltip", { name: "Not available yet" });
        expect(await tip.count()).toBe(0);
        await input.hover(); expect(await tip.count()).toBe(1);
        await page.mouse.move(1, 1);
        await input.focus(); expect(await tip.count()).toBe(1);
        await page.keyboard.type("Renamed"); await page.keyboard.press("Enter");
        expect(await input.inputValue()).toBe("Synthetic");
        expect(await name.getByRole("button").count()).toBe(0);
        expect(writes).toEqual([]);
      }
      // The server refuses it too, whatever a page offers.
      expect(await page.evaluate(async id => {
        const headers: Record<string, string> = { "X-VERA-Authoring": "1", "Content-Type": "application/json" };
        headers["X-VERA-CSRF"] = (await (await fetch("/authoring/account", { headers })).json() as { csrfToken: string }).csrfToken;
        const { project } = await (await fetch("/authoring/projects/" + id, { headers })).json() as { project: { projectVersion: number } };
        const response = await fetch("/authoring/projects/" + id, { method: "PATCH", headers, body: JSON.stringify({
          expectedProjectVersion: project.projectVersion, clientMutationId: crypto.randomUUID(), title: "Renamed" }) });
        return [response.status, await response.json() as unknown];
      }, h.projectId), who).toEqual([403, { error: "action_not_allowed" }]);
      await page.context().close();
    }
    expect(await names()).toEqual({ here: "Synthetic", catalog: "Synthetic" });
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("keeps the older page's name field read-only too", async () => {
    const page = await h.open("owner");
    await page.goto(new URL("/classic?project=" + h.projectId, page.url()).href);
    const name = page.locator("#project-title");
    await expect.poll(() => name.inputValue()).toBe("Synthetic");
    await expect.poll(() => name.evaluate((el: HTMLInputElement) => el.readOnly)).toBe(true);
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);
});
