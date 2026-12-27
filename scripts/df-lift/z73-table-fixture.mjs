/* global globalThis, DataTransfer, ClipboardEvent */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z68FixtureDocument } from "./z68-extras-fixture.mjs";
import { tableAction } from "../../packages/project-service-host/browser/next/z73-table-model.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { selectText } from "./select-text.mjs";

export const title = "Eurovision 2024 Top 10 Voting Split";
export const range = "the jury and the public disagreed wildly about almost everyone";
export const prose = "Look at the top ten, and " + range + " on the list.";
// Synthetic values copied from the approved reference, used only in disposable test projects.
export const tableData = [
  ["PLACE", "COUNTRY", "TOTAL", "JURY", "TELEVOTE"],
  ["1", "Switzerland", "591", "365", "226"],
  ["2", "Croatia", "547", "210", "337"],
  ["3", "Ukraine", "453", "146", "307"],
  ["4", "France", "445", "218", "227"],
  ["5", "Israel", "375", "52", "323"],
  ["6", "Ireland", "278", "142", "136"],
  ["7", "Italy", "268", "164", "104"],
  ["8", "Armenia", "183", "101", "82"],
  ["9", "Sweden", "174", "125", "49"],
  ["10", "Portugal", "152", "139", "13"]
];
const grouped = [
  ["PLACE", "COUNTRY", "POINTS"],
  ["1", "Switzerland", "591"],
  ["2", "Croatia", "547"],
  ["3", "Ukraine", "453"],
  ["4", "France", "445"],
  ["5", "Israel", "375"],
  ["6", "Ireland", "278"],
  ["7", "Italy", "268"],
  ["8", "Armenia", "183"],
  ["9", "Sweden", "174"],
  ["10", "Portugal", "152"],
  ["11", "Greece", "126"],
  ["12", "Germany", "117"],
  ["13", "Luxembourg", "103"],
  ["14", "Lithuania", "90"],
  ["15", "Cyprus", "78"],
  ["16", "Latvia", "64"],
  ["17", "Serbia", "54"],
  ["18", "United Kingdom", "46"],
  ["19", "Finland", "38"],
  ["20", "Estonia", "37"],
  ["21", "Georgia", "34"],
  ["22", "Spain", "30"],
  ["23", "Slovenia", "27"],
  ["24", "Austria", "24"],
  ["25", "Norway", "16"]
];
const tooBig = Array.from({ length: 31 }, (_, i) => Array.from({ length: 7 }, (_, j) => "Cell " + i + "-" + j));
const tsv = rows => rows.map(row => row.join("\t")).join("\n");
const panel = "[data-z73-panel]";
export const key = name => panel + ' [data-z73-key="' + name + '"]';
export const card = "[data-z73-row]";
export const states = ["main", "paste", "saved", "edit", "groups", "refuse", "expanded", "pick", "unticked"];

export function fixtureRow(document) {
  const row = document.activeDraft.blocks.find(row => row.type === "narration" && row.text === prose);
  assert.ok(row, "synthetic Table narration is present");
  return row;
}

export function tableDocument(schema, variant = "new") {
  const document = z68FixtureDocument();
  document.title = "Eurovision voting split";
  document.stash = [];
  document.stashOutline = [];
  document.stashGroups = [];
  const [section, first, row, , third] = document.activeDraft.blocks;
  section.title = "The jury vote";
  const replace = (block, text) => {
    block.text = text;
    block.tokens = [...text.matchAll(/\S+/gu)].map(match => ({
      id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
    }));
  };
  replace(first, "Switzerland won with 591 points. But that one number hides a real fight between two very different sets of voters.");
  replace(row, prose);
  replace(third, "Israel took 323 points from the public and only 52 from the juries. Croatia won the televote outright.");
  document.activeDraft.blocks = [section, first, row, third];
  if (variant !== "new") {
    const start = prose.indexOf(range);
    const snapshot = captureSelection(document, { rowId: row.id, text: row.text, selection: { start, end: start + range.length } });
    const word = row.tokens.find(token => token.value === "public");
    const values = { ...structuredClone(schema.defaults), title, tableData: structuredClone(tableData),
      highlightRows: variant === "unticked" ? [] : variant === "placed" ? [2] : [2, 5],
      ...(variant === "placed" ? {} : { highlightWord: { blockId: row.id, tokenId: word.id, quotedWord: word.value, affinity: "before", anchorVersion: row.version } }) };
    const placed = tableAction(document, { type: "place", draftId: document.activeDraft.id, snapshot, values }, schema, randomUUID);
    assert.equal(placed.ok, true, placed.message);
    document.activeDraft.blocks[2] = placed.command.row;
  }
  return document;
}

async function request(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}

async function provision(page, { baseProjectId }, variant) {
  const schema = await page.evaluate(async () => (await import("/ev24-table-schema.js")).default);
  const document = tableDocument(schema, variant);
  assert.notEqual(document.projectId, baseProjectId);
  const created = await request(page, "/authoring/projects", "POST", { projectId: document.projectId,
    title: document.title, clientRequestId: randomUUID(), document });
  const readSaved = () => request(page, "/authoring/projects/" + document.projectId + "/document");
  const saved = await readSaved();
  assert.equal(created.project?.projectId, document.projectId);
  assert.equal(created.duplicateDelivery, false);
  assert.deepEqual(saved.document, document);
  assert.equal(saved.revision, created.documentRevision);
  assert.equal(saved.digest, created.documentDigest);
  return { projectId: document.projectId, saved, readSaved };
}
export const provisionNew = (page, options) => provision(page, options, "new");
export const provisionSaved = (page, options) => provision(page, options, "saved");
export const provisionPlaced = (page, options) => provision(page, options, "placed");
export const provisionUnticked = (page, options) => provision(page, options, "unticked");

