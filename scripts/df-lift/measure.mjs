#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadFidelityInputs, VIEWPORTS } from "../visual-fidelity.mjs";
import { discoverStateHooks, formatMeasurement, selectPairs } from "./measure-region.mjs";

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const key = flag === "--region" ? "regions" : flag === "--viewport" ? "viewports" : null;
    if (!key || Object.hasOwn(args, key)) throw new Error("unknown or repeated argument: " + flag);
    const list = argv[++i]?.split(",");
    if (!list?.length || list.some(item => !item || item.startsWith("--"))) throw new Error("missing/invalid value for " + flag);
    args[key] = list;
  }
  return args;
}

export async function main(argv, { loadInputs = loadFidelityInputs, discover = discoverStateHooks,
  capture, print = console.log } = {}) {
  const args = parseArgs(argv);
  const inputs = await loadInputs();
  const pairs = selectPairs(inputs.regions.regions, VIEWPORTS, args);
  const hooks = await discover();
  const measure = capture ?? (await import("./measure-seed.mjs")).measureSeededPairs;
  const run = await measure(inputs, pairs, hooks);
  for (const result of run.results) {
    print(result.status === "measured" ? formatMeasurement(result)
      : result.region + " [" + result.state + "] " + result.viewport + ": " + result.status
        + (result.error ? ": " + result.error : ""));
  }
  return run.failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error("Measurement failed: " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}
