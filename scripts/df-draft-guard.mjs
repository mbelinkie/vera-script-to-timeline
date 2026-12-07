#!/usr/bin/env node
// DFZ G (#1201): the CI guard for unattended Zodex design-fidelity drafts.
// A PR whose linked issue carries the label `df-draft` may only add `pending`
// regions to design/fidelity/regions.json (plus, under `df-draft-foundation`,
// the /next/ server pieces). Every other PR passes through untouched.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DRAFT_LABEL = "df-draft";
export const FOUNDATION_LABEL = "df-draft-foundation";
export const REGIONS_PATH = "design/fidelity/regions.json";
const BROWSER = "packages/project-service-host/browser/";
const BROWSER_NEXT = "packages/project-service-host/browser/next/";
const HOST_SRC = "packages/project-service-host/src/";
const SEED_SCRIPT = "scripts/seed-design-script.mjs";
// #1261: the df-lift measurement tool is shared; a draft may only add or edit
// region-owned files there (see scripts/df-lift/README.md "Adding a browser region").
const DF_LIFT = "scripts/df-lift/";
const DF_LIFT_REGION_OWNED = /^scripts\/df-lift\/(?:regions\/[^/]+\.lift\.json|README\.md|[^/]+\.(?:seed-check|measure-state)\.mjs|[^/]+-test-fixtures\.mjs|(?!next-seed\.test\.mjs$)[^/]+\.test\.mjs)$/;
const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundledDependencies", "bundleDependencies", "overrides", "resolutions", "workspaces"];
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "uv.lock", "poetry.lock"]);
// Keys that would loosen the gate: masks, tolerances, ignored properties.
const LOOSENING_KEY = /mask|toleran|ignore|threshold/i;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const base = (file) => file.slice(file.lastIndexOf("/") + 1);

export function isDraft(labels = []) {
  return labels.includes(DRAFT_LABEL) || labels.includes(FOUNDATION_LABEL);
}

function looseningKeys(value, trail = "") {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = Array.isArray(value) ? `${trail}[${key}]` : trail ? `${trail}.${key}` : key;
    return [...(!Array.isArray(value) && LOOSENING_KEY.test(key) ? [here] : []), ...looseningKeys(child, here)];
  });
}

function checkRegions(before, after) {
  const violations = [];
  const entries = (file) => (Array.isArray(file?.regions) ? file.regions : []);
  const old = new Map(entries(before).map((entry) => [entry?.id, entry]));
  const seen = new Set();
  if (before && after && !same({ ...before, regions: 0 }, { ...after, regions: 0 })) {
    violations.push(`${REGIONS_PATH}: top-level fields (other than regions) changed`);
  }
  for (const entry of entries(after)) {
    const id = entry?.id;
    if (typeof id !== "string") { violations.push(`${REGIONS_PATH}: a region has no string id`); continue; }
    if (seen.has(id)) violations.push(`${REGIONS_PATH}: region ${id} appears twice`);
    seen.add(id);
    if (old.has(id)) {
      if (!same(old.get(id), entry)) violations.push(`${REGIONS_PATH}: existing region ${id} was changed`);
      continue;
    }
    if (entry.status !== "pending") violations.push(`${REGIONS_PATH}: new region ${id} has status ${JSON.stringify(entry.status)}, it must be "pending"`);
    for (const key of looseningKeys(entry)) violations.push(`${REGIONS_PATH}: new region ${id} carries ${key} (no masks, tolerance or ignored properties)`);
  }
  for (const id of old.keys()) if (!seen.has(id)) violations.push(`${REGIONS_PATH}: existing region ${id} was removed`);
  return violations;
}

function checkPackage(file, before, after) {
  if (before === undefined || after === undefined) return [`${file}: changed (its dependency sections cannot be compared)`];
  return DEPENDENCY_SECTIONS.filter((section) => !same(before?.[section], after?.[section])).map((section) => `${file}: the ${section} section changed`);
}

/**
 * Apply the rules to one diff. Returns a list of violation strings, empty when the PR is fine.
 * files: changed paths (renames counted as a delete plus an add).
 * regionsBefore / regionsAfter: parsed regions.json at the merge base and at the head (null when absent).
 * packagesBefore / packagesAfter: optional { path: parsed package.json } for changed package.json files.
 * labels: labels of the linked issue(s). Without df-draft the check is a no-op.
 */
