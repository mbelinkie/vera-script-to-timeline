// Which expensive Validate job families a pull request's changes can affect.
//
// Each changed path maps to the areas whose tests read it. A path that no rule
// names, or that touches shared config, lockfiles, CI or test infrastructure,
// selects every area: when unsure, the jobs run. Pushes and manual runs always
// select every area. The cheap jobs (lint, types and the other TypeScript
// tests, the DF draft guard) always run and are not gated here.
//
// Areas:
//   python       - Python tests (6 shards)
//   service_host - service-host tests (4 shards)
//   design       - design seed, r30 versus r36, C0 sheet, and unless skipped by
//                  their own lists below, design fidelity shards and lift drift
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { lockedFidelityPaths, nulDelimitedPaths, RUNTIME_MARKDOWN_PATHS } from "./ci-docs-only.mjs";

export const AREAS = Object.freeze(["python", "service_host", "design"]);
const ALL = AREAS;
const NONE = Object.freeze([]);
const PYTHON = Object.freeze(["python"]);
const DESIGN = Object.freeze(["design"]);
// The service host serves the app the design jobs render, so whatever the
// service host runs on also feeds the design jobs.
const SERVICE_HOST_AND_DESIGN = Object.freeze(["service_host", "design"]);

const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const runtimeMarkdownPaths = new Set(RUNTIME_MARKDOWN_PATHS);

/**
 * First match wins. Workspace dependencies (package.json): project-service-host
 * uses contracts, project-authorization, -builds, -collaboration, -documents.
 * Python tests run packages/contracts CLIs and the word-timing workspace. The
 * service host and the design seed spawn vera_timeline_agent, and read
 * tests/data and design/fidelity.
 */
