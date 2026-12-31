#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { withCapture } from "./capture.mjs";
import { main as runTemplate } from "./cli.mjs";
import { main as runFamily } from "./family.mjs";
import { familyOutputs, isFamily, namePattern, outputsFor } from "./recipe.mjs";
import { parseShard, shardKeys } from "./shard.mjs";

export { familyMembers, familyOutputs, isFamily, outputsFor } from "./recipe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const next = path.join(root, "packages/project-service-host/browser/next");
const generated = /\.generated\.(?:js|css)$/u;

// manifests: array of {region, commands}; actual: relative artifact paths.
// Validate complete inventory before starting capture.
// skip: regions left out of this run (the CI drift check, see ci-skip.json);
// their outputs still count for ownership and the inventory.
// shard: { index, total } runs only that shard's regions (whole regions, never split);
// the full inventory and ownership check still runs in every shard.
export function planCommands(manifests, actual, { region, check = false, skip = [], shard = null } = {}) {
  const run = key => (region === undefined || region === key) && !skip.includes(key);
  if (!Array.isArray(manifests) || !manifests.length) throw Error("No lift manifests");
  const regions = new Set(), owners = new Map(), mandatory = new Set(), plan = [];
  for (const manifest of [...manifests].sort((a, b) => a.region.localeCompare(b.region, "en"))) {
    const { region: key, commands } = manifest;
    if (typeof key !== "string" || !namePattern.test(key) || regions.has(key) ||
        !Array.isArray(commands) || !commands.length) {
      throw Error("Invalid or duplicate region: " + key);
    }
    regions.add(key);
    for (const args of commands) {
      if (isFamily(args)) {
        const { required, optional } = familyOutputs(args);
        for (const output of [...required, ...optional]) {
          if (owners.has(output)) throw Error("Duplicate lift ownership: " + output);
          owners.set(output, key);
        }
        for (const output of required) mandatory.add(output);
        if (run(key)) {
          plan.push({ region: key, script: "family.mjs", args: ["--family", JSON.stringify(args), ...(check ? ["--check"] : [])] });
        }
        continue;
      }
      for (const output of outputsFor(args)) {
        if (owners.has(output)) throw Error("Duplicate lift ownership: " + output);
        owners.set(output, key);
        mandatory.add(output);
      }
      if (run(key)) {
        plan.push({ region: key, args: [...args, ...(check ? ["--check"] : [])] });
      }
    }
  }
  if (region !== undefined && !regions.has(region)) throw Error("Unknown region: " + region);
  for (const key of skip) if (!regions.has(key)) throw Error("Unknown skipped region: " + key);
  const files = new Set(actual);
  const unowned = [...files].filter(file => !owners.has(file)).sort();
  const stale = [...mandatory].filter(file => !files.has(file)).sort();
  if (unowned.length || stale.length) {
    throw Error("Generated inventory mismatch; missing command for: " +
      unowned.join(", ") + "; command names missing file: " + stale.join(", "));
  }
  if (!shard) return plan;
  const mine = new Set(shardKeys([...new Set(plan.map(item => item.region))], shard));
  return plan.filter(item => mine.has(item.region));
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

function runRecipe(script, args, capture) {
  const run = script === "family.mjs" ? runFamily : runTemplate;
  return run(args, capture);
}

export function executePlan(plan, run = runRecipe, resources) {
  return withCapture(async (capture) => {
    for (const { region, args, script = "cli.mjs" } of plan) {
      console.log("df-lift", region, JSON.stringify(args));
      try {
        await run(script, args, capture);
      } catch (error) {
        throw Error("Lift failed: " + region, { cause: error });
      }
    }
  }, resources);
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    check: { type: "boolean" }, region: { type: "string" }, ci: { type: "boolean" },
    shard: { type: "string" },
  }, strict: true, allowPositionals: false });
  // The CI drift check leaves out the regions listed in ci-skip.json, whose
  // checked-in bytes were generated on another platform (see the README).
  const skip = values.ci ? JSON.parse(await readFile(path.join(here, "ci-skip.json"), "utf8")).regions : [];
  if (!Array.isArray(skip) || skip.some(key => !namePattern.test(key))) throw Error("Invalid ci-skip.json");
  if (values.region !== undefined && !namePattern.test(values.region)) throw Error("Invalid region");
  if (values.shard !== undefined && !values.check) throw Error("--shard is only for --check");
  const manifests = await readManifests(path.join(here, "regions"));
  const files = await generatedFiles(next);
  const plan = planCommands(manifests, files, { region: values.region, check: values.check, skip,
    shard: parseShard(values.shard) });
  await executePlan(plan);
  console.log("df-lift " + (values.check ? "checked " : "regenerated ") + plan.length +
    " commands across " + new Set(plan.map(item => item.region)).size +
    " regions; complete inventory: " + files.length + " generated files" +
    (skip.length ? "; not run here: " + skip.join(", ") : "") +
    (values.shard ? "; shard " + values.shard : ""));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
