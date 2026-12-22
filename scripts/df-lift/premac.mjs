// Linux preflight for the actual seeded acceptance runner; not Mac fidelity approval.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { loadSeedChecks, resolveSeedSelection, seedCheckNames } from "./seed-dispatch.mjs";

const here = new URL(".", import.meta.url);
const repositoryRoot = fileURLToPath(new URL("../../", here));
const nextPath = "packages/project-service-host/browser/next/";
const seedPath = "scripts/df-lift/";
const sizes = ["1280x800", "1024x768"];
const oneLine = value => String(value).replace(/\s+/gu, " ").trim();
const git = (root, args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trimEnd();

function familyMatches(ids, name) {
  return ids.filter(id => id === name || id.startsWith(name + "-"));
}

// Match only region-owned paths, not arbitrary filenames containing e.g. "z50".
// A family recipe or focused test can cover multiple owners (notably z35).
export function mapChangedFiles(files, ids) {
  const mapping = [];
  for (const file of [...new Set(files)].sort()) {
    let matches = [];
    if (file.startsWith(nextPath)) {
      const name = file.slice(nextPath.length);
      const region = /^\d{2}-([a-z0-9-]+)\.region\.js$/u.exec(name);
      if (region) {
        matches = ids.filter(id => id === region[1]);
        // The dispatcher enrolls an independent Viewer supplement for Z35.
        if (region[1] === "z35-visual-chrome" && ids.includes("z35-viewer")) matches.push("z35-viewer");
      }
      else if (!name.includes("/")) {
        const family = /^(z\d+)(?:-|\.)/u.exec(name);
        if (family) matches = familyMatches(ids, family[1]);
      }
    } else if (file.startsWith(seedPath)) {
      const name = file.slice(seedPath.length);
      const seed = /^\d{2}-([a-z0-9-]+)\.seed-check\.mjs$/u.exec(name);
      const recipe = /^regions\/([a-z0-9-]+)\.lift\.json$/u.exec(name);
      const focused = /^([a-z0-9-]+)\.test\.mjs$/u.exec(name);
      if (seed) matches = ids.filter(id => id === seed[1]);
      else if (recipe) {
        matches = familyMatches(ids, recipe[1]);
        // Named recipes can describe a subregion rather than the seed owner.
        const family = /^(z\d+)-/u.exec(recipe[1]);
        if (!matches.length && family) matches = familyMatches(ids, family[1]);
      }
      else if (focused) {
        // Prefer an entire owner prefix when it identifies a specific seed.
        matches = ids.filter(id => focused[1] === id || focused[1].startsWith(id + "-"));
        if (!matches.length) matches = familyMatches(ids, focused[1].split("-")[0]);
      }
    }
    if (matches.length) mapping.push({ file, ids: [...new Set(matches)].sort() });
  }
  return mapping;
}

function expressionKey(node, source) {
  if (!node) return undefined;
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  return node.getText(source);
}

function oneShot(call) {
  const options = call.arguments[2];
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  // Later properties/spreads can override the limit. Do not assume a dynamic
  // spread or computed key preserves an earlier times: 1.
  for (const property of [...options.properties].reverse()) {
    if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) return false;
    if ((ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === "times") {
      return ts.isPropertyAssignment(property) && ts.isNumericLiteral(property.initializer) &&
        Number(property.initializer.text) === 1;
    }
  }
  return false;
}

// Static, deliberately local heuristic: match receiver, route pattern and (if
// supplied) handler in the same function/step, including try/finally cleanup.
// It is not a proof of asynchronous completion or control-flow reachability.
export function routeWarnings(content, file) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (source.parseDiagnostics.length) {
    throw new Error("Cannot parse " + file + ": " + ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, " "));
  }
  const routes = [], removals = [];
  function visit(node, step) {
    if (ts.isFunctionLike(node)) step = node;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: receiver, name } = node.expression;
      if (ts.isIdentifier(receiver) && ["page", "next"].includes(receiver.text) &&
          ["route", "unroute"].includes(name.text)) {
        const entry = {
          step, receiver: receiver.text, pattern: expressionKey(node.arguments[0], source),
          handler: expressionKey(node.arguments[1], source),
          inlineHandler: node.arguments[1] && ts.isFunctionLike(node.arguments[1]),
          position: node.getStart(source),
        };
        if (name.text === "unroute") removals.push(entry);
        else if (!oneShot(node)) routes.push(entry);
      }
    }
    ts.forEachChild(node, child => visit(child, step));
  }
  visit(source, source);
  return routes.filter(route => !removals.some(removal =>
    removal.step === route.step && removal.receiver === route.receiver &&
    removal.position > route.position && route.pattern !== undefined &&
    removal.pattern === route.pattern &&
    (removal.handler === undefined || (!removal.inlineHandler && !route.inlineHandler && removal.handler === route.handler))
  )).map(route => ({
    file, line: source.getLineAndCharacterOfPosition(route.position).line + 1,
    reason: route.receiver + ".route(" + (route.pattern ?? "?") + ") has no matching unroute or { times: 1 } in the same step",
  }));
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

