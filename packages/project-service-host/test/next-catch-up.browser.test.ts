import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileTimelineV2 } from "@vera/contracts/compiler-core-v2";
import { exportPrompter } from "@vera/contracts/prompter-export";
import type { CompilerDependenciesV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, prose, savedTexts, studio, type Fixture } from "./next-live-studio.js";

// #793: catching up in the rebuilt editor, each person signed in to the real host in their own
// Chromium. The bar itself is #1186, so the filters and "Mark all reviewed" are called on the
// page's own catch-up object, as the bar will call them. The toolbar count is on screen.
vi.setConfig({ testTimeout: 180_000 });

interface Reference { actorId: string; targetKind: string; semanticId: string }
interface Look { status: string; pendingCount: number | null; boundary: string | null; people: string[]; kinds: string[]; actors: string[] }
interface Projection { boundaryToken: string; pendingCount: number; rangeCount: number; selfActorId: string;
  contributors: { actorId: string }[]; visibleReferences: Reference[] }
interface CatchUp {
  state: { status: string; pendingCount: number | null; projection: Projection | null };
  look(): Promise<boolean>;
  setFilter(filter: object): Promise<Projection>;
  acknowledge(boundaryToken: string): Promise<Projection | undefined>;
}
type Loaded = Window & { catchUp: CatchUp };
/** The page's own object, from the module the page itself runs. Vitest would rewrite an import() in a function. */
const reach = (page: Page) => page.evaluate('import("/next/app.js").then(app => { window.catchUp = app.currentCatchUp(); })');

const fixture = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, new Uint8Array(randomBytes(32)));
const state = async (page: Page) => {
  await reach(page);
  return await page.evaluate(() => {
    const { status, pendingCount, projection } = (window as unknown as Loaded).catchUp.state;
    return { status, pendingCount, boundary: projection?.boundaryToken ?? null,
      people: projection?.contributors.map(person => person.actorId) ?? [],
      kinds: [...new Set(projection?.visibleReferences.map(item => item.targetKind))].sort(),
      actors: [...new Set(projection?.visibleReferences.map(item => item.actorId))] } satisfies Look;
  });
};
/** Look now rather than when the page next would. */
const look = async (page: Page) => {
  await reach(page);
  await page.evaluate(async () => { await (window as unknown as Loaded).catchUp.look(); });
  return await state(page);
};
const filtered = (page: Page, filter: object) => page.evaluate(async filter => {
  const result = await (window as unknown as Loaded).catchUp.setFilter(filter);
  return { pendingCount: result.pendingCount, rangeCount: result.rangeCount, boundary: result.boundaryToken,
    people: result.contributors.map(person => person.actorId), actors: [...new Set(result.visibleReferences.map(item => item.actorId))] };
}, filter);
/** "saved", or the status the save was refused with. */
const acknowledge = (page: Page, boundary: string) => page.evaluate(async boundary => {
  try { await (window as unknown as Loaded).catchUp.acknowledge(boundary); return "saved"; }
  catch (error) { return (error as { status?: number }).status; }
}, boundary);
const settled = async (page: Page, status = "ready") => {
  await expect.poll(async () => (await state(page)).status, { timeout: 15_000 }).toBe(status);
  return await state(page);
};
const button = (page: Page) => page.locator("[data-cxbtn]");
const label = (pending: number | null, open: boolean) => "Show contributions" + (pending === null ? ", count unavailable" :
  pending ? `, ${pending} unreviewed changes by others` : "") + (open ? ". Hides" : ". Shows") + " the contributions bar.";
