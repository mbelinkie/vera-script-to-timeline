import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page, type Route } from "playwright";

type CatalogPerson = "owner" | "administrator" | "editor" | "researcher" | "viewer";
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
});
afterAll(async () => { await browser?.close(); });

const origin = "http://localhost:4173";
const ids = { owner: randomUUID(), administrator: randomUUID(), editor: randomUUID(), researcher: randomUUID(), viewer: randomUUID() };
type Project = { id: string; name: string; description: string; version: number;
  kind: "shared" | "personal"; visibility: "private" | "invitation_only" | "open_to_join" };
type Governance = { expectedVersion: number; idempotencyKey: string;
  action: { type: string; visibility: Project["visibility"]; confirmOpenToJoin?: boolean } };
type Description = { description: string; expectedVersion: number; idempotencyKey: string };
type Transfer = { targetUserId: string; expectedOwnerVersion: number; expectedTargetVersion: number };
const memberRoles = ["editor", "researcher", "viewer"] as const;
const isProducer = (who: CatalogPerson) => who === "owner" || who === "administrator";

function catalog(kind: Project["kind"] = "shared") {
  const project: Project = { id: randomUUID(), name: "Synthetic", description: "Original description", version: 1,
    kind, visibility: kind === "shared" ? "invitation_only" : "private" };
  const writes: unknown[] = [];
  const descriptionPath = "/api/projects/" + project.id + "/description";
  const governancePath = "/api/projects/" + project.id + "/governance";
  const rosterPath = "/api/projects/" + project.id + "/members";
  const transferPath = rosterPath + "/transfer";
  let roster = (Object.entries(ids) as [CatalogPerson, string][]).map(([role, userId], index) => ({
    projectId: project.id, userId, role, displayName: "Synthetic " + role, version: index + 1,
  }));
  const member = (who: CatalogPerson) => roster.find(row => row.userId === ids[who])!;
  let refused = false, dropDescriptionReply = false;
  const descriptionReceipts = new Map<string, { body: Description; project: Project }>();
  async function open(who: CatalogPerson, sessionAs = who, sharedCatalog = true) {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    try {
      await page.route(origin + "/**", route => reject(route, 404));
      await page.route(origin + "/", route => route.fulfill({ contentType: "text/html", body: `
        <!doctype html><link rel="stylesheet" href="/next/project-settings.css">
        <div id="header"><button data-gear>Settings</button></div>
        <script type="module">
          import { createProjectSettings } from "/next/project-settings.js";
          import { attachSettingsGear } from "/next/project-settings-panel.js";
          const settings = createProjectSettings(${JSON.stringify({
            projectId: project.id, actorId: ids[who], role: isProducer(who) ? "producer" : who, sharedCatalog,
          })});
          attachSettingsGear(document.querySelector("#header"), settings, { title: "Synthetic", actorId: ${JSON.stringify(ids[who])} });
        </script>` }));
      await page.route(url => url.origin === origin &&
        (url.pathname === "/member-controls.js" || /^\/next\/[\w.-]+\.(?:js|css)$/u.test(url.pathname)),
        route => route.fulfill({ path: fileURLToPath(new URL("../browser" + new URL(route.request().url()).pathname, import.meta.url)) }));
      await page.route("**/authoring/projects/**", route => route.fulfill({ json: {
        project: { projectId: project.id, title: project.name, projectVersion: project.version }, members: [],
      } }));
      await page.route("**/api/session", route => route.fulfill({ json: {
        authenticated: true, user: { id: ids[sessionAs] }, csrfToken: "synthetic-catalog-csrf",
      } }));
      await page.route("**/api/projects", route => route.fulfill({ json: [{ ...project, currentUserRole: member(who).role }] }));
      await page.route(url => url.pathname === descriptionPath, async route => {
        const request = route.request();
        const body = request.postDataJSON() as Description;
        writes.push(body);
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        if (refused || !isProducer(who)) return reject(route, 403);
        const receipt = descriptionReceipts.get(body.idempotencyKey);
        if (receipt) {
          expect(body).toEqual(receipt.body);
          return route.fulfill({ json: { ...receipt.project, currentUserRole: member(who).role } });
        }
        if (body.expectedVersion !== project.version) return reject(route, 409);
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        project.description = body.description;
        project.version += 1;
        descriptionReceipts.set(body.idempotencyKey, { body, project: { ...project } });
        if (dropDescriptionReply) {
          dropDescriptionReply = false;
          return route.abort();
        }
        await route.fulfill({ json: { ...project, currentUserRole: member(who).role } });
      });
      await page.route(url => url.pathname === governancePath, async route => {
        const request = route.request();
        const body = request.postDataJSON() as Governance;
        writes.push(body);
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        const role = member(who).role;
        if (!isProducer(role) || (body.action.visibility === "open_to_join" && role !== "owner")) return reject(route, 403);
        if (body.expectedVersion !== project.version || project.kind !== "shared") return reject(route, 409);
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        expect(body.action.type).toBe("set_visibility");
        if (body.action.visibility === "open_to_join") expect(body.action.confirmOpenToJoin).toBe(true);
        project.visibility = body.action.visibility;
        project.version += 1;
        await route.fulfill({ json: { ...project, currentUserRole: member(who).role } });
      });
      await page.route(url => url.pathname === rosterPath, route => route.fulfill({ json: roster }));
      await page.route(url => url.pathname === transferPath, async route => {
        const request = route.request();
        const body = request.postDataJSON() as Transfer;
        writes.push(body);
        expect(request.method()).toBe("POST");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        const owner = member(who), target = roster.find(row => row.userId === body.targetUserId);
        if (owner.role !== "owner" || target?.role !== "administrator") return reject(route, 403);
        if (body.expectedOwnerVersion !== owner.version || body.expectedTargetVersion !== target.version) return reject(route, 409);
        // The synthetic catalog swaps the two rows as one in-memory update.
        roster = roster.map(row => row === owner ? { ...row, role: "administrator", version: row.version + 1 } :
          row === target ? { ...row, role: "owner", version: row.version + 1 } : row);
        await route.fulfill({ status: 204 });
      });
      await page.goto(origin);
      return page;
    } catch (error) { await page.context().close(); throw error; }
  }
  return { project, writes, descriptionPath, governancePath, transferPath, open, member,
    owners: () => roster.filter(row => row.role === "owner"), refuse() { refused = true; },
    dropDescriptionReply() { dropDescriptionReply = true; } };
}
const reject = (route: Route, status: number) => route.fulfill({ status, json: {} });

