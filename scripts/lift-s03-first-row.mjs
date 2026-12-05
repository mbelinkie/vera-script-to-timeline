#!/usr/bin/env node
// Lift one semantic script row from locked S03 r29-in-r36. The same generator
// accepts another logical row id; node ids are generated, never hand-numbered.
// Media bytes are emitted only under test/fixtures, never into browser assets.
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { REPOSITORY_ROOT, loadFidelityInputs, verifyReferences, stageDesign, designSideOf } from "./visual-fidelity.mjs";
import { LAUNCH_ARGS, STAGING_ROOT, startStaticServer, openDesign, pauseClock, settle } from "./visual-fidelity-capture.mjs";
import { readDesignConstants } from "./design-seed-extract.mjs";

const rowId = process.argv[2] ?? "nrq30";
const seedPath = path.join(REPOSITORY_ROOT, "design/fidelity/seed/harbor-lights.json");
const seed = JSON.parse(await readFile(seedPath, "utf8"));
const seedRowIndex = seed.script.rows.findIndex((row) => row.id === rowId);
const seedRow = seed.script.rows[seedRowIndex];
if (!seedRow) throw Error(`No seeded design row ${rowId}`);
const footage = seedRow.visuals?.find((visual) => visual.kind === "clip");
if (!footage) throw Error(`Row ${rowId} has no logged footage visual to lift`);
const presenterFixtureVideoId = "S03PRES0001";
const sizes = ["1280x800", "1024x768"];
const { references, states, regions } = await loadFidelityInputs();
const verification = await verifyReferences(references);
if (!verification.pass) throw Error("Locked design verification failed");
const region = regions.regions.find((entry) => entry.id === "s03.first-script-row.default");
const design = references.designs.find((entry) => entry.id === region.reference.design);
const selector = `[data-occ][data-logical="${rowId}"] > [data-rowband]`;
const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: STAGING_ROOT })]]);
const entry = design.entries[region.reference.entry];
const html = await readFile(path.join(staged.get(design.id), entry), "utf8");
const constants = readDesignConstants(html);
const imageData = constants.IMG[footage.img];
if (typeof imageData !== "string" || !imageData.startsWith("data:image/png;base64,")) {
  throw Error(`Locked design has no PNG fixture for ${footage.img}`);
}
const footageBytes = Buffer.from(imageData.slice(imageData.indexOf(",") + 1), "base64");

const server = await startStaticServer(REPOSITORY_ROOT);
const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
const snapshots = [];
let presenterSvg;
try {
  for (const size of sizes) {
    const opened = await openDesign(browser, server, references, staged, designSideOf(region, states), size, "[data-frame]");
    try {
      // Use exactly the same settle as the gate: font fallback can change
      // after fonts.ready and the first paint, especially counter glyphs.
      await pauseClock(opened.page);
      const settled = await settle(opened.page, "[data-frame]");
      if (!settled.stable) throw Error(`Locked design did not settle at ${size}`);
      const snapshot = await opened.page.locator(selector).evaluate((root) => {
        const styleFor = (target, pseudo) => root.ownerDocument.defaultView.getComputedStyle(target, pseudo);
        const walk = (element) => {
          const style = styleFor(element);
          const styles = Object.fromEntries([...style].map((property) => [property, style.getPropertyValue(property)]));
          // Resolved getComputedStyle sizes are rounded used lengths, not
          // layout rules. Retain the computed rules (including auto sizing,
          // implicit grid tracks and unitless line heights) for descendants.
          // The root remains the explicitly measured trial region.
          if (element !== root) {
            const computed = element.computedStyleMap();
            for (const property of ["width", "height", "inline-size", "block-size", "grid-template-columns", "grid-template-rows",
              "left", "right", "top", "bottom", "inset-inline-start", "inset-inline-end", "inset-block-start", "inset-block-end", "line-height"]) {
              const value = computed.get(property);
              if (value) styles[property] = String(value);
            }
          }
          const pseudo = {};
          for (const name of ["::before", "::after"]) {
            const computed = styleFor(element, name);
            const values = Object.fromEntries([...computed].map((property) => [property, computed.getPropertyValue(property)]));
            if (values.content && !["none", "normal"].includes(values.content)) pseudo[name] = values;
          }
          return {
            tag: element.localName,
            attrs: Object.fromEntries([...element.attributes].map((attribute) => [attribute.name, attribute.value])),
            styles,
            pseudo,
            children: [...element.childNodes].flatMap((child) => child.nodeType === 1 ? [walk(child)] :
              child.nodeType === 3 && child.textContent ? [{ text: child.textContent }] : []),
          };
        };
          const computed = styleFor(root);
        return { root: walk(root), vars: Object.fromEntries([...computed].filter((key) => key.startsWith("--")).map((key) => [key, computed.getPropertyValue(key)])) };
      });
      if (size === "1280x800") {
        const image = await opened.page.locator(`${selector} [data-slot][aria-label="On Camera"] [role="img"]`).first().evaluate((element) => {
          const value = element.ownerDocument.defaultView.getComputedStyle(element).backgroundImage;
          const match = value.match(/url\(["']?(data:image\/svg\+xml[^"')]+)["']?\)/u);
          return match?.[1] ?? null;
        });
        if (!image) throw Error("Locked On Camera placeholder SVG was not found");
        const comma = image.indexOf(",");
        const metadata = image.slice(0, comma);
        const body = image.slice(comma + 1);
        presenterSvg = metadata.includes(";base64") ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body));
      }
      snapshots.push(snapshot);
    } finally { await opened.context.close(); }
  }
} finally { await browser.close(); await server.close(); }

