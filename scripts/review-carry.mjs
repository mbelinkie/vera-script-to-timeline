#!/usr/bin/env node
// Carry a review PASS over a catch-up merge (Producer, 2026-12-11, #1456).
//
//   npm run review:carry -- <pr> [--dry-run]
//
// When every commit after the last reviewed one is a merge of main, and the
// PR's own change against main is the same as at the reviewed commit, the
// review statuses are copied to the new head. Anything else needs a review.
// "The same": every added and removed line matches, in order, under the same
// function-context header. Line numbers and `index` blob ids may differ,
// since main may add lines around the PR's. To catch moves hidden by that
// normalization, each merge tree must also match Git's clean two-parent merge.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const CONTEXTS = ["independent-review", "claude-review"];
const MAX_MERGES = 20;

/** The PR's own change with line numbers and blob ids removed. */
export function normalizeOwnDiff(patch) {
  return patch
    .split("\n")
    .filter((line) => !line.startsWith("index "))
    .map((line) => line.replace(/^@@ -[\d,]+ \+[\d,]+ @@/, "@@"))
    .join("\n");
}

/**
 * Walk first parents from head. Returns { reviewed, statuses, merges } or { reason }.
 * git: { isMainMerge(sha), firstParent(sha), onMain(sha) }.
 * reviewOf(sha): null when there is no independent-review status, else
 * { state, statuses } with the successful CONTEXTS statuses.
 */
export async function findReviewed(head, git, reviewOf) {
  const own = await reviewOf(head);
  if (own) return { reason: `${short(head)} already has an independent-review status (${own.state})` };
  const merges = [];
  let sha = head;
  for (let i = 0; i < MAX_MERGES; i++) {
    if (!git.isMainMerge(sha)) return { reason: `${short(sha)} is not a merge of main` };
    merges.push(sha);
    sha = git.firstParent(sha);
    if (git.onMain(sha)) return { reason: "no reviewed commit on this branch" };
    const review = await reviewOf(sha);
    if (review?.state === "success") return { reviewed: sha, statuses: review.statuses, merges };
    if (review) return { reason: `the last review, on ${short(sha)}, is ${review.state}` };
  }
  return { reason: `more than ${MAX_MERGES} merges since the last review` };
}

const short = (sha) => sha.slice(0, 8);

export function gitRunner(cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  const ok = (...args) => {
    try {
      git(...args);
      return true;
    } catch {
      return false;
    }
  };
  const main = "refs/remotes/origin/main";
  const parents = (sha) => git("rev-list", "--parents", "-n", "1", sha).trim().split(" ").slice(1);
  return {
    git,
    isMainMerge: (sha) => {
      const [, ...others] = parents(sha);
      return others.length > 0 && others.every((p) => ok("merge-base", "--is-ancestor", p, main));
    },
    isCleanMerge: (sha) => {
      const commits = parents(sha);
      if (commits.length !== 2) return false;
      try {
        const expected = git("merge-tree", "--write-tree", ...commits).trim();
        return expected === git("rev-parse", sha + "^{tree}").trim();
      } catch {
        // Conflicts and Git versions without --write-tree require fresh review.
        return false;
      }
    },
    firstParent: (sha) => parents(sha)[0],
    onMain: (sha) => ok("merge-base", "--is-ancestor", sha, main),
    ownDiff: (sha) => {
      const base = git("merge-base", main, sha).trim();
      return normalizeOwnDiff(
        git("-c", "core.quotePath=true", "diff", "-U0", "--binary", "--no-renames", "--no-color", "--no-ext-diff",
          "--src-prefix=a/", "--dst-prefix=b/", base, sha),
      );
    },
  };
}

/** Compare the reviewed commit and head; returns { carry, reason }. */
export async function decide(head, git, reviewOf) {
  const found = await findReviewed(head, git, reviewOf);
  if (!found.reviewed) return { carry: false, reason: found.reason };
  if (git.ownDiff(found.reviewed) !== git.ownDiff(head)) {
    return { carry: false, reason: `the PR's own change differs from reviewed ${short(found.reviewed)}` };
  }
  for (const sha of found.merges) {
    if (!git.isCleanMerge(sha)) {
      return { carry: false, reason: `${short(sha)} is not a clean automatic merge` };
    }
  }
  return { carry: true, ...found };
}

function gh(args, input) {
  return execFileSync("gh", ["api", ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "inherit"] });
}

async function main(argv) {
  const pr = argv.find((a) => /^\d+$/.test(a));
  const dryRun = argv.includes("--dry-run");
  if (!pr) throw new Error("usage: npm run review:carry -- <pr> [--dry-run]");
  const repo = process.env.GITHUB_REPOSITORY ?? JSON.parse(execFileSync("gh", ["repo", "view", "--json", "nameWithOwner"], { encoding: "utf8" })).nameWithOwner;
  const head = JSON.parse(gh([`repos/${repo}/pulls/${pr}`])).head.sha;
  const runner = gitRunner();
  runner.git("fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main", `+refs/pull/${pr}/head:refs/remotes/origin/pr/${pr}`);
  const reviewOf = async (sha) => {
    // Latest status per context, so a later FAIL hides an earlier PASS.
    const { statuses } = JSON.parse(gh([`repos/${repo}/commits/${sha}/status`]));
    const review = statuses.find((s) => s.context === "independent-review");
    if (!review) return null;
    return { state: review.state, statuses: statuses.filter((s) => CONTEXTS.includes(s.context) && s.state === "success") };
  };
  const result = await decide(head, runner, reviewOf);
  if (!result.carry) {
    console.log(`PR #${pr} ${short(head)}: not carried: ${result.reason}.`);
    return;
  }
  const description = `PASS carried from ${short(result.reviewed)}: main merge only, PR diff identical`;
  console.log(`PR #${pr} ${short(head)}: ${description}${dryRun ? " (dry run)" : ""}.`);
  if (dryRun) return;
  for (const { context, target_url } of result.statuses) {
    const body = { state: "success", context, description };
    if (target_url) body.target_url = target_url;
    gh(["-X", "POST", `repos/${repo}/statuses/${head}`, "--input", "-"], JSON.stringify(body));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