export const RULES = Object.freeze([
  // Shared config, lockfiles, CI and test infrastructure: everything.
  { pattern: /^\.github\//, areas: ALL },
  {
    pattern:
      /^(package\.json|package-lock\.json|uv\.lock|pyproject\.toml|\.python-version|\.nvmrc|tsconfig\.base\.json|eslint\.config\.mjs|conftest\.py|ci_shards\.py|\.gitattributes)$/,
    areas: ALL,
  },
  { pattern: /^scripts\/ci-/, areas: ALL },
  { pattern: /^packages\/[^/]+\/(package\.json|tsconfig[^/]*\.json|vitest[^/]*\.[cm]?[jt]s)$/, areas: ALL },
  { pattern: /^contracts\//, areas: ALL },
  { pattern: /^packages\/contracts\//, areas: ALL },
  { pattern: /^python\//, areas: ALL },
  { pattern: /^tests\/data\//, areas: ALL },

  // Service-host tests feed only the service-host jobs, except the test app
  // host the design jobs start (scripts/visual-fidelity-capture.mjs,
  // scripts/seed-design-script.mjs) and what it imports.
  { pattern: /^packages\/project-service-host\/test\/(fidelity-app-host|loopback-port|clip-breaker-fidelity-fixture|youtube-presentation-(seed|capture)-fixture|page-capture-(worker|seed)-fixture|research-binding-proof-media|account-fixture|research-range-fixture)\.ts$/, areas: SERVICE_HOST_AND_DESIGN },
  { pattern: /^packages\/project-service-host\/test\//, areas: Object.freeze(["service_host"]) },

  // Service host, its workspace dependencies and the web UI it serves.
  { pattern: /^packages\/(project-service-host|project-authorization|project-builds|project-collaboration|project-documents)\//, areas: SERVICE_HOST_AND_DESIGN },
  { pattern: /^design\//, areas: SERVICE_HOST_AND_DESIGN },

  // Design tooling (fidelity gate, lift recipes, seed and long-script checks).
  { pattern: /^scripts\/(df-lift\/|visual-fidelity|design-|seed-design-|long-script)/, areas: DESIGN },

  // Python-only inputs.
  { pattern: /^packages\/word-timing\//, areas: PYTHON },
  { pattern: /^(tests|fixtures|integrations|experiments|tools|out|output)\//, areas: PYTHON },
  { pattern: /^scripts\/(word-timing\/|[^/]+\.py$)/, areas: PYTHON },

  // The Python Build agent runs this adapter and the masks it draws (#1871).
  { pattern: /^packages\/(public-page-capture|spotlight-matte)\/src\//, areas: PYTHON },
  { pattern: /^packages\/public-page-capture\/test\/support\/ordinary-pdf-build-host\.ts$/, areas: PYTHON },

  // The QA backup and restore operators, run by the service-host tests.
  { pattern: /^scripts\/stt-qa-[^/]+\.sh$/, areas: Object.freeze(["service_host"]) },

  // Workspaces and Node scripts only the always-run TypeScript job tests.
  // Other shell scripts are unknown paths: they run everything.
  { pattern: /^packages\/(public-page-capture|spotlight-evidence|spotlight-matte|tooling-smoke)\//, areas: NONE },
  { pattern: /^scripts\/[^/]+\.mjs$/, areas: NONE },

  // Prose. Runtime and locked-design Markdown are handled before these rules.
  { pattern: /^docs\/.+\.md$/, areas: NONE },
  { pattern: /^\.agents\/.+\.md$/, areas: NONE },
  { pattern: /^[^/]+\.md$/, areas: NONE },
]);

/** The areas one path selects. Unknown paths select every area. */
export function areasForPath(filePath, { locked = new Set() } = {}) {
  if (runtimeMarkdownPaths.has(filePath)) return ALL;
  if (locked.has(filePath)) return SERVICE_HOST_AND_DESIGN;
  for (const { pattern, areas } of RULES) if (pattern.test(filePath)) return areas;
  return ALL;
}

/** Union of areas for a list of changed paths, as { python: bool, ... }. */
export function areasForPaths(changedPaths, options) {
  const selected = new Set();
  for (const filePath of changedPaths) for (const area of areasForPath(filePath, options)) selected.add(area);
  return Object.fromEntries(AREAS.map((area) => [area, selected.has(area)]));
}

// The lift drift check is one of the design jobs, but it only replays recipes
// against the locked designs. These design-area paths cannot change its result;
// anything else that selects design, unknown paths included, runs it.
const LIFT_UNAFFECTED = Object.freeze([
  /^packages\/(project-service-host|project-authorization|project-builds|project-collaboration|project-documents)\/(?!(.*\/)?(package\.json|tsconfig[^/]*\.json|vitest[^/]*\.[cm]?[jt]s)$)(?!.*\.generated\.(js|css)$)/,
  /^scripts\/(design-|seed-design-|long-script)/,
  /^scripts\/df-lift\/.*\.(seed-check|test|measure-state)\.mjs$/,
  /^(python|contracts|packages\/contracts|tests\/data)\//,
]);

/** Whether one changed path can change the lift drift check's result. */
export function affectsLift(filePath, options) {
  return areasForPath(filePath, options).includes("design") && !LIFT_UNAFFECTED.some((pattern) => pattern.test(filePath));
}

// The design fidelity jobs compare pictures of the seeded app with the locked
// designs. These design-area paths never reach that app: neither the page, nor
// the host that serves it, nor the Python worker it starts imports them.
// ci-areas.test.mjs traces those imports and fails if one is reached; then
// remove it here. Anything else that selects design, unknown paths included,
// runs the comparison. The design seed still runs for all of them.
const FIDELITY_UNAFFECTED = Object.freeze([
  // Tests, except the one fixture the app host imports.
  /^packages\/(contracts|project-authorization|project-builds|project-collaboration|project-documents)\/test\/(?!issue-367-fixture\.ts$)/,
  // Test data, except the script and capture observation the app host seeds from.
  /^tests\/data\/(?!authoring_v2\/|issue_39_public_page_capture\/provenance-revision-observation\.json$)/,
  // Command-line tools and backend modules the app host does not import.
  /^packages\/contracts\/src\/(issue-(144|189|191|192)-|outbound-review|presenter-framing|selective-outbound)[^/]*\.ts$/,
  /^packages\/contracts\/src\/(graphic-provenance|prompter-export-cli|research-clip-cli|review-word-cuts-cli|shoot-registration|subtitle-captions)\.ts$/,
  /^packages\/project-service-host\/src\/(export-authoring|local-relink-verifier|migrate-shared|qa-smoke|qa-smoke-checks|relocate-archive|serve-shared)\.ts$/,
  // Python: narration, building, Resolve read-back, review and presenter work.
  // The app host's Research media worker and presenter import (#1966) use many others, so not python/ as a whole.
  /^python\/vera_timeline_agent\/narration\/(?!(__init__|cache|models|normalize)\.py$)[^/]+\.py$/,
  /^python\/vera_timeline_agent\/(after_effects_inspection|companion_readiness|inbound_|issue\d+_|prep_media(_inputs|_narration)?\.|recorded_(?!word_evidence\.py$)|resolve_inventory|review_(?!(ingest|proxy)\.py$)|roundtrip_|three_way_compare|timeline_)[^/]*py$/,
  /^python\/vera_timeline_agent\/build_(agent_service|compile_stage|composition|composition_cli|jobs_cli|media_stage|music_warnings|narration_stage|package_stage|studio_[^/]+|submission_inputs|timeline_cli)\.py$/,
  /^python\/vera_timeline_agent\/presenter_(approvals|approvals_cli|audio|conform|framing|framing_mapping|master|source)\.py$/,
  /^python\/vera_timeline_agent\/(changed_rows|observe_timeline|readback_timeline|update_timeline|studio_assembly|studio_assembly_acceptance|studio_graphics|studio_graphics_workflow|studio_spike)_cli\.py$/,
]);

// The app host imports these too, though on their own they select no design job.
// Beside a path listed above they keep the comparison running, as before.
const FIDELITY_REACHED = /^(packages\/(public-page-capture|spotlight-matte)\/(?!test\/)|scripts\/clip-breaker-fidelity-state\.mjs$)/;

/** Whether one changed path can change what the design fidelity jobs draw. */
export function affectsFidelity(filePath, options) {
  if (options?.locked?.has(filePath) || FIDELITY_REACHED.test(filePath)) return true;
  // Runtime Markdown is prose that only tests read.
  if (runtimeMarkdownPaths.has(filePath)) return false;
  return areasForPath(filePath, options).includes("design") && !FIDELITY_UNAFFECTED.some((pattern) => pattern.test(filePath));
}

const allAreas = () => Object.fromEntries(AREAS.map((area) => [area, true]));

export function classifyAreas(options) {
  const changed = changedIn(options);
  return changed ? areasForPaths(changed.paths, changed) : allAreas();
}

/** Whether the lift drift check must run; true whenever the changes are unknown. */
export function classifyLift(options) {
  const changed = changedIn(options);
  return !changed || changed.paths.some((filePath) => affectsLift(filePath, changed));
}

/** Whether the design fidelity jobs must run; true whenever the changes are unknown. */
export function classifyFidelity(options) {
  const changed = changedIn(options);
  return !changed || changed.paths.some((filePath) => affectsFidelity(filePath, changed));
}

/** The pull request's changed paths and locked docs, or null to run everything. */
function changedIn({ eventName, baseSha, headSha, cwd = process.cwd() }) {
  if (eventName !== "pull_request") return null;
  if (!COMMIT_SHA.test(baseSha ?? "") || !COMMIT_SHA.test(headSha ?? "")) {
    throw new Error("Pull request base and head must be commit SHAs");
  }
  const mergeBase = execFileSync("git", ["merge-base", baseSha, headSha], { cwd, encoding: "utf8" }).trim();
  if (!COMMIT_SHA.test(mergeBase)) throw new Error("Git returned an invalid merge base");
  const changedPaths = nulDelimitedPaths(
    execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", "--no-ext-diff", "--no-textconv", mergeBase, headSha], {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
  if (!changedPaths || changedPaths.length === 0) return null;

  // Docs paths locked by the design references feed the design jobs. Read the
  // lock from every commit involved, so a PR cannot unlock and edit at once.
  const locked = new Set();
  for (const treeSha of new Set([mergeBase, baseSha, headSha])) {
    const paths = lockedFidelityPaths(cwd, treeSha);
    if (!paths) return null;
    for (const filePath of paths) locked.add(filePath);
  }
  return { paths: changedPaths, locked };
}

function main() {
  const options = {
    eventName: process.env.GITHUB_EVENT_NAME,
    baseSha: process.env.VERA_BASE_SHA,
    headSha: process.env.VERA_HEAD_SHA,
  };
  const areas = classifyAreas(options);
  if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is required");
  const lines = [...AREAS.map((area) => `${area}=${areas[area]}`), `lift=${classifyLift(options)}`, `fidelity=${classifyFidelity(options)}`];
  console.log(lines.join("\n"));
  appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
