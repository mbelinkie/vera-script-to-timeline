// Read-only GitHub issue-state check. No network in source or PR unit tests.
// Owners live in this repository, so the scheduled job's own token can read them.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const issueUrl = /^https:\/\/github\.com\/mbelinkie\/(vera-script-to-timeline)\/issues\/([1-9]\d*)$/u;

/** GitHub gave no usable answer. It says nothing about whether a ticket is open. */
export class GitHubUnavailable extends Error {}

export async function checkUnavailableOwners(controls, lookup) {
  if (!Array.isArray(controls)) throw new Error("unavailableControls inventory required");
  const owners = new Map();
  for (const row of controls) {
    if (!issueUrl.test(row?.issue ?? "")) throw new Error((row?.id ?? "control") + ": exact owner issue required");
    const ids = owners.get(row.issue) ?? [];
    ids.push(row.id);
    owners.set(row.issue, ids);
  }
  const failures = [];
  for (const [url, ids] of owners) {
    const [, repo, number] = issueUrl.exec(url);
    const api = "https://api.github.com/repos/mbelinkie/" + repo;
    const endpoint = api + "/issues/" + number;
    const label = url + " (" + ids.join(", ") + ")";
    let issue;
    try { issue = await lookup(endpoint); }
    catch (error) {
      // Asking about the rest would only repeat the same outage, ticket by ticket.
      if (error instanceof GitHubUnavailable) {
        throw new Error([...failures, "Could not check " + label + ": " + error.message +
          ". GitHub did not answer; this does not mean a ticket is closed. Run this job again."].join("\n"), { cause: error });
      }
      failures.push(label + ": issue lookup unavailable: " + error.message);
      continue;
    }
    if (!issue || issue.number !== Number(number) || issue.repository_url !== api ||
        issue.html_url !== url || Object.hasOwn(issue, "pull_request") ||
        !["open", "closed"].includes(issue.state)) {
      failures.push(label + ": not a matching GitHub issue");
    } else if (issue.state !== "open") failures.push(label + ": owner issue is closed");
  }
  if (failures.length) throw new Error(failures.join("\n"));
  return { controls: controls.length, issues: owners.size };
}

const retryDelays = [2_000, 5_000, 15_000];

/** `budget` bounds the whole run, so a slow GitHub ends in our message and not in the job's time limit. */
export function githubIssueLookup({ token, fetcher = fetch, now = Date.now, budget = 180_000,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const deadline = now() + budget;
  return async endpoint => {
    let reason = "no time left to ask";
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      if (attempt) await delay(retryDelays[attempt - 1]);
      if (now() >= deadline) break;
      let response, body;
      try {
        response = await fetcher(endpoint, {
          headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
            ...(token ? { Authorization: "Bearer " + token } : {}) },
          signal: AbortSignal.timeout(10_000), redirect: "error",
        });
        // The time limit also covers a reply that starts and then stalls.
        if (response.ok) body = await response.text();
      } catch { reason = "network or timeout"; continue; }
      if (response.ok) {
        try { return JSON.parse(body); } catch { throw new Error("malformed API response"); }
      }
      if (response.status === 429 || response.status >= 500 ||
          (response.status === 403 && response.headers?.get("x-ratelimit-remaining") === "0")) {
        reason = "HTTP " + response.status;
        continue;
      }
      if (response.status === 404 || response.status === 410) throw new Error("issue missing or inaccessible (HTTP " + response.status + ")");
      throw new Error("HTTP " + response.status);
    }
    throw new GitHubUnavailable(reason);
  };
}

export async function runOwnerCheck(file, lookup) {
  const manifest = JSON.parse(await readFile(file, "utf8"));
  return checkUnavailableOwners(manifest.unavailableControls, lookup);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runOwnerCheck(process.argv[2] ?? new URL("../../design/fidelity/composition.json", import.meta.url),
      githubIssueLookup({ token: process.env.GH_TOKEN }));
    console.log("Verified " + result.issues + " open issues for " + result.controls + " unavailable controls");
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