async function section(page: Page, id: string) {
  await page.locator("[data-gear]").click();
  await page.locator(`[data-set-nav="${id}"]`).click();
}
const desc = (page: Page) => page.locator('[data-sub="desc"]');

it("saves and reloads the catalog description, rejects stale saves and preserves a refused draft", async () => {
  const fake = catalog();
  const page = await fake.open("administrator");
  try {
    await section(page, "general");
    const row = desc(page), field = row.getByRole("textbox", { name: "Description" });
    const save = row.getByRole("button", { name: "Save description" });
    await expect.poll(() => field.inputValue()).toBe("Original description");
    await field.fill("Discard this draft");
    await row.getByRole("button", { name: "Cancel" }).click();
    expect(await field.inputValue()).toBe("Original description");
    expect(fake.writes).toEqual([]);
    await field.fill(" A shared description ");
    await save.click();
    await expect.poll(() => row.innerText()).toContain("Saved");
    expect(fake.project.description).toBe("A shared description");

    await page.reload();
    await section(page, "general");
    await expect.poll(() => field.inputValue()).toBe("A shared description");
    fake.project.description = "Someone else’s description";
    fake.project.version += 1;
    await field.fill("My draft");
    await save.click();
    await expect.poll(() => row.innerText()).toContain("Someone else’s description");
    expect(await field.inputValue()).toBe("My draft");
    expect(fake.project.description).toBe("Someone else’s description");

    fake.refuse();
    await row.getByRole("button", { name: "Reapply draft" }).click();
    await save.click();
    await expect.poll(() => row.innerText()).toContain("refused");
    expect(await field.inputValue()).toBe("My draft");
    expect(fake.writes).toHaveLength(3);
  } finally { await page.context().close(); }
}, 60_000);

