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
type Transfer = { targetUserId: string; expectedOwnerVersion: number; expectedTargetVersion: number };
const memberRoles = ["editor", "researcher", "viewer"] as const;
const isProducer = (who: CatalogPerson) => who === "owner" || who === "administrator";

function catalog(kind: Project["kind"] = "shared",
  settingsRoutes?: (page: Page, root: string, role: CatalogPerson) => Promise<void>) {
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
  let refused = false;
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
      await page.route(url => url.origin === origin && /^\/next\/[\w.-]+\.(?:js|css)$/u.test(url.pathname),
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
        const body = request.postDataJSON() as { description: string; expectedVersion: number; idempotencyKey: string };
        writes.push(body);
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
        if (refused || !isProducer(who)) return reject(route, 403);
        if (body.expectedVersion !== project.version) return reject(route, 409);
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        project.description = body.description;
        project.version += 1;
        await route.fulfill({ json: { ...project, currentUserRole: member(who).role } });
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
      await settingsRoutes?.(page, "/api/projects/" + project.id, who);
      await page.goto(origin);
      return page;
    } catch (error) { await page.context().close(); throw error; }
  }
  return { project, writes, descriptionPath, governancePath, transferPath, open, member, owners: () => roster.filter(row => row.role === "owner"), refuse() { refused = true; } };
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
    expect(await ownership(page).innerText()).toContain("The shared VERA catalog is unavailable on this host.");
    expect(await handOn(page).getAttribute("data-ps-na")).toBe("");
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 30_000);

const ownership = (page: Page) => page.locator(".ps-own");
const handOn = (page: Page) => ownership(page).getByRole("button", { name: "Hand ownership on…" });

it("hands ownership to another Producer after confirmation and shows the new owner after reload", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  const competing = await fake.open("owner");
  try {
    await section(page, "members");
    await handOn(page).click();
    const row = ownership(page), recipient = row.getByRole("combobox", { name: "New owner" });
    expect(await recipient.locator("option").allTextContents()).toEqual(["Choose a Producer", "Synthetic administrator"]);
    await recipient.selectOption(ids.administrator);
    const confirm = row.getByRole("button", { name: "Hand ownership on", exact: true });
    await expect.poll(() => row.innerText()).toContain("You stay a Producer");
    expect(fake.writes).toEqual([]);
    await row.getByRole("button", { name: "Cancel" }).click();
    expect(fake.writes).toEqual([]);

    await handOn(page).click();
    await recipient.selectOption(ids.administrator);
    // Another tab confirms against the same two versions before this one submits.
    await section(competing, "members");
    await handOn(competing).click();
    await ownership(competing).getByRole("combobox", { name: "New owner" }).selectOption(ids.administrator);
    await confirm.click();
    await expect.poll(() => row.innerText()).toContain("Ownership handed on");
    expect(fake.owners().map(person => person.userId)).toEqual([ids.administrator]);
    expect(fake.member("owner").role).toBe("administrator");
    await ownership(competing).getByRole("button", { name: "Hand ownership on", exact: true }).click();
    await expect.poll(() => ownership(competing).innerText()).toContain("The catalog refused the transfer");
    expect(fake.owners().map(person => person.userId)).toEqual([ids.administrator]);
    await page.reload();
    await section(page, "members");
    await expect.poll(() => row.innerText()).toContain("Synthetic administrator owns this project");
    expect(await handOn(page).count()).toBe(0);
  } finally { await Promise.all([page.context().close(), competing.context().close()]); }
}, 30_000);

