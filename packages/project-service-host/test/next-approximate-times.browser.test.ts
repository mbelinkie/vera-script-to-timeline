// #1984: Authoring says when a Research clip's times are approximate, in the Library's open
// clip, on script Footage cards and in Stash. The real host, real Chromium and real cut media.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createResearchClipOccurrenceV2, snapshotResearchCandidateV2, validateScriptDocumentV2,
  type ResearchLoggedCandidateInputV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playerResearchCandidate, researchCandidate, researchId, researchNestedNote, researchNote } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { createPresentationSeed, presentationSeedCatalog } from "./youtube-presentation-seed-fixture.js";

const SENTENCE = "Approximate times. Set In and Out by ear.";
const MARK = "[data-approximate-times]";
const base = researchCandidate();
type Clip = ResearchLoggedCandidateInputV2 & { notes: string };
/** The seed's own clip, whose 500–4500 ms cut really exists, with its times as one kind of logging leaves them. */
const clip = (n: number, notes: string, timingPrecision: "word" | "cue" | "estimated",
  transcript = [500, 4500], exported = [500, 4500]): Clip => ({
  ...structuredClone(base), id: n ? researchId(710100 + n) : base.id, notes, video: { ...base.video, title: notes },
  englishText: notes + " says a full sentence about the harbor at dusk.",
  selection: { ...base.selection, transcriptStartMs: transcript[0]!, transcriptEndMs: transcript[1]!,
    exportStartMs: exported[0]!, exportEndMs: exported[1]!, timingPrecision } });
const cue = clip(0, "Cue", "cue"), estimated = clip(1, "Estimated", "estimated"), word = clip(2, "Word", "word"),
  hand = clip(3, "Hand set", "cue", [1000, 4000]), handEnd = clip(4, "Hand set end", "estimated", [500, 4000]);
const clips = [cue, estimated, word, hand, handEnd];
/** The widest a Stash clip gets: a title that is cut short, and times past the first hour of a long source. */
const long = clip(5, "A long recording of the harbor at dusk with every ferry of the evening", "cue", [6754000, 6766000], [6754000, 6766000]);
const playerBase = playerResearchCandidate();
const player = { ...playerBase, notes: "Player marked", video: { ...playerBase.video, title: "Player marked" } };
const approximate = ["Cue", "Estimated"], exact = ["Word", "Hand set", "Hand set end"];

const occurrence = (n: number, candidate: Clip) =>
  createResearchClipOccurrenceV2({ rowId: researchId(n), payloadId: researchId(n + 1), orderKey: "clip-" + n, candidate });
const PLAYER_ROW = researchId(760900), PLAYER_STASH = researchId(761900);

