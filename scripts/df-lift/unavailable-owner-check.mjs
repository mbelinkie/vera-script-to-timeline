// Read-only GitHub issue-state check. No network in source or PR unit tests.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const issueUrl = /^https:\/\/github\.com\/mbelinkie\/(vera-script-to-timeline|vera-research-video-clips)\/issues\/([1-9]\d*)$/u;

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
    catch (error) { failures.push(label + ": issue lookup unavailable: " + error.message); continue; }
    if (!issue || issue.number !== Number(number) || issue.repository_url !== api ||
        issue.html_url !== url || Object.hasOwn(issue, "pull_request") ||
        !["open", "closed"].includes(issue.state)) {
      failures.push(label + ": not a matching GitHub issue");
    } else if (issue.state !== "open") failures.push(label + ": owner issue is closed");
  }
  if (failures.length) throw new Error(failures.join("\n"));
  return { controls: controls.length, issues: owners.size };
}

export function githubIssueLookup({ token, fetcher = fetch, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  return async endpoint => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let response;
      try {
        response = await fetcher(endpoint, {
          headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
            ...(token ? { Authorization: "Bearer " + token } : {}) },
          signal: AbortSignal.timeout(10000), redirect: "error",
        });
      } catch {
        if (attempt === 0) { await delay(500); continue; }
        throw new Error("network or timeout");
      }
      if (response.ok) {
        try { return await response.json(); } catch { throw new Error("malformed API response"); }
      }
      if ((response.status === 429 || response.status >= 500) && attempt === 0) { await delay(500); continue; }
      if (response.status === 404 || response.status === 410) throw new Error("issue missing or inaccessible (HTTP " + response.status + ")");
      throw new Error("HTTP " + response.status);
    }
    throw new Error("issue lookup unavailable");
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
