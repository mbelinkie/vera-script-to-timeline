import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright";
import { ProjectCommentService } from "@vera/project-documents";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { INTER_FACES, createInterFaceCache } from "../src/next-font.js";
import { accountFixture } from "./account-fixture.js";

/** TL1278 Comment types r2 against the real /next/ page: the design's own script, threads and times. */
export const SIZES = { "1280x800": { width: 1280, height: 800 }, "1024x768": { width: 1024, height: 768 } } as const;
export type Size = keyof typeof SIZES;
// A Tuesday noon in New York that leaves every sample time inside its week.
const NOW = new Date("2026-12-08T17:00:00Z");
const DAY: Record<string, number> = { Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6, Mon: 7, Tue: 8 };
const at = (label: string) => {
  const [day, time] = label.split(" ") as [string, string];
  return new Date(`2026-12-0${DAY[day]!}T${time}:00-05:00`).toISOString();
};

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Who = "owner" | "editor" | "researcher" | "viewer";
export type Message = { who: Who; at: string; body: string; edited?: { at: string; body: string } };
type Thread = { key: string; type?: "citation" | "productionNote"; row: string; quote: string; messages: Message[]; resolvedAt?: string };

// The approved file's ROWS. The words after "|" are cut from the script later, so their threads go stale.
const ROWS: Record<string, string> = {
  s01: "When the harbor bell sounded just after dawn, the old ferry terminal seemed to wake before anyone arrived. Its painted doors had swollen slightly in the damp, and the caretaker leaned on them twice before they gave.",
  s02: "The terminal was built in 1931, when the ferry still carried the mail across the channel every morning.| every ferry since 1950",
  s03: "Each winter the caretaker took down the timetable, laid a clean sheet beside it and copied each route by hand, leaving room between them for changes nobody had announced yet.",
  s04: "The bench by the west door faced the room rather than the water, so whoever waited there watched the clock instead of the tide.| under the glass roof",
  s05: "By the time the first ferry pulled in, the lights were on and the kettle was warm.| the stove was lit",
};
// Its SEED, in the same order. Mira is the signed-in Editor; Dana is the Viewer.
export const THREADS: Thread[] = [
  { key: "t1", row: "s01", quote: "Its painted doors had swollen slightly in the damp,", messages: [
    { who: "viewer", at: "Tue 09:02", body: "Do we have a shot of the doors?",
      edited: { at: "Tue 09:10", body: "Do we have a shot of the doors? Otherwise this line is doing all the work." } }] },
  { key: "t2", type: "citation", row: "s02", quote: "built in 1931,", messages: [
    { who: "owner", at: "Mon 11:40", body: "Harbor Authority, Annual Report 1932, p. 14. The terminal opened to passengers on 3 May 1931." }] },
  { key: "t3", type: "productionNote", row: "s02", quote: "The terminal was built", messages: [
    { who: "owner", at: "Mon 12:05", body: "Lower third “Built 1931” for the whole line." }] },
  { key: "t4", row: "s03", quote: "copied each route by hand,", messages: [
    { who: "owner", at: "Mon 14:12", body: "“Copied” undersells it. She rewrites the routes and leaves room between them." },
    { who: "owner", at: "Mon 14:30", body: "Agreed. @mira could it say she wrote each route out by hand?" },
    { who: "editor", at: "Mon 15:02", body: "Leaving this open until Wren hears it.",
      edited: { at: "Mon 15:20", body: "Leaving this open until @wren hears it read back." } }] },
  { key: "t5", type: "citation", row: "s03", quote: "copied each route by hand,", messages: [
    { who: "editor", at: "Mon 16:40", body: "Interview with the caretaker, recorded 12 Aug, 04:10–04:52 (in Research)." }] },
  { key: "t6", type: "productionNote", row: "s04", quote: "watched the clock instead of the tide.", messages: [
    { who: "editor", at: "Tue 10:15", body: "Record a clean clock tick for this line. @dana can we book the terminal for Thursday?" },
    { who: "viewer", at: "Tue 11:02", body: "Thursday morning works. I’ve asked the terminal manager." }] },
  { key: "t8", type: "citation", row: "s05", quote: "the kettle was warm.", resolvedAt: "Sun 10:04", messages: [
    { who: "viewer", at: "Sat 15:30", body: "Caretaker’s logbook, entry for 14 Jan 1987. The scan is in Research." }] },
  { key: "t10", row: "s05", quote: "the stove was lit", messages: [
    { who: "viewer", at: "Thu 13:05", body: "Was it a stove or a kettle? The logbook says kettle." }] },
  { key: "t11", type: "citation", row: "s02", quote: "every ferry since 1950", messages: [
    { who: "owner", at: "Thu 09:40", body: "Ferry register 1950–1999, Maritime Museum archive, box 12." }] },
  { key: "t12", type: "productionNote", row: "s04", quote: "under the glass roof", messages: [
    { who: "editor", at: "Wed 17:20", body: "Wide shot of the roof from the gallery before this line." }] },
];