function flatten(root) {
  const nodes = [];
  const add = (node, parent = -1) => {
    const index = nodes.length;
    nodes.push({ parent, tag: node.tag, attrs: { ...node.attrs }, styles: { ...node.styles }, pseudo: node.pseudo ?? {}, children: [] });
    for (const child of node.children) {
      if ("text" in child) nodes[index].children.push(["text", child.text]);
      else nodes[index].children.push(["node", add(child, index)]);
    }
    return index;
  };
  add(root);
  return nodes;
}
const wide = flatten(snapshots[0].root);
const compact = flatten(snapshots[1].root);
if (wide.length !== compact.length || wide.some((node, index) => node.tag !== compact[index].tag || node.parent !== compact[index].parent)) {
  throw Error("The locked row's DOM structure changes between viewports");
}
const textOf = (index) => wide[index].children.map(([kind, value]) => kind === "text" ? value : textOf(value)).join("");
const hasAncestor = (index, ancestor) => {
  for (let parent = wide[index].parent; parent >= 0; parent = wide[parent].parent) if (parent === ancestor) return true;
  return false;
};
const find = (predicate, description, within = null) => {
  const found = wide.findIndex((node, index) => (!within || hasAncestor(index, within)) && predicate(node, index));
  if (found < 0) throw Error(`Could not find ${description} in locked row ${rowId}`);
  return found;
};
const rootIndex = find((node) => Object.hasOwn(node.attrs, "data-rowband"), "row band");
const stripIndex = find((node) => Object.hasOwn(node.attrs, "data-rowstrip"), "row strip");
const baseCardIndex = find((node) => node.attrs["data-slot"] && node.attrs.role === "button" && node.attrs["aria-label"] === "On Camera", "base On Camera card");
const cutawayCardIndex = find((node) => node.attrs["data-slot"] && node.attrs.role === "button" && node.attrs["aria-label"]?.includes("Footage"), "Footage card");
const baseImageIndex = find((node) => node.attrs.role === "img", "base presenter image", baseCardIndex);
const cutawayImageIndex = find((node) => node.attrs.role === "img", "footage thumbnail", cutawayCardIndex);
const returnImageIndex = find((node) => node.attrs.role === "img" && node.attrs["aria-label"]?.startsWith("Configured presenter"), "return presenter image");
const startCapIndex = find((node) => node.tag === "button" && node.attrs["data-cap"] === "1" && node.attrs["aria-label"]?.includes("starts approximately near"), "start cap");
const endCapIndex = find((node) => node.tag === "button" && node.attrs["data-cap"] === "1" && node.attrs["aria-label"]?.includes("ends on"), "end cap");
const startWrapperIndex = wide.findIndex((node) => node.parent === wide[startCapIndex].parent && Object.hasOwn(node.attrs, "data-w"));
const endWrapperIndex = wide.findIndex((node) => node.parent === wide[endCapIndex].parent && Object.hasOwn(node.attrs, "data-w"));
if (startWrapperIndex < 0 || endWrapperIndex < 0) throw Error("The design's cap markers do not enclose data-w spans");
const wordNodes = wide.map((node, index) => ({ node, index, suffix: Number(node.attrs["data-w"]?.split(":").at(-1)) }))
  .filter((entry) => Object.hasOwn(entry.node.attrs, "data-w"));
