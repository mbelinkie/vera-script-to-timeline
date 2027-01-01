import { randomUUID } from "node:crypto";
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
      // The shared Authoring host deliberately has no Research writer. Supply
      // its same-origin read contract from the disposable catalog only.
      const page = await h.open(who, "", h.projectId, async page => {
        await page.route("**/api/session", route => route.fulfill({ json: { authenticated: true, user: { id: h.ids[who] }, csrfToken: "research" } }));
        await page.route("**/api/projects", route => route.fulfill({ json: [{ id: h.projectId, name: "Synthetic", version: 1, currentUserRole: who }] }));
        await page.route("**/api/projects/" + h.projectId + "/members", async route => {
          const rows = await h.admin.query<{ userId: string; role: string; version: number }>(
            'SELECT user_id AS "userId", role, version FROM public.project_members WHERE project_id=$1', [h.projectId]);
          await route.fulfill({ json: rows.rows.map(row => ({ ...row, version: Number(row.version), projectId: h.projectId,
            displayName: "Synthetic " + Object.keys(h.ids).find(key => h.ids[key as keyof typeof h.ids] === row.userId) })) });
        });
        await page.route("**/api/projects/" + h.projectId + "/invitations?*", route => route.fulfill({ json: [] }));
      });
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="members"]').click();
      const you = (person: string) => "Synthetic " + person + (person === who ? " (you)" : "");
      const names = (title: string) => page.locator(`.ps-people[aria-label^="${title}"] .ps-person-name`).allInnerTexts();
      await expect.poll(async () => (await names("Producers")).sort()).toEqual([you("administrator"), you("owner")]);
      expect(await names("Editors")).toEqual([you("editor")]);
      expect(await names("Researchers")).toEqual([you("researcher")]);
      expect(await names("Viewers")).toEqual([you("viewer")]);
      expect(await page.locator("[data-set-body] .ps-about").first().innerText()).toBe("5 members · 3 can write the script");
      expect(await page.getByLabel("Email address to invite").count()).toBe(1);
      expect(await page.getByLabel("Email address to invite").isEnabled()).toBe(true);
      expect(await page.getByLabel("Role for Synthetic owner").isDisabled()).toBe(true);
      expect(await page.getByLabel("Role for Synthetic editor").getAttribute("data-ps-na")).toBeNull();
      expect(await page.getByLabel("Role for Synthetic editor").isEnabled()).toBe(true);
      expect(await page.getByLabel("Member code", { exact: true }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /^(Add member|Change role|Remove)$/u }).count()).toBe(0);
      await page.context().close();
    }
    for (const who of ["editor", "researcher", "viewer"] as const) {
      const page = await h.open(who);
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="members"]').click();
      expect(await page.locator("[data-set-body] .ps-about").first().innerText()).toBe("Only Producers manage members.");
      expect(await page.locator(".ps-person").count(), who).toBe(0);
      expect(await page.getByLabel("Member code", { exact: true }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /^(Add member|Change role|Remove)$/u }).count()).toBe(0);
      await page.context().close();
    }
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("uses the catalog member name for an Authoring setting conflict", async () => {
    const path = `/projects/${h.projectId}/settings`;
    const { settingsRevision } = await (await h.call("owner", path)).json() as { settingsRevision: number };
    const patch = (who: "owner" | "administrator" | "editor", value: boolean) => h.call(who, path, "PATCH", {
      baseSettingsRevision: settingsRevision, setting: "hideEncodedBars", value, clientMutationId: randomUUID(),
    });
    expect((await patch("administrator", true)).status).toBe(200);
    const denied = await patch("editor", false);
    expect([denied.status, await denied.json()]).toEqual([403, { error: "action_not_allowed" }]);
    const refused = await patch("owner", false);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ currentValue: true, currentChangedBy: "Synthetic administrator",
      currentChangedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/u) as unknown });
  }, 30_000);

  // One name (Research #286): the field saves in the catalog, and Authoring's own address still refuses.
  it("renames through the catalog for Producers only, and keeps no name of its own", async () => {
    const names = async () => (await h.admin.query<{ here: string; catalog: string; version: number }>(
      "SELECT a.title AS here,p.name AS catalog,p.version FROM stt_authoring.stt_projects a JOIN public.projects p ON p.id=a.id WHERE a.id=$1", [h.projectId])).rows[0]!;
    for (const who of ["owner", "administrator", "editor"] as const) {
      const before = await names(), renamed = "Renamed by " + who;
      // Research and the front door are not here: answer its two addresses as Research does.
      const page = await h.open(who, "", h.projectId, async page => {
        await page.route("**/api/session", route => route.fulfill({ json: { authenticated: true, user: { id: h.ids[who] }, csrfToken: "research" } }));
        await page.route("**/api/projects/*", async route => {
          const body = route.request().postDataJSON() as { name: string; expectedVersion: number };
          expect(route.request().headers()["x-vera-csrf"]).toBe("research");
          const { rows } = await h.admin.query<{ id: string; name: string; version: number }>(
            "UPDATE public.projects SET name=$2,version=version+1 WHERE id=$1 AND version=$3 RETURNING id,name,version", [h.projectId, body.name, body.expectedVersion]);
          await route.fulfill(rows[0] ? { json: rows[0] } : { status: 409, json: {} });
        });
      });
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="general"]').click();
      const name = page.locator('[data-set-body] [data-sub="name"]'), input = name.locator("input");
      await expect.poll(() => input.inputValue()).toBe(before.catalog);
      expect(await name.locator(".ps-note").first().innerText()).toBe("One name, shown in Research, in Authoring and on the home page.");
      expect(await input.getAttribute("maxlength")).toBe("160");
      if (who === "editor") {
        expect(await input.isDisabled()).toBe(true);
        expect(await names()).toEqual(before);
      } else {
        await input.fill(renamed); await input.press("Enter");
        await expect.poll(names).toEqual({ here: "Synthetic", catalog: renamed, version: before.version + 1 });
        await expect.poll(() => name.innerText()).toContain("Saved");
        expect(await input.inputValue()).toBe(renamed);
      }
      // Authoring's own address stays refused, whatever a page offers.
      const { project } = await (await h.call(who, "/projects/" + h.projectId)).json() as { project: { title: string; projectVersion: number } };
      const now = await names();
      expect(project).toMatchObject({ title: now.catalog, projectVersion: now.version });
      const refused = await h.call(who, "/projects/" + h.projectId, "PATCH",
        { expectedProjectVersion: project.projectVersion, clientMutationId: crypto.randomUUID(), title: "Refused" });
      expect([refused.status, await refused.json()], who).toEqual([403, { error: "action_not_allowed" }]);
      await page.context().close();
    }
    expect((await h.admin.query("SELECT 1 FROM stt_authoring.stt_project_title_mutations")).rows).toEqual([]);
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("keeps the older page's name field read-only too", async () => {
    const page = await h.open("owner");
    await page.goto(new URL("/classic?project=" + h.projectId, page.url()).href);
    const name = page.locator("#project-title");
    await expect.poll(() => name.inputValue()).toBe("Renamed by administrator");
    expect(await page.locator("#script-title").innerText()).toBe("Renamed by administrator");
    await expect.poll(() => name.evaluate((el: HTMLInputElement) => el.readOnly)).toBe(true);
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  // Archived (Research #286): a page that was open goes to the project list (project-closure.browser.test.ts).
  // One opened afterwards behaves like a Viewer's, and comes back by itself.
  it("opens an archived project read-only for its owner, and follows it back", async () => {
    const page = await h.open("owner", "", h.projectId, page => page.route(url => url.pathname === "/", route => route.fulfill({ body: "Projects" })));
    await page.locator("[data-gear]").click();
    await page.locator('[data-set-nav="general"]').click();
    const field = (on: typeof page) => on.locator('[data-set-body] [data-sub="name"] input');
    await expect.poll(() => field(page).isEnabled()).toBe(true);
    const set = async (state: string) => {
      await h.admin.query("BEGIN");
      await h.admin.query("UPDATE public.projects SET state=$2,version=version+1 WHERE id=$1", [h.projectId, state]);
      await h.admin.query("UPDATE public.project_members SET role=role WHERE project_id=$1", [h.projectId]);
      await h.admin.query("COMMIT");
    };
    let fresh: typeof page;
    await set("archived");
    try {
      await page.waitForURL(url => url.pathname === "/", { timeout: 20_000 });
      await page.context().close();
      fresh = await h.open("owner");
      await fresh.locator("[data-gear]").click();
      await fresh.locator('[data-set-nav="general"]').click();
      await expect.poll(() => field(fresh).inputValue()).not.toBe("");
      expect(await field(fresh).isEnabled()).toBe(false);
      expect(await fresh.getByText("Archive project…").count()).toBe(0);
    } finally { await set("active"); }
    await expect.poll(() => field(fresh).isEnabled(), { timeout: 20_000 }).toBe(true);
    await fresh.context().close();
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("lets everyone read the comments of an archived project, and nobody write one", async () => {
    const row = (await h.documents.getDocument(h.projectId, h.as("owner"))).document.activeDraft.blocks[0]!;
    const { commentRevision } = await h.comments.getComments(h.projectId, h.as("owner"));
    const threadId = randomUUID();
    await h.comments.applyOperation(h.projectId, h.as("owner"), { expectedCommentRevision: commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Kept for reading", mentionActorIds: [],
        anchor: { kind: "block", blockId: row.id } } });
    const set = (state: string) => h.admin.query("UPDATE public.projects SET state=$2,version=version+1 WHERE id=$1", [h.projectId, state]);
    const read = async (who: "owner" | "editor" | "viewer") => {
      const page = await h.open(who);
      await page.locator("[data-cmt-view-btn]").click();
      await page.locator(`[data-cmt-item="${threadId}"]`).click();
      const discussion = page.locator("[data-z58-discussion]");
      expect(await discussion.innerText()).toContain("Kept for reading");
      return { page, discussion };
    };
    // Active: the author may reply to it and change it.
    const before = await read("owner");
    expect(await before.discussion.locator("[data-cmt-composer]").count()).toBe(1);
    expect(await before.discussion.locator("[data-cmt-editbtn]").count()).toBe(1);
    await before.page.context().close();
    await set("archived");
    try {
      for (const who of ["owner", "viewer"] as const) {
        const { page, discussion } = await read(who);
        expect(await discussion.innerText(), who).toContain("This project is archived, so nobody can comment.");
        expect(await discussion.locator("textarea, [data-cmt-post], [data-cmt-resolve], [data-cmt-editbtn], [data-cmt-delbtn]").count(), who).toBe(0);
        await page.context().close();
      }
      // Restored while someone has the thread open: they can write in it without a reload.
      // An archived project calls everyone a Viewer, so each role is tried.
      const open = [await read("viewer"), await read("editor"), await read("owner")];
      await set("active");
      for (const [index, { page, discussion }] of open.entries()) {
        const words = "Written after the restore " + index;
        await discussion.locator("[data-cmt-composer]").waitFor({ timeout: 20_000 });
        expect(await discussion.innerText()).not.toContain("nobody can comment");
        await discussion.locator("[data-cmt-composer]").fill(words);
        await discussion.locator("[data-cmt-post]").click();
        await expect.poll(async () => JSON.stringify(await h.comments.getComments(h.projectId, h.as("owner")))).toContain(words);
        // The server has the words before the page has its answer, and until then the page takes no other change.
        await expect.poll(() => discussion.locator("[data-cmt-composer]").inputValue()).toBe("");
        expect(await discussion.innerText()).toContain(words);
        // Resolving checks the person's own role again, which came back with the project.
        if (index > 0) {
          const resolved = async () => (await h.comments.getComments(h.projectId, h.as("owner"))).threads.find(thread => thread.id === threadId)?.resolved;
          const before = await resolved();
          await page.locator("[data-z58-discussion] [data-cmt-resolve]").click();
          await expect.poll(resolved).toBe(!before);
          if (!before) {
            await page.locator("[data-z58-discussion] [data-cmt-resolve]").click();
            await expect.poll(resolved).toBe(false);
          }
        }
        await page.context().close();
      }
    } finally { await set("active"); }
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("says that an archived project without a script is archived", async () => {
    const id = randomUUID();
    await h.admin.query("INSERT INTO public.projects(id,name,state) VALUES($1,'Never opened','archived')", [id]);
    await h.admin.query("INSERT INTO public.project_members VALUES($1,$2,'owner',1)", [id, h.ids.owner]);
    await expect(h.open("owner", "", id)).rejects.toThrow();
    const { readProjectSession } = await import("../browser/next/read-project.js");
    const origin = `http://127.0.0.1:${h.port}`;
    const request = ((path: string, init: RequestInit = {}) => fetch(origin + path, { ...init,
      headers: { ...init.headers as Record<string, string>, cookie: "s=owner", origin, "sec-fetch-site": "same-origin" } })) as typeof fetch;
    await expect(readProjectSession(id, "", request, { includeHeaderContext: true })).rejects.toMatchObject({ reason: "archived" });
    // The page itself says so in words, at the address people use.
    const page = await h.open("owner");
    await page.goto(`${origin}/?project=${id}`);
    await page.getByText("This project is archived and has no script yet. A Producer can restore it from the project list.").waitFor();
    await page.context().close();
  }, 60_000);
});
