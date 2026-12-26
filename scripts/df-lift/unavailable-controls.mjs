// Independently parse executable source; the manifest is not an input to discovery.
import ts from "typescript";
import { validateUnavailableControls } from "./composition-coverage.mjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const marker = /^(?:data-(?:z\d+|next)-unwired|data-ps-na|data-authoring-unavailable)$/u;
const idPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;
const text = node => node && (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) ? node.text : undefined;
const literal = node => node && ts.isStringLiteralLike(node) ? node.text : undefined;
const property = node => ts.isPropertyAccessExpression(node) ? node.name.text :
  ts.isElementAccessExpression(node) ? literal(node.argumentExpression) : undefined;

function functionSite(node, source) {
  for (let p = node.parent; p && p !== source; p = p.parent) {
    if (ts.isFunctionLike(p)) {
      if (p.name && text(p.name)) return text(p.name);
      if (ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text;
    }
  }
  return "module";
}

// Only these precise presentation sites duplicate a tooltip from a marked
// control, or describe a missing capability instead of implementing a control.
// New literal messages require an explicit accounting decision.
const messageSites = new Map([
  ["z10-row1-tips.js#renderUnwiredTip", ["Not available yet"]],
  ["project-settings-panel.js#build", ["Not available yet"]],
  ["z56-sorting.js#describe", ["Not available yet"]],
  ["z64-view-settings.js#renderViewSettings", ["Not available yet"]],
  ["z62-history.js#renderHistory", ["Not available yet"]],
  ["z70-dark-panel.js#button", ["Not available yet"]],
  ["z41-library-footage.js#renderFootageCard", ["Preview and dragging are not available yet."]],
  ["z41-library-footage.js#render", ["Preview is not available yet."]],
  ["youtube-presentation-editor.js#render", ["Creating and saving geometry is not available yet.", "Geometry and timing editing is not available yet."]],
]);

export function scanUnavailableSource(files) {
  const debt = new Map(), conditions = new Map(), problems = [];
  for (const [file, sourceText] of Object.entries(files)) {
    const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    for (const diagnostic of source.parseDiagnostics) problems.push(file + ": " + ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
    const fail = (node, message) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      problems.push(file + ":" + line + ": " + message);
    };
    const hasDescriptor = node => {
      if (!node) return false;
      if (ts.isCallExpression(node) && ["debt", "condition"].includes(text(node.expression))) return true;
      return Boolean(ts.forEachChild(node, child => hasDescriptor(child) || undefined));
    };
    const forwards = new Map([
      ["unavailable-control.js#markUnavailable", ["identity"]],
      ["settings-dom.js#unwired", ["identity"]],
      ["z51-visual-menus.js#renderMenu", ["choice.unavailable"]],
      ["z51-visual-menus.js#showGraphicMenu", ["unavailable"]],
    ]);
    const hasIdentity = (arg, site) => hasDescriptor(arg) || (arg && forwards.get(site)?.includes(arg.getText(source)));
    const visit = node => {
      const site = file + "#" + functionSite(node, source);
      if (ts.isCallExpression(node)) {
        const name = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
        const method = property(node.expression);
        const [first, second, third, fourth] = node.arguments;
        if (name === "debt" || name === "condition") {
          const id = literal(first);
          if (node.arguments.length !== 1 || !id || !idPattern.test(id)) fail(node, "nonliteral or invalid unavailable identity");
          else {
            const target = name === "debt" ? debt : conditions;
            const sites = target.get(id) ?? new Set();
            sites.add(site); target.set(id, sites);
          }
        }
        if (method === "setAttribute" || method === "toggleAttribute" || method === "setAttributeNS") {
          const key = literal(method === "setAttributeNS" ? second : first);
          if (marker.test(key ?? "")) fail(node, "raw unavailable marker " + key + "; use markUnavailable");
        }
        if (name === "markUnavailable") {
          if ((!marker.test(literal(second) ?? "") && literal(second) !== "aria-disabled") || !hasIdentity(third, site)) {
            fail(node, "unavailable marker needs a literal marker and explicit identity");
          }
        }
        if (name === "identifyUnavailable" && !hasIdentity(second, site)) fail(node, "unavailable identity missing");
        if (file === "z51-visual-menus.js" && name === "entry" && (!fourth || (!hasDescriptor(fourth) && !["unavailable[type]", "pinned || kind === \"oc\" || (placement === \"waiting\" && type === \"undefined\") ? condition(\"script.menu.change.restricted\") : unavailable[type]"].includes(fourth.getText(source))))) fail(node, "menu item needs an explicit unavailable identity");
        if (file === "project-settings-sections.js" && name === "unwired" && !third) fail(node, "settings control needs an explicit unavailable identity");
      }
      if (ts.isPropertyAssignment(node) && marker.test((text(node.name) ?? "").split(":").at(-1))) {
        fail(node, "raw unavailable attribute binding; use markUnavailable");
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          /^(?:z\d+|next)Unwired$|^(?:psNa|authoringUnavailable)$/u.test(property(node.left) ?? "")) {
        fail(node, "raw unavailable dataset marker; use markUnavailable");
      }
      if (ts.isStringLiteralLike(node) && /not available yet/iu.test(node.text)) {
        // TypeScript names property-bound arrow functions (title) only via their
        // property assignment, otherwise use the enclosing function.
        const parentSite = file + "#" + functionSite(node, source);
        const allowed = messageSites.get(parentSite) ?? [];
        if (!allowed.includes(node.text)) fail(node, "unaccounted unavailable message: " + node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return {debt, conditions, problems};
}

export function compareUnavailableSources(controls, scan, allowedConditions = new Map()) {
  const problems = [...scan.problems];
  const rows = new Map(controls.map(row => [row.id, row]));
  const compare = (id, actual, declared, label) => {
    for (const site of actual) if (!declared.has(site)) problems.push(id + ": missing " + label + " site " + site);
    for (const site of declared) if (!actual.has(site)) problems.push(id + ": stale " + label + " site " + site);
  };
  for (const [id, actual] of scan.debt) {
    const row = rows.get(id);
    if (!row) problems.push(id + ": missing owner at " + [...actual].join(", "));
    else compare(id, actual, new Set(row.sites), "owner");
  }
  for (const id of rows.keys()) if (!scan.debt.has(id)) problems.push(id + ": stale owner row (no source descriptor)");
  for (const [id, actual] of scan.conditions) {
    const declared = allowedConditions.get(id);
    if (!declared) problems.push(id + ": unknown contextual exception at " + [...actual].join(", "));
    else compare(id, actual, declared, "condition");
  }
  for (const id of allowedConditions.keys()) if (!scan.conditions.has(id)) problems.push(id + ": stale condition exception");
  return problems.sort();
}

export const nextSourceDirectory = fileURLToPath(new URL("../../packages/project-service-host/browser/next/", import.meta.url));
export function readNextSources(directory = nextSourceDirectory) {
  const files = {};
  for (const entry of readdirSync(directory, {withFileTypes:true})) {
    if (entry.isFile() && entry.name.endsWith(".js")) {
      const source = readFileSync(path.join(directory, entry.name), "utf8");
      if (!entry.name.endsWith(".generated.js") || /(?:data-(?:z\d+|next)-unwired|data-ps-na|data-authoring-unavailable|not available yet)/iu.test(source)) files[entry.name] = source;
    }
  }
  return files;
}

export function assertUnavailableSources(manifest, directory = nextSourceDirectory) {
  validateUnavailableControls(manifest.unavailableControls, new Set(manifest.areas.map(area => area.id)));
  const allowed = new Map(Object.entries(manifest.unavailableConditions ?? {}).map(([id, sites]) => [id, new Set(sites)]));
  const scan = scanUnavailableSource(readNextSources(directory));
  const problems = compareUnavailableSources(manifest.unavailableControls, scan, allowed);
  if (problems.length) throw new Error("Unavailable control source coverage:\n" + problems.join("\n"));
  return scan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../../design/fidelity/composition.json", import.meta.url), "utf8"));
    const scan = assertUnavailableSources(manifest);
    console.log("Accounted for " + scan.debt.size + " unavailable controls");
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