export function checkDiff({ files = [], regionsBefore = null, regionsAfter = null, labels = [], packagesBefore = {}, packagesAfter = {} }) {
  if (!isDraft(labels)) return [];
  const foundation = labels.includes(FOUNDATION_LABEL);
  const violations = [];
  for (const file of files) {
    if (file.startsWith("design/") && file !== REGIONS_PATH) violations.push(`${file}: nothing under design/ may change except ${REGIONS_PATH}`);
    else if (/^scripts\/visual-fidelity[^/]*\.mjs$/.test(file)) violations.push(`${file}: the fidelity gate may not change`);
    else if (/^scripts\/df-draft-guard[^/]*\.mjs$/.test(file)) violations.push(`${file}: the draft guard may not change`);
    else if (base(file) === "exceptions.json") violations.push(`${file}: exceptions may not change`);
    else if (file.startsWith(".github/")) violations.push(`${file}: .github/ may not change`);
    else if (LOCKFILES.has(base(file))) violations.push(`${file}: lockfiles may not change`);
    else if (base(file) === "package.json") violations.push(...checkPackage(file, packagesBefore[file], packagesAfter[file]));
    else if (file.startsWith(DF_LIFT) && !DF_LIFT_REGION_OWNED.test(file)) violations.push(`${file}: the shared df-lift measurement tool may not change; only region-owned files (regions/*.lift.json, *.seed-check.mjs, *.measure-state.mjs, *.test.mjs other than next-seed.test.mjs, README.md)`);
    else if (file.startsWith(BROWSER) && !file.startsWith(BROWSER_NEXT)) violations.push(`${file}: the old app (browser/) may not change, only browser/next/`);
    else if ((file.startsWith(HOST_SRC) || file === SEED_SCRIPT) && !foundation) violations.push(`${file}: only the df-draft-foundation ticket may change this`);
  }
  if (files.includes(REGIONS_PATH)) violations.push(...checkRegions(regionsBefore, regionsAfter));
  return violations;
}

// ---- CLI (CI only) ----

const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)/gi;

/** Linked issues: GitHub's own closing references plus Closes/Fixes keywords (GitHub skips the latter for non-default bases). */
export function linkedIssues(pr, repository, { gh = (args) => run("gh", args) } = {}) {
  const issues = new Map();
  const add = (repo, number) => issues.set(`${repo}#${number}`, { repo, number });
  const refs = JSON.parse(gh(["pr", "view", String(pr.number), "--repo", repository, "--json", "closingIssuesReferences,body,title"]));
  for (const ref of refs.closingIssuesReferences ?? []) add(ref.repository?.nameWithOwner ?? (ref.repository?.owner?.login ? `${ref.repository.owner.login}/${ref.repository.name}` : repository), ref.number);
  for (const match of `${refs.title ?? ""}\n${refs.body ?? ""}`.matchAll(CLOSING)) add(match[1] ?? repository, Number(match[2]));
  return [...issues.values()];
}

function show(ref, file) {
  try { return JSON.parse(run("git", ["show", `${ref}:${file}`])); } catch { return null; }
}

function main() {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request") { console.log("not a pull_request event: nothing to guard"); return 0; }
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const repository = process.env.GITHUB_REPOSITORY;
  const issues = linkedIssues(event.pull_request, repository);
  const labels = new Set();
  for (const issue of issues) {
    const found = JSON.parse(run("gh", ["issue", "view", String(issue.number), "--repo", issue.repo, "--json", "labels"]));
    for (const label of found.labels ?? []) labels.add(label.name);
  }
  console.log(`linked issues: ${issues.map((issue) => `${issue.repo}#${issue.number}`).join(", ") || "none"}`);
  if (!isDraft([...labels])) { console.log("not a df-draft PR"); return 0; }
  const head = event.pull_request.head.sha;
  const mergeBase = run("git", ["merge-base", event.pull_request.base.sha, head]).trim();
  const files = run("git", ["diff", "--no-renames", "--name-only", mergeBase, head]).split("\n").filter(Boolean);
  const packages = files.filter((file) => base(file) === "package.json");
  const violations = checkDiff({
    files,
    labels: [...labels],
    regionsBefore: show(mergeBase, REGIONS_PATH),
    regionsAfter: show(head, REGIONS_PATH),
    packagesBefore: Object.fromEntries(packages.map((file) => [file, show(mergeBase, file)])),
    packagesAfter: Object.fromEntries(packages.map((file) => [file, show(head, file)])),
  });
  if (!violations.length) { console.log(`df-draft PR is within bounds (${files.length} files)`); return 0; }
  console.log(`df-draft guard: ${violations.length} violation(s)`);
  for (const violation of violations) console.log(`::error::${violation}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(); } catch (error) { console.error(`df-draft guard could not run: ${error.message}`); process.exitCode = 1; }
}
