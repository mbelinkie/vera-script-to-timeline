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
const memberRoles = ["editor", "researcher", "viewer"] as const;
const isProducer = (who: CatalogPerson) => who === "owner" || who === "administrator";

function catalog(kind: Project["kind"] = "shared") {
  const project: Project = { id: randomUUID(), name: "Synthetic", description: "Original description", version: 1,
    kind, visibility: kind === "shared" ? "invitation_only" : "private" };
  const writes: unknown[] = [];
  const descriptionPath = "/api/projects/" + project.id + "/description";
  const governancePath = "/api/projects/" + project.id + "/governance";
  let refused = false;
  async function open(who: CatalogPerson, sessionAs = who, sharedCatalog = true) {
    const page = await browser.newPage();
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
      await page.route(url => url.origin === origin && /^\/next\/[\w.-]+\.(?:js|css)$/u.test(url.pathname),
        route => route.fulfill({ path: fileURLToPath(new URL("../browser" + new URL(route.request().url()).pathname, import.meta.url)) }));
      await page.route("**/authoring/projects/**", route => route.fulfill({ json: {
        project: { projectId: project.id, title: project.name, projectVersion: project.version }, members: [],
      } }));
      await page.route("**/api/session", route => route.fulfill({ json: {
        authenticated: true, user: { id: ids[sessionAs] }, csrfToken: "synthetic-catalog-csrf",
      } }));
      await page.route("**/api/projects", route => route.fulfill({ json: [{ ...project, currentUserRole: who }] }));
      await page.route(url => url.pathname === descriptionPath, async route => {
        const request = route.request();
        const body = request.postDataJSON() as { description: string; expectedVersion: number; idempotencyKey: string };
        writes.push(body);
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        if (refused || !isProducer(who)) return reject(route, 403);
        if (body.expectedVersion !== project.version) return reject(route, 409);
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        project.description = body.description;
        project.version += 1;
        await route.fulfill({ json: { ...project, currentUserRole: who } });
      });
      await page.route(url => url.pathname === governancePath, async route => {
        const request = route.request();
        const body = request.postDataJSON() as Governance;
        writes.push(body);
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        if (!isProducer(who) || (body.action.visibility === "open_to_join" && who !== "owner")) return reject(route, 403);
        if (body.expectedVersion !== project.version || project.kind !== "shared") return reject(route, 409);
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        expect(body.action.type).toBe("set_visibility");
        if (body.action.visibility === "open_to_join") expect(body.action.confirmOpenToJoin).toBe(true);
        project.visibility = body.action.visibility;
        project.version += 1;
        await route.fulfill({ json: { ...project, currentUserRole: who } });
      });
      await page.goto(origin);
      return page;
    } catch (error) { await page.context().close(); throw error; }
  }
  return { project, writes, descriptionPath, governancePath, open, refuse() { refused = true; } };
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
    await save.click();
    await expect.poll(() => row.innerText()).toContain("refused");
    expect(await field.inputValue()).toBe("My draft");
    expect(fake.writes).toHaveLength(3);
  } finally { await page.context().close(); }
}, 60_000);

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
  // A fake non-member admission check, with no membership mutation.
  const mayJoin = () => fake.project.kind === "shared" && fake.project.visibility === "open_to_join";
  try {
    await section(page, "members");
    await expect.poll(() => join(page).isEnabled()).toBe(true);
    const confirm = joinCard(page).getByRole("button", { name: "Confirm" });
    expect(mayJoin()).toBe(false);
    await join(page).click();
    await joinCard(page).getByText(/anyone with a VERA account will be able to join/iu).waitFor();
    expect(fake.writes).toEqual([]);
    await joinCard(page).getByRole("button", { name: "Cancel" }).click();
    expect(mayJoin()).toBe(false);
    await join(page).click();
    await confirm.click();
    await expect.poll(() => join(page).isChecked()).toBe(true);
    expect(mayJoin()).toBe(true);

    await page.reload();
    await section(page, "members");
    await expect.poll(() => join(page).isChecked()).toBe(true);
    await join(page).click();
    fake.project.version += 1;
    await confirm.click();
    await expect.poll(() => joinCard(page).innerText()).toContain("The project changed");
    expect(await join(page).isChecked()).toBe(true);
    expect(mayJoin()).toBe(true);

    await join(page).click();
    await confirm.click();
    await expect.poll(() => join(page).isChecked()).toBe(false);
    expect(mayJoin()).toBe(false);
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
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 30_000);