/** The count on the toolbar, in words and in the badge. */
async function shown(page: Page, pending: number | null) {
  await expect.poll(async () => {
    const open = await page.locator("#next-contributions [data-cxbar]").count() === 1;
    return await button(page).getAttribute("aria-label") === label(pending, open) || await button(page).getAttribute("aria-label");
  }).toBe(true);
  expect(await button(page).locator("[data-cxpend]").allInnerTexts()).toEqual(pending === 0 ? [] : [pending === null ? "—" : String(pending)]);
}
async function type(h: Fixture, page: Page, rowId: string, words: string) {
  await caret(page, rowId, (await prose(page, rowId).textContent())!.length);
  await page.keyboard.type(words);
  await expect.poll(async () => (await savedTexts(h)).join("\n"), { timeout: 15_000 }).toContain(words);
}
/** Comment on a row's first word, as a person does. */
async function comment(page: Page, h: Fixture, rowId: string, body: string) {
  await caret(page, rowId, 0, (await prose(page, rowId).textContent())!.indexOf(" "));
  await prose(page, rowId).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="comment"]').click();
  // Only a new comment offers its type: until then the box is still the last thread's reply.
  await page.locator('[data-cmt-typeopt="citation"]').waitFor();
  await page.locator("[data-cmt-composer]").fill(body);
  await page.locator("[data-cmt-post]").click();
  await expect.poll(async () => await (await h.request(`/authoring/projects/${h.projectId}/comments`)).text(), { timeout: 15_000 }).toContain(body);
}
async function stash(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await prose(page, rowId).waitFor({ state: "detached" });
}
/** The timeline this saved script builds, with half a second of synthetic narration for each word. */
function compiled(document: ScriptDocumentV2) {
  const digest = (value: string) => "sha256:" + createHash("sha256").update(value).digest("hex");
  const { dependencies } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { dependencies: CompilerDependenciesV2 };
  const spoken = document.activeDraft.blocks.flatMap(row => row.type === "narration" ? [row] : []);
  dependencies.document = { ...dependencies.document, documentId: document.id, projectId: document.projectId,
    liveHeadSequence: document.liveHeadSequence, contentHash: document.liveContentHash, textHash: digest(spoken.map(row => row.text).join("\n")) };
  dependencies.occurrenceResolutions = [];
  dependencies.preparedMedia = [];
  dependencies.narrationTimingMaps = spoken.map(row => {
    const words = row.tokens.filter(token => token.spoken !== false), audioHash = digest("audio " + row.text), timingHash = digest("timing " + row.text);
    const time = (quarters: number) => ({ numerator: quarters / (quarters % 2 ? 1 : quarters % 4 ? 2 : 4), denominator: quarters % 4 ? quarters % 2 ? 4 : 2 : 1 });
    return { blockId: row.id, blockRevision: row.version, textHash: digest(row.text), tokenizationVersion: "script-document/v2-frozen-tokens",
      narrationAssetId: row.id, audioHash, timingHash, alignmentVersion: "synthetic/v1", precision: "audible_word_marks",
      audio: { narrationAssetId: row.id, audioHash, timingHash, cacheAssetId: "a".repeat(64), locator: `narration/${row.id}.wav`,
        durationSamples: words.length * 24000, sampleRate: 48000, channels: 1 },
      tokens: words.map((token, at) => ({ tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
        startTime: time(at * 2), audibleEnd: time(at * 2 + 1), endBasis: "evidenced_audible_end" as const })) };
  }) as unknown as CompilerDependenciesV2["narrationTimingMaps"];
  const result = compileTimelineV2(document, dependencies);
  // Two refusals would be equal too.
  if (!result.ok) throw new Error("The saved script did not compile: " + JSON.stringify(result.diagnostics));
  return result;
}
/** Everything the host stores, except each person's own reviewed and visited position. */
async function everythingElse(h: Fixture) {
  const { rows } = await h.db.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1");
  const stored: Record<string, string> = {};
  for (const { name } of rows) {
    if (name.startsWith("stt_contribution_review")) continue;
    stored[name] = (await h.db.query<{ all: string }>(`SELECT coalesce(string_agg(t::text, E'\\n' ORDER BY t::text),'') AS all FROM "${name}" t`)).rows[0]!.all;
  }
  for (const name of ["stt_document_heads", "stt_document_revisions", "stt_live_updates", "stt_comment_heads"]) expect(stored[name], name).toBeTruthy();
  const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  return { stored, compiled: compiled(document), prompter: exportPrompter(document, { includeSectionNavigation: true, includeBeatNumbers: true }) };
}
const positions = async (h: Fixture) => (await h.db.query<{ actor_id: string; reviewed: string }>(
  "SELECT actor_id,concat_ws('/',coalesce(reviewed_live,-1),reviewed_document,coalesce(reviewed_comment,-1)) AS reviewed FROM stt_contribution_review")).rows
  .reduce<Record<string, string>>((all, row) => ({ ...all, [row.actor_id]: row.reviewed }), {});

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "keeps B's saved script, Stash and comment changes pending for A until A marks exactly those reviewed ($width x $height)", async size => {
    await studio(["one two", "three four", "five six"], async ({ h, rows, open }) => {
      const at = async (page: Page) => { await page.setViewportSize(size); };
      const [self, other] = [h.actors.editor!.principalId, h.actors.owner!.principalId];

      // A's first visit is the baseline: what is already there is not news.
      const first = await open("editor", "", at);
      expect(await settled(first)).toMatchObject({ pendingCount: 0, people: [] });
      await shown(first, 0);
      await first.close();

      const b = await open("owner", "", at);
      await type(h, b, rows[0]!, " seven");
      await stash(b, rows[2]!);
      await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(["one two seven", "three four"]);
      await comment(b, h, rows[1]!, "Is this right?");

      // A returns, and writes something too. Only B's changes count.
      let a = await open("editor", "", at);
      const back = await settled(a);
      expect(back).toMatchObject({ people: [other], actors: [other], kinds: ["comment", "script", "stash"] });
      const pending = back.pendingCount!;
      expect(pending).toBeGreaterThanOrEqual(3);
      await shown(a, pending);
      await type(h, a, rows[1]!, " mine");
      expect(await look(a)).toMatchObject({ pendingCount: pending, people: [other], actors: [other] });
      expect((await filtered(a, { range: "all" })).people.sort()).toEqual([self, other].sort());

      // Putting it off, in every way there is: other timeframes, one person, removals hidden.
      const before = await everythingElse(h), reviewed = await positions(h);
      const now = new Date();
      for (const filter of [{ range: "visit" }, { range: "d1" }, { range: "d7", showRemoved: true }, { range: "rev", showRemoved: false },
        { range: "rev", actorId: other }, { range: "custom", from: new Date(now.getTime() - 3_600_000).toISOString(), to: now.toISOString() }]) {
        expect((await filtered(a, filter)).pendingCount, JSON.stringify(filter)).toBe(pending);
      }
      await look(a);
      await shown(a, pending);
      expect(await everythingElse(h)).toEqual(before);
      expect(await positions(h)).toEqual(reviewed);

      // Reload.
      await a.reload();
      expect(await settled(a)).toMatchObject({ pendingCount: pending, actors: [other] });
      await shown(a, pending);

      // Sign out, then in again: another session and another cookie for the same person.
      const old = h.cookies.editor!;
      expect(await a.evaluate(async () => {
        const headers = { "X-VERA-Authoring": "1" };
        const { csrfToken } = await (await fetch("/authoring/account", { headers })).json() as { csrfToken: string };
        return (await fetch("/authoring/account/sign-out", { method: "POST", headers: { ...headers, "X-VERA-CSRF": csrfToken } })).status;
      })).toBe(200);
      expect(await look(a)).toMatchObject({ status: "ended", pendingCount: null, boundary: null });
      await shown(a, null);
      await a.close();
      expect(h.sessions.has(old)).toBe(false);
      const cookie = randomBytes(32).toString("hex");
      h.cookies.editor = "qa_account=" + cookie;
      h.sessions.set(h.cookies.editor, { sessionId: cookie, authorization: h.bearers.editor!, csrfToken: randomBytes(32).toString("hex") });
      a = await open("editor", "", at);
      const captured = await settled(a);
      expect(captured).toMatchObject({ pendingCount: pending, actors: [other], kinds: ["comment", "script", "stash"] });

      // B's next change arrives while A still has the earlier point on screen.
      await comment(b, h, rows[0]!, "One more thing");
      expect((await look(a)).pendingCount).toBe(pending + 1);
      await shown(a, pending + 1);
      expect((await filtered(a, { range: "rev", boundaryToken: captured.boundary })).pendingCount).toBe(pending);

      // A has an edit of their own to undo, made before marking anything reviewed.
      const texts = await savedTexts(h), undo = a.locator("[data-undo]");
      await type(h, a, rows[1]!, " again");
      const undoes = await undo.getAttribute("title");
      expect(undoes).toContain("Edit narration");

      // The save fails on the way: nothing is reviewed, here or after a reload.
      const unchanged = await everythingElse(h), position = await positions(h);
      await a.route("**/contributions/review", route => route.fulfill({ status: 503, json: { error: "service_unavailable" } }));
      expect(await acknowledge(a, captured.boundary!)).toBe(503);
      await a.unroute("**/contributions/review");
      expect(await positions(h)).toEqual(position);
      expect((await look(a)).pendingCount).toBe(pending + 1);

      // Then it is saved, up to the captured point only.
      expect(await acknowledge(a, captured.boundary!)).toBe("saved");
      expect(await state(a)).toMatchObject({ status: "ready", pendingCount: 1, kinds: ["comment"], actors: [other] });
      await shown(a, 1);
      // Only A's own position moved. The script, its history, Stash, comments, compiled timeline and export did not.
      expect(await everythingElse(h)).toEqual(unchanged);
      const after = await positions(h);
      expect(after[self]).not.toBe(position[self]);
      expect({ ...after, [self]: position[self] }).toEqual(position);
      // Undo still holds A's own edit, takes back only that, and leaves what is pending alone.
      expect(await undo.getAttribute("title")).toBe(undoes);
      await undo.click();
      await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(texts);
      expect((await look(a)).pendingCount).toBe(1);
      expect(await positions(h)).toEqual(after);

      await a.reload();
      expect(await settled(a)).toMatchObject({ pendingCount: 1, kinds: ["comment"] });
      // B, who wrote all of it, is told only of A's words.
      expect(await look(b)).toMatchObject({ people: [self], actors: [self] });
    }, await fixture());
  });

