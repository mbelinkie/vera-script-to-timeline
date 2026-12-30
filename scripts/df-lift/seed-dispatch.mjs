import { readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { balancedShards } from "../ci-balance.mjs";
import { regionEntries } from "./region-index.mjs";
import seedDurations from "./seed-durations.json" with { type: "json" };

const stages = ["setup", "afterLoad", "beforeResize", "resized", "afterResize", "measureDefault",
  "perViewportStates", "afterAllViewports", "afterStates", "empty", "denied", "deniedVariants"];
const allowed = new Set(["id", ...stages]);

export function seedCheckNames(names) {
  const selected = names.filter(name => name.endsWith(".seed-check.mjs")).sort();
  if (!selected.length) throw new Error("No seed checks");
  for (const name of selected) {
    if (!/^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.seed-check\.mjs$/u.test(name)) {
      throw new Error("Invalid seed check filename: " + name);
    }
  }
  if (new Set(selected).size !== selected.length) throw new Error("Duplicate seed check filename");
  return selected;
}

// Exact supplemental coverage for independent journeys over existing regions.
const supplements = new Map([
  ["96-z35-viewer.seed-check.mjs", "z35-visual-chrome"],
  ["99-panel-atlas.seed-check.mjs", "z44-stash"],
  ["99-unavailable-controls.seed-check.mjs", "z44-stash"],
]);

export function assertSeedOwners(seedNames, browserNames) {
  const names = seedCheckNames(seedNames);
  const seeds = names.filter(name => !supplements.has(name)).map(seedIdOf).sort();
  const owners = regionEntries(browserNames).map(name => name.slice(3, -".region.js".length)).sort();
  for (const [name, owner] of supplements) {
    if (names.includes(name) !== (seeds.includes(owner) && owners.includes(owner))) {
      throw new Error("Supplemental seed check and primary owner must coexist: " + name + " / " + owner);
    }
  }
  if (JSON.stringify(seeds) !== JSON.stringify(owners)) {
    throw new Error("Seed check owners do not match browser regions: " + seeds.join(", ") + " vs " + owners.join(", "));
  }
}

function validateChecks(checks) {
  if (!checks.length) throw new Error("No seed checks");
  const ids = new Set();
  for (const check of checks) {
    if (!check || typeof check !== "object" || typeof check.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(check.id) ||
        ids.has(check.id)) throw new Error("Invalid or duplicate seed check id: " + check?.id);
    ids.add(check.id);
    if (Object.keys(check).some(key => !allowed.has(key)) ||
        stages.some(stage => stage in check && typeof check[stage] !== "function") ||
        typeof check.afterLoad !== "function") {
      throw new Error("Invalid seed check hooks: " + check.id);
    }
    if (Boolean(check.beforeResize) !== Boolean(check.afterResize)) {
      throw new Error("Unpaired resize hooks: " + check.id);
    }
  }
}

const seedIdOf = name => name.slice(3, -".seed-check.mjs".length);

// Resolve requested names to seed check ids. A name is a full id (z35-visual-chrome) or the
// short form before the first dash (z35) when that is unambiguous. Unknown or empty -> throws.
export function resolveSeedSelection(ids, requested) {
  if (!Array.isArray(requested) || !requested.length || requested.some(name => typeof name !== "string" || !name.trim())) {
    throw new Error("No seed check names given. Available: " + ids.join(", "));
  }
  const selected = new Set();
  for (const raw of requested) {
    const name = raw.trim();
    const matches = ids.includes(name) ? [name] : ids.filter(id => id.split("-")[0] === name);
    if (matches.length !== 1) {
      throw new Error((matches.length ? "Ambiguous" : "Unknown") + " seed check name: " + name + ". Available: " + ids.join(", "));
    }
    selected.add(matches[0]);
  }
  return [...selected];
}

// Parses the DF_NEXT_ACCEPTANCE_ONLY env value (comma-separated). undefined -> no filter (null).
export function parseSeedSelection(value) {
  return value === undefined ? null : value.split(",").map(name => name.trim()).filter(Boolean);
}

export async function seedCheckIds(directory) {
  const entries = await readdir(directory);
  return seedCheckNames(entries).map(seedIdOf);
}

// shard: { index, total } (DF_NEXT_SEED_SHARD in CI) keeps that share of the checks after validation and
// `only`, balanced by the seconds recorded in seed-durations.json (scripts/ci-balance.mjs).
export async function loadSeedChecks(directory, browserDirectory, { only, shard = null, durations = seedDurations } = {}) {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = seedCheckNames(entries.map(entry => entry.name));
  if (browserDirectory) assertSeedOwners(names, await readdir(browserDirectory));
  const regular = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  const checks = [];
  for (const name of names) {
    if (!regular.has(name)) throw new Error("Not a regular seed check file: " + name);
    const check = (await import(new URL(name, directory).href)).default;
    if (check?.id !== name.slice(3, -".seed-check.mjs".length)) {
      throw new Error("Seed check id does not match filename: " + name);
    }
    checks.push(check);
  }
  validateChecks(checks);
  if (only == null && !shard) return checks;
  // Filter only after the full owner check and full validation above; drops unnamed checks' hooks.
  const wanted = only == null ? null : new Set(resolveSeedSelection(checks.map(check => check.id), only));
  const selected = wanted ? checks.filter(check => wanted.has(check.id)) : checks;
  const selectedIds = selected.map(check => check.id);
  const mine = new Set(shard ? balancedShards(selectedIds, durations, shard.total)[shard.index - 1] : selectedIds);
  const filtered = selected.filter(check => mine.has(check.id));
  if (!filtered.length) throw new Error("No seed checks in this selection/shard");
  console.log("Seed checks loaded (filtered" + (shard ? ", shard " + shard.index + "/" + shard.total : "") + "): " +
    filtered.map(check => check.id).join(", "));
  return filtered;
}

export function createSeedDispatcher(checks) {
  validateChecks(checks);
  const state = new Map();
  const seconds = Object.fromEntries(checks.map(check => [check.id, 0]));
  async function timed(id, stage, run) {
    console.log("Seed check:", id, stage);
    const started = performance.now();
    try {
      return await run();
    } finally {
      seconds[id] += (performance.now() - started) / 1000;
    }
  }
  return {
    // Harness work that runs only because check `id` is loaded counts towards it.
    timed,
    // { id: whole seconds }, the shape of seed-durations.json.
    seconds: () => Object.fromEntries(Object.entries(seconds).map(([id, value]) => [id, Math.round(value)])),
    async setup(context) {
      for (const check of checks) {
        state.set(check.id, await timed(check.id, "setup", () => check.setup?.(context)));
      }
    },
    async run(stage, context) {
      if (!stages.includes(stage) || ["setup", "beforeResize", "resized", "afterResize"].includes(stage)) {
        throw new Error("Invalid seed dispatch stage: " + stage);
      }
      for (const check of checks) {
        if (check[stage]) {
          await timed(check.id, stage, () => check[stage](context, state.get(check.id)));
        }
      }
    },
    async aroundResize(context, resize) {
      const handles = new Map();
      let originalError;
      try {
        for (const check of checks) {
          if (check.beforeResize) {
            handles.set(check.id, await timed(check.id, "beforeResize", () => check.beforeResize(context, state.get(check.id))));
          }
        }
        await resize(async resizedContext => {
          for (const check of checks) {
            if (check.resized) {
              await timed(check.id, "resized", () => check.resized(resizedContext, state.get(check.id), handles.get(check.id)));
            }
          }
        });
      } catch (error) {
        originalError = error;
        throw error;
      } finally {
        const errors = [];
        for (const check of [...checks].reverse()) {
          if (handles.has(check.id)) {
            try {
              await timed(check.id, "afterResize", () => check.afterResize(context, state.get(check.id), handles.get(check.id)));
            } catch (error) {
              errors.push(error);
            }
          }
        }
        if (errors.length) throw new AggregateError(originalError ? [originalError, ...errors] : errors, "Seed resize cleanup failed");
      }
    },
  };
}
