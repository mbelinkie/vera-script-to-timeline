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
  let refused = false, dropDescriptionReply = false;
  const descriptionReceipts = new Map<string, { body: Description; project: Project }>();
  async function open(who: CatalogPerson, sessionAs = who, sharedCatalog = true) {
    const page = await browser.newPage({ timezoneId: "America/New_York" });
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
            projectId: project.id, actorId: ids[who], role: isProducer(who) ? "producer" : who, sharedCatalog, signedIn: sharedCatalog,
          })});
          attachSettingsGear(document.querySelector("#header"), settings, { title: "Synthetic", actorId: ${JSON.stringify(ids[who])} });
        </script>` }));
      await page.route(url => url.origin === origin &&
        (["/member-controls.js", "/spellcheck-dictionary-key.js", "/spellcheck-preference.js", "/plain-research-card.js"].includes(url.pathname) ||
          /^\/next\/[\w.-]+\.(?:js|css)$/u.test(url.pathname)),
        route => route.fulfill({ path: fileURLToPath(new URL("../browser" + new URL(route.request().url()).pathname, import.meta.url)) }));
      await page.route(url => url.origin === origin && /^\/contracts\/browser\/[\w-]+\.js$/u.test(url.pathname),
        route => route.fulfill({ path: fileURLToPath(new URL("../.." + new URL(route.request().url()).pathname, import.meta.url)) }));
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
      await page.route(url => url.pathname === "/api/projects/" + project.id + "/invitations",
        route => isProducer(member(who).role) ? route.fulfill({ json: [] }) : reject(route, 403));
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

type KeywordPhrase = { phrase: string; language: string };
type CreateKeyword = { label: string; description?: string; aliases?: KeywordPhrase[]; idempotencyKey: string };
const keywordLimitMessage = "This project already has the maximum 200 keywords.";

function keywordCatalog() {
  const normalize = (phrase: string) => phrase.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
  const rows: { id: string; label: string; enabled: boolean; projectId: string; description?: string;
    aliases: (KeywordPhrase & { normalizedPhrase: string; enabled: boolean })[] }[] = [];
  const writes: CreateKeyword[] = [];
  let available = true, allowed = true, dropReply = false, dropWrite = false;
  const receipts = new Map<string, object>();
  const fake = catalog("shared", async (page, root, role) => {
    await page.route(origin + root + "/keywords", async route => {
      const request = route.request(), projectId = root.split("/").at(-1);
      if (!available) return reject(route, 503);
      if (request.method() === "GET") return route.fulfill({ json: {
        projectId, currentUserId: ids[role], keywordSetVersion: rows.length + 1, keywords: rows,
      } });
      expect(request.method()).toBe("POST");
      expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      const body = request.postDataJSON() as CreateKeyword;
      writes.push(body);
      expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
      if (!allowed || !isProducer(role)) return reject(route, 403);
      if (dropWrite) { dropWrite = false; return route.abort(); }
      const replay = receipts.get(body.idempotencyKey);
      if (replay) return route.fulfill({ status: 201, json: replay });
      if (rows.length >= 200) return route.fulfill({ status: 409, json: {
        error: { code: "keyword_limit", message: keywordLimitMessage },
      } });
      const aliases = [{ language: "mul", phrase: body.label }, ...(body.aliases ?? [])];
      const duplicate = rows.find(row => normalize(row.label) === normalize(body.label));
      if (duplicate) return route.fulfill({ status: 409, json: { error: { code: "keyword_exists", current: duplicate } } });
      for (const { phrase } of aliases) {
        const owner = rows.find(row => row.aliases.some(alias => alias.normalizedPhrase === normalize(phrase)));
        if (owner) return route.fulfill({ status: 409, json: {
          error: { code: "phrase_owned", current: { label: owner.label, keywordId: owner.id,
            phrase: owner.aliases.find(alias => alias.normalizedPhrase === normalize(phrase))?.phrase } },
        } });
      }
      const keyword = { id: randomUUID(), projectId: projectId!, label: body.label, enabled: true,
        ...(body.description === undefined ? {} : { description: body.description }),
        aliases: aliases.map(alias => ({ ...alias, normalizedPhrase: normalize(alias.phrase), enabled: true })) };
      rows.push(keyword);
      const reply = { projectId, keywordSetVersion: rows.length + 1, keyword };
      receipts.set(body.idempotencyKey, reply);
      if (dropReply) { dropReply = false; return route.abort(); }
      await route.fulfill({ status: 201, json: reply });
    });
  });
  return { ...fake, rows, writes,
    seed(label: string, enabled = true, aliases: KeywordPhrase[] = []) {
      rows.push({ id: randomUUID(), projectId: fake.project.id, label, enabled,
        aliases: [{ phrase: label, language: "mul" }, ...aliases]
          .map(alias => ({ ...alias, normalizedPhrase: normalize(alias.phrase), enabled: true })) });
    },
    setAvailable(value: boolean) { available = value; }, refuse() { allowed = false; },
    dropReply() { dropReply = true; }, dropWrite() { dropWrite = true; } };
}

const keywords = (page: Page) => page.locator('[data-sub="keywords"]');
const newKeyword = (page: Page) => keywords(page).getByRole("textbox", { name: "New keyword", exact: true });

it("#2254 adds shared keywords, refuses duplicates and reloads descriptions and language-specific phrases", async () => {
  const fake = keywordCatalog(), page = await fake.open("administrator");
  const idempotencyKey: unknown = expect.any(String);
  try {
    await section(page, "script");
    const row = keywords(page), quick = newKeyword(page), add = row.getByRole("button", { name: "Add", exact: true });
    const details = row.getByRole("button", { name: "Add with details…" }), list = row.getByRole("list", { name: "Keywords" });
    for (const control of [quick, add, details]) expect(await control.getAttribute("data-ps-na")).toBeNull();
    await expect.poll(() => quick.isEnabled()).toBe(true);
    await quick.fill("  Rip current  ");
    await add.click();
    await expect.poll(() => list.innerText()).toBe("Rip current");
    expect(fake.writes[0]).toEqual({ label: "Rip current", idempotencyKey });

    await quick.fill("RIP   CURRENT");
    await quick.press("Enter");
    await expect.poll(() => row.getByRole("alert").textContent()).toBe("“Rip current” is already a keyword.");
    expect(await quick.inputValue()).toBe("RIP   CURRENT");

    await quick.fill("Storm surge");
    await details.click();
    const form = row.getByRole("group", { name: "New keyword" });
    const label = form.getByRole("textbox", { name: "Keyword", exact: true });
    expect(await label.inputValue()).toBe("Storm surge");
    await label.press("Escape");
    expect(await form.count()).toBe(0);
    expect(await quick.inputValue()).toBe("Storm surge");
    await details.click();
    await form.getByRole("textbox", { name: "Description · optional" }).fill("Water pushed ashore by a storm.");
    const phrase = form.getByRole("textbox", { name: "Phrase 1" });
    await form.getByRole("button", { name: "+ Add phrase" }).click();
    await phrase.fill("Rip current");
    await form.getByRole("button", { name: "Add keyword" }).click();
    await expect.poll(() => form.getByRole("alert").textContent()).toContain("already matches under the keyword “Rip current”");
    expect(fake.rows).toHaveLength(1);
    await phrase.fill("marejada ciclónica");
    await form.getByRole("combobox", { name: "Language for phrase 1" }).selectOption("es");
    await form.getByRole("button", { name: "+ Add phrase" }).click();
    await form.getByRole("textbox", { name: "Phrase 2" }).fill("Storm surges");
    await form.getByRole("combobox", { name: "Language for phrase 2" }).selectOption({ label: "Any language" });
    fake.dropReply();
    await form.getByRole("button", { name: "Add keyword" }).click();
    await expect.poll(() => form.getByRole("alert").textContent()).toContain("catalog is unavailable");
    await form.getByRole("button", { name: "Add keyword" }).click();
    await expect.poll(() => form.count()).toBe(0);
    const saved = { label: "Storm surge", description: "Water pushed ashore by a storm.",
      aliases: [{ phrase: "marejada ciclónica", language: "es" }, { phrase: "Storm surges", language: "mul" }],
      idempotencyKey };
    const [unconfirmed, replayed] = fake.writes.slice(-2);
    expect(unconfirmed).toEqual(saved);
    expect(replayed).toEqual(unconfirmed);

    await page.reload();
    await section(page, "script");
    const items = list.getByRole("listitem");
    await expect.poll(() => items.allInnerTexts()).toEqual([
      "Rip current", "Storm surge\nAlso matches: marejada ciclónica (Spanish) · Storm surges\nWater pushed ashore by a storm.",
    ]);
    expect(fake.rows).toHaveLength(2);
  } finally { await page.context().close(); }
}, 30_000);

it("#2254 reads back a committed keyword after losing its receipt and submits only the changed draft", async () => {
  const fake = keywordCatalog(), page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), field = newKeyword(page), alert = row.getByRole("alert");
    await field.fill("Breakwater");
    fake.dropReply();
    await field.press("Enter");
    await expect.poll(() => alert.textContent()).toContain("catalog is unavailable");
    expect(fake.rows.map(keyword => keyword.label)).toEqual(["Breakwater"]);

    fake.setAvailable(false);
    await field.fill("Harbor entrance");
    await field.press("Enter");
    await expect.poll(() => alert.textContent()).toContain("catalog is unavailable");
    expect(await field.inputValue()).toBe("Harbor entrance");
    fake.setAvailable(true);
    await field.press("Enter");
    await expect.poll(() => row.getByRole("listitem").allInnerTexts()).toEqual(["Breakwater", "Harbor entrance"]);
    const [first, second] = fake.writes;
    expect(fake.writes.map(write => write.label)).toEqual(["Breakwater", "Harbor entrance"]);
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
    expect(fake.rows.map(keyword => keyword.label)).toEqual(["Breakwater", "Harbor entrance"]);
  } finally { await page.context().close(); }
}, 30_000);

it("#2254 saves only the corrected quick add after a write fails before committing", async () => {
  const fake = keywordCatalog(), page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), field = newKeyword(page);
    await field.fill("Brekwater");
    fake.dropWrite();
    await field.press("Enter");
    await expect.poll(() => row.getByRole("alert").textContent()).toContain("catalog is unavailable");
    expect(fake.rows).toHaveLength(0);

    await field.fill("Breakwater");
    await field.press("Enter");
    await expect.poll(() => row.getByRole("status").textContent()).toContain("Added “Breakwater”");
    expect(fake.rows.map(keyword => keyword.label)).toEqual(["Breakwater"]);
    expect(fake.writes.map(write => write.label)).toEqual(["Brekwater", "Breakwater"]);
  } finally { await page.context().close(); }
}, 30_000);

it.each(["phrase", "description", "cancel"] as const)("#2254 discards a failed details write after %s", async change => {
  const fake = keywordCatalog(), page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), quick = newKeyword(page);
    await quick.fill("Storm surge");
    await row.getByRole("button", { name: "Add with details…" }).click();
    const form = row.getByRole("group", { name: "New keyword" });
    const description = form.getByRole("textbox", { name: "Description · optional" });
    const phrase = form.getByRole("textbox", { name: "Phrase 1" });
    await description.fill("Water pushed ashore.");
    await form.getByRole("button", { name: "+ Add phrase" }).click();
    await phrase.fill("Coastal flood");
    const submit = form.getByRole("button", { name: "Add keyword" });
    fake.dropWrite();
    await submit.click();
    await expect.poll(() => form.getByRole("alert").textContent()).toContain("catalog is unavailable");
    expect(fake.rows).toHaveLength(0);

    if (change === "cancel") {
      await form.getByRole("button", { name: "Cancel" }).click();
      await quick.fill("Breakwater");
      await quick.press("Enter");
      await expect.poll(() => row.getByRole("status").textContent()).toContain("Added “Breakwater”");
      expect(fake.rows.map(keyword => keyword.label)).toEqual(["Breakwater"]);
    } else {
      const expectedDescription = change === "description" ? "Water pushed ashore by a storm." : "Water pushed ashore.";
      const expectedPhrase = change === "phrase" ? "Storm tide" : "Coastal flood";
      if (change === "description") await description.fill(expectedDescription);
      if (change === "phrase") await phrase.fill(expectedPhrase);
      await submit.click();
      await expect.poll(() => row.getByRole("status").textContent()).toContain("Added “Storm surge”");
      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ description: expectedDescription,
        aliases: [{ phrase: "Storm surge" }, { phrase: expectedPhrase, language: "en" }] });
    }
    expect(fake.writes).toHaveLength(2);
    expect(fake.writes[1]?.idempotencyKey).not.toBe(fake.writes[0]?.idempotencyKey);
  } finally { await page.context().close(); }
}, 30_000);

it("#2254 refreshes stale keywords on label and phrase refusals from another Producer's saves", async () => {
  const fake = keywordCatalog(), first = await fake.open("owner"), second = await fake.open("administrator");
  try {
    await section(first, "script");
    const row = keywords(first), firstField = newKeyword(first), alert = row.getByRole("alert");
    await row.getByText("No keywords yet", { exact: true }).waitFor();

    await section(second, "script");
    const secondField = newKeyword(second), secondRow = keywords(second);
    await secondField.fill("Breakwater");
    await secondField.press("Enter");
    await expect.poll(() => secondRow.getByRole("listitem").allInnerTexts()).toEqual(["Breakwater"]);
    await firstField.fill("BREAKWATER");
    await firstField.press("Enter");
    await expect.poll(() => alert.textContent()).toBe("“Breakwater” is already a keyword.");
    expect(await firstField.inputValue()).toBe("BREAKWATER");
    expect(await row.getByRole("listitem").allInnerTexts()).toEqual(["Breakwater"]);
    expect(await row.getByText("No keywords yet", { exact: true }).isVisible()).toBe(false);

    await secondField.fill("Harbor entrance");
    await secondRow.getByRole("button", { name: "Add with details…" }).click();
    const details = secondRow.getByRole("group", { name: "New keyword" });
    await details.getByRole("button", { name: "+ Add phrase" }).click();
    await details.getByRole("textbox", { name: "Phrase 1" }).fill("Port entrance");
    await details.getByRole("button", { name: "Add keyword" }).click();
    await expect.poll(() => secondRow.getByRole("listitem").count()).toBe(2);
    await firstField.fill("Port entrance");
    await firstField.press("Enter");
    await expect.poll(() => alert.textContent()).toBe("“Port entrance” already matches under the keyword “Harbor entrance”.");
    expect(await firstField.inputValue()).toBe("Port entrance");
    expect(await row.getByRole("listitem").allInnerTexts()).toEqual(["Breakwater", "Harbor entrance\nAlso matches: Port entrance (English)"]);
  } finally { await Promise.all([first.context().close(), second.context().close()]); }
}, 30_000);

it("#2254 explains when a details phrase belongs to a disabled keyword", async () => {
  const fake = keywordCatalog(), page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), field = newKeyword(page);
    await field.fill("Harbor entrance");
    await row.getByRole("button", { name: "Add with details…" }).click();
    const details = row.getByRole("group", { name: "New keyword" });
    await details.getByRole("button", { name: "+ Add phrase" }).click();
    const phrase = details.getByRole("textbox", { name: "Phrase 1" });
    await phrase.fill("Sea wall");
    fake.seed("Breakwater", false, [{ phrase: "Sea wall", language: "en" }]);
    await details.getByRole("button", { name: "Add keyword" }).click();
    await expect.poll(() => details.getByRole("alert").textContent()).toBe(
      "“Sea wall” already matches under the keyword “Breakwater”, which is disabled. Restore that keyword or choose another phrase.");
    expect(await phrase.inputValue()).toBe("Sea wall");
    expect(fake.rows.map(keyword => keyword.label)).toEqual(["Breakwater"]);
  } finally { await page.context().close(); }
}, 30_000);

it("#2254 distinguishes a normalized duplicate or owned phrase from a new keyword at the catalog limit", async () => {
  const fake = keywordCatalog(), page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), field = newKeyword(page), alert = row.getByRole("alert");
    await row.getByText("No keywords yet", { exact: true }).waitFor();
    for (let i = 1; i < 200; i++) fake.seed(`Keyword ${i}`);
    fake.seed("Harbor entrance", false, [{ phrase: "Sea wall", language: "en" }]);
    await field.fill("ＨＡＲＢＯＲ   ENTRANCE");
    await field.press("Enter");
    await expect.poll(() => alert.textContent()).toBe("“Harbor entrance” is already a keyword.");
    expect(await row.getByRole("listitem").count()).toBe(200);

    await field.fill("Breakwater");
    await row.getByRole("button", { name: "Add with details…" }).click();
    const details = row.getByRole("group", { name: "New keyword" });
    await details.getByRole("button", { name: "+ Add phrase" }).click();
    const phrase = details.getByRole("textbox", { name: "Phrase 1" });
    const submit = details.getByRole("button", { name: "Add keyword" });
    await phrase.fill("SEA   WALL");
    await submit.click();
    await expect.poll(() => details.getByRole("alert").textContent()).toBe(
      "“Sea wall” already matches under the keyword “Harbor entrance”, which is disabled. Restore that keyword or choose another phrase.");
    expect(await phrase.inputValue()).toBe("SEA   WALL");

    await phrase.fill("Barrier");
    await submit.click();
    await expect.poll(() => details.getByRole("alert").textContent()).toBe(keywordLimitMessage);
    expect(await phrase.inputValue()).toBe("Barrier");
    expect(fake.rows).toHaveLength(200);
  } finally { await page.context().close(); }
}, 30_000);

type SavedAlias = KeywordPhrase & { id: string; normalizedPhrase: string; enabled: boolean; version: number };
type SavedKeyword = { id: string; projectId: string; label: string; description?: string; enabled: boolean; version: number;
  matchCount: number; sourceCount: number; aliases: SavedAlias[] };
type KeywordChange = { label: string; description: string | null; enabled?: boolean; expectedKeywordVersion: number; idempotencyKey: string;
  aliases: (KeywordPhrase & { enabled: boolean; id?: string; expectedAliasVersion?: number })[] };

/** The catalog's keywords with their versions and counts, as Research serves them (#1170). */
function savedKeywords() {
  const rows: SavedKeyword[] = [], writes: { path: string; body: KeywordChange }[] = [], receipts = new Map<string, unknown>();
  const counts = { updating: false, pendingSourceCount: 0, failedSourceCount: 0, notCurrentSourceCount: 0, countedSourceCount: 3 };
  let lose = false;
  const alias = (phrase: string, language = "mul", enabled = true): SavedAlias =>
    ({ id: randomUUID(), phrase, language, normalizedPhrase: phrase.toLowerCase(), enabled, version: 1 });
  const fake = catalog("shared", async (page, root, role) => {
    const projectId = root.split("/").at(-1)!;
    await page.route(origin + root + "/keywords", route => route.fulfill({ json: {
      projectId, currentUserId: ids[role], keywordSetVersion: writes.length + 1, counts, phraseConflicts: [], suggestions: [], keywords: rows } }));
    await page.route(url => url.pathname.startsWith(root + "/keywords/"), async route => {
      const request = route.request(), [id, suffix] = new URL(request.url()).pathname.slice((root + "/keywords/").length).split("/");
      const body = request.postDataJSON() as KeywordChange, row = rows.find(keyword => keyword.id === id)!;
      writes.push({ path: suffix ?? "", body });
      expect(request.method()).toBe("PATCH");
      if (!isProducer(role)) return reject(route, 403);
      const replay = receipts.get(body.idempotencyKey);
      if (replay) return route.fulfill({ json: replay });
      const known = body.aliases?.filter(entry => entry.id) ?? [];
      if (body.expectedKeywordVersion !== row.version || suffix === "details" && (known.length !== row.aliases.length ||
          known.some(entry => row.aliases.find(saved => saved.id === entry.id)?.version !== entry.expectedAliasVersion))) {
        return route.fulfill({ status: 409, json: { error: { code: "stale_change", message: "stale", current: row } } });
      }
      if (suffix === "details") {
        const before = row.label;
        row.label = body.label;
        if (body.description === null) delete row.description; else row.description = body.description;
        row.aliases = body.aliases.map(({ phrase, language, enabled, id: own }) => ({ ...alias(phrase, language, enabled), ...(own && { id: own, version: 2 }) }));
        const name = row.aliases.find(entry => entry.language === "mul" && entry.phrase === before)!;
        Object.assign(name, { phrase: body.label, normalizedPhrase: body.label.toLowerCase() });
      } else row.enabled = body.enabled!;
      row.version += 1;
      const reply = { projectId, keywordSetVersion: writes.length + 1, keyword: structuredClone(row) };
      receipts.set(body.idempotencyKey, reply);
      if (lose) { lose = false; return route.abort(); }
      await route.fulfill({ json: reply });
    });
  });
  return { ...fake, rows, writes, counts, alias, loseReply() { lose = true; },
    seed(label: string, matchCount: number, extra: Partial<SavedKeyword> = {}, aliases: SavedAlias[] = []) {
      const row = { id: randomUUID(), projectId: fake.project.id, label, enabled: true, version: 1, matchCount, sourceCount: matchCount ? 2 : 0, ...extra, aliases: [alias(label), ...aliases] };
      rows.push(row);
      return row;
    } };
}

it("#1170 finds, filters and sorts keywords and shows how often each matches", async () => {
  const fake = savedKeywords();
  fake.seed("Breakwater", 4, { sourceCount: 1 });
  fake.seed("Rip current", 12, { description: "Fast water leaving the shore" }, [fake.alias("resaca", "es")]);
  fake.seed("Storm surge", 0);
  fake.seed("Tide table", 9, { enabled: false });
  const page = await fake.open("administrator");
  try {
    await section(page, "script");
    const row = keywords(page), list = row.getByRole("list", { name: "Keywords" });
    const names = () => list.locator(".ps-kw-name").allTextContents();
    await expect.poll(names).toEqual(["Breakwater", "Rip current", "Storm surge", "Tide tableDisabled"]);
    expect(await list.locator(".ps-kw-count").allTextContents()).toEqual(["4 in 1 source", "12 in 2 sources", "No matches", "Not marked while disabled"]);
    expect(await row.innerText()).toContain("4 keywords · 1 disabled");
    await row.getByRole("combobox", { name: "Sort keywords" }).selectOption("most");
    expect(await names()).toEqual(["Rip current", "Breakwater", "Storm surge", "Tide tableDisabled"]);
    await row.getByRole("searchbox", { name: "Find keywords" }).fill("RESACA");
    expect(await names()).toEqual(["Rip current"]);
    expect(await row.innerText()).toContain("Showing 1 of 4 · matching “RESACA”");
    await row.getByRole("combobox", { name: "Show keywords" }).selectOption("off");
    expect(await row.innerText()).toContain("No keywords match “RESACA”.");
    await row.getByRole("searchbox", { name: "Find keywords" }).fill("");
    expect(await names()).toEqual(["Tide tableDisabled"]);
    expect(await row.getByRole("combobox", { name: "Show keywords" }).locator("option").allTextContents()).toEqual(["All (4)", "Enabled (3)", "Disabled (1)"]);
    Object.assign(fake.counts, { updating: true, pendingSourceCount: 2 });
    await page.reload();
    await section(page, "script");
    await expect.poll(() => row.innerText()).toContain("Updating match counts across 2 sources.");
    expect(await list.locator(".ps-kw-count").first().textContent()).toBe("4 · updating");
  } finally { await page.context().close(); }
}, 30_000);

it("#1170 edits a keyword's words and phrases, disables and restores it, and never saves twice", async () => {
  const fake = savedKeywords();
  const saved = fake.seed("Rip current", 12, {}, [fake.alias("resaca", "es"), fake.alias("undertow", "en")]);
  const page = await fake.open("owner");
  try {
    await section(page, "script");
    const row = keywords(page), open = row.getByRole("button", { name: "Edit Rip current" });
    await open.click();
    const form = row.getByRole("group", { name: "Edit “Rip current”" });
    expect(await form.getByRole("textbox", { name: "Phrase 1" }).inputValue()).toBe("resaca");
    await form.press("Escape");
    await expect.poll(() => open.evaluate(node => node === document.activeElement)).toBe(true);
    await open.click();
    await form.getByRole("textbox", { name: "Phrase 2" }).fill("");
    await form.getByRole("button", { name: "Save keyword" }).click();
    expect(await form.getByRole("alert").textContent()).toBe("A saved phrase can’t be empty. Disable it instead.");
    await form.getByRole("textbox", { name: "Phrase 2" }).fill("undertow");
    await form.getByRole("button", { name: "Disable phrase undertow" }).click();
    expect(await form.getByRole("textbox", { name: "Phrase 2" }).isDisabled()).toBe(true);
    await form.getByRole("textbox", { name: "Description · optional" }).fill("Fast water leaving the shore");
    fake.loseReply();
    await form.getByRole("button", { name: "Save keyword" }).click();
    await expect.poll(() => form.getByRole("alert").textContent()).toContain("catalog is unavailable");
    await form.getByRole("button", { name: "Save keyword" }).click();
    await expect.poll(() => form.count()).toBe(0);
    expect(fake.writes).toHaveLength(2);
    expect(fake.writes[1]).toEqual(fake.writes[0]);
    expect(saved.version).toBe(2);
    expect(await row.getByRole("listitem").innerText()).toContain("Also matches: resaca (Spanish) · undertow (English) · disabled");
    await expect.poll(() => row.locator(".ps-kw-status").textContent()).toBe("Saved “Rip current” with 2 phrases.");

    await open.click();
    await form.getByRole("button", { name: "Disable keyword" }).click();
    const restore = row.getByRole("button", { name: "Restore Rip current" });
    await restore.waitFor();
    expect(saved.enabled).toBe(false);
    await expect.poll(() => restore.evaluate(node => node === document.activeElement)).toBe(true);
    await expect.poll(() => row.locator(".ps-kw-status").textContent()).toContain("Disabled “Rip current”.");
    fake.loseReply();
    await restore.click();
    await expect.poll(() => row.locator(".ps-kw-status").textContent()).toBe("VERA checked, and that was saved.");
    expect(saved.enabled).toBe(true);
  } finally { await page.context().close(); }
}, 30_000);

it("#1170 keeps typed words when another Producer saves the same keyword first, and theirs where nothing was typed", async () => {
  const fake = savedKeywords();
  const saved = fake.seed("Rip current", 12, { description: "Old" });
  const page = await fake.open("administrator");
  try {
    await section(page, "script");
    const row = keywords(page);
    await row.getByRole("button", { name: "Edit Rip current" }).click();
    const form = row.getByRole("group", { name: "Edit “Rip current”" });
    await form.getByRole("textbox", { name: "Description · optional" }).fill("Mine");
    Object.assign(saved, { version: 2, description: "Theirs" });
    saved.aliases.push(fake.alias("resaca", "es"));
    await form.getByRole("button", { name: "Save keyword" }).click();
    await expect.poll(() => form.getByRole("alert").textContent()).toContain("Another Producer changed this keyword");
    expect(await form.getByRole("textbox", { name: "Description · optional" }).inputValue()).toBe("Mine");
    expect(await form.getByRole("textbox", { name: "Phrase 1" }).inputValue()).toBe("resaca");
    await form.getByRole("button", { name: "Save keyword" }).click();
    await expect.poll(() => form.count()).toBe(0);
    expect(saved).toMatchObject({ description: "Mine", version: 3 });
    expect(saved.aliases.map(({ phrase }) => phrase)).toEqual(["Rip current", "resaca"]);
  } finally { await page.context().close(); }
  for (const role of memberRoles) {
    const reader = await fake.open(role);
    try {
      await section(reader, "script");
      await expect.poll(() => keywords(reader).getByRole("listitem").innerText()).toContain("12 in 2 sources");
      expect(await keywords(reader).getByRole("button").count()).toBe(0);
    } finally { await reader.context().close(); }
  }
}, 30_000);

it("#2254 lets non-Producers read keywords and refuses writes after a permission change", async () => {
  const fake = keywordCatalog(), producer = await fake.open("owner"), editor = await fake.open("editor");
  try {
    await section(producer, "script");
    await newKeyword(producer).fill("Breakwater");
    await newKeyword(producer).press("Enter");
    await expect.poll(() => keywords(producer).getByRole("listitem").textContent()).toBe("Breakwater");
    await section(editor, "script");
    await expect.poll(() => keywords(editor).getByRole("listitem").textContent()).toBe("Breakwater");
    expect(await newKeyword(editor).count()).toBe(0);
    expect(await keywords(editor).getByRole("button").count()).toBe(0);
    const status = await editor.evaluate(async ({ projectId, key }) => (await fetch(`/api/projects/${projectId}/keywords`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-VERA-CSRF": "synthetic-catalog-csrf" },
      body: JSON.stringify({ label: "Refused editor keyword", idempotencyKey: key }),
    })).status, { projectId: fake.project.id, key: randomUUID() });
    expect(status).toBe(403);
    fake.refuse();
    await newKeyword(producer).fill("Refused Producer keyword");
    await newKeyword(producer).press("Enter");
    await expect.poll(() => keywords(producer).getByRole("alert").textContent()).toContain("refused");
    expect(await newKeyword(producer).isDisabled()).toBe(true);
    expect(fake.rows.map(row => row.label)).toEqual(["Breakwater"]);
  } finally { await Promise.all([producer.context().close(), editor.context().close()]); }
}, 30_000);

it("#2254 keeps keyword writes disabled when the catalog is unavailable or the session belongs to another person", async () => {
  const fake = keywordCatalog();
  for (const session of ["owner", "viewer"] as const) {
    fake.setAvailable(session === "viewer");
    const page = await fake.open("owner", session);
    try {
      await section(page, "script");
      await expect.poll(() => keywords(page).getByRole("alert").textContent()).toContain("catalog is unavailable");
      expect(await newKeyword(page).isDisabled()).toBe(true);
      expect(await keywords(page).getByRole("list").count()).toBe(0);
    } finally { await page.context().close(); }
  }
  const local = await fake.open("owner", "owner", false);
  try {
    await section(local, "script");
    expect(await keywords(local).locator("[data-ps-na]").count()).toBe(3);
    expect(fake.writes).toEqual([]);
  } finally { await local.context().close(); }
}, 30_000);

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
    for (const control of [capped(page), uncapped(page)]) {
      expect(await control.getAttribute("data-unavailable-condition")).toBeNull();
      expect(await control.getAttribute("data-unavailable-control")).toBeNull();
    }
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
    expect(await selector(page).getAttribute("data-unavailable-condition")).toBeNull();
    expect(await selector(page).getAttribute("data-unavailable-control")).toBeNull();
    await expect.poll(() => selector(page).inputValue()).toBe("approval_required");
    // Job approvals work now (#1170), but this host has no provider to approve a job for.
    expect(await row(page).innerText()).toContain("Approval required: each job needs a Producer’s approval.");
    expect(await row(page).innerText()).toContain("No provider is set up for " + name.toLowerCase() + " on this VERA host");
    let releaseSave!: () => void;
    const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
    const saveUrl = origin + "/api/projects/" + fake.project.id + suffix;
    const holdSave = async (route: Route) => { await saveGate; await route.fallback(); };
    await page.route(saveUrl, holdSave);
    try {
      const saveStarted = page.waitForRequest(saveUrl);
      await selector(page).selectOption("producers");
      await saveStarted;
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await section(page, "paid");
      expect(await selector(page).isDisabled()).toBe(true);
    } finally { releaseSave(); }
    await expect.poll(policy.current).toEqual({ service, policy: "producers", version: 1 });
    await expect.poll(() => selector(page).inputValue()).toBe("producers");
    await page.unroute(saveUrl, holdSave);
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
const captionsPath = "/settings/source-captions";
const captionsCheckbox = (page: Page) => page.getByRole("checkbox", { name: "Prefer captions that come with the source" });
const captionsStatus = (page: Page) => page.locator('[data-sub="transcripts"]').getByRole("status");

function captionsCatalog(conflictCurrent: (current: { preferred: boolean; version: number }) => unknown = current => current) {
  let saved = { preferred: true, version: 1 };
  let available = true, canWrite = true, supersedeReply = false;
  let lostReply: { commitGate: Promise<void> | undefined } | undefined;
  const writes: { preferred: boolean; expectedVersion: number; idempotencyKey: string }[] = [];
  const receipts = new Map<string, { command: typeof writes[number]; value: Promise<typeof saved> }>();
  const fake = catalog("shared", async (page, root, role) => {
    await page.route(origin + root + captionsPath, async route => {
      if (!available) return reject(route, 503);
      const request = route.request();
      if (request.method() === "GET") return route.fulfill({ json: saved });
      expect(request.method()).toBe("PATCH");
      expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      const body = request.postDataJSON() as typeof writes[number];
      expect(Object.keys(body).sort()).toEqual(["expectedVersion", "idempotencyKey", "preferred"]);
      expect(typeof body.preferred).toBe("boolean");
      expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
      writes.push(body);
      if (!canWrite || !isProducer(role)) return reject(route, 403);
      const replay = receipts.get(body.idempotencyKey);
      if (replay) {
        expect(body).toEqual(replay.command);
        return route.fulfill({ json: await replay.value });
      }
      if (body.expectedVersion !== saved.version) return route.fulfill({ status: 409, json: { error: {
        code: "stale_change", message: "The source captions preference changed; reload before trying again.",
        retryable: false, current: conflictCurrent(saved),
      } } });
      const dropped = lostReply;
      lostReply = undefined;
      async function commit() {
        if (dropped?.commitGate) await dropped.commitGate;
        saved = { preferred: body.preferred, version: saved.version + 1 };
        const receipt = saved;
        if (supersedeReply) {
          supersedeReply = false;
          saved = { preferred: !body.preferred, version: saved.version + 1 };
        }
        return receipt;
      }
      const value = commit();
      receipts.set(body.idempotencyKey, { command: body, value });
      if (dropped) return route.abort();
      await route.fulfill({ json: await value });
    });
  });
  return { ...fake, writes, current: () => saved, compete(preferred: boolean) { saved = { preferred, version: saved.version + 1 }; },
    dropReply(commitGate?: Promise<void>) { lostReply = { commitGate }; }, supersedeReply() { supersedeReply = true; },
    refuse() { canWrite = false; }, unavailable() { available = false; } };
}

it("#2260 saves and reloads both source captions choices", async () => {
  const fake = captionsCatalog();
  const page = await fake.open("administrator");
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isEnabled(), { timeout: 2500 }).toBe(true);
    expect(await checkbox.getAttribute("data-ps-na")).toBeNull();
    expect(await checkbox.getAttribute("data-unavailable-control")).toBeNull();
    expect(await checkbox.getAttribute("data-unavailable-condition")).toBeNull();
    expect(await checkbox.isChecked()).toBe(true);
    for (const preferred of [false, true]) {
      await checkbox.click();
      await expect.poll(() => captionsStatus(page).textContent()).toBe("Saved");
      expect(await checkbox.isChecked()).toBe(preferred);
      await page.reload();
      await section(page, "paid");
      await expect.poll(() => checkbox.isEnabled()).toBe(true);
      expect(await checkbox.isChecked()).toBe(preferred);
    }
    expect(fake.writes.map(({ preferred, expectedVersion }) => ({ preferred, expectedVersion }))).toEqual([
      { preferred: false, expectedVersion: 1 }, { preferred: true, expectedVersion: 2 },
    ]);
    expect(new Set(fake.writes.map(write => write.idempotencyKey)).size).toBe(2);
  } finally { await page.context().close(); }
});

it("#2260 keeps source captions unavailable on hosts without the catalog client", async () => {
  const requests: string[] = [];
  const fake = catalog("shared", async (page, root) => {
    await page.route(origin + root + captionsPath, route => {
      requests.push(route.request().method());
      return route.fulfill({ json: { preferred: true, version: 1 } });
    });
  });
  const page = await fake.open("owner", "owner", false);
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    expect(await checkbox.getAttribute("data-ps-na")).toBe("");
    expect(await checkbox.getAttribute("data-unavailable-control")).toBeNull();
    expect(await checkbox.getAttribute("data-unavailable-condition")).toBe("settings.catalog.source-captions.no-client");
    expect(await checkbox.isDisabled()).toBe(true);
    await checkbox.press("Space");
    expect(await checkbox.isChecked()).toBe(true);
    expect(requests).toEqual([]);
  } finally { await page.context().close(); }
});

it("#2260 displays the current captions choice from a stale write when a follow-up GET is unavailable", async () => {
  const fake = captionsCatalog(current => ({ ...current,
    updatedBy: { userId: ids.administrator, handle: "synthetic_admin", displayName: "Synthetic administrator" },
    updatedAt: "2026-12-29T00:00:00.000Z",
  }));
  const page = await fake.open("owner");
  const url = origin + "/api/projects/" + fake.project.id + captionsPath;
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    const failRead = (route: Route) => route.request().method() === "GET" ? reject(route, 503) : route.fallback();
    await page.route(url, failRead);
    fake.compete(false);
    fake.compete(true);
    await checkbox.click();
    await expect.poll(() => captionsStatus(page).textContent()).not.toBe("Saving…");
    expect(await checkbox.isChecked()).toBe(true);
    expect(await checkbox.isEnabled()).toBe(true);
    expect(await captionsStatus(page).textContent()).toContain("changed");

    await page.unroute(url, failRead);
    await checkbox.click();
    await expect.poll(() => captionsStatus(page).textContent()).toBe("Saved");
    expect(fake.writes.map(write => write.expectedVersion)).toEqual([1, 3]);
    expect(fake.current()).toEqual({ preferred: false, version: 4 });
  } finally { await page.context().close(); }
});

it.each([
  { name: "missing", current: undefined },
  { name: "malformed", current: { preferred: "false", version: 3 } },
  { name: "not newer", current: { preferred: false, version: 1 } },
])("#2260 reads the saved captions choice after a stale write with $name current data or a refusal", async ({ current }) => {
  const fake = captionsCatalog(() => current);
  const page = await fake.open("owner");
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    // Another Producer has saved a newer version with the original value.
    fake.compete(false);
    fake.compete(true);
    await checkbox.click();
    await expect.poll(() => captionsStatus(page).textContent()).toContain("changed");
    expect(await checkbox.isChecked()).toBe(true);
    expect(fake.current()).toEqual({ preferred: true, version: 3 });

    fake.refuse();
    await checkbox.click();
    await expect.poll(() => captionsStatus(page).textContent()).toContain("refused");
    expect(await checkbox.isChecked()).toBe(true);
    expect(await checkbox.isDisabled()).toBe(true);
    expect(fake.current()).toEqual({ preferred: true, version: 3 });
    expect(fake.writes.map(write => write.expectedVersion)).toEqual([1, 3]);
  } finally { await page.context().close(); }
});

it.each([false, true])("#2260 retries an identical source captions command after a lost reply (delayed commit: %s)", async delayed => {
  const fake = captionsCatalog();
  const page = await fake.open("owner");
  let releaseCommit!: () => void;
  const commitGate = new Promise<void>(resolve => { releaseCommit = resolve; });
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    fake.dropReply(delayed ? commitGate : undefined);
    await checkbox.click();
    await expect.poll(() => fake.writes.length, { timeout: 2500 }).toBe(2);
    expect(fake.writes[1]).toEqual(fake.writes[0]);
    if (delayed) {
      expect(fake.current()).toEqual({ preferred: true, version: 1 });
      expect(await checkbox.isDisabled()).toBe(true);
      expect(await captionsStatus(page).textContent()).toBe("Saving…");
    }
    releaseCommit();
    await expect.poll(() => captionsStatus(page).textContent()).toBe("Saved");
    expect(await checkbox.isChecked()).toBe(false);
    expect(fake.current()).toEqual({ preferred: false, version: 2 });
  } finally {
    releaseCommit();
    await page.context().close();
  }
});

it("#2260 displays a newer confirmed captions value even if an extra read would fail", async () => {
  const fake = captionsCatalog();
  const page = await fake.open("owner");
  try {
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    let reads = 0;
    await page.route(origin + "/api/projects/" + fake.project.id + captionsPath, route => {
      if (route.request().method() === "GET" && ++reads > 1) return reject(route, 503);
      return route.fallback();
    });
    fake.supersedeReply();
    await checkbox.click();
    await expect.poll(() => captionsStatus(page).textContent()).not.toBe("Saving…");
    expect(await captionsStatus(page).textContent()).toContain("changed");
    expect(await checkbox.isChecked()).toBe(true);
    expect(await checkbox.isEnabled()).toBe(true);
    expect(fake.current()).toEqual({ preferred: true, version: 3 });
    expect(reads).toBe(1);
  } finally { await page.context().close(); }
});

it("#2260 reopens paid policy and limit controls while a captions save is pending", async () => {
  const fake = captionsCatalog();
  const page = await fake.open("owner");
  let releaseSave!: () => void;
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
  const projectUrl = origin + "/api/projects/" + fake.project.id;
  const captionsUrl = projectUrl + captionsPath;
  try {
    let paidReads = 0;
    await page.route(projectUrl + "/paid-services", route => {
      paidReads += 1;
      return route.fulfill({ json: {
        canEdit: true,
        monthlyLimit: { limitMicros: null, version: 0, currency: "USD", canEdit: true },
        services: [{ service: "transcription", policy: "producers", version: 1 }],
      } });
    });
    await page.route(captionsUrl, async route => {
      if (route.request().method() === "PATCH") await saveGate;
      await route.fallback();
    });
    await section(page, "paid");
    const checkbox = captionsCheckbox(page);
    const policy = page.getByRole("combobox", { name: "Who can start a job: Online transcription" });
    const uncapped = page.getByRole("radio", { name: "No limit", exact: true });
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    await expect.poll(() => policy.isEnabled()).toBe(true);
    expect(paidReads).toBe(1);
    const submitted = page.waitForRequest(request => request.url() === captionsUrl && request.method() === "PATCH");
    await checkbox.click();
    await submitted;
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await section(page, "paid");
    await expect.poll(() => paidReads, { timeout: 2500 }).toBe(2);
    await expect.poll(() => policy.isEnabled()).toBe(true);
    expect(await uncapped.isEnabled()).toBe(true);
    expect(await checkbox.isDisabled()).toBe(true);
    expect(fake.current()).toEqual({ preferred: true, version: 1 });
    releaseSave();
    await expect.poll(() => checkbox.isEnabled()).toBe(true);
    expect(await checkbox.isChecked()).toBe(false);
    expect(fake.current()).toEqual({ preferred: false, version: 2 });
  } finally {
    releaseSave();
    await page.context().close();
  }
});

it("#2260 shows the source captions choice read-only to non-Producers and Research refuses their writes", async () => {
  const fake = captionsCatalog();
  await checkPaidReadOnly(fake, async page => {
    const checkbox = captionsCheckbox(page);
    await expect.poll(() => checkbox.isChecked()).toBe(true);
    expect(await checkbox.isDisabled()).toBe(true);
  }, captionsPath, "PATCH", { preferred: false, expectedVersion: 1, idempotencyKey: randomUUID() });
  expect(fake.current()).toEqual({ preferred: true, version: 1 });
}, 15_000);

it("#2260 disables the source captions checkbox when Research is unavailable", async () => {
  const fake = captionsCatalog();
  fake.unavailable();
  const page = await fake.open("owner");
  try {
    await section(page, "paid");
    await expect.poll(() => captionsStatus(page).textContent()).toContain("Could not read the shared setting");
    expect(await captionsCheckbox(page).isDisabled()).toBe(true);
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
});

type Basis = "fair_use" | "licensed_or_public_domain" | "permission_on_file";
type RightsWrite = { basis: Basis; expectedVersion: number; expectedExportsCovered: number; idempotencyKey: string };
type Rights = { version: number; exportsCovered: number } & (
  { state: "not_confirmed" } |
  { state: "confirmed"; basis: Basis; confirmedBy: { userId: string; displayName: string }; confirmedAt: string });

function rightsCatalog() {
  let current: Rights = { version: 0, exportsCovered: 0, state: "not_confirmed" };
  const writes: RightsWrite[] = [];
  const receipts = new Map<string, { command: RightsWrite; value: Rights & { previousExportsCovered: number } }>();
  let refused = false, archived = false, readFailed = false, replyLost = false;
  function confirm(basis: Basis, who: CatalogPerson, exportsCovered = 0) {
    current = { version: current.version + 1, exportsCovered, state: "confirmed", basis,
      // 7:20 pm on December 27 in New York, already the next day in UTC.
      confirmedAt: "2026-12-28T00:20:00.000Z", confirmedBy: { userId: ids[who], displayName: "Synthetic " + who } };
  }
  const fake = catalog("shared", async (page, root, who) => {
    await page.route("**" + root + "/rights-basis", async route => {
      const request = route.request();
      if (request.method() === "GET") {
        if (readFailed) return reject(route, 503);
        return route.fulfill({ json: { ...current, projectId: fake.project.id } });
      }
      expect(request.method()).toBe("PUT");
      expect(request.headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      const command = request.postDataJSON() as RightsWrite;
      expect(command.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
      writes.push(command);
      if (refused || !isProducer(who)) return reject(route, 403);
      if (archived) return route.fulfill({ status: 409, json: { error: {
        code: "project_archived", message: "This project is archived or deleted and cannot be changed.",
      } } });
      const receipt = receipts.get(command.idempotencyKey);
      if (receipt) {
        expect(command).toEqual(receipt.command);
        return route.fulfill({ json: { ...receipt.value, projectId: fake.project.id } });
      }
      if (command.expectedVersion !== current.version || command.expectedExportsCovered !== current.exportsCovered) {
        return reject(route, 409);
      }
      const previousExportsCovered = current.exportsCovered;
      confirm(command.basis, who);
      const value = { ...current, previousExportsCovered };
      receipts.set(command.idempotencyKey, { command, value });
      if (replyLost) {
        replyLost = false;
        return route.abort();
      }
      return route.fulfill({ json: { ...value, projectId: fake.project.id } });
    });
  });
  return { open: fake.open, writes, confirm, refuse() { refused = true; },
    archive() { archived = true; }, dropReply() { replyLost = true; },
    failReads(value: boolean) { readFailed = value; }, recordExport() { current.exportsCovered += 1; } };
}

const rights = (page: Page) => page.locator('[data-sub="rights"]');

it("explicitly confirms a rights basis, only changes it after asking, and reloads the saved basis", async () => {
  const fake = rightsCatalog();
  const page = await fake.open("administrator");
  try {
    await section(page, "general");
    const row = rights(page), radios = row.getByRole("radio");
    const fair = row.getByRole("radio", { name: /Fair use/u });
    const licensed = row.getByRole("radio", { name: /Licensed or public domain/u });
    const confirm = row.getByRole("button", { name: "Confirm for this project" });
    const startChange = row.getByRole("button", { name: "Change basis…" });
    const change = row.getByRole("button", { name: "Change basis", exact: true });
    await expect.poll(() => row.innerText()).toContain("Not confirmed");
    expect(await radios.count()).toBe(3);
    expect(await row.locator("input:checked").count()).toBe(0);
    expect(await confirm.isDisabled()).toBe(true);
    await fair.check();
    expect(fake.writes).toEqual([]);
    await confirm.click();
    await expect.poll(() => row.innerText()).toContain("Confirmed by Synthetic administrator on 27 Dec 2026");
    expect(await row.innerText()).toContain("Fair use (research and commentary)");
    expect(fake.writes[0]).toMatchObject({ basis: "fair_use", expectedVersion: 0, expectedExportsCovered: 0 });

    fake.recordExport();
    await startChange.click();
    await licensed.check();
    expect(await row.innerText()).toContain("Change from Fair use (research and commentary) to Licensed or public domain?");
    expect(await row.innerText()).toContain("1 earlier export keeps");
    expect(fake.writes).toHaveLength(1);
    await row.getByRole("button", { name: "Cancel" }).click();
    expect(fake.writes).toHaveLength(1);
    await startChange.click();
    await licensed.waitFor();
    expect(await row.locator("input:checked").count()).toBe(0);
    await licensed.check();
    await change.click();
    await startChange.waitFor();
    expect(await row.getByRole("status").textContent()).toBe(
      "Saved 7:20 pm · new exports and paid online work run under Licensed or public domain. The 1 earlier export keeps Fair use (research and commentary).");
    expect(fake.writes[1]).toMatchObject({ basis: "licensed_or_public_domain", expectedVersion: 1, expectedExportsCovered: 1 });
    expect(fake.writes[1]!.idempotencyKey).not.toBe(fake.writes[0]!.idempotencyKey);

    await page.reload();
    await section(page, "general");
    await expect.poll(() => row.innerText()).toContain("Licensed or public domain");
    expect(await radios.count()).toBe(0);
    expect(fake.writes).toHaveLength(2);
  } finally { await page.context().close(); }
}, 30_000);

it("refreshes a stale rights basis, then reports a refused write without presenting the draft as confirmed", async () => {
  const fake = rightsCatalog();
  fake.confirm("fair_use", "owner");
  const page = await fake.open("administrator");
  try {
    await section(page, "general");
    const row = rights(page);
    const startChange = row.getByRole("button", { name: "Change basis…" });
    const change = row.getByRole("button", { name: "Change basis", exact: true });
    const permission = row.getByRole("radio", { name: /Permission on file/u });
    await startChange.click();
    await permission.check();
    fake.confirm("licensed_or_public_domain", "owner", 2);
    await change.click();
    await expect.poll(() => row.innerText()).toContain("Synthetic owner changed this while you had settings open.");
    expect(await row.innerText()).toContain("Licensed or public domain");
    expect(fake.writes[0]).toMatchObject({ basis: "permission_on_file", expectedVersion: 1 });

    await startChange.click();
    await permission.waitFor();
    expect(await row.locator("input:checked").count()).toBe(0);
    await permission.check();
    fake.recordExport();
    await change.click();
    await expect.poll(() => row.innerText()).toContain("The export count changed");
    expect(await row.innerText()).toContain("covers 3 exports so far");
    expect(fake.writes[1]).toMatchObject({ expectedVersion: 2, expectedExportsCovered: 2 });

    await startChange.click();
    await permission.check();
    fake.refuse();
    fake.failReads(true);
    await change.click();
    const status = row.getByRole("status");
    await expect.poll(() => status.textContent()).toBe("The catalog refused the save. Couldn’t read the project’s rights basis.");
    expect(await startChange.count()).toBe(0);
    fake.failReads(false);
    await row.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => row.innerText()).toContain("Licensed or public domain");
    expect(await status.textContent()).toContain("refused");
    expect(await row.innerText()).not.toContain("Permission on file");
    expect(await startChange.count()).toBe(0);
    expect(fake.writes[2]).toMatchObject({ basis: "permission_on_file", expectedVersion: 2, expectedExportsCovered: 3 });
    expect(fake.writes).toHaveLength(3);
  } finally { await page.context().close(); }
}, 30_000);

it("keeps the confirmed basis readable when the catalog refuses a change to an archived project", async () => {
  const fake = rightsCatalog();
  fake.confirm("fair_use", "owner");
  const page = await fake.open("administrator");
  try {
    await section(page, "general");
    const row = rights(page), status = row.getByRole("status");
    const startChange = row.getByRole("button", { name: "Change basis…" });
    await startChange.click();
    await row.getByRole("radio", { name: /Permission on file/u }).check();
    fake.archive();
    await row.getByRole("button", { name: "Change basis", exact: true }).click();
    const refusal = "This project is archived or deleted and cannot be changed.";
    await expect.poll(() => status.textContent()).toBe(refusal);
    expect(await row.innerText()).toContain("Fair use (research and commentary)");
    expect(await row.getByRole("button").count()).toBe(0);
    expect(await row.getByRole("radio").count()).toBe(0);

    await page.locator('[data-set-nav="members"]').click();
    await page.locator('[data-set-nav="general"]').click();
    await expect.poll(() => status.textContent()).toBe(refusal);
    expect(await startChange.count()).toBe(0);
    expect(fake.writes).toHaveLength(1);
  } finally { await page.context().close(); }
}, 20_000);

it("replays the original rights command after a lost reply and rereads the current basis", async () => {
  const fake = rightsCatalog();
  fake.confirm("fair_use", "owner", 2);
  const page = await fake.open("administrator");
  try {
    await section(page, "general");
    const row = rights(page), status = row.getByRole("status");
    const startChange = row.getByRole("button", { name: "Change basis…" });
    const retry = row.getByRole("button", { name: "Try again" });
    await startChange.click();
    await row.getByRole("radio", { name: /Permission on file/u }).check();
    fake.dropReply();
    await row.getByRole("button", { name: "Change basis", exact: true }).click();
    const unverified = "VERA couldn’t confirm the save. Try again to check the result.";
    await expect.poll(() => status.textContent()).toBe(unverified);
    expect(await row.innerText()).toContain("Permission on file");
    expect(await startChange.count()).toBe(0);
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]).toMatchObject({ basis: "permission_on_file", expectedVersion: 1, expectedExportsCovered: 2 });

    // A newer catalog change may arrive before the Producer checks the saved command.
    fake.confirm("licensed_or_public_domain", "owner", 1);
    await page.locator('[data-set-nav="members"]').click();
    await page.locator('[data-set-nav="general"]').click();
    await expect.poll(() => status.textContent()).toBe(unverified);
    fake.failReads(true);
    await retry.click();
    await expect.poll(() => status.textContent()).toBe("Couldn’t read the project’s rights basis.");
    expect(fake.writes).toEqual([fake.writes[0], fake.writes[0]]);
    expect(await startChange.count()).toBe(0);

    fake.failReads(false);
    await retry.click();
    await expect.poll(() => status.textContent()).toBe(
      "Saved 7:20 pm · Licensed or public domain is now in effect. The 2 earlier exports keep Fair use (research and commentary).");
    expect(await row.locator(".ps-rights-current strong").textContent()).toBe("Licensed or public domain");
    expect(fake.writes).toEqual([fake.writes[0], fake.writes[0]]);
    expect(await retry.count()).toBe(0);
    expect(await startChange.count()).toBe(1);
  } finally { await page.context().close(); }
}, 20_000);

it("can retry reading the rights basis before offering a choice", async () => {
  const fake = rightsCatalog();
  fake.failReads(true);
  const page = await fake.open("owner");
  try {
    await section(page, "general");
    const row = rights(page);
    await expect.poll(() => row.getByRole("status").textContent()).toBe("Couldn’t read the project’s rights basis.");
    expect(await row.getByRole("radio").count()).toBe(0);
    fake.failReads(false);
    await row.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => row.getByRole("radio").count()).toBe(3);
    expect(await row.locator("input:checked").count()).toBe(0);
    expect(fake.writes).toEqual([]);
  } finally { await page.context().close(); }
}, 15_000);

it("shows the confirmed rights basis to non-Producers without offering a write", async () => {
  const fake = rightsCatalog();
  fake.confirm("permission_on_file", "owner");
  for (const who of memberRoles) {
    const page = await fake.open(who);
    try {
      await section(page, "general");
      const row = rights(page);
      await expect.poll(() => row.innerText()).toContain("Permission on file");
      expect(await row.innerText()).toContain("Only a Producer can change it.");
      expect(await row.getByRole("radio").count()).toBe(0);
      expect(await row.getByRole("button").count()).toBe(0);
    } finally { await page.context().close(); }
  }
  expect(fake.writes).toEqual([]);
}, 30_000);

it("#2432 invites by email with a stable retry key, displays pending and changes roles by version", async () => {
  const invitee = randomUUID(), invitationId = randomUUID();
  const inviteWrites: { email: string; role: string; idempotencyKey: string; expiresInDays: number }[] = [];
  const roleWrites: { role: string; expectedVersion: number }[] = [];
  let invitation: Record<string, unknown> | undefined;
  let drop = true, stale = true, accept = false;
  const fake = catalog("shared", async (page, root, who) => {
    const authorized = () => isProducer(fake.member(who).role);
    await page.route(url => url.pathname === root + "/invitations", route =>
      authorized() ? route.fulfill({ json: invitation && !accept ? [{ ...invitation, invitedEmail: "person@example.org" }] : [] }) : reject(route, 403));
    await page.route(url => url.pathname === root + "/members/by-email", async route => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      const body = route.request().postDataJSON() as typeof inviteWrites[number];
      inviteWrites.push(body);
      if (!authorized()) return reject(route, 403);
      if (body.email !== "person@example.org") return route.fulfill({ status: 404, json: { error: { code: "member_account_unavailable" } } });
      invitation ??= { id: invitationId, projectId: fake.project.id, projectName: "Synthetic", invitee: { id: invitee, handle: "new_person" },
        inviter: { id: ids.owner, handle: "owner" }, role: body.role, state: "pending", version: 1,
        createdAt: "2026-12-28T10:00:00Z", updatedAt: "2026-12-28T10:00:00Z", expiresAt: "2027-01-04T10:00:00Z" };
      if (drop) { drop = false; return route.abort(); }
      await route.fulfill({ status: 201, json: invitation });
    });
    await page.route(url => url.pathname === root + "/members/" + ids.editor, async route => {
      expect(route.request().method()).toBe("PATCH");
      expect(route.request().headers()["x-vera-csrf"]).toBe("synthetic-catalog-csrf");
      const body = route.request().postDataJSON() as typeof roleWrites[number];
      roleWrites.push(body);
      if (!authorized()) return reject(route, 403);
      const target = fake.member("editor");
      if (stale) { stale = false; target.version += 1; return reject(route, 409); }
      if (body.expectedVersion !== target.version) return reject(route, 409);
      expect(body.role).toBe("administrator");
      target.role = "administrator"; target.version += 1;
      await route.fulfill({ status: 204 });
    });
    // Model the recipient's independent acceptance, never a Timeline write.
    await page.route(url => url.pathname === root + "/members", route => {
      const members = Object.keys(ids).map(key => fake.member(key as CatalogPerson));
      return route.fulfill({ json: accept ? [...members, { projectId: fake.project.id, userId: invitee, role: "researcher",
        displayName: "New Person", version: 1 }] : members });
    });
  });
  const page = await fake.open("owner");
  try {
    await section(page, "members");
    const body = page.locator("[data-set-body]");
    const email = body.getByLabel("Email address to invite"), role = body.getByLabel("Role for the invitation");
    const send = body.getByRole("button", { name: "Invite", exact: true });
    const editor = body.getByLabel("Role for Synthetic editor");
    const owner = body.getByLabel("Role for Synthetic owner");
    await expect.poll(() => send.isEnabled()).toBe(true);
    expect(await role.inputValue()).toBe("researcher");
    // The catalog sends nobody an email when it stores an invitation; Research says the same.
    await body.getByText("They show here as pending until they accept.", { exact: true }).waitFor();
    expect(await body.innerText()).not.toContain("They get an email");
    for (const control of [email, role, send, editor, owner]) expect(await control.getAttribute("data-ps-na")).toBeNull();
    expect(await owner.isDisabled()).toBe(true);
    await email.fill("missing@example.org"); await send.click();
    await expect.poll(() => body.innerText()).toContain("No invitation was sent");
    expect(await email.inputValue()).toBe("missing@example.org");
    await email.fill("person@example.org"); await send.click();
    await expect.poll(() => body.innerText()).toContain("Could not confirm the invitation");
    await body.getByRole("list", { name: "Pending invitations" }).getByText("person@example.org").waitFor();
    expect(await email.inputValue()).toBe("person@example.org");
    await page.locator("[data-set-close]").click(); await section(page, "members");
    await expect.poll(() => send.isEnabled()).toBe(true);
    expect(await email.inputValue()).toBe("person@example.org");
    await send.click();
    await expect.poll(() => body.innerText()).toContain("Invitation confirmed.");
    expect(inviteWrites[2]).toEqual(inviteWrites[1]);
    expect(inviteWrites[1]).toMatchObject({ email: "person@example.org", role: "researcher", expiresInDays: 7 });
    expect(await email.inputValue()).toBe("");
    await editor.selectOption("administrator");
    await expect.poll(() => body.innerText()).toContain("Membership changed");
    expect(await editor.inputValue()).toBe("editor");
    await editor.selectOption("administrator");
    await expect.poll(() => body.innerText()).toContain("Role changed.");
    expect(roleWrites).toEqual([{ role: "administrator", expectedVersion: 3 }, { role: "administrator", expectedVersion: 4 }]);
    await expect.poll(() => ownership(page).getByLabel("Hand ownership on to").locator("option").allTextContents())
      .toContain("Synthetic editor");
    accept = true;
    await page.reload(); await section(page, "members");
    await expect.poll(() => editor.inputValue()).toBe("administrator");
    await body.getByText("New Person", { exact: true }).waitFor();
    expect(await body.getByRole("list", { name: "Pending invitations" }).count()).toBe(0);
  } finally { await page.context().close(); }
  const viewer = await fake.open("viewer");
  try {
    await section(viewer, "members");
    expect(await viewer.getByLabel("Email address to invite").count()).toBe(0);
    expect(await viewer.locator(".ps-person").count()).toBe(0);
    expect(await viewer.evaluate(async ({ path }) => (await fetch(path, { method: "PATCH",
      headers: { "Content-Type": "application/json", "X-VERA-CSRF": "synthetic-catalog-csrf" },
      body: JSON.stringify({ role: "administrator", expectedVersion: 5 }) })).status,
    { path: "/api/projects/" + fake.project.id + "/members/" + ids.editor })).toBe(403);
  } finally { await viewer.context().close(); }
}, 30_000);