it("ends in the right state offline, in a second tab, for other people and for someone removed", async () => {
  await studio(["one two", "three four"], async ({ h, rows, open }) => {
    const other = h.actors.owner!.principalId;
    // Both have been here before.
    await Promise.all((["editor", "viewer"] as const).map(async who => { const page = await open(who); await settled(page); await page.close(); }));
    const b = await open("owner");
    await type(h, b, rows[0]!, " seven");
    const [a, viewer] = await Promise.all([open("editor"), open("viewer")]);
    const tab = await a.context().newPage();
    await tab.goto(a.url());
    await tab.locator('#next-frame[data-state="ready"]').waitFor();
    const mine = await settled(a), theirs = await settled(viewer);
    expect((await settled(tab)).pendingCount).toBe(mine.pendingCount);
    expect(mine.pendingCount).toBeGreaterThan(0);

    // Offline: the count stays, the page says why it may be old, and nothing is acknowledged.
    const before = await positions(h);
    await a.context().setOffline(true);
    expect(await acknowledge(a, mine.boundary!)).toBe(0);
    expect(await state(a)).toMatchObject({ status: "offline", pendingCount: mine.pendingCount });
    await shown(a, mine.pendingCount);
    expect(await positions(h)).toEqual(before);
    await comment(b, h, rows[1]!, "While you were away");
    // The browser says it is back, and the page looks again by itself.
    await a.context().setOffline(false);
    await expect.poll(async () => (await state(a)).pendingCount, { timeout: 15_000 }).toBe(mine.pendingCount! + 1);
    expect((await state(a)).status).toBe("ready");

    // Lose the reply after the server has saved the bar's frozen boundary.
    const review = a.locator('#next-contributions [data-contribution-control="review"]');
    const reviewMessage = a.locator("#next-contributions .contributions-panel > [role=status]").last();
    const reads = (url: URL) => url.pathname.endsWith("/contributions");
    await a.route(reads, route => route.abort());
    let receivedStatus: number | undefined;
    const editor = h.actors.editor!.principalId;
    let cursorBeforeAbort: string | undefined;
    await a.route("**/contributions/review", async route => {
      const response = await route.fetch({
        headers: { ...await route.request().allHeaders(), origin: h.origin, "sec-fetch-site": "same-origin" },
      });
      receivedStatus = response.status();
      cursorBeforeAbort = (await positions(h))[editor];
      await route.abort();
    });
    await review.click();
    await expect.poll(() => reviewMessage.innerText()).toBe("Couldn’t confirm your review. You can try again.");
    await a.unroute("**/contributions/review");
    expect(receivedStatus).toBe(200);
    expect(cursorBeforeAbort).toBeDefined();
    expect(cursorBeforeAbort).not.toBe(before[editor]);
    expect(await state(a)).toMatchObject({ status: "offline", pendingCount: mine.pendingCount! + 1 });
    await a.unroute(reads);
    expect((await look(a)).pendingCount).toBe(1);
    await expect.poll(() => reviewMessage.innerText()).toBe("");
    // Retrying the confirmed cutoff cannot consume the later comment.
    expect(await acknowledge(a, mine.boundary!)).toBe("saved");
    await shown(a, 1);

    // The second tab learns of it, and its older boundary cannot bring anything back.
    expect((await look(tab)).pendingCount).toBe(1);
    await shown(tab, 1);
    const latest = await state(tab);
    expect(await acknowledge(tab, latest.boundary!)).toBe("saved");
    expect(await acknowledge(a, mine.boundary!)).toBe("saved");
    expect((await look(a)).pendingCount).toBe(0);
    await shown(a, 0);

    // Somebody else's catch-up is their own. A Viewer can look, and may not acknowledge.
    expect((await look(viewer)).pendingCount).toBe(theirs.pendingCount! + 1);
    const viewed = await positions(h);
    expect(await acknowledge(viewer, theirs.boundary!)).toBe(403);
    expect(await settled(viewer)).toMatchObject({ pendingCount: theirs.pendingCount! + 1, actors: [other] });
    expect(await positions(h)).toEqual(viewed);

    // Another person signs in to this browser: A's open page neither shows nor changes anything of theirs.
    await comment(b, h, rows[0]!, "Later still");
    expect((await look(tab)).pendingCount).toBe(1);
    const open1 = await state(tab);
    await tab.context().addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const untouched = await positions(h);
    expect(await acknowledge(tab, open1.boundary!)).toBe(403);
    expect(await settled(tab, "ended")).toMatchObject({ pendingCount: null, boundary: null, actors: [] });
    await shown(tab, null);
    expect(await positions(h)).toEqual(untouched);
    await tab.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);

    // Removed from the project: nothing more is shown, and an old boundary is worth nothing.
    const again = await open("editor");
    const last = await settled(again);
    expect(last.pendingCount).toBe(1);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect(await acknowledge(again, last.boundary!)).toBe(403);
    expect(await settled(again, "ended")).toMatchObject({ pendingCount: null, boundary: null, people: [], actors: [] });
    expect(await positions(h)).toEqual(untouched);
  }, await fixture());
});