export async function fontConfig(root, out, environment = process.env) {
  // Honor the exact configuration supplied by the final gate, or its existing
  // z35 artifact. On a clean Linux checkout, reproduce the checked-in fidelity
  // font setup (Inter.ttc and no-hinting.conf), without installing user fonts.
  if (environment.FONTCONFIG_FILE) {
    const supplied = path.resolve(root, environment.FONTCONFIG_FILE);
    await access(supplied);
    return supplied;
  }
  const prior = path.join(root, "out/z35-fonts.conf");
  if (await exists(prior)) return prior;
  const fonts = path.join(root, "design/fidelity/fonts");
  const noHinting = path.join(fonts, "no-hinting.conf");
  await access(path.join(fonts, "Inter.ttc"));
  await access(noHinting);
  const xml = text => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const file = path.join(out, "fonts.conf");
  await writeFile(file, [
    '<?xml version="1.0"?>', '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    "<fontconfig>", '<include ignore_missing="no">/etc/fonts/fonts.conf</include>',
    "<reset-dirs/>", "<dir>/usr/share/fonts</dir>", "<dir>" + xml(fonts) + "</dir>",
    '<include ignore_missing="no">' + xml(noHinting) + "</include>", "</fontconfig>", "",
  ].join("\n"));
  return file;
}

export function viewportResults(output, passed) {
  const failure = /Seed state failure:\s*\{"viewport":"(1280x800|1024x768)"/u.exec(output)?.[1];
  return Object.fromEntries(sizes.map(size => {
    const emptyVerified = output.includes("Seeded empty saved project verified: " + size);
    const verified = emptyVerified || (!passed && output.includes("Seeded viewport verified: " + size));
    return [size, failure === size ? "failed" : verified ? "passed" : "not-verified"];
  }));
}

export async function runSeededBrowser({ root, out, id, config }) {
  const file = path.join(out, id + ".log");
  const fd = openSync(file, "w");
  let child;
  try {
    child = spawnSync("npm", ["run", "df:next-acceptance:only", "--", id], {
      cwd: root, env: { ...process.env, FONTCONFIG_FILE: config }, stdio: ["ignore", fd, fd],
    });
  } finally { closeSync(fd); }
  const output = await readFile(file, "utf8");
  const exitedCleanly = child.status === 0 && !child.error && !child.signal;
  const viewports = viewportResults(output, exitedCleanly);
  const passed = exitedCleanly && sizes.every(size => viewports[size] === "passed");
  const diagnostic = output.split(/\r?\n/u).find(line =>
    /^\s*(?:[\w.]*Error|AssertionError)(?:\s*\[[^\]]+\])?: /u.test(line));
  return {
    status: passed ? "passed" : "failed", exitCode: child.status ?? null,
    viewports, log: path.relative(root, file),
    ...(passed ? {} : { reason: exitedCleanly ? "missing successful viewport receipts" :
      child.error?.message || (child.signal ? "signal " + child.signal : "exit " + child.status + (diagnostic ? ": " + oneLine(diagnostic) : "")) }),
  };
}

