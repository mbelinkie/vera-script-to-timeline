#!/usr/bin/env node
/**
 * DF-04 (#1135) measurement: run the Research lift core (RS-DF-04, #252,
 * vera-research-video-clips PR #311) unchanged against the S03 r36 script row
 * and visual card templates, and report what it can and cannot lift.
 *
 *   node docs/plans/issue-1135/lift-probe.mjs <research core.mjs> <S03 r36 .dc.html>
 *
 * The Research tokenizer rejects S03's explicit `</input>` closes, so the probe
 * loads a copy of the core with one rule added: a close tag of a void element is
 * skipped. Nothing else in the core changes. The design file is read, never edited.
 */
import { readFile, writeFile, mkdtemp, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const [corePath, designPath] = process.argv.slice(2);
if (!corePath || !designPath) throw new Error("usage: lift-probe.mjs <core.mjs> <design.dc.html>");

const OLD = `    } else if (close) {\n      tokens.push({ type: "close", tag: close });`;
const NEW = `    } else if (close && VOID.has(close)) {\n      // S03 writes <input ...></input>\n    } else if (close) {\n      tokens.push({ type: "close", tag: close });`;
const dir = await mkdtemp(path.join(tmpdir(), "df04-"));
const source = await readFile(corePath, "utf8");
if (!source.includes(OLD)) throw new Error("the core's close-tag rule changed; update the probe");
await writeFile(path.join(dir, "core.mjs"), source.replace(OLD, NEW));
await cp(path.join(path.dirname(corePath), "..", "..", "node_modules", "prettier"), path.join(dir, "node_modules", "prettier"), { recursive: true });
const { liftRegion, regionTokens, tree, scanCode } = await import(path.join(dir, "core.mjs"));

const html = await readFile(designPath, "utf8");
const REGIONS = {
  "visual card": '<div tabindex="0" role="button" data-slot="{{ v.id }}"',
  "row band": '<div data-rowband="{{ r.id }}"',
};
function count(node, acc) {
  if (!node || node.type === "text") return acc;
  acc.elements += 1;
  for (const { name, value } of node.attrs ?? []) {
    if (name === "style") acc[value.includes("{{") ? "computedStyles" : "staticStyles"] += 1;
    else if (name.startsWith("style-")) acc.pseudoStyles += 1;
    else if (/^on[A-Z]/.test(name)) acc.handlers += 1;
  }
  if (node.tag === "sc-if") acc.conditions += 1;
  if (node.tag === "sc-for") acc.loops += 1;
  for (const child of node.children ?? []) count(child, acc);
  return acc;
}
for (const [name, start] of Object.entries(REGIONS)) {
  const counts = count(tree(regionTokens(html, start)), {
    elements: 0, staticStyles: 0, computedStyles: 0, pseudoStyles: 0, handlers: 0, conditions: 0, loops: 0,
  });
  const lifted = liftRegion(html, { id: name, start, component: "Probe" });
  console.log(`${name}: ${JSON.stringify(counts)}; lifted ${lifted.jsx.length} chars of JSX, ` +
    `${lifted.rules.length} CSS rules, props ${lifted.props.map(([prop]) => prop).join(", ")}`);
}

// Where the computed styles come from: the view-model method that builds a card.
const lines = html.split("\n");
const start = lines.findIndex((line) => /^ {2}buildItem\(row, seg, ordMap, rowIndex\) \{/.test(line));
const end = lines.findIndex((line, index) => index > start && /^ {2}[A-Za-z0-9_]+\(.*\) *\{/.test(line));
const body = lines.slice(start, end).join("\n");
const helpers = new Set(body.match(/this\.[A-Za-z0-9_]+\(/g));
const state = new Set(body.match(/\bs\.[A-Za-z0-9_]+/g));
const patches = (html.match(/\bit\.[A-Za-z]+ *= /g) ?? []).length;
console.log(`buildItem: lines ${start + 1}-${end}, ${end - start} lines, ${helpers.size} helper methods, ` +
  `${state.size} prototype state fields; ${patches} later render-time patches of a built item`);
for (const key of ["cardStyle: {", "topRowStyle: zero", "bandStyle: {", "leftStyle: {"]) {
  const code = scanCode(html, key, { expression: true });
  const line = html.slice(0, html.indexOf(key)).split("\n").length;
  const method = lines.slice(0, line).findLast((text) => /^ {2}[A-Za-z0-9_]+\(.*\) *\{/.test(text))?.trim();
  console.log(`value code ${JSON.stringify(key)}: line ${line}, ${code.length} chars, inside method ${method}`);
}