// The production region, not an injected test panel, must use the signed-in page's
// connection. A later arrival must not enlarge the displayed review boundary.
it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "mounts option B and reviews only its displayed boundary at $width x $height", async viewport => {
    await studio(["one two", "three four"], async ({ h, rows, open }) => {
      const at = async (page: Page) => { await page.setViewportSize(viewport); };
      const first = await open("editor", "", at);
      await settled(first);
      await first.close();
      const b = await open("owner", "", at);
      await type(h, b, rows[0]!, " seven");
      const a = await open("editor", "", at);
      const { pendingCount } = await settled(a);
      const root = a.locator("#next-contributions");
      const bar = root.locator('[data-cxbar="B"]');
      const control = (name: string) => root.locator(`[data-contribution-control="${name}"]`);
      await bar.waitFor();
      expect(await button(a).getAttribute("aria-expanded")).toBe("true");
      expect(await control("toggle").count()).toBe(0);
      await control("actor:" + h.actors.owner!.principalId).click();
      const navigation = bar.locator(".contributions-panel__navigation [role=status]");
      await expect.poll(() => navigation.innerText()).toMatch(/ · change 1 of \d+$/u);
      await expect.poll(() => a.evaluate(() => {
        const css = CSS as unknown as { highlights: Map<string, Iterable<Range>> };
        return [...(css.highlights.get("vera-contribution") ?? [])].map(range => range.toString());
      })).toContain("seven");
      await control("removed").click();
      await comment(b, h, rows[1]!, "Arrived later");
      expect((await look(a)).pendingCount).toBe(pendingCount! + 1);
      await shown(a, pendingCount! + 1);
      const before = await savedTexts(h);
      await control("review").click();
      await expect.poll(() => root.innerText()).toContain("Marked reviewed. Anything later stays pending.");
      expect(await state(a)).toMatchObject({ status: "ready", pendingCount: 1, kinds: ["comment"] });
      expect(await savedTexts(h)).toEqual(before);
      await shown(a, 1);
      await control("close").click();
      expect(await bar.count()).toBe(0);
      expect(await button(a).getAttribute("aria-expanded")).toBe("false");
      await button(a).click();
      await bar.waitFor();
      expect(await button(a).getAttribute("aria-expanded")).toBe("true");
    }, await fixture());
  });