function script(seed: ScriptDocumentV2): ScriptDocumentV2 {
  const [narration, bound] = seed.activeDraft.blocks;
  if (bound?.type !== "visual_only") throw new Error("Missing the seed's bound footage");
  bound.researchClip = snapshotResearchCandidateV2(cue);
  // As placed by default. The revision choice refuses a clip with its sound on (reported on #1984).
  bound.payload.audioPolicy = "mute";
  // A narrated card and an overlay card, both with the approximate clip.
  const narrated = researchNestedNote(762000), slot = narrated.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing narrated footage");
  for (const payload of [slot.payload, narrated.overlayEvents[0]!.payload]) payload.researchClip = snapshotResearchCandidateV2(cue);
  const closer = narrated.tokens[1]!;
  narrated.primaryVisualSequence!.slots.push({
    id: researchId(762099), kind: "content", version: 1, relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: { blockId: narrated.id, tokenId: closer.id,
      affinity: "before", quotedWord: closer.value, anchorVersion: narrated.version } },
    payload: { kind: "on_camera", presenterChoiceId: null, framing: "wide" },
    playoutPolicy: "match_structural_interval",
  });
  seed.activeDraft.blocks = [narration!, bound, ...clips.slice(1).map((item, i) => occurrence(760100 + i * 10, item)),
    { ...occurrence(760900, word), id: PLAYER_ROW }, narrated];
  const stashed = [...[...clips, long].map((item, i) => occurrence(761100 + i * 10, item)), { ...occurrence(761900, word), id: PLAYER_STASH }];
  const notes = [cue, word, long].map((item, i) => {
    const note = researchNote(763000 + i * 100);
    note.attachedFootage = { clip: occurrence(763050 + i * 100, item) };
    return note;
  });
  // The first and the widest clip left the script, so Stash's From the script view lists them too.
  const gap = { sectionId: null, afterRowId: narration!.id, beforeRowId: bound.id };
  // Footage cards stashed whole from the script stay rows there.
  const rows = [occurrence(764000, cue), occurrence(764100, word)];
  seed.stash = [...stashed, ...notes, ...rows].map((row, i) => ({ id: randomUUID(), rows: [row], supportingItems: [],
    ...([0, 2, 5, 10, 11].includes(i) ? { originalGap: gap } : {}) }));
  seed.stashOutline = [...stashed.map(row => ({ rowId: row.id, kind: "clip" as const, parentRowId: null, sectionId: null })),
    ...notes.map(row => ({ rowId: row.id, kind: "note" as const, parentRowId: null, sectionId: null })),
    ...rows.map(row => ({ rowId: row.id, kind: "row" as const, parentRowId: null, sectionId: null }))];
  const checked = validateScriptDocumentV2(seed);
  if (!checked.valid) throw new Error("Invalid test script: " + JSON.stringify(checked.diagnostics));
  return seed;
}

/** Research revises the cue clip: its words are timed now, so its times are exact. */
const tightened: Clip = { ...structuredClone(cue), version: 4, englishText: "Cue, tightened to its words.",
  selection: { ...cue.selection, transcriptStartMs: 900, transcriptEndMs: 4100, exportStartMs: 900, exportEndMs: 4100, timingPrecision: "word" } };

type Mode = "account" | "enrolled";
/** Signed-in people, or one enrolled person: only an enrolled page may read the Library's media today. */
async function start(mode: Mode) {
  const root = await mkdtemp(join(tmpdir(), "vera-approximate-"));
  try {
    const seed = await createPresentationSeed(root), media = seed.infrastructure.researchMedia!;
    const catalog = presentationSeedCatalog([...clips, player]);
    const h = await accountFixture(false, undefined, { readCurrentClip: () => Promise.resolve(tightened) },
      ...(mode === "enrolled" ? [{ catalog, media: () => media }] as const : [undefined] as const),
      undefined, undefined, undefined, undefined, false, undefined, undefined,
      mode === "enrolled" ? undefined : { researchMedia: media, accountResearchCatalog: () => catalog }, script(seed.document));
    return { h, stop: async () => { try { await h.stop(); } finally { await rm(root, { recursive: true, force: true }); } } };
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}

const shots = process.env.VERA_APPROXIMATE_SHOTS;
async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + ".png") });
}

const sizes = [[1280, 800], [1024, 768]] as const, roles = ["editor", "viewer"] as const;
const views = sizes.flatMap(([width, height]) => roles.map(role => [role, width, height] as const));
let browser: Browser, account: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { [browser, account] = await Promise.all([chromium.launch(), start("account")]); }, 90_000);
afterAll(async () => { await browser?.close(); await account?.stop(); });