const startSample = Number(wide[startWrapperIndex].attrs["data-w"].split(":").at(-1));
const endSample = Number(wide[endWrapperIndex].attrs["data-w"].split(":").at(-1));
const wordRoles = new Map([
  [wordNodes.find((entry) => entry.suffix === 0)?.index, "before"],
  [startWrapperIndex, "first"],
  [wordNodes.find((entry) => entry.suffix === startSample + 1)?.index, "middle"],
  [endWrapperIndex, "last"],
  [wordNodes.find((entry) => entry.suffix === endSample + 1)?.index, "after"],
]);
if ([...wordRoles.keys()].some((index) => index === undefined)) throw Error("The design row is missing one of the five word-boundary spans");

function firstTextNode(index) {
  for (const [kind, value] of wide[index].children) {
    if (kind === "text" && value.trim()) return { parent: index, child: wide[index].children.findIndex((entry) => entry[0] === "text" && entry[1] === value) };
    if (kind === "node") {
      const found = firstTextNode(value);
      if (found) return found;
    }
  }
  return null;
}
function replaceFirstText(index, replacement) {
  const found = firstTextNode(index);
  if (!found) throw Error(`Node ${index} has no text to replace`);
  wide[found.parent].children[found.child][1] = replacement;
}
const rowBandId = wide[rootIndex].attrs["data-rowband"];
const logicalRowId = wide[stripIndex].attrs["data-rowstrip"];
const baseSlotId = wide[baseCardIndex].attrs["data-slot"];
const cutawaySlotId = wide[cutawayCardIndex].attrs["data-slot"];
const sampleWords = [...seedRow.words.matchAll(/[^\s[\]]+/gu)].map((match) => match[0]);
const startWord = sampleWords[footage.cue ?? 0];
const endWord = sampleWords[footage.outAt];
if (!startWord || !endWord) throw Error("The seed's coverage anchors are outside its narration");
const short = `${seedRow.words.trim().split(/\s+/u).slice(0, 5).join(" ")}…`;
const excerpt = footage.excerpt;
const presenter = seed.script.presenter;
const ordinal = String(footage.ordinal ?? 1);

// Lift the five text runs by their data-w anchors, not by rendered child indexes.
for (const [index, role] of wordRoles) {
  wide[index].attrs["data-s03-word-role"] = role;
  const value = { before: "{{before}}", first: "{{first}}", middle: "{{middle}}", last: "{{last}}", after: "{{after}}" }[role];
  replaceFirstText(index, value);
  const marker = { before: "0", first: "{{start}}", middle: "{{middleStart}}", last: "{{lastIndex}}", after: "{{end}}" }[role];
  wide[index].attrs["data-w"] = `{{row}}:${marker}`;
}

// Resolve image roles and framing controls semantically. The generated node IDs
// below are assigned from traversal order; no renderer behavior depends on them.
wide[baseImageIndex].attrs["data-s03-image"] = "presenter";
wide[returnImageIndex].attrs["data-s03-image"] = "presenter";
wide[cutawayImageIndex].attrs["data-s03-image"] = "footage";
const baseWide = find((node) => node.tag === "button" && node.attrs["data-frame"]?.endsWith(":frame:wide"), "base Wide control", baseCardIndex);
const baseTight = find((node) => node.tag === "button" && node.attrs["data-frame"]?.endsWith(":frame:tight"), "base Tight control", baseCardIndex);
const returnGroup = find((node) => node.attrs.role === "group" && node.attrs["aria-label"]?.includes("resumes"), "return framing group");
const returnWide = find((node) => node.tag === "button" && node.attrs["data-frame"]?.endsWith(":returnFrame:wide"), "return Wide control", returnGroup);
const returnTight = find((node) => node.tag === "button" && node.attrs["data-frame"]?.endsWith(":returnFrame:tight"), "return Tight control", returnGroup);
for (const [index, value] of [[baseWide, "{{baseWideLabel}}"], [baseTight, "{{baseTightLabel}}"],
  [returnWide, "{{returnWideLabel}}"], [returnTight, "{{returnTightLabel}}"]]) replaceFirstText(index, value);

