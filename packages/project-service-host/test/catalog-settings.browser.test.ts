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
type Project = { id: string; name: string; description: string; version: number };
const memberRoles = ["editor", "researcher", "viewer"] as const;
const isProducer = (who: CatalogPerson) => who === "owner" || who === "administrator";

function catalog() {
  const project: Project = { id: randomUUID(), name: "Synthetic", description: "Original description", version: 1 };
  const writes: unknown[] = [];
  const descriptionPath = "/api/projects/" + project.id + "/description";
  let refused = false;
  async function open(who: CatalogPerson, sessionAs = who) {
    const page = await browser.newPage();
    try {
      await page.route(origin + "/", route => route.fulfill({ contentType: "text/html", body: `
        <!doctype html><link rel="stylesheet" href="/next/project-settings.css">
        <div id="header"><button data-gear>Settings</button></div>
        <script type="module">
          import { createProjectSettings } from "/next/project-settings.js";
          import { attachSettingsGear } from "/next/project-settings-panel.js";
          const settings = createProjectSettings(${JSON.stringify({
            projectId: project.id, actorId: ids[who], role: isProducer(who) ? "producer" : who, sharedCatalog: true,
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
      await page.goto(origin);
      return page;
    } catch (error) { await page.context().close(); throw error; }
  }
  return { project, writes, descriptionPath, open, refuse() { refused = true; } };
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