/** Exercise the older player-selection shape on saved script and Stash rows. The Library uses the real catalog. */
const withPlayerMarked = (page: Page) => page.addInitScript(({ player, rows }) => {
  type Row = { id: string; researchClip: { video: object } };
  const read = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const reply = await read(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (!reply.ok || !/\/projects\/[^/]+\/document$/u.test(url.pathname) || (init?.method ?? "GET") !== "GET") return reply;
    const body = await reply.json() as { document?: { activeDraft: { blocks: Row[] }; stash?: { rows: Row[] }[] } };
    for (const row of [...body.document?.activeDraft.blocks ?? [], ...(body.document?.stash ?? []).flatMap(bundle => bundle.rows)]) {
      if (rows.includes(row.id)) Object.assign(row.researchClip, { englishText: player.notes, loggedSelection: player.selection,
        video: { ...row.researchClip.video, title: player.video.title } });
    }
    return Response.json(body, { status: reply.status });
  };
}, { player, rows: [PLAYER_ROW, PLAYER_STASH] });
async function open(who: (typeof roles)[number], width: number, height: number, query = "") {
  const { h } = account;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: shots ? 2 : 1 });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage(), errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  await withPlayerMarked(page);
  // Nobody else edits here, and a live redraw would bring back the server's own copy of that clip.
  await page.routeWebSocket(/.*/u, socket => socket.close());
  await page.goto(h.origin + "/next/?project=" + h.projectId + query);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { page, close: async () => { expect(errors).toEqual([]); await context.close(); } };
}

/** The sentence on hover and on keyboard focus, whole and on top, gone with Escape, and always there for a screen reader. */
async function saysItself(page: Page, mark: Locator, name: string) {
  const tip = page.locator("[data-approximate-times-tip]");
  const whole = async () => {
    expect(await tip.count()).toBe(1);
    expect(await tip.innerText()).toBe(SENTENCE);
    expect(await tip.getAttribute("role")).toBe("tooltip");
    // Inside the window, and nothing covers or clips any corner of it.
    expect(await tip.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        [[box.left + 7, box.top + 7], [box.right - 7, box.top + 7], [box.left + 7, box.bottom - 7], [box.right - 7, box.bottom - 7]]
          .every(([x, y]) => node.contains(document.elementFromPoint(x!, y!)));
    })).toBe(true);
  };
  await mark.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  expect(await mark.getAttribute("aria-label")).toBe(SENTENCE);
  await mark.hover();
  await whole();
  await shot(page, name + "-hover");
  // No other note is up at the same time.
  expect(await mark.evaluate(node => { const card = node.closest("[data-z31-footage]");
    return card ? getComputedStyle(card, "::after").display : "none"; })).toBe("none");
  await page.keyboard.press("Escape");
  expect(await tip.count()).toBe(0);
  await page.mouse.move(2, 2);
  // By Tab, from the control before it.
  await mark.evaluate(node => {
    const stops = [...document.querySelectorAll<HTMLElement>("button, input, select, a[href], [tabindex]")]
      .filter(item => item.tabIndex >= 0 && item.getClientRects().length > 0 && !(item as HTMLButtonElement).disabled);
    stops[stops.indexOf(node as HTMLElement) - 1]!.focus();
  });
  await page.keyboard.press("Tab");
  expect(await mark.evaluate(node => node === document.activeElement)).toBe(true);
  await whole();
  await page.keyboard.press("Tab");
  // This mark's tip goes. Only when the next stop is another clip's mark is there one on the page: its own.
  expect(await mark.locator("[data-approximate-times-tip]").count()).toBe(0);
  const onMark = await page.evaluate(selector => document.activeElement!.matches(selector), MARK);
  expect(await tip.count()).toBe(onMark ? 1 : 0);
  if (onMark) expect(await page.locator(MARK + ":focus > [data-approximate-times-tip]").count()).toBe(1);
  // Back to it from out of sight: the page scrolls it into view after it takes focus, and the tip comes along.
  const away = await mark.evaluate(node => {
    for (let box = node.parentElement; box; box = box.parentElement) {
      if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/u.test(getComputedStyle(box).overflowY)) box.scrollTop = box.scrollHeight;
    }
    const at = node.getBoundingClientRect();
    return !node.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2));
  });
  await page.keyboard.press("Shift+Tab");
  expect(await mark.evaluate(node => node === document.activeElement)).toBe(true);
  await page.waitForTimeout(200);
  await whole();
  await page.keyboard.press("Escape");
  return away;
}

