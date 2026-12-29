#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { withCapture } from "./capture.mjs";
import { parseShard, shardKeys } from "./shard.mjs";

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
      "stop-at": { type: "string", multiple: true }, rules: { type: "string" },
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
      !namePattern.test(values.name ?? "") || !["frame", "template", "structure"].includes(mode) ||
      (values.rules !== undefined && (!["1", "2"].includes(values.rules) || mode !== "template")) ||
      (mode === "structure" && (values.shell || values["stop-at"]?.length)) ||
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
  const js = values.name + ".generated.js";
  return mode === "frame" ? [css] : mode === "structure" ? [js] : [css, js];
}

// A family entry captures several states of one region and emits one base stylesheet
// plus a delta per state: {family, args, states: [{name, args}]}. Shared args come
// first; every state gets "--name <family>-<state>" so each member is an ordinary
// template command as far as validation goes.
export const isFamily = entry => entry !== null && typeof entry === "object" && !Array.isArray(entry);

export function familyMembers(spec) {
  if (!isFamily(spec) || Object.keys(spec).sort().join() !== "args,family,states" ||
      !namePattern.test(spec.family) || !Array.isArray(spec.args) ||
      !Array.isArray(spec.states) || spec.states.length < 2) {
    throw Error("Invalid family entry");
  }
  const names = new Set();
  return spec.states.map(state => {
    if (!isFamily(state) || Object.keys(state).sort().join() !== "args,name" ||
        !namePattern.test(state.name) || state.name === "base" || names.has(state.name) ||
        !Array.isArray(state.args)) {
      throw Error("Invalid family state in " + spec.family);
    }
    names.add(state.name);
    const name = spec.family + "-" + state.name;
    const args = [...spec.args, ...state.args, "--name", name];
    if (outputsFor(args).length !== 2) throw Error("Family states are templates: " + name);
    return { name, state: state.name, args };
  });
}

// Required outputs must exist; a delta stylesheet exists only while the state has
// declarations the base does not hold.
export function familyOutputs(spec) {
  const members = familyMembers(spec);
  return {
    required: [spec.family + "-base.generated.css", ...members.map(member => member.name + ".generated.js")],
    optional: members.map(member => member.name + ".generated.css"),
  };
}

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

async function runRecipe(script, args, capture) {
  const { main } = script === "family.mjs" ? await import("./family.mjs") : await import("./cli.mjs");
  await main(args, capture);
}

export function executePlan(plan, run = runRecipe) {
  return withCapture(async (capture) => {
    for (const { region, args, script = "cli.mjs" } of plan) {
      console.log("df-lift", region, JSON.stringify(args));
      try {
        await run(script, args, capture);
      } catch (error) {
        throw Error("Lift failed: " + region, { cause: error });
      }
    }
  });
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