export function markdownSummary(report) {
  const lines = [
    "# Pre-Mac Linux check", "", "SHA: " + report.sha, "Status: **" + report.status + "**",
    "Selected seed checks: " + (report.ids.join(", ") || "(none)"), "",
    ...report.steps.map(step => "- " + step.name + ": " + step.status + " (" + step.elapsedMs + " ms)" +
      (step.reason ? " — " + oneLine(step.reason) : "")),
  ];
  for (const result of report.browser) {
    lines.push("- " + result.id + ": " + result.status + "; " +
      sizes.map(size => size + ": " + result.viewports[size]).join(", ") +
      " (" + result.elapsedMs + " ms; " + result.log + ")");
  }
  for (const warning of report.warnings) lines.push("- " + warning.file + ":" + warning.line + ": " + warning.reason);
  lines.push("", "Linux seeded preflight only; not Mac capture or visual acceptance.", "");
  return lines.join("\n");
}

export async function runPremac({
  root = repositoryRoot, seedDirectory = here, browserDirectory = new URL(nextPath, pathToFileURL(root + "/")),
  sha = git(root, ["rev-parse", "HEAD"]), requested = [],
  changedFiles = () => git(root, ["diff", "--name-only", "-z", "origin/main...HEAD"]).split("\0").filter(Boolean),
  runBrowser = runSeededBrowser, getFontConfig = fontConfig, platform = process.platform, log = console.log,
} = {}) {
  const start = performance.now();
  const out = path.join(root, "out/premac");
  await mkdir(out, { recursive: true });
  const report = { version: 1, sha, ids: [], mapping: [], steps: [], browser: [], warnings: [], status: "passed", elapsedMs: 0 };
  let step;
  async function runStep(name, action) {
    step = { name, status: "passed", elapsedMs: 0 };
    report.steps.push(step);
    const begin = performance.now();
    try { await action(step); }
    catch (error) {
      step.status = "failed";
      step.reason = oneLine(error.message ?? error);
      throw error;
    } finally { step.elapsedMs = Math.round(performance.now() - begin); }
    log(name + ": " + step.status);
  }
  try {
    let ids;
    let files;
    await runStep("seed-ownership", async () => {
      const checks = await loadSeedChecks(seedDirectory, browserDirectory);
      ids = checks.map(check => check.id);
    });
    await runStep("changed-regions", async () => {
      files = await changedFiles();
      report.mapping = mapChangedFiles(files, ids);
      report.ids = requested.length ? resolveSeedSelection(ids, requested) :
        [...new Set(report.mapping.flatMap(entry => entry.ids))].sort();
      for (const entry of report.mapping) log(entry.file + " -> " + entry.ids.join(", "));
      log("Selected: " + (report.ids.join(", ") || "(none)"));
    });
    await runStep("seeded-browser", async current => {
      if (!report.ids.length) { current.status = "skipped"; return; }
      if (platform !== "linux") throw new Error("Seeded pre-Mac check requires Linux Chromium");
      const config = await getFontConfig(root, out);
      report.fontConfig = config;
      for (const id of report.ids) {
        const begin = performance.now();
        const result = await runBrowser({ root, out, id, config });
        report.browser.push({ id, ...result, elapsedMs: Math.round(performance.now() - begin) });
        if (result.status !== "passed") throw new Error(id + ": " + result.reason + " (see " + result.log + ")");
      }
    });
    await runStep("route-hygiene", async () => {
      const changed = new Set(files);
      for (const name of seedCheckNames(await readdir(seedDirectory))) {
        const file = seedPath + name;
        for (const warning of routeWarnings(await readFile(new URL(name, seedDirectory), "utf8"), file)) {
          const offender = { ...warning, changed: changed.has(file) };
          report.warnings.push(offender);
          log("WARNING " + warning.file + ":" + warning.line + ": " + warning.reason);
        }
      }
      const offenders = report.warnings.filter(warning => warning.changed);
      if (offenders.length) throw new Error(offenders.length + " route hygiene warning(s) in changed seed checks");
    });
  } catch {
    report.status = "failed";
    log("FAIL " + step.name + ": " + step.reason);
  } finally {
    report.elapsedMs = Math.round(performance.now() - start);
    await writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    await writeFile(path.join(out, "summary.md"), markdownSummary(report));
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = await runPremac({ requested: process.argv.slice(2) });
    console.log("Evidence: out/premac/report.json and out/premac/summary.md");
    if (report.status !== "passed") process.exitCode = 1;
  } catch (error) {
    console.error("premac: " + oneLine(error.message ?? error));
    process.exitCode = 1;
  }
}