/** Every box under `root` with the marks there, then without them: only the empty stretch a mark sits in may differ. */
async function marksMoveNothing(page: Page, root: string) {
  const changed = await page.evaluate(([root, mark]) => {
    const marks = [...document.querySelectorAll<HTMLElement>(root + " " + mark)];
    const stretches = marks.map(node => node.nextElementSibling).filter(node => node && !node.childNodes.length);
    const nodes = [...document.querySelectorAll(root + ", " + root + " *")].filter(node => !node.closest(mark!) && !stretches.includes(node));
    const boxes = () => nodes.map(node => { const box = node.getBoundingClientRect();
      // What a box hides or scrolls counts too.
      return [node.getAttribute("data-df-node"), box.left, box.top, box.width, box.height,
        ...(getComputedStyle(node).overflowX === "visible" ? [] : [node.scrollWidth, node.scrollHeight])].join(" "); });
    const before = boxes();
    for (const node of marks) node.style.setProperty("display", "none", "important");
    const after = boxes();
    for (const node of marks) node.style.removeProperty("display");
    return { marks: marks.length, count: before.length, moved: before.filter((box, i) => box !== after[i]) };
  }, [root, MARK]);
  expect(changed.marks).toBeGreaterThan(0);
  expect(changed.count).toBeGreaterThan(50);
  expect(changed.moved).toEqual([]);
}
/** No mark lies over any words, picture or control beside it. */
const covered = (page: Page, root: string) => page.evaluate(([root, mark]) => [...document.querySelectorAll(root + " " + mark)].flatMap(node => {
  const a = node.getBoundingClientRect(), item = node.closest("[data-sitem], [data-z31-footage]")!, over: string[] = [];
  const hit = (b: DOMRect) => b.width > 0 && a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5;
  const walker = document.createTreeWalker(document.querySelector(root!)!, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (node.contains(text) || !text.textContent!.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    // Text cut short with an ellipsis paints only inside its own box.
    const clip = text.parentElement!.closest("[data-df-node]")!.parentElement!.getBoundingClientRect();
    for (const b of range.getClientRects()) if (hit(new DOMRect(b.x, b.y, Math.min(b.right, Math.max(clip.right, b.left)) - b.x, b.height))) over.push(text.textContent!);
  }
  for (const control of item.querySelectorAll("button, input, [role=img]")) if (control !== node && hit(control.getBoundingClientRect())) over.push(control.outerHTML.slice(0, 80));
  return over;
}), [root, MARK]);

describe.each(views)("for a signed-in %s at %i x %i", (role, width, height) => {
  it("marks only the script's approximate Footage cards, and says why", async () => {
    const { page, close } = await open(role, width, height);
    const name = `script-${role}-${width}`;
    const cards = page.locator("#z20-script [data-z31-footage]");
    await expect.poll(() => cards.count()).toBe(8);
    const seen = await cards.evaluateAll((nodes, mark) => nodes.map(node => [node.getAttribute("data-z31-kind"),
      node.querySelector("[data-df-node='0.1.1.0']")!.textContent.replace(/^“| says a full.*$/gu, "").replace(/”$/u, ""),
      node.querySelectorAll(mark).length, node.getAttribute("aria-label")!.includes("Approximate times. Set In and Out by ear.")]), MARK);
    expect(seen).toEqual([...clips.map(({ notes }) => ["visual_only", notes, Number(approximate.includes(notes)), approximate.includes(notes)]),
      ["visual_only", "Player marked", 0, false], ["primary", "Cue", 1, true], ["overlay", "Cue", 1, true]]);
    expect(await page.getByRole("img", { name: SENTENCE, exact: true, includeHidden: true }).count()).toBe(4);
    await shot(page, name);
    await marksMoveNothing(page, "#z20-script");
    expect(await covered(page, "#z20-script")).toEqual([]);
    const away = [];
    for (const at of [0, 2]) away.push(await saysItself(page, page.locator("#z20-script " + MARK).nth(at), name + "-" + at));
    expect(away).toContain(true);
    await close();
  }, 60_000);

  it("says it in the open Library clip, and only for approximate times", async () => {
    const { page, close } = await open(role, width, height);
    const list = page.locator("[data-z41-card]"), dialog = page.getByRole("dialog", { name: "Clip player" });
    await expect.poll(() => list.count()).toBe(clips.length + 1);
    const byHand = page.locator(`[data-z41-card="${player.id}"]`);
    expect(await byHand.innerText()).toContain("Player marked");
    expect(await byHand.getAttribute("aria-label")).not.toContain(SENTENCE);
    expect(await byHand.getAttribute("data-z55-preview")).toBeNull();
    for (const name of [...approximate, ...exact]) {
      await page.locator(`[data-z41-title="${name}"] [data-ftitle]`).click();
      await dialog.waitFor();
      expect(await dialog.locator(".z55-header > span").innerText()).toBe(name);
      const says = approximate.includes(name);
      expect((await dialog.innerText()).includes(SENTENCE), name).toBe(says);
      // The dialog takes focus as it opens, so a screen reader hears its description.
      expect(await dialog.evaluate(node => [node === document.activeElement,
        document.getElementById(node.getAttribute("aria-describedby") ?? "none")?.textContent ?? null])).toEqual([true, says ? SENTENCE : null]);
      if (says) expect(await dialog.getByText(SENTENCE).evaluate(node => { const box = node.getBoundingClientRect(), own = node.closest(".z55-player")!.getBoundingClientRect();
        return node.scrollWidth <= node.clientWidth + 1 && box.top >= own.top && box.bottom <= own.bottom && box.right <= own.right; })).toBe(true);
      if (name === "Cue") await shot(page, `library-${role}-${width}`);
      await dialog.getByRole("button", { name: "Close the clip player" }).click();
    }
    await close();
  }, 60_000);

  it(role === "viewer" ? "marks the same clips in a Stash they can only read" : "marks only Stash's approximate clips, and says why", async () => {
    const { page, close } = await open(role, width, height, "&panel=stash");
    if (role === "viewer") {
      // #2229: a Viewer reads Stash, with the marks an editor sees and nothing to act on.
      const stash = page.locator('[data-df-family="z44-stash"][data-cmt-stash]');
      await expect.poll(() => stash.locator("[data-sitem]").count()).toBe(12);
      expect(await stash.locator("[data-sitem] " + MARK).count()).toBe(6);
      expect(await stash.locator("[data-more], [data-done]").count()).toBe(0);
      await close();
      return;
    }
    const items = page.locator('[data-df-family="z44-stash"] [data-sitem]');
    await expect.poll(() => items.count()).toBe(12);
    // Each saved clip, the clip attached to each note, then Footage cards stashed whole from the script.
    expect(await items.evaluateAll((nodes, mark) => nodes.map(node => [node.getAttribute("data-kind"),
      node.querySelector("[data-clipopen] > [data-df-node$='.1'] > :first-child, [data-foottitle] > :first-child")?.textContent ?? "stashed row", node.querySelectorAll(mark).length]), MARK))
      .toEqual([...[...clips, long].map(({ notes }) => ["clip", notes, Number([...approximate, long.notes].includes(notes))]), ["clip", "Player marked", 0],
        ["note", "Cue", 1], ["note", "Word", 0], ["note", long.notes, 1],
        ["row", "stashed row", 1], ["row", "stashed row", 0]]);
    await shot(page, `stash-${role}-${width}`);
    await marksMoveNothing(page, "[data-df-family='z44-stash'][data-cmt-stash]");
    expect(await covered(page, "[data-df-family='z44-stash'][data-cmt-stash]")).toEqual([]);
    const marks = page.locator("[data-sitem] " + MARK);
    for (const at of [0, 4, 5]) await saysItself(page, marks.nth(at), `stash-${role}-${width}-${at}`);
    // The clips that came from the script, in Stash's other view.
    await page.goto(page.url() + "&stash-view=script");
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const from = '[data-df-family="z68-extras"][data-cmt-stash]';
    expect(await page.locator(from + " [data-sitem]").evaluateAll((nodes, mark) => nodes.map(node =>
      [node.textContent.includes("Word"), node.querySelectorAll(mark).length]), MARK)).toEqual([[false, 1], [true, 0], [false, 1], [false, 1], [true, 0]]);
    await marksMoveNothing(page, from);
    expect(await covered(page, from)).toEqual([]);
    await saysItself(page, page.locator(from + " " + MARK).first(), `stash-from-script-${role}-${width}`);
    await close();
  }, 60_000);
});

async function tipBesideMark(mark: Locator, width: number) {
  const tip = mark.locator("[data-approximate-times-tip]");
  await tip.waitFor();
  const [m, t] = [(await mark.boundingBox())!, (await tip.boundingBox())!];
  // Its left edge is the mark's, moved in only as far as the window needs.
  expect(Math.abs(t.x - Math.max(8, Math.min(m.x, width - t.width - 8)))).toBeLessThanOrEqual(1);
  expect(Math.min(Math.abs(t.y - (m.y + m.height + 3)), Math.abs(t.y + t.height + 3 - m.y))).toBeLessThanOrEqual(1);
}

it("keeps the approximate tooltip beside footage sharing a desktop row with a Wide placeholder", async () => {
  const { page, close } = await open("editor", 1280, 800);
  try {
    const row = page.locator("#z20-script [data-rowband]").filter({
      has: page.locator('[data-z30-framing="wide"] [data-view-thumbnail="design"]:empty'),
    }).filter({ has: page.locator(MARK) });
    await expect.poll(() => row.count()).toBe(1);
    const mark = row.locator('[data-z31-kind="primary"] ' + MARK);
    await mark.hover();
    await tipBesideMark(mark, 1280);
    await page.mouse.move(2, 2);
    await mark.focus();
    await tipBesideMark(mark, 1280);
    await page.keyboard.press("Escape");
    await mark.locator("[data-approximate-times-tip]").waitFor({ state: "detached" });
  } finally {
    await close();
  }
}, 60_000);

it.each(sizes)("#2228: keeps the sentence beside its mark at every text size, at %i x %i", async (width, height) => {
  const { page, close } = await open("editor", width, height, "&panel=stash");
  const slide = async (selector: string, key: string) => {
    await page.locator("[data-vs-btn]").click();
    await page.locator(selector).press(key);
    await page.keyboard.press("Escape");
    await page.locator("[data-r33view-pop]").waitFor({ state: "detached" });
  };
  const beside = async (mark: Locator) => {
    await mark.scrollIntoViewIfNeeded();
    await mark.focus();
    await tipBesideMark(mark, width);
    await page.keyboard.press("Escape");
    await mark.locator("[data-approximate-times-tip]").waitFor({ state: "detached" });
  };
  for (const key of ["Home", "End"]) {
    await slide("[data-topaa]", key);
    await beside(page.locator("#z20-script " + MARK).first());
    await beside(page.locator("[data-sitem] " + MARK).first());
  }
  await close();
}, 60_000);

describe("the clip still works, and only the writer's own choice of a newer version clears the mark", () => {
  it("plays, trims and places an approximate Library clip", async () => {
    const { h, stop } = await start("enrolled");
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
      await page.goto(`${h.origin}/next/?project=${h.projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await page.locator('[data-z41-title="Cue"] [data-ftitle]').click();
      const dialog = page.getByRole("dialog", { name: "Clip player" });
      await expect.poll(() => dialog.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
      expect(await dialog.innerText()).toContain(SENTENCE);
      await shot(page, "library-enrolled-1280");
      await dialog.getByRole("slider", { name: "Trim in" }).press("ArrowRight");
      await expect.poll(() => dialog.getAttribute("data-z55-start-frame")).toBe("1");
      await expect.poll(() => dialog.getByRole("button", { name: "▶ Play" }).isEnabled(), { timeout: 20_000 }).toBe(true);
      await dialog.getByRole("button", { name: "▶ Play" }).click();
      await expect.poll(async () => Number(await dialog.getAttribute("data-z55-frame")), { timeout: 20_000 }).toBeGreaterThan(1);
      // Trimming by ear is this writer's own use of the clip; Research's times are still approximate.
      expect(await dialog.innerText()).toContain(SENTENCE);
      await dialog.getByRole("button", { name: "Close the clip player" }).click();
      // Dragged by the mark, the card's picture keeps the mark's look and never prints the sentence.
      const handle = page.locator("#z20-script " + MARK).first(), look = (node: Element) => getComputedStyle(node).backgroundColor;
      await handle.hover();
      const color = await handle.evaluate(look), box = (await handle.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(box.x + 30, box.y + 30, { steps: 4 });
      const ghost = page.locator("[data-z53-ghost]");
      expect(await ghost.textContent()).not.toContain(SENTENCE);
      expect(await ghost.locator(".approximate-times").evaluate(look)).toBe(color);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await expect.poll(() => ghost.count()).toBe(0);
      const before = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks;
      const cards = page.locator("#z20-script [data-z31-footage]"), marks = page.locator("#z20-script " + MARK);
      const [cardCount, markCount] = [await cards.count(), await marks.count()];
      const from = (await page.locator('[data-z41-title="Cue"] [data-ftitle]').boundingBox())!;
      const row = (await page.locator(`[data-rowband="${before[0]!.id}"] [data-rowid]`).boundingBox())!;
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(row.x + 80, row.y + 40, { steps: 8 });
      await page.mouse.move(row.x + row.width / 2, row.y + 20, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => cards.count(), { timeout: 15_000 }).toBe(cardCount + 1);
      expect(await marks.count()).toBe(markCount + 1);
      await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks).not.toEqual(before);
    } finally { await context.close(); await stop(); }
  }, 120_000);

  it("keeps the mark through Keep and a reload, and drops it from just the clip that takes the newer version", async () => {
    const { h, stop } = await start("account");
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      await context.addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      const load = async (query = "") => {
        await page.goto(h.origin + "/next/?project=" + h.projectId + query);
        await page.locator('#next-frame[data-state="ready"]').waitFor();
      };
      const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
      const choose = async (occurrenceId: string, choice: "keep" | "update") => {
        const response = await fetch(`${h.origin}/v1/projects/${h.projectId}/research-choices/choice`, { method: "POST",
          headers: { Authorization: h.bearers.editor!, "Content-Type": "application/json" },
          body: JSON.stringify({ choice, occurrenceId, researchProjectId: cue.projectId, clipId: cue.id, expectedRevision: (await saved()).revision,
            expectedClipVersion: 3, expectedLatestVersion: 4, ...(choice === "update" ? { clientMutationId: randomUUID() } : {}) }) });
        expect(response.status, await response.clone().text()).toBe(200);
      };
      const { document } = await saved(), placed = document.activeDraft.blocks[1]!, stashed = document.stash![0]!.rows[0];
      const card = page.locator(`#z20-script [data-z31-row="${placed.id}"]`), item = page.locator(`[data-sitem="${stashed.id}"]`);
      const marks = page.locator("#z20-script " + MARK), stashMarks = page.locator("[data-sitem] " + MARK);
      await load("&panel=stash");
      // Research has tightened the clip already. Nothing the writer placed changes for that.
      expect([await card.locator(MARK).count(), await marks.count(), await item.locator(MARK).count(), await stashMarks.count()]).toEqual([1, 4, 1, 6]);
      await choose(placed.id, "keep");
      await load("&panel=stash");
      expect([await card.locator(MARK).count(), await marks.count()]).toEqual([1, 4]);
      await choose(placed.id, "update");
      await load("&panel=stash");
      expect([await card.locator(MARK).count(), await marks.count(), await item.locator(MARK).count(), await stashMarks.count()]).toEqual([0, 3, 1, 6]);
      expect(await card.getAttribute("aria-label")).not.toContain(SENTENCE);
      await choose(stashed.id, "update");
      await load("&panel=stash");
      expect([await marks.count(), await item.locator(MARK).count(), await stashMarks.count()]).toEqual([3, 0, 5]);
    } finally { await context.close(); await stop(); }
  }, 120_000);
});
