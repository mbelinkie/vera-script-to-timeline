#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const next = path.join(root, "packages/project-service-host/browser/next");
const namePattern = /^[a-z][a-z0-9-]*$/u;
const generated = /\.generated\.(?:js|css)$/u;

// Validate generator-only arguments. CLI remains the authority for locked input,
// exact selector match, setup actions, browser settling and emitted bytes.
export function outputsFor(args) {
  if (!Array.isArray(args) || !args.length ||
      args.some(arg => typeof arg !== "string" || !arg.length)) {
    throw Error("Expected nonempty lift argv array");
  }
  const { values, tokens } = parseArgs({
    args, strict: true, allowPositionals: false, tokens: true,
    options: {
      design: { type: "string" }, entry: { type: "string" },
      state: { type: "string" }, selector: { type: "string" },
      name: { type: "string" }, mode: { type: "string" },
      setup: { type: "string" }, shell: { type: "boolean" },
      "stop-at": { type: "string", multiple: true },
    },
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name) && token.name !== "stop-at") {
      throw Error("Duplicate lift flag: " + token.name);
    }
    seen.add(token.name);
  }
  const mode = values.mode ?? "template";
  if (!values.design?.trim() || !values.selector?.trim() ||
      !namePattern.test(values.name ?? "") || !["frame", "template"].includes(mode) ||
      (values["stop-at"] ?? []).some(s => !s.trim()) ||
      (values.shell && values["stop-at"]?.length) ||
      (mode === "frame" && (values.shell || values.setup !== undefined || values["stop-at"]?.length))) {
    throw Error("Invalid template generation arguments");
  }
  if (values.setup !== undefined) {
    const steps = JSON.parse(values.setup);
    if (!Array.isArray(steps) || !steps.length || !values.state || values.state === "default") {
      throw Error("Setup requires a named state and nonempty steps");
    }
  }
  const css = values.name + ".generated.css";
  return mode === "frame" ? [css] : [css, values.name + ".generated.js"];
}

// manifests: array of {region, commands}; actual: relative artifact paths.
// Validate complete inventory before starting subprocesses.
export function planCommands(manifests, actual, { region, check = false } = {}) {
  if (!Array.isArray(manifests) || !manifests.length) throw Error("No lift manifests");
  const regions = new Set(), owners = new Map(), plan = [];
  for (const manifest of [...manifests].sort((a, b) => a.region.localeCompare(b.region, "en"))) {
    const { region: key, commands } = manifest;
    if (typeof key !== "string" || !namePattern.test(key) || regions.has(key) ||
        !Array.isArray(commands) || !commands.length) {
      throw Error("Invalid or duplicate region: " + key);
    }
    regions.add(key);
    for (const args of commands) {
      for (const output of outputsFor(args)) {
        if (owners.has(output)) throw Error("Duplicate lift ownership: " + output);
        owners.set(output, key);
      }
      if (region === undefined || region === key) {
        plan.push({ region: key, args: [...args, ...(check ? ["--check"] : [])] });
      }
    }
  }
  if (region !== undefined && !regions.has(region)) throw Error("Unknown region: " + region);
  const files = new Set(actual);
  const unowned = [...files].filter(file => !owners.has(file)).sort();
  const stale = [...owners.keys()].filter(file => !files.has(file)).sort();
  if (unowned.length || stale.length) {
    throw Error("Generated inventory mismatch; missing command for: " +
      unowned.join(", ") + "; command names missing file: " + stale.join(", "));
  }
  return plan;
}

export async function readManifests(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const manifests = [];
  for (const entry of entries.filter(e => e.name.endsWith(".lift.json"))
    .sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    if (!entry.isFile()) throw Error("Not a regular lift manifest: " + entry.name);
    const doc = JSON.parse(await readFile(path.join(dir, entry.name), "utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc) ||
        Object.keys(doc).length !== 1 || !Object.hasOwn(doc, "commands")) {
      throw Error("Invalid manifest shape: " + entry.name);
    }
    manifests.push({ region: entry.name.slice(0, -".lift.json".length), commands: doc.commands });
  }
  return manifests;
}

export async function generatedFiles(dir, prefix = "") {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) {
      // Current generated output is exclusively regular files; don't follow links.
      if (generated.test(entry.name)) throw Error("Not a regular generated file: " + relative);
      continue;
    }
    if (entry.isDirectory()) files.push(...await generatedFiles(path.join(dir, entry.name), relative + "/"));
    else if (generated.test(entry.name)) {
      if (!entry.isFile()) throw Error("Not a regular generated file: " + relative);
      files.push(relative);
    }
  }
  return files.sort();
}

export function executePlan(plan, run = spawnSync) {
  for (const { region, args } of plan) {
    console.log("df-lift", region, JSON.stringify(args));
    const result = run(process.execPath, [path.join(here, "cli.mjs"), ...args],
      { cwd: root, stdio: "inherit", shell: false });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("Lift failed: " + region +
      " (" + (result.signal ?? result.status) + ")");
  }
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    check: { type: "boolean" }, region: { type: "string" },
  }, strict: true, allowPositionals: false });
  if (values.region !== undefined && !namePattern.test(values.region)) throw Error("Invalid region");
  const manifests = await readManifests(path.join(here, "regions"));
  const files = await generatedFiles(next);
  const plan = planCommands(manifests, files, values);
  executePlan(plan);
  console.log("df-lift " + (values.check ? "checked " : "regenerated ") + plan.length +
    " commands across " + new Set(plan.map(item => item.region)).size +
    " regions; complete inventory: " + files.length + " generated files");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