const titleIndex = find((node, index) => hasAncestor(index, cutawayCardIndex) && textOf(index).trim() === footage.title, "occurrence title", cutawayCardIndex);
replaceFirstText(titleIndex, "{{title}}");
const ordinalIndex = find((node, index) => hasAncestor(index, cutawayCardIndex) && textOf(index).trim() === ordinal, "visual ordinal", cutawayCardIndex);
replaceFirstText(ordinalIndex, "{{ordinal}}");
const neededIndex = find((node, index) => hasAncestor(index, cutawayCardIndex) && /^~[\d.]+s needed$/u.test(textOf(index).trim()), "needed duration", cutawayCardIndex);
replaceFirstText(neededIndex, "{{needed}}");
const soundIndex = find((node, index) => hasAncestor(index, cutawayCardIndex) && ["No sound", "Quiet sound"].includes(textOf(index).trim()), "sound policy", cutawayCardIndex);
replaceFirstText(soundIndex, "{{sound}}");
const kindIndex = find((node, index) => hasAncestor(index, cutawayCardIndex) && textOf(index).trim() === "Footage", "Footage label", cutawayCardIndex);
replaceFirstText(kindIndex, "{{kindLabel}}");
const description = "Full-frame footage cutaway. Narration is VO until On Camera resumes.";
const laneIndex = find((node) => Object.hasOwn(node.attrs, "data-lane"), "row lane number");
replaceFirstText(laneIndex, "{{rowOrdinal}}");
wide[laneIndex].attrs["data-lane"] = "{{rowOrdinal}}";

const replaceValues = [
  [rowBandId, "{{row}}"], [logicalRowId, "{{row}}"], [baseSlotId, "{{base}}"], [cutawaySlotId, "{{cutaway}}"],
  [short, "{{short}}"], [footage.title, "{{title}}"], [excerpt, "{{excerpt}}"], [presenter, "{{presenterName}}"],
  [`“${startWord}”`, "“{{startWord}}”"], [`“${endWord}”`, "“{{endWord}}”"],
];
for (const node of wide) {
  for (const [key, raw] of Object.entries(node.attrs)) {
    if (["class", "style", "data-dc-tpl"].includes(key)) { delete node.attrs[key]; continue; }
    let value = raw;
    for (const [from, to] of replaceValues) if (from) value = value.replaceAll(from, to);
    value = value.replaceAll(`visual ${ordinal}`, "visual {{ordinal}}");
    if (key === "data-frame") value = value.replaceAll(rowBandId, "{{row}}").replaceAll(baseSlotId, "{{base}}").replaceAll(cutawaySlotId, "{{cutaway}}");
    if (key === "data-w") value = value.replaceAll(rowBandId, "{{row}}");
    if (key === "id" && value.startsWith("cap-")) value = "cap-{{row}}-{{cutaway}}-start";
    if (key === "contenteditable" && value === "true") value = "false";
    if (key === "aria-label" && value.startsWith("Configured presenter")) value = "{{presenter}}";
    if (key === "aria-label") value = value.replaceAll("Footage", "{{kindLabel}}").replaceAll(description, "{{description}}");
    node.attrs[key] = value;
  }
}
wide[rootIndex].attrs["data-s03-lift"] = "";
wide[rootIndex].attrs["data-row-id"] = "{{row}}";
wide[rootIndex].attrs["data-rowband"] = "{{row}}";

// Encode actual DOM child order, preserving every text node and nested element.
const generatedNodes = wide.map((node, index) => {
  const attrs = { ...node.attrs, "data-s03-node": String(index) };
  return [node.parent, node.tag, attrs, node.children];
});
const header = "// Generated by scripts/lift-s03-first-row.mjs from locked S03 r29 in r36. No design sample copy or image bytes.\n";
await writeFile(path.join(REPOSITORY_ROOT, "packages/project-service-host/browser/s03-row-lift.generated.js"),
  header +
  "export const liftedNodes = [\n" + generatedNodes.map((node) => `  ${JSON.stringify(node)},`).join("\n") + "\n];\n");

