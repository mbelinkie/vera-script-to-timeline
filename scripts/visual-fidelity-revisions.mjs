/* global document */
// r30 versus r36 region comparison (DF-02, #1110; plan 2.1).
//
// r36 is the S03 reference, but r29 and r30 keep authority for their own
// regions. This renders r30 and r36 in the same state, with the same controls,
// and compares every r29 and r30 region, and every row, card and Library item
// in them, element by element. Any difference is a question for the Producer;
// none is assumed to be intended.

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright";
import { PNG } from "pngjs";

import {
  LAUNCH_ARGS,
  STAGING_ROOT,
  collectStructure,
  environment,
  evidenceImages,
  fontCheck,
  htmlEscape,
  openDesign,
  pauseClock,
  pool,
  screenshotRegion,
  settle,
  startStaticServer,
  writePng,
} from "./visual-fidelity-capture.mjs";
import {
  REPOSITORY_ROOT,
  VIEWPORTS,
  compareRgba,
  compareStructure,
  designSideOf,
  loadFidelityInputs,
  stageDesign,
  verifyReferences,
} from "./visual-fidelity.mjs";

export const COMPARED_AUTHORITIES = ["s03-r29", "s03-r30"];

/**
 * The element units compared one by one in the default state. Each is found in
 * both files by the same attribute, so a row is compared with the same row.
 */
export const ELEMENT_UNITS = [
  { kind: "section heading", selector: "[data-sechead]", key: "data-sechead", authority: "s03-r29" },
  { kind: "row", selector: "[data-rowid]", key: "data-rowid", authority: "s03-r29" },
  { kind: "visual card", selector: "[data-slot]", key: "data-slot", authority: "s03-r29" },
  { kind: "Library footage item", selector: "[data-fitem]", key: "data-fitem", authority: "s03-r30" },
  { kind: "Library quote card", selector: "[data-q30card]", key: "data-q30card", authority: "s03-r30" },
];

/** What an element is, without where it is: used to name elements that exist on one side only. */
function signature(element) {
  const label = element.aria?.["aria-label"] ? ` "${element.aria["aria-label"].slice(0, 60)}"` : "";
  return `${element.tag}${element.role ? `[${element.role}]` : ""}${label}${element.text ? ` ${element.text.slice(0, 60)}` : ""}`;
}

/** Elements present on one side and not the other, counted as multisets of signatures. */
export function onlyOnOneSide(r30, r36) {
  const count = (list) => {
    const map = new Map();
    for (const element of list) map.set(signature(element), (map.get(signature(element)) ?? 0) + 1);
    return map;
  };
  const left = count(r30);
  const right = count(r36);
  const onlyR30 = [];
  const onlyR36 = [];
  for (const [key, value] of left) for (let index = 0; index < value - (right.get(key) ?? 0); index += 1) onlyR30.push(key);
  for (const [key, value] of right) for (let index = 0; index < value - (left.get(key) ?? 0); index += 1) onlyR36.push(key);
  return { onlyR30, onlyR36 };
}

/** Classify one compared unit. */
export function verdict({ pixels, structure, sides }) {
  if (!sides.r30 && !sides.r36) return "in neither";
  if (!sides.r30) return "only in r36";
  if (!sides.r36) return "only in r30";
  if (pixels?.pixelIdentical && structure?.match) return "identical";
  return "differs";
}

async function captureUnits(page, units) {
  const captures = new Map();
  for (const unit of units) {
    const locator = page.locator(unit.selector).first();
    if (await locator.count() === 0) {
      captures.set(unit.id, null);
      continue;
    }
    await locator.scrollIntoViewIfNeeded().catch(() => undefined);
    await page.clock.runFor(500);
    try {
      const bytes = await screenshotRegion(page, unit.selector);
      const structure = await collectStructure(page, unit.selector);
      // A transient element (r30's undo menu) can close between the screenshot and the
      // structure read; collectStructure then returns null. Record it as unreachable
      // rather than crash the whole run (DF-50, #1387).
      if (!structure) throw new Error("the element was gone before its structure was read");
      captures.set(unit.id, { bytes, png: PNG.sync.read(bytes), structure });
    } catch (error) {
      captures.set(unit.id, { error: String(error?.message ?? error).split("\n")[0] });
    }
  }
  return captures;
}