export type SavedView = { commentRevision: number; documentRevision: number; threads: { id: string; type: string; resolved: boolean;
  history: { kind: string; actorId: string }[];
  attachment: { status: string }; messages: { id: string; actorId: string; body: string; postedAt?: string; versions?: { body: string }[] }[] }[] };

export async function commentDesignFixture() {
  const h = await accountFixture();
  await h.addResearcher();
  const service = new ProjectCommentService(h.pool, h.auth);
  const template = h.document.activeDraft.blocks[0] as NarrationBlockV2;
  const rows: Record<string, NarrationBlockV2> = {};
  for (const [index, [key, text]] of Object.entries(ROWS).entries()) {
    const row = structuredClone(template);
    // Every row keeps the fixture's one visual, under its own identities.
    const sequence = row.primaryVisualSequence!, slot = sequence.slots[0]!;
    sequence.id = randomUUID(); slot.id = randomUUID();
    if (slot.kind === "content" && slot.payload.kind === "visual") slot.payload.payloadId = randomUUID();
    let offset = 0;
    const whole = text.replace("|", "");
    Object.assign(row, { id: randomUUID(), orderKey: "a" + index, text: whole, tokens: whole.split(" ").map(value => {
      const token = { id: randomUUID(), value, startOffset: offset, endOffset: offset + value.length };
      offset += value.length + 1;
      return token;
    }) });
    rows[key] = row;
  }
  const document = structuredClone(h.document);
  document.activeDraft.blocks = Object.values(rows);
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
  const commentPath = "/authoring/projects/" + h.projectId + "/comments";
  const read = async (who: Who = "owner") => await (await h.request(commentPath, who)).json() as SavedView;
  /** One operation through the real account API, as that person. */
  const post = async (who: Who, operation: Record<string, unknown>, expected?: number) =>
    await h.request(commentPath + "/operations", who, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedCommentRevision: expected ?? (await read()).commentRevision, clientMutationId: randomUUID(), operation }) });
  const threads: Record<string, string> = {}, messages: Record<string, string[]> = {};
  const times: [number, string][] = [];
  let revision = 0;
  const apply = async (who: Who, when: string, operation: Record<string, unknown>) => {
    const receipt = await service.applyOperation(h.projectId, h.actors[who]!, {
      expectedCommentRevision: revision, clientMutationId: randomUUID(), operation });
    revision = receipt.commentRevision;
    times.push([revision, at(when)]);
  };
  for (const thread of THREADS) {
    const row = rows[thread.row]!, start = row.text.indexOf(thread.quote), end = start + thread.quote.length;
    const tokens = row.tokens.filter(token => token.startOffset >= start && token.endOffset <= end);
    const threadId = threads[thread.key] = randomUUID();
    messages[thread.key] = [];
    for (const [index, message] of thread.messages.entries()) {
      const messageId = randomUUID();
      messages[thread.key]!.push(messageId);
      const common = { threadId, messageId, body: message.body, mentionActorIds: [] };
      await apply(message.who, message.at, index ? { kind: "reply", ...common } : { kind: "create", ...common,
        ...(thread.type && { type: thread.type }),
        anchor: { kind: "text", blockId: row.id, startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id } });
    }
    for (const [index, message] of thread.messages.entries()) {
      if (message.edited) await apply(message.who, message.edited.at, { kind: "edit", threadId, messageId: messages[thread.key]![index]!,
        body: message.edited.body, mentionActorIds: [] });
    }
    if (thread.resolvedAt) await apply("owner", thread.resolvedAt, { kind: "resolve", threadId });
  }
  // Only this disposable database backdates its events, to show the design's sample times.
  await h.db.exec("ALTER TABLE stt_comment_events DISABLE TRIGGER USER");
  for (const [position, when] of times) {
    await h.db.query("UPDATE stt_comment_events SET created_at=$1 WHERE comment_revision=$2", [when, position]);
  }
  await h.db.exec("ALTER TABLE stt_comment_events ENABLE TRIGGER USER");
  const edited = structuredClone(document);
  for (const [index, text] of Object.values(ROWS).entries()) {
    const row = edited.activeDraft.blocks[index] as NarrationBlockV2, keep = text.split("|")[0]!;
    if (keep === row.text) continue;
    row.text = keep;
    row.tokens = row.tokens.filter(token => token.endOffset <= keep.length);
    row.version++;
  }
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 1, clientMutationId: randomUUID(), document: edited });

  const open = async (browser: Browser, who: Who, size: Size = "1280x800", panel = "&panel=comments") => {
    const context = await browser.newContext({ viewport: SIZES[size], timezoneId: "America/New_York", locale: "en-US", reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    await page.clock.setFixedTime(NOW);
    await page.goto(h.origin + "/next/?project=" + h.projectId + panel);
    await ready(page);
    return page;
  };
  return { h, service, rows, threads, messages, read, post, open, commentPath };
}
export type DesignFixture = Awaited<ReturnType<typeof commentDesignFixture>>;
export type { Fixture };

export const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
/** Orphaned and Resolved start closed; opening one redraws the list. */
export async function openGroups(page: Page) {
  const closed = page.locator('[data-cmt-grp][aria-expanded="false"]');
  while (await closed.count()) await closed.first().click();
}
export async function openThread(page: Page, threadId: string) {
  const item = page.locator(`[data-cmt-item="${threadId}"]`);
  if (!await item.count()) await openGroups(page);
  await item.click();
  const panel = page.locator(`[data-cmt-panel="${threadId}"]`);
  await panel.waitFor();
  return panel;
}

type Reference = { designs: { id: string; entries: { default: string } }[]; runtime: Record<string, { path: string }> };
const FONT_CSS = new URL("../browser/next/font.css", import.meta.url), FONT_ORIGIN = "https://fonts.invalid/";
const interFace = createInterFaceCache(() => readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url)));
/** The approved file, hash-checked and unedited, with the repository's locked React and the app's own Inter.
 * The file only names Inter, so without this a machine that has none installed draws it in another font. */