const rootSelector = '[data-s03-lift]';
const selectorFor = (index) => index === 0 ? rootSelector : `${rootSelector} [data-s03-node="${index}"]`;
const cssValue = (value, role) => role === "img" && value.includes("url(") ? "none" : value.replace(/blob:[^)]+/gu, "none");
const rootVars = snapshots[0].vars;
const styleFor = (node) => Object.entries(node.styles)
  .filter(([property, value]) => !property.startsWith("--") || rootVars[property] !== value)
  .map(([property, value]) => `${property}:${property === "-webkit-user-modify" && node.attrs.contenteditable === "false" ? "read-only" : cssValue(value, node.attrs.role)};`).join("");
const rules = wide.map((node, index) => `${selectorFor(index)} {${styleFor(node)}}`);
const compactRules = compact.flatMap((node, index) => {
  const base = wide[index];
  const changed = Object.entries(node.styles).filter(([property, value]) =>
    base.styles[property] !== value && (!property.startsWith("--") || rootVars[property] !== value))
    .map(([property, value]) => `${property}:${property === "-webkit-user-modify" && node.attrs.contenteditable === "false" ? "read-only" : cssValue(value, node.attrs.role)};`).join("");
  const pseudos = Object.entries(node.pseudo ?? {}).map(([pseudo, values]) => `${selectorFor(index)}${pseudo} {${Object.entries(values).map(([property, value]) => `${property}:${value};`).join("")}}`).join("\n");
  return [changed ? `${selectorFor(index)} {${changed}}` : "", pseudos].filter(Boolean);
});
const widePseudos = wide.flatMap((node, index) => Object.entries(node.pseudo ?? {}).map(([pseudo, values]) =>
  `${selectorFor(index)}${pseudo} {${Object.entries(values).map(([property, value]) => `${property}:${value};`).join("")}}`));
const compactBreakpoint = snapshots[0].vars["--bp-compact"] ?? "1024px";
const customVars = Object.entries(snapshots[0].vars).map(([name, value]) => `${name}:${value};`).join("");
const compactVars = Object.entries(snapshots[1].vars).filter(([name, value]) => snapshots[0].vars[name] !== value)
  .map(([name, value]) => `${name}:${value};`).join("");
await writeFile(path.join(REPOSITORY_ROOT, "packages/project-service-host/browser/s03-row-lift.generated.css"),
  `/* Generated from the locked design's computed styles at both approved viewports. */\n` +
  `${rootSelector} {${customVars}}\n` + rules.join("\n") + "\n" + widePseudos.join("\n") + "\n" +
  `@media (max-width: ${compactBreakpoint}) {\n${rootSelector} {${compactVars}}\n${compactRules.join("\n")}\n}\n`);

const fixtureDir = path.join(REPOSITORY_ROOT, "test/fixtures/design-fidelity/s03-row");
await mkdir(fixtureDir, { recursive: true });
const footagePath = path.join(fixtureDir, `footage-${footage.img}.png`);
const presenterPath = path.join(fixtureDir, "presenter.svg");
await writeFile(footagePath, footageBytes);
await writeFile(presenterPath, presenterSvg);
const manifest = {
  purpose: "Round 2 browser-only media fixtures, cut from the locked S03 r36 design. Test fixtures only; never application assets.",
  design: { id: design.id, sourceSha256: design.source.members[entry].sha256 },
  row: rowId,
  media: Object.fromEntries(await Promise.all([[path.basename(footagePath), footagePath], [path.basename(presenterPath), presenterPath]].map(async ([name, file]) => {
    const bytes = await readFile(file);
    return [name, { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
  }))),
  mediaPath: "The app's existing i.ytimg.com /vi/{videoId}/mqdefault.jpg thumbnail URL; Playwright fulfills only the two fixture IDs.",
  presenterFixtureVideoId,
};
await writeFile(path.join(fixtureDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Lifted ${rowId}: ${wide.length} elements; fixture media written under ${path.relative(REPOSITORY_ROOT, fixtureDir)}`);