/** The units of one state: its r29 and r30 regions, and in the default state every element unit. */
async function unitsFor(page, state, regions) {
  const units = regions.map((region) => ({
    id: region.id, kind: "region", label: region.id, selector: region.design.selector, authority: region.authority,
  }));
  if (state.id !== "s03.default") return units;
  for (const unit of ELEMENT_UNITS) {
    const keys = await page.evaluate(({ selector, key }) =>
      [...document.querySelectorAll(`[data-frame] ${selector}`)].map((element) => element.getAttribute(key)), unit);
    for (const value of [...new Set(keys)]) {
      units.push({
        id: `${unit.kind.replaceAll(" ", "-")}.${value}`,
        kind: unit.kind,
        label: `${unit.kind} ${value}`,
        selector: `[data-frame] [${unit.key}="${value.replaceAll('"', '\\"')}"]`,
        authority: unit.authority,
      });
    }
  }
  return units;
}

export async function runRevisionComparison({ evidencePath, onlyViewports, workers = Number(process.env.FIDELITY_WORKERS ?? 2) }) {
  const { references, states: book, regions } = await loadFidelityInputs();
  const verification = await verifyReferences(references);
  if (!verification.pass) throw new Error(`locked design references failed their hash check:\n${verification.problems.join("\n")}`);
  await rm(evidencePath, { recursive: true, force: true });
  await mkdir(evidencePath, { recursive: true });
  const staged = new Map();
  for (const id of ["s03-r30", "s03-r36"]) {
    staged.set(id, await stageDesign(references.designs.find((design) => design.id === id), { stagingRoot: STAGING_ROOT }));
  }
  // Every r36 state that governs an r29 or r30 region, plus the default.
  const comparedStates = book.states.filter((state) => state.design === "s03-r36" && state.entry === "default" &&
    (state.id === "s03.default" || COMPARED_AUTHORITIES.includes(state.governing)));

  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  const rows = [];
  try {
    const font = await fontCheck(browser);
    const viewportNames = Object.keys(VIEWPORTS).filter((name) => !onlyViewports || onlyViewports.includes(name));
    for (const viewportName of viewportNames) {
      const jobs = comparedStates.filter((state) => state.viewports.includes(viewportName));
      const outcomes = await pool(jobs, workers, async (state) => {
        const stateRegions = regions.regions.filter((region) => region.state === state.id &&
          COMPARED_AUTHORITIES.includes(region.authority) && region.viewports.includes(viewportName));
        const side36 = designSideOf({ state: state.id }, book);
        const side30 = { ...side36, design: "s03-r30" };
        const opened = {};
        const captures = {};
        let units = [];
        for (const [revision, side] of [["r36", side36], ["r30", side30]]) {
          let page;
          try {
            page = await openDesign(browser, server, references, staged, side, viewportName, state.frame);
            await pauseClock(page.page);
            await settle(page.page, state.frame);
            if (revision === "r36") units = await unitsFor(page.page, state, stateRegions);
            captures[revision] = await captureUnits(page.page, units);
            opened[revision] = true;
          } catch (error) {
            opened[revision] = `could not reach the state: ${String(error?.message ?? error).split("\n")[0]}`;
          } finally {
            await page?.context.close().catch(() => undefined);
          }
        }
        const stateRows = [];
        for (const unit of units) {
          const left = captures.r30?.get(unit.id);
          const right = captures.r36?.get(unit.id);
          const sides = { r30: Boolean(left && !left.error), r36: Boolean(right && !right.error) };
          const row = {
            state: state.id, stateName: state.name, viewport: viewportName, unit: unit.id, kind: unit.kind,
            label: unit.label, authority: unit.authority,
            reached: { r30: opened.r30 === true ? true : opened.r30 ?? false, r36: opened.r36 === true ? true : opened.r36 ?? false },
          };
          if (sides.r30 && sides.r36) {
            const pixels = compareRgba(left.png, right.png);
            const structure = compareStructure(left.structure, right.structure, { limit: 8 });
            const { onlyR30, onlyR36 } = onlyOnOneSide(left.structure, right.structure);
            row.pixels = { geometryMatch: pixels.geometryMatch, changedPixels: pixels.changedPixels ?? null,
              r30: { width: left.png.width, height: left.png.height }, r36: { width: right.png.width, height: right.png.height } };
            row.structure = { match: structure.match, differenceCount: structure.differenceCount, first: structure.differences };
            row.onlyR30 = onlyR30.slice(0, 12);
            row.onlyR36 = onlyR36.slice(0, 12);
            row.verdict = verdict({ pixels, structure, sides });
            if (row.verdict === "differs") {
              const folder = path.join(evidencePath, viewportName, state.id, unit.id);
              await mkdir(folder, { recursive: true });
              await writeFile(path.join(folder, "r30.png"), left.bytes);
              await writeFile(path.join(folder, "r36.png"), right.bytes);
              await writePng(path.join(folder, "diff.png"), evidenceImages(left.png, right.png).diff);
              row.images = path.posix.join(viewportName, state.id, unit.id);
            }
          } else {
            row.verdict = verdict({ sides });
            row.missing = { r30: left?.error ?? (left ? null : "not found"), r36: right?.error ?? (right ? null : "not found") };
          }
          row.summary = differenceText(row);
          stateRows.push(row);
        }
        process.stdout.write(`${viewportName} ${state.id}: ${stateRows.filter((row) => row.verdict === "identical").length} of ${stateRows.length} identical\n`);
        return stateRows;
      });
      rows.push(...outcomes.flat());
    }
    const report = {
      schemaVersion: 1,
      issue: 1110,
      command: "npm run fidelity:compare-r30-r36",
      environment: await environment(browser),
      font,
      totals: Object.fromEntries(["identical", "differs", "only in r30", "only in r36", "in neither"]
        .map((name) => [name, rows.filter((row) => row.verdict === name).length])),
      rows,
    };
    await writeFile(path.join(evidencePath, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(path.join(evidencePath, "comparison.md"), comparisonMarkdown(report));
    await writeFile(path.join(evidencePath, "comparison.html"), comparisonHtml(report));
    process.stdout.write(`${JSON.stringify(report.totals)}\n`);
    return report;
  } finally {
    await browser.close();
    await server.close();
  }
}

function differenceText(row) {
  if (row.verdict !== "differs") return row.missing ? `r30: ${row.missing.r30 ?? "present"}; r36: ${row.missing.r36 ?? "present"}` : "";
  const parts = [];
  if (!row.pixels.geometryMatch) parts.push(`size ${row.pixels.r30.width}×${row.pixels.r30.height} in r30, ${row.pixels.r36.width}×${row.pixels.r36.height} in r36`);
  else if (row.pixels.changedPixels) parts.push(`${row.pixels.changedPixels} px differ`);
  if (row.onlyR36.length) parts.push(`only in r36: ${row.onlyR36.slice(0, 4).join("; ")}`);
  if (row.onlyR30.length) parts.push(`only in r30: ${row.onlyR30.slice(0, 4).join("; ")}`);
  if (!row.onlyR36.length && !row.onlyR30.length && row.structure.first.length) {
    const first = row.structure.first[0];
    parts.push(`first value difference: ${first.property} ${JSON.stringify(first.design)} in r30, ${JSON.stringify(first.app)} in r36`);
  }
  return parts.join(" · ");
}

export function comparisonMarkdown(report) {
  const lines = [
    "## r30 versus r36: every r29 and r30 region",
    "",
    `Identical: ${report.totals.identical} · differs: ${report.totals.differs} · only in r30: ${report.totals["only in r30"]} · only in r36: ${report.totals["only in r36"]} · in neither: ${report.totals["in neither"]}`,
    "",
    "| Viewport | State | Unit | Owner | Result | What differs |",
    "| --- | --- | --- | --- | --- | --- |",
    ...report.rows.map((row) => `| ${row.viewport} | ${row.state} | ${row.label} | ${row.authority} | ${row.verdict} | ${differenceText(row).replaceAll("|", "\\|")} |`),
    "",
  ];
  return `${lines.join("\n")}\n`;
}

function comparisonHtml(report) {
  const body = report.rows.map((row) => {
    const images = row.images ? `<div class="pair"><figure><figcaption>r30</figcaption><img src="${row.images}/r30.png"></figure><figure><figcaption>r36</figcaption><img src="${row.images}/r36.png"></figure><figure><figcaption>Difference</figcaption><img src="${row.images}/diff.png"></figure></div>` : "";
    return `<tr class="${row.verdict.replaceAll(" ", "-")}"><td>${row.viewport}</td><td>${htmlEscape(row.state)}</td><td>${htmlEscape(row.label)}</td><td>${row.authority}</td><td>${row.verdict}</td><td>${htmlEscape(differenceText(row))}${images}</td></tr>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>r30 versus r36</title><style>body{margin:24px;font:14px/1.45 Inter,system-ui,sans-serif;color:#1b1f24}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d9dde3;padding:6px 8px;text-align:left;vertical-align:top}.differs td:nth-child(5){color:#b3261e;font-weight:700}.identical td:nth-child(5){color:#1e7b3a}.pair{display:flex;gap:8px;margin-top:6px}figure{margin:0}figure img{max-width:420px;border:1px solid #ccd}</style></head><body><h1>r30 versus r36: every r29 and r30 region</h1><p>${Object.entries(report.totals).map(([name, value]) => `${name}: <b>${value}</b>`).join(" · ")}</p><table><tr><th>Viewport</th><th>State</th><th>Unit</th><th>Owner</th><th>Result</th><th>What differs</th></tr>${body}</table></body></html>`;
}