export async function approvedDesign(browser: Browser) {
  const root = new URL("../../../", import.meta.url);
  const { stageDesign } = await import(new URL("scripts/visual-fidelity.mjs", root).href) as {
    stageDesign: (design: unknown, options: { stagingRoot: string }) => Promise<string>;
  };
  const references = JSON.parse(await readFile(new URL("design/fidelity/references.json", root), "utf8")) as Reference;
  const design = references.designs.find(item => item.id === "tl1278-comment-types-r2")!;
  const directory = await mkdtemp(join(tmpdir(), "vera-tl1278-"));
  const folder = await stageDesign(design, { stagingRoot: directory });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1400 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  await page.route(/^https:/u, async route => {
    const face = INTER_FACES.find(item => route.request().url() === `${FONT_ORIGIN}${item.name}.ttf`);
    if (face) {
      return await route.fulfill({ contentType: "font/ttf", headers: { "access-control-allow-origin": "*" },
        body: Buffer.from(await interFace(face.index)) });
    }
    const runtime = references.runtime[route.request().url()];
    if (!runtime) return await route.abort();
    await route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" },
      body: await readFile(new URL(runtime.path, root)) });
  });
  await page.goto(pathToFileURL(join(folder, design.entries.default)).href);
  await page.getByRole("button", { name: "1280 × 800" }).waitFor();
  await page.addStyleTag({ content: (await readFile(FONT_CSS, "utf8")).replaceAll("./fonts/", FONT_ORIGIN) });
  // Load every face now: a scene is measured without waiting for one it uses first.
  const loaded = await page.evaluate(async () => {
    const faces = [...document.fonts].filter(face => face.family.replaceAll('"', "") === "Inter");
    await Promise.all(faces.map(face => face.load()));
    return faces.filter(face => face.status === "loaded").length;
  });
  if (loaded !== INTER_FACES.length) throw new Error(`The design has ${loaded} of ${INTER_FACES.length} Inter faces`);
  return {
    page,
    scene: async (name: string, size: Size, role = "Editor") => {
      await page.getByRole("button", { name: size.replace("x", " × ") }).click();
      await page.getByRole("button", { name: role, exact: true }).first().click();
      await page.getByRole("button", { name, exact: true }).click();
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
      await page.mouse.move(0, 0);
      // The design moves focus after 110 ms; let it, then take it away again.
      await page.waitForTimeout(180);
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    },
    close: async () => { await page.close(); await rm(directory, { recursive: true, force: true }); },
  };
}