it("requires explicit reapplication of a draft after another Producer saves while General is closed", async () => {
  const fake = catalog();
  const first = await fake.open("owner");
  const second = await fake.open("administrator");
  try {
    await section(first, "general");
    const row = desc(first), field = row.getByRole("textbox", { name: "Description" });
    await field.fill("First Producer’s draft");
    await first.locator('[data-set-nav="members"]').click();

    await section(second, "general");
    await desc(second).getByRole("textbox").fill("Second Producer’s save");
    await desc(second).getByRole("button", { name: "Save description" }).click();
    await expect.poll(() => desc(second).innerText()).toContain("Saved");

    await first.locator('[data-set-nav="general"]').click();
    await expect.poll(() => row.innerText()).toContain("Second Producer’s save");
    expect(await field.inputValue()).toBe("First Producer’s draft");
    expect(await row.getByRole("button", { name: "Save description" }).count()).toBe(0);
    expect(fake.writes).toHaveLength(1);
    await row.getByRole("button", { name: "Reapply draft" }).click();
    expect(fake.writes).toHaveLength(1);
    await row.getByRole("button", { name: "Save description" }).click();
    await expect.poll(() => row.innerText()).toContain("Saved");
    expect(fake.project.description).toBe("First Producer’s draft");
  } finally { await Promise.all([first.context().close(), second.context().close()]); }
}, 30_000);

it("retries an unconfirmed description command with its original version and idempotency key", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  try {
    await section(page, "general");
    const row = desc(page), save = row.getByRole("button", { name: "Save description" });
    await row.getByRole("textbox").fill("Saved before the response was lost");
    fake.dropDescriptionReply();
    await save.click();
    await expect.poll(() => row.innerText()).toContain("Could not confirm the save");
    await save.click();
    await expect.poll(() => row.getByRole("status").innerText()).toBe("Saved");
    expect(fake.writes).toEqual([fake.writes[0], fake.writes[0]]);
    expect(fake.project.version).toBe(2);
    expect(await save.count()).toBe(0);
  } finally { await page.context().close(); }
}, 30_000);

it("shows the catalog description read-only to every non-Producer and refuses their writes", async () => {
  const fake = catalog();
  for (const who of memberRoles) {
    const page = await fake.open(who);
    try {
      await section(page, "general");
      const row = desc(page), field = row.getByRole("textbox", { name: "Description" });
      await expect.poll(() => field.inputValue()).toBe("Original description");
      expect(await field.isDisabled()).toBe(true);
      expect(await row.getByRole("button").count()).toBe(0);
      const status = await page.evaluate(async ({ path, version }) => (await fetch(path, { method: "PATCH",
        headers: { "Content-Type": "application/json", "X-VERA-CSRF": "synthetic-catalog-csrf" },
        body: JSON.stringify({ description: "Refused", expectedVersion: version, idempotencyKey: crypto.randomUUID() }),
      })).status, { path: fake.descriptionPath, version: fake.project.version });
      expect(status).toBe(403);
    } finally { await page.context().close(); }
  }
  expect(fake.project.description).toBe("Original description");
}, 60_000);

