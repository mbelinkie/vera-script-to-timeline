#!/usr/bin/env node
// Trial only. Lift the settled locked design's row DOM and styles, not its pictures
// or sample document. The app renderer supplies every document-dependent value.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { REPOSITORY_ROOT, loadFidelityInputs, verifyReferences, stageDesign, designSideOf } from "./visual-fidelity.mjs";
import { LAUNCH_ARGS, STAGING_ROOT, startStaticServer, openDesign } from "./visual-fidelity-capture.mjs";

const destination = path.join(REPOSITORY_ROOT, "packages/project-service-host/browser");
const sizes = ["1280x800", "1024x768"];
const { references, states, regions } = await loadFidelityInputs();
const region = regions.regions.find((entry) => entry.id === "s03.first-script-row.default");
const verification = await verifyReferences(references);
if (!verification.pass) throw Error("Locked design verification failed");
const design = references.designs.find((entry) => entry.id === region.reference.design);
const snapshots = [];
// --snapshots is for replaying the text-only inspection captures from this trial.
if (process.argv[2] === "--snapshots") {
  for (const size of sizes) snapshots.push(JSON.parse(await readFile(path.join(process.argv[3], "trial-df-row-" + size + ".json"), "utf8")));
} else {
  const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: STAGING_ROOT })]]);
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    for (const size of sizes) {
      const opened = await openDesign(browser, server, references, staged, designSideOf(region, states), size, "[data-frame]");
      try {
        await opened.page.evaluate(() => document.fonts.ready);
        await opened.page.clock.runFor(20000);
        snapshots.push(await opened.page.locator(region.design.selector).evaluate((root) => {
          const clean = (value) => value.replace(/url\((?:["']?)(?:blob:|data:)[^)]*\)/g, "url(MEDIA)");
          const walk = (node) => ({
            tag: node.localName, attrs: Object.fromEntries([...node.attributes].map((a) => [a.name, clean(a.value)])),
            box: [node.getBoundingClientRect().x, node.getBoundingClientRect().y, node.getBoundingClientRect().width, node.getBoundingClientRect().height],
            computed: Object.fromEntries(["font-family", "font-size", "font-weight", "line-height", "color"].map((key) => [key, getComputedStyle(node).getPropertyValue(key)])),
            children: [...node.childNodes].filter((n) => n.nodeType === 1 || n.nodeType === 3).map((n) => n.nodeType === 3 ? n.textContent : walk(n)),
          });
          const computed = getComputedStyle(root);
          return { row: walk(root), vars: Object.fromEntries([...computed].filter((key) => key.startsWith("--")).map((key) => [key, computed.getPropertyValue(key)])) };
        }));
      } finally { await opened.context.close(); }
    }
  } finally { await browser.close(); await server.close(); }
}

function flatten(node, parent = -1, result = []) {
  const index = result.length;
  result.push({ ...node, parent, text: node.children.filter((child) => typeof child === "string").join("") });
  for (const child of node.children) if (typeof child !== "string") flatten(child, index, result);
  return result;
}

const [wide, compact] = snapshots.map((snapshot) => flatten(snapshot.row));
if (wide.length !== 90 || compact.length !== wide.length ||
    wide.some((node, i) => node.tag !== compact[i].tag || node.parent !== compact[i].parent ||
      node.attrs["data-dc-tpl"] !== compact[i].attrs["data-dc-tpl"])) throw Error("Locked row structure changed");
const rowId = wide[0].attrs["data-rowband"];
const baseId = wide[41].attrs["data-slot"];
const cutawayId = wide[57].attrs["data-slot"];
const logicalId = wide[28].attrs["data-rowstrip"];
const short = wide[4].attrs["aria-label"].split(": ").at(-1);
const title = wide[69].text;
const excerpt = wide[66].attrs["aria-label"];
const startWord = wide[14].text.trim();
const endWord = wide[20].text.trim();
const replacements = [
  [baseId, "{{base}}"], [cutawayId, "{{cutaway}}"], [rowId, "{{row}}"], [logicalId, "{{row}}"],
  [short, "{{short}}"], [title, "{{title}}"], [excerpt, "{{excerpt}}"],
  [`“${startWord}”`, "“{{startWord}}”"], [`“${endWord}”`, "“{{endWord}}”"],
  [wide[78].attrs["aria-label"], "{{presenter}}"],
];
const texts = { 8: "{{before}}", 14: "{{first}}", 17: "{{middle}}", 20: "{{last}}", 26: "{{after}}",
  22: "{{endMark}}", 34: "{{ordinal}}", 60: "{{ordinal}}", 69: "{{title}}", 71: "{{needed}}", 73: "{{sound}}",
  52: "{{wideLabel}}", 54: "{{tightLabel}}", 83: "{{returnWideLabel}}", 85: "{{returnTightLabel}}" };
const words = { 7: "0", 13: "{{start}}", 16: "{{middleStart}}", 19: "{{lastIndex}}", 25: "{{end}}" };
const generated = wide.map((node, i) => {
  const attrs = {};
  for (const [key, raw] of Object.entries(node.attrs)) {
    if (key === "style" || key === "class" || key === "data-dc-tpl") continue;
    if (key.startsWith("on") || key === "src" || key === "href") throw Error("Unexpected active content in row lift");
    let value = raw;
    for (const [from, to] of replacements) if (from) value = value.replaceAll(from, to);
    if (key === "data-w") value = "{{row}}:" + words[i];
    if (key === "aria-label") value = value.replaceAll("visual 1", "visual {{ordinal}}");
    if (key === "contenteditable" && value === "true") value = "false";
    if (key === "aria-label" && i === 4) value = value.replace("editable", "read-only");
    attrs[key] = value;
  }
  if (i === 4) attrs["aria-readonly"] = "true";
  return [node.parent, node.tag, attrs, texts[i] ?? node.text];
});
const header = "// Generated by scripts/lift-s03-first-row.mjs from locked S03 r29 in r36. No sample media or script text.\n";
await writeFile(path.join(destination, "s03-row-lift.generated.js"),
  header + "export const liftedNodes = [\n" + generated.map((node) => "  " + JSON.stringify(node) + ",").join("\n") + "\n];\n");

const sanitize = (style = "") => style.replaceAll("url(MEDIA)", "none");
const root = '[data-s03-lift]';
const selector = (i) => i === 0 ? root : root + ' [data-s03-node="' + i + '"]';
const vars = snapshots[0].vars;
const used = new Set(wide.flatMap((node, i) => [...(node.attrs.style ?? "").matchAll(/var\((--[\w-]+)/g), ...(compact[i].attrs.style ?? "").matchAll(/var\((--[\w-]+)/g)].map((match) => match[1])));
const inherited = ["font-family", "font-size", "font-weight", "line-height", "color"].map((key) => key + ":" + wide[0].computed[key] + ";").join("");
const width = (index) => Number(sizes[index].split("x")[0]) - snapshots[index].row.box[2];
const rules = wide.map((node, i) => selector(i) + " {" + sanitize(node.attrs.style) + "}");
const compactRules = compact.flatMap((node, i) => node.attrs.style === wide[i].attrs.style ? [] : [selector(i) + " {" + sanitize(node.attrs.style) + "}"]);
await writeFile(path.join(destination, "s03-row-lift.generated.css"),
  "/* Generated by scripts/lift-s03-first-row.mjs; scoped to the trial row. */\n" +
  root + " {" + inherited + [...used].filter((key) => vars[key]).map((key) => key + ":" + vars[key] + ";").join("") +
  "width:min(100%, calc(100vw - " + width(0) + "px));}\n" +
  rules.join("\n") + "\n@media (max-width: " + vars["--bp-compact"] + ") {\n" +
  "  " + root + " {width:min(100%, calc(100vw - " + width(1) + "px));}\n" +
  compactRules.map((rule) => "  " + rule).join("\n") + "\n}\n");