const PROPERTIES = ["display", "color", "background-color", "font-family", "font-size", "font-weight", "font-style", "line-height",
  "letter-spacing", "text-transform", "text-align", "text-decoration-line", "text-decoration-style", "text-underline-offset", "white-space",
  "padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-bottom", "margin-left", "margin-right",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-color", "border-left-color", "border-top-style", "border-left-style",
  "border-top-left-radius", "border-bottom-right-radius", "cursor", "opacity", "column-gap", "row-gap", "min-height", "box-shadow"];
export const MARK_PROPERTIES = ["background-color", "background-image", "box-shadow", "padding-bottom", "cursor"];

export type Look = { styles: Record<string, string>; box: [number, number]; text: string } | null;
export async function look(page: Page, selector: string, properties = PROPERTIES): Promise<Look> {
  return await page.evaluate(({ selector, properties }) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (!node) return null;
    const computed = getComputedStyle(node), box = node.getBoundingClientRect(), styles: Record<string, string> = {};
    for (const property of properties) {
      let value = computed.getPropertyValue(property);
      if (property === "font-family") value = value.split(",")[0]!.replaceAll('"', "");
      // A colour or style on an edge of no width is not drawn.
      const edge = /^border-(top|left)-(?:color|style)$/u.exec(property)?.[1];
      if (edge && computed.getPropertyValue(`border-${edge}-width`) === "0px") value = "none";
      styles[property] = value;
    }
    return { styles, box: [Math.round(box.width * 1000) / 1000, Math.round(box.height * 1000) / 1000] as [number, number], text: node.innerText ?? "" };
  }, { selector, properties });
}

/** Every difference between the approved element and the app's, or [] when they match. */
export function differences(design: Look, app: Look, { text = true, box = true } = {}): string[] {
  if (!design || !app) return [`${design ? "" : "design "}${app ? "" : "app "}element missing`];
  const found = Object.keys(design.styles).filter(key => design.styles[key] !== app.styles[key])
    .map(key => `${key}: ${design.styles[key]} → ${app.styles[key]}`);
  if (text && design.text !== app.text) found.push(`text: ${design.text} → ${app.text}`);
  if (box && design.box.join() !== app.box.join()) found.push(`box: ${design.box.join("×")} → ${app.box.join("×")}`);
  return found;
}

/** Select saved words and choose Add comment, as a reader does. */
export async function selectWords(page: Page, rowId: string, quote: string) {
  const prose = page.locator(`[data-prose="${rowId}"]`);
  await prose.scrollIntoViewIfNeeded();
  const button = page.locator('[data-cmt-selbtn="comment"]');
  // Scrolling closes the toolbar, and that event can arrive after the selection on a busy machine.
  for (let attempt = 0; attempt < 5; attempt++) {
    await prose.evaluate((element, words) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes: [Text, number][] = [];
      let text = "";
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) { nodes.push([node, text.length]); text += node.data; }
      const start = text.indexOf(words), end = start + words.length;
      const point = (offset: number, last: boolean): [Text, number] => {
        const [node, from] = nodes.find(([item, at]) => last ? offset > at && offset <= at + item.length : offset >= at && offset < at + item.length)!;
        return [node, offset - from];
      };
      document.getSelection()!.setBaseAndExtent(...point(start, false), ...point(end, true));
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, quote);
    if (await button.click({ timeout: 2_000 }).then(() => true, () => false)) break;
  }
  await page.locator('[data-cmt-panel="new"]').waitFor();
}