it("leaves the description unavailable when Research identifies a different person", async () => {
  const fake = catalog();
  const page = await fake.open("owner", "viewer");
  try {
    await section(page, "general");
    const row = desc(page);
    await expect.poll(() => row.innerText()).toContain("Could not read the shared description");
    expect(await row.getByRole("textbox").isDisabled()).toBe(true);
    expect(await row.getByRole("button").count()).toBe(0);
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 30_000);

const join = (page: Page) => page.getByRole("checkbox", { name: "Open to join" });
const joinCard = (page: Page) => page.locator(".ps-card").filter({ has: join(page) });

it("confirms the catalog join policy, reloads it, and rejects a stale policy change", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  try {
    await section(page, "members");
    await expect.poll(() => join(page).isEnabled()).toBe(true);
    const confirm = joinCard(page).getByRole("button", { name: "Confirm" });
    expect(await join(page).isChecked()).toBe(false);
    await join(page).click();
    await joinCard(page).getByText(/anyone with a VERA account will be able to join/iu).waitFor();
    expect(await joinCard(page).innerText()).toContain("Researchers can read the script, its History and comments, and comment on it.");
    expect(await joinCard(page).innerText()).toContain("Researchers can read and write Research items.");
    expect(fake.writes).toEqual([]);
    await joinCard(page).getByRole("button", { name: "Cancel" }).click();
    expect(await join(page).isChecked()).toBe(false);
    await join(page).click();
    await confirm.click();
    await expect.poll(() => join(page).isChecked()).toBe(true);

    await page.reload();
    await section(page, "members");
    await expect.poll(() => join(page).isChecked()).toBe(true);
    await join(page).click();
    fake.project.version += 1;
    await confirm.click();
    await expect.poll(() => joinCard(page).innerText()).toContain("The project changed");
    expect(await join(page).isChecked()).toBe(true);

    await join(page).click();
    await confirm.click();
    await expect.poll(() => join(page).isChecked()).toBe(false);
    expect(fake.writes).toHaveLength(3);
  } finally { await page.context().close(); }
}, 30_000);

it("allows Producers to close joining, reserves opening for the owner, and keeps private projects private", async () => {
  const fake = catalog();
  fake.project.visibility = "open_to_join";
  const admin = await fake.open("administrator");
  try {
    await section(admin, "members");
    await expect.poll(() => join(admin).isChecked()).toBe(true);
    await join(admin).click();
    await joinCard(admin).getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => join(admin).isChecked()).toBe(false);
    expect(await join(admin).isDisabled()).toBe(true);
  } finally { await admin.context().close(); }
  for (const who of [...memberRoles, "administrator" as const]) {
    const page = await fake.open(who);
    try {
      await section(page, "members");
      await expect.poll(() => joinCard(page).innerText()).toContain("Only the owner can enable this");
      expect(await join(page).isDisabled()).toBe(true);
      expect(await joinCard(page).getByRole("button").count()).toBe(0);
      const status = await page.evaluate(async ({ path, version }) => (await fetch(path, { method: "PATCH",
        headers: { "Content-Type": "application/json", "X-VERA-CSRF": "synthetic-catalog-csrf" },
        body: JSON.stringify({ expectedVersion: version, idempotencyKey: crypto.randomUUID(),
          action: { type: "set_visibility", visibility: "open_to_join", confirmOpenToJoin: true } }),
      })).status, { path: fake.governancePath, version: fake.project.version });
      expect(status).toBe(403);
    } finally { await page.context().close(); }
  }
  const personal = catalog("personal");
  const page = await personal.open("owner");
  try {
    await section(page, "members");
    await expect.poll(() => joinCard(page).innerText()).toContain("This personal project is private");
    expect(await join(page).isDisabled()).toBe(true);
    expect(personal.project.visibility).toBe("private");
    expect(personal.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 30_000);

it("explains why the description and join policy are unavailable on a local host", async () => {
  const fake = catalog();
  const page = await fake.open("owner", "owner", false);
  try {
    await section(page, "general");
    expect(await desc(page).innerText()).toContain("The shared VERA catalog is unavailable on this host.");
    expect(await desc(page).getByRole("textbox").getAttribute("data-ps-na")).toBe("");
    await page.locator('[data-set-nav="members"]').click();
    expect(await joinCard(page).innerText()).toContain("The shared VERA catalog is unavailable on this host.");
    expect(await join(page).getAttribute("data-ps-na")).toBe("");
    expect(await ownership(page).innerText()).toContain("The shared VERA catalog is unavailable on this host.");
    expect(await handOn(page).getAttribute("data-ps-na")).toBe("");
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 30_000);

const ownership = (page: Page) => page.locator(".ps-own");
const handOn = (page: Page) => ownership(page).getByRole("button", { name: "Hand ownership on…" });

it("hands ownership to another Producer after confirmation and shows the new owner after reload", async () => {
  const fake = catalog();
  fake.member("editor").role = "administrator";
  const page = await fake.open("owner");
  const competing = await fake.open("owner");
  try {
    await section(page, "members");
    const row = ownership(page), recipient = row.getByRole("combobox", { name: "Hand ownership on to" });
    await recipient.waitFor();
    expect(await recipient.locator("option").allTextContents()).toEqual(["Synthetic administrator", "Synthetic editor"]);
    await recipient.selectOption(ids.editor);
    const confirm = row.getByRole("button", { name: "Hand ownership on", exact: true });
    expect(await confirm.count()).toBe(0);
    await handOn(page).click();
    await expect.poll(() => row.innerText()).toContain("You stay a Producer");
    expect(await row.innerText()).toContain("Make Synthetic editor the owner");
    expect(fake.writes).toEqual([]);
    await row.getByRole("button", { name: "Cancel" }).click();
    expect(fake.writes).toEqual([]);

    await handOn(page).click();
    // Another tab confirms against the same two versions before this one submits.
    await section(competing, "members");
    await ownership(competing).getByRole("combobox", { name: "Hand ownership on to" }).selectOption(ids.editor);
    await handOn(competing).click();
    await confirm.click();
    await expect.poll(() => row.innerText()).toContain("Ownership handed on");
    expect(fake.owners().map(person => person.userId)).toEqual([ids.editor]);
    expect(fake.member("owner").role).toBe("administrator");
    expect(await join(page).isDisabled()).toBe(true);
    await ownership(competing).getByRole("button", { name: "Hand ownership on", exact: true }).click();
    await expect.poll(() => ownership(competing).innerText()).toContain("The catalog refused the transfer");
    expect(fake.owners().map(person => person.userId)).toEqual([ids.editor]);
    await page.reload();
    await section(page, "members");
    await expect.poll(() => row.innerText()).toContain("Synthetic editor owns this project");
    expect(await handOn(page).count()).toBe(0);
  } finally { await Promise.all([page.context().close(), competing.context().close()]); }
}, 30_000);

it("refreshes the former owner's join control and dismisses its open confirmation after a transfer", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  try {
    await section(page, "members");
    await join(page).click();
    const confirmJoin = joinCard(page).getByRole("button", { name: "Confirm" });
    await confirmJoin.waitFor();
    await handOn(page).click();
    await ownership(page).getByRole("button", { name: "Hand ownership on", exact: true }).click();
    await expect.poll(() => ownership(page).innerText()).toContain("Ownership handed on");
    expect(await confirmJoin.count()).toBe(0);
    expect(await join(page).isDisabled()).toBe(true);
    expect(await joinCard(page).innerText()).toContain("Only the owner can enable this");
    expect(fake.writes).toHaveLength(1);
  } finally { await page.context().close(); }
}, 30_000);

it("refuses transfers when either member version changed and never retries without reconfirmation", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  try {
    await section(page, "members");
    for (const who of ["owner", "administrator"] as const) {
      await handOn(page).click();
      fake.member(who).version += 1;
      await ownership(page).getByRole("button", { name: "Hand ownership on", exact: true }).click();
      await expect.poll(() => ownership(page).innerText()).toContain("Membership changed");
      expect(fake.owners().map(person => person.userId)).toEqual([ids.owner]);
    }
    expect(fake.writes).toHaveLength(2);
  } finally { await page.context().close(); }
}, 30_000);

it("offers no transfer to anyone except the owner and refuses requests from all other roles", async () => {
  const fake = catalog();
  for (const who of ["administrator" as const, ...memberRoles]) {
    const page = await fake.open(who);
    try {
      await section(page, "members");
      await expect.poll(() => ownership(page).innerText()).toContain("Synthetic owner owns this project");
      expect(await ownership(page).getByRole("combobox").count()).toBe(0);
      expect(await ownership(page).getByRole("button").count()).toBe(0);
      const status = await page.evaluate(async ({ path, body }) => (await fetch(path, { method: "POST",
        headers: { "Content-Type": "application/json", "X-VERA-CSRF": "synthetic-catalog-csrf" }, body: JSON.stringify(body),
      })).status, { path: fake.transferPath, body: { targetUserId: ids.administrator,
        expectedOwnerVersion: fake.member("owner").version, expectedTargetVersion: fake.member("administrator").version } });
      expect(status).toBe(403);
    } finally { await page.context().close(); }
  }
  expect(fake.owners().map(person => person.userId)).toEqual([ids.owner]);
}, 30_000);