it("refuses transfers when either member version changed and never retries without reconfirmation", async () => {
  const fake = catalog();
  const page = await fake.open("owner");
  try {
    await section(page, "members");
    for (const who of ["owner", "administrator"] as const) {
      await handOn(page).click();
      await ownership(page).getByRole("combobox", { name: "New owner" }).selectOption(ids.administrator);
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
      if (who === "administrator") {
        await expect.poll(() => ownership(page).innerText()).toContain("Synthetic owner owns this project");
      }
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

function projectSettingFake<T extends { version: number }>(initial: T) {
  let saved = initial;
  const writes: unknown[] = [];
  return {
    writes,
    current: () => saved,
    compete: (value: T) => { saved = value; },
    async write(route: Route, role: CatalogPerson, method: string, fields: string[],
      apply: (saved: T, body: Record<string, unknown>) => T, extra = {}) {
      const request = route.request();
      const body = request.postDataJSON() as Record<string, unknown>;
      writes.push(body);
      expect(request.method()).toBe(method);
      expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      expect(Object.keys(body).sort()).toEqual(["expectedVersion", ...fields].sort());
      if (!isProducer(role)) return reject(route, 403);
      if (body.expectedVersion !== saved.version) return reject(route, 409);
      saved = { ...apply(saved, body), version: saved.version + 1 };
      await route.fulfill({ json: { ...saved, ...extra } });
    },
  };
}

async function checkPaidReadOnly(fake: ReturnType<typeof catalog>, assertControls: (page: Page) => Promise<void>,
  suffix: string, method: string, body: object) {
  for (const role of memberRoles) {
    const page = await fake.open(role);
    try {
      await section(page, "paid");
      await assertControls(page);
      const status = await page.evaluate(async ({ path, method, body }) => (await fetch(path, {
        method, headers: { "X-VERA-CSRF": "synthetic-catalog-csrf", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })).status, { path: "/api/projects/" + fake.project.id + suffix, method, body });
      expect(status).toBe(403);
    } finally { await page.context().close(); }
  }
}

it("#2259 saves and reloads capped and uncapped limits, validates dollars and refuses stale or non-Producer writes", async () => {
  const limit = projectSettingFake({ limitMicros: null as number | null, version: 0 });
  const fake = catalog("shared", async (page, root, role) => {
    await page.route(origin + root + "/paid-services", route => route.fulfill({ json: {
      canEdit: isProducer(role), monthlyLimit: { ...limit.current(), currency: "USD", canEdit: isProducer(role) },
    } }));
    await page.route(origin + root + "/paid-service-limit", route =>
      limit.write(route, role, "PUT", ["limitMicros"],
        (_, body) => ({ ...limit.current(), limitMicros: body.limitMicros as number | null }), { currency: "USD", canEdit: true }));
  });
  const capped = (page: Page) => page.getByRole("radio", { name: "Limit to", exact: true });
  const uncapped = (page: Page) => page.getByRole("radio", { name: "No limit", exact: true });
  const amount = (page: Page) => page.getByRole("textbox", { name: "Monthly limit in dollars" });
  const status = (page: Page) => page.locator('[data-sub="limit"] [role="status"]');
  const page = await fake.open("administrator");
  try {
    await section(page, "paid");
    expect(await capped(page).getAttribute("data-ps-na")).toBeNull();
    await expect.poll(() => uncapped(page).isEnabled()).toBe(true);
    expect(await uncapped(page).isChecked()).toBe(true);
    await capped(page).check();
    for (const invalid of ["", "-1", "1e3", "1.0123456", "9007199254.740992"]) {
      await amount(page).fill(invalid);
      await amount(page).press("Enter");
      await expect.poll(() => status(page).textContent()).toContain("Enter");
    }
    expect(limit.writes).toEqual([]);
    await amount(page).fill("12.34");
    await page.getByRole("button", { name: "Save limit" }).click();
    await expect.poll(limit.current).toEqual({ limitMicros: 12_340_000, version: 1 });
    expect(limit.writes).toEqual([{ limitMicros: 12_340_000, expectedVersion: 0 }]);
    await page.reload();
    await section(page, "paid");
    await expect.poll(() => amount(page).inputValue()).toBe("12.34");
    expect(await capped(page).isChecked()).toBe(true);

    limit.compete({ limitMicros: 0, version: 2 });
    await amount(page).fill("25.12");
    await amount(page).press("Enter");
    await expect.poll(() => status(page).textContent()).toContain("changed");
    expect(await amount(page).inputValue()).toBe("25.12");
    expect(await page.locator('[data-sub="limit"]').innerText()).toContain("The monthly limit is $0.00.");
    await page.locator('[data-sub="limit"]').getByRole("button", { name: "Cancel" }).click();
    expect(await amount(page).inputValue()).toBe("0.00");

    limit.compete({ limitMicros: 0, version: 3 });
    await uncapped(page).click();
    await expect.poll(() => status(page).textContent()).toContain("changed");
    expect(await amount(page).inputValue()).toBe("0.00");
    expect(await capped(page).isChecked()).toBe(true);
    expect(limit.current()).toEqual({ limitMicros: 0, version: 3 });
    await uncapped(page).click();
    await expect.poll(limit.current).toEqual({ limitMicros: null, version: 4 });
    await page.reload();
    await section(page, "paid");
    await expect.poll(() => uncapped(page).isEnabled()).toBe(true);
    expect(await uncapped(page).isChecked()).toBe(true);
    expect(await amount(page).isDisabled()).toBe(true);
  } finally { await page.context().close(); }

  limit.compete({ limitMicros: 12_345_678, version: 5 });
  await checkPaidReadOnly(fake, async page => {
    await expect.poll(() => amount(page).inputValue()).toBe("12.345678");
    expect(await capped(page).isChecked()).toBe(true);
    expect(await capped(page).isDisabled()).toBe(true);
    expect(await uncapped(page).isDisabled()).toBe(true);
    expect(await amount(page).isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Save limit" }).count()).toBe(0);
  }, "/paid-service-limit", "PUT", { limitMicros: null, expectedVersion: 5 });
  expect(limit.current()).toEqual({ limitMicros: 12_345_678, version: 5 });
}, 15_000);

it.each([
  ["transcription", "translation", "Online transcription"],
  ["translation", "transcription", "Online translation"],
])("#2258 saves and reloads %s policy independently and refuses stale or non-Producer writes", async (service, other, name) => {
  const policy = projectSettingFake({ service, policy: "approval_required", version: 0 });
  const suffix = "/paid-services/" + service;
  let canWrite = true;
  const fake = catalog("shared", async (page, root, role) => {
    const services = () => [
      policy.current(), { service: other, policy: "approval_required", version: 0 },
      { service: "narration", policy: "producers_and_editors", version: 0 },
    ].map(entry => ({ ...entry, provider: null, forYou: "not_set_up" }));
    await page.route(origin + root + "/paid-services", route =>
      route.fulfill({ json: { canEdit: canWrite && isProducer(role), services: services() } }));
    await page.route(origin + root + suffix, route =>
      policy.write(route, canWrite ? role : "viewer", "PUT", ["policy"],
        (_, body) => ({ ...policy.current(), policy: String(body.policy) }), { provider: null, forYou: "not_set_up" }));
  });
  const selector = (page: Page) => page.getByRole("combobox", { name: "Who can start a job: " + name });
  const row = (page: Page) => page.locator(service === "transcription" ? '[data-sub="svc-asr"]' : '[data-sub="svc-mt"]');
  const page = await fake.open("owner");
  try {
    await section(page, "paid");
    expect(await selector(page).getAttribute("data-ps-na")).toBeNull();
    await expect.poll(() => selector(page).inputValue()).toBe("approval_required");
    expect(await row(page).innerText()).toContain("Job approvals are unavailable");
    await selector(page).selectOption("producers");
    await expect.poll(policy.current).toEqual({ service, policy: "producers", version: 1 });
    expect(policy.writes).toEqual([{ policy: "producers", expectedVersion: 0 }]);
    await page.reload();
    await section(page, "paid");
    await expect.poll(() => selector(page).inputValue()).toBe("producers");
    const otherName = other === "transcription" ? "Online transcription" : "Online translation";
    await expect.poll(() => page.getByRole("combobox", { name: "Who can start a job: " + otherName }).inputValue())
      .toBe("approval_required");
    expect(await page.getByRole("combobox", { name: "Who can start a job: Narration voices" }).getAttribute("data-ps-na")).toBe("");

    policy.compete({ service, policy: "off", version: 2 });
    await selector(page).selectOption("everyone_except_viewers");
    const status = row(page).getByRole("status");
    await expect.poll(() => status.textContent()).toContain("changed");
    expect(await selector(page).inputValue()).toBe("off");
    expect(policy.current()).toEqual({ service, policy: "off", version: 2 });

    canWrite = false;
    await selector(page).selectOption("producers_and_editors");
    await expect.poll(() => status.textContent()).toContain("refused");
    expect(await selector(page).isDisabled()).toBe(true);
  } finally { await page.context().close(); }

  canWrite = true;
  await checkPaidReadOnly(fake, async page => {
    await expect.poll(() => selector(page).inputValue()).toBe("off");
    expect(await selector(page).isDisabled()).toBe(true);
  }, suffix, "PUT", { policy: "everyone_except_viewers", expectedVersion: 2 });
  expect(policy.current()).toEqual({ service, policy: "off", version: 2 });
}, 15_000);

it("#2260 saves and reloads both captions preferences and refuses stale or non-Producer writes", async () => {
  const captions = projectSettingFake({ preferred: true, version: 1 });
  const suffix = "/settings/source-captions";
  const fake = catalog("shared", async (page, root, role) => {
    await page.route(origin + root + suffix, route => {
      if (route.request().method() === "GET") return route.fulfill({ json: captions.current() });
      return captions.write(route, role, "PATCH", ["preferred", "idempotencyKey"], (saved, body) => {
        expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
        expect(typeof body.preferred).toBe("boolean");
        return { ...saved, preferred: body.preferred as boolean };
      });
    });
  });
  const checkbox = (page: Page) => page.getByRole("checkbox", { name: "Prefer captions that come with the source" });
  const row = (page: Page) => page.locator('[data-sub="transcripts"]');
  const page = await fake.open("owner");
  try {
    await section(page, "paid");
    expect(await checkbox(page).getAttribute("data-ps-na")).toBeNull();
    await expect.poll(() => checkbox(page).isEnabled()).toBe(true);
    expect(await checkbox(page).isChecked()).toBe(true);

    for (const preferred of [false, true]) {
      await checkbox(page).click();
      await expect.poll(() => row(page).getByRole("status").textContent()).toBe("Saved");
      expect(captions.current().preferred).toBe(preferred);
      await page.reload();
      await section(page, "paid");
      await expect.poll(() => checkbox(page).isEnabled()).toBe(true);
      expect(await checkbox(page).isChecked()).toBe(preferred);
      expect(await row(page).locator(".ps-order").innerText()).toBe(preferred ?
        "Captions that come with the source → free transcription on this computer → paid online (if allowed above)" :
        "Free transcription on this computer → paid online (if allowed above)");
    }
    const anyKey: unknown = expect.any(String);
    expect(captions.writes).toEqual([
      { preferred: false, expectedVersion: 1, idempotencyKey: anyKey },
      { preferred: true, expectedVersion: 2, idempotencyKey: anyKey },
    ]);
    captions.compete({ preferred: true, version: 4 });
    await checkbox(page).click();
    await expect.poll(() => row(page).getByRole("status").textContent()).toContain("changed");
    expect(await checkbox(page).isChecked()).toBe(true);
    expect(captions.current()).toEqual({ preferred: true, version: 4 });

    // Close while the save is still waiting for its session check.
    let releaseSession!: () => void;
    const sessionGate = new Promise<void>(resolve => { releaseSession = resolve; });
    await page.route("**/api/session", async route => { await sessionGate; await route.fallback(); });
    try {
      const sessionStarted = page.waitForRequest("**/api/session");
      await checkbox(page).click();
      await sessionStarted;
      await page.getByRole("button", { name: "Close", exact: true }).click();
    } finally { releaseSession(); }
    await expect.poll(captions.current).toEqual({ preferred: false, version: 5 });
  } finally { await page.context().close(); }

  await checkPaidReadOnly(fake, async page => {
    await expect.poll(() => row(page).locator(".ps-order").innerText())
      .toBe("Free transcription on this computer → paid online (if allowed above)");
    expect(await checkbox(page).isChecked()).toBe(false);
    expect(await checkbox(page).isDisabled()).toBe(true);
  }, suffix, "PATCH", { preferred: true, expectedVersion: 5, idempotencyKey: randomUUID() });
  expect(captions.current()).toEqual({ preferred: false, version: 5 });
}, 15_000);