/** A real paste event with spreadsheet text, as ⌘V in the paste area delivers it. */
export const pasteInto = (page, text) => page.locator(key("paste-here")).evaluate((zone, text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  zone.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, text);

export async function openMenu(page, row) {
  const start = row.text.indexOf(range);
  assert.ok(start >= 0);
  await selectText(page, page.locator('[data-prose="' + row.id + '"]'), start, start + range.length);
  await page.locator('[data-cmt-selbar] [data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-action="select:graphic"]').click();
  await page.locator("[data-z73-graphic-menu]").waitFor();
  assert.equal(await page.locator('[data-z51-action="select:table"]').isEnabled(), true);
}

export async function prepareState(page, state, saved) {
  const row = fixtureRow(saved.document);
  if (["main", "paste", "groups", "refuse"].includes(state)) {
    await openMenu(page, row);
    if (state === "main") { await page.locator('[data-z51-action="select:table"]').focus(); return; }
    await page.locator('[data-z51-action="select:table"]').click();
    await page.locator(panel).waitFor();
    await page.locator(key("title")).fill(state === "groups" ? "Eurovision 2024 Grand Final" : state === "refuse" ? "Every finalist, Eurovision 2024" : title);
    await pasteInto(page, tsv(state === "groups" ? grouped : state === "refuse" ? tooBig : tableData));
    if (state === "paste") await page.locator(key("row-2")).check();
    if (state === "groups") for (const row of ["row-1", "row-18"]) await page.locator(key(row)).check();
  } else {
    await page.locator(card).waitFor();
    if (state === "saved") return;
    await page.locator("[data-z73-edit]").click();
    await page.locator(panel).waitFor();
    if (state === "expanded") await page.locator(key("expand")).click();
    if (state === "pick") await page.locator(key("pick")).click();
  }
  // The approved screens show no focused field and no hovered control.
  await page.locator(panel + " h3").focus();
  await page.mouse.move(0, 0);
}

export async function verifyState(page, state) {
  if (state === "main") {
    assert.equal(await page.locator("[data-z73-graphic-menu]").count(), 1);
    assert.equal(await page.locator(panel).count(), 0);
    return;
  }
  if (state === "saved") {
    assert.equal(await page.locator(card).count(), 1);
    assert.match(await page.locator(card).innerText(), /10 rows × 5 columns/u);
    assert.equal(await page.locator(panel).count(), 0);
    return;
  }
  assert.equal(await page.locator(panel).count(), 1);
  if (state === "expanded") assert.equal(await page.locator(panel).getAttribute("aria-label"), "Table preview, full size");
  if (await page.locator(key("title")).count()) assert.equal(await page.locator(key("title")).inputValue(), state === "groups" ? "Eurovision 2024 Grand Final" : state === "refuse" ? "Every finalist, Eurovision 2024" : title);
  if (state === "refuse") {
    assert.equal(await page.locator(panel + " [role=alert]").isVisible(), true);
    assert.equal(await page.locator(key("place")).isDisabled(), true);
    assert.equal(await page.locator(card).count(), 0);
    return;
  }
  // At 1024x768, picking shows only its own row, under the words it picks from.
  if (state === "pick" && page.viewportSize().width < 1280) {
    assert.equal(await page.locator(panel + " .z73-check input").count(), 0);
    assert.equal(await page.locator(panel).getAttribute("data-picking"), "true");
    const box = await page.locator(panel).boundingBox(), last = await page.locator("[data-z73-pickable]").last().boundingBox();
    assert.ok(box.y >= last.y + last.height, "no word of the range is covered");
    return;
  }
  assert.equal(await page.locator(panel + " .z73-check input").count(), state === "groups" ? 25 : 10);
  if (state === "groups") {
    assert.equal(await page.locator(panel + " .z73-grids").getAttribute("data-groups"), "2");
    assert.equal(await page.locator(key("layout-two_groups")).isEnabled(), true);
    // The approved screen draws a table that doesn't fit. With these letters it does, so it can be placed (a named difference).
    assert.equal(await page.locator(panel + " .z73-misfit").count(), 0);
    assert.equal(await page.locator(key("place")).isEnabled(), true);
  } else if (state === "unticked") {
    assert.equal(await page.locator(panel + " .z73-check input:checked").count(), 0);
    assert.equal(await page.locator(panel + ' .z73-word[data-dormant="true"]').isVisible(), true);
    assert.equal(await page.locator(key("pick")).isDisabled(), true);
    assert.equal(await page.locator("[data-z73-cue]").count(), 0);
  } else {
    assert.equal(await page.locator(key("row-2")).isChecked(), true);
    assert.equal(await page.locator(key("row-5")).isChecked(), state !== "paste");
  }
  assert.equal(await page.locator(panel).getAttribute("data-expanded"), String(state === "expanded"));
  assert.equal(await page.locator(panel).getAttribute("data-picking"), String(state === "pick"));
}
