import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { checkUnavailableOwners, githubIssueLookup, GitHubUnavailable } from "./unavailable-owner-check.mjs";

const url = "https://github.com/mbelinkie/vera-script-to-timeline/issues/123";
const row = { id: "script.test", issue: url };
const issue = { number: 123, repository_url: "https://api.github.com/repos/mbelinkie/vera-script-to-timeline", html_url: url, state: "open" };
test("checks an exact issue once for all of its controls", async () => {
  let calls = 0;
  assert.deepEqual(await checkUnavailableOwners([row, {...row, id:"script.other"}], async endpoint => {
    calls++;
    assert.equal(endpoint, issue.repository_url + "/issues/123");
    return issue;
  }), {controls:2, issues:1});
  assert.equal(calls, 1);
});
test("closed, missing, PR, wrong repo/id, malformed and API failure fail closed", async () => {
  for (const [value, reason] of [
    [{...issue, state:"closed"}, /owner issue is closed/],
    [null, /not a matching GitHub issue/],
    [{...issue, pull_request:{}}, /not a matching/],
    [{...issue, repository_url:"https://api.github.com/repos/another/repo"}, /not a matching/],
    [{...issue, number:124}, /not a matching/],
    [{...issue, state:"unknown"}, /not a matching/],
  ]) await assert.rejects(checkUnavailableOwners([row], async () => value), reason);
  await assert.rejects(checkUnavailableOwners([row], async () => { throw Error("HTTP 403"); }), /lookup unavailable: HTTP 403/);
  await assert.rejects(checkUnavailableOwners([{id:row.id}], async () => issue), /exact owner issue required/);
});
const reply = (status, body, headers = {}) => ({status, ok:status === 200, text:async()=>JSON.stringify(body),
  headers:{get:name=>headers[name] ?? null}});
test("a slow or failing GitHub is asked again, and a lasting outage is named as one", async () => {
  let calls = 0;
  const waits = [];
  const delay = async ms => { waits.push(ms); };
  const lookup = githubIssueLookup({ delay, fetcher:async()=>{
    calls++;
    if (calls === 1) throw Error("timeout");
    return calls === 2 ? reply(503) : reply(200,issue);
  } });
  assert.deepEqual(await lookup("endpoint"), issue);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [2_000, 5_000]);
  for (const [answer, attemptsExpected, pattern, outage] of [
    [reply(404),1,/missing or inaccessible/,false], [reply(403),1,/HTTP 403/,false],
    [reply(503),4,/HTTP 503/,true], [reply(403,null,{"x-ratelimit-remaining":"0"}),4,/HTTP 403/,true],
    [null,4,/network or timeout/,true]]) {
    let attempts = 0;
    await assert.rejects(githubIssueLookup({delay, fetcher:async()=>{ attempts++; if (!answer) throw Error("stalled"); return answer; }})("endpoint"),
      error => pattern.test(error.message) && error instanceof GitHubUnavailable === outage);
    assert.equal(attempts, attemptsExpected);
  }
});
test("an outage stops the run with one clear message, never a closed ticket", async () => {
  let calls = 0;
  const other = {...row, id:"script.other", issue:url.replace("123","124")};
  await assert.rejects(checkUnavailableOwners([row, other], async () => { calls++; throw new GitHubUnavailable("HTTP 503"); }), error => {
    assert.match(error.message, /GitHub did not answer; this does not mean a ticket is closed/);
    assert.doesNotMatch(error.message, /owner issue is closed/);
    return true;
  });
  assert.equal(calls, 1);
  // The whole run has one time budget, well inside the job's five minutes.
  let time = 0;
  const lookup = githubIssueLookup({ now:()=>time, budget:1_000, delay:async()=>{}, fetcher:async()=>{ calls++; time += 600; throw Error("slow"); } });
  calls = 0;
  await assert.rejects(lookup("endpoint"), GitHubUnavailable);
  assert.equal(calls, 2);
  await assert.rejects(lookup("endpoint"), /no time left/);
  assert.equal(calls, 2);
});
test("only tickets in this repository can own a control", async () => {
  await assert.rejects(checkUnavailableOwners([{...row, issue:"https://github.com/mbelinkie/vera-research-video-clips/issues/123"}],
    async () => issue), /exact owner issue required/);
});
test("schedule job does not depend on main-head dispatch decision", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/main-validate.yml", import.meta.url),"utf8");
  const job = workflow.split("\n  unavailable-owners:")[1];
  assert.ok(job);
  assert.match(job,/github.event_name == 'schedule' \|\| github.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(job,/\bneeds:|\bactions: write|continue-on-error:/);
  assert.match(job,/issues: read/);
  assert.match(job,/ref: main/);
  assert.match(job,/persist-credentials: false/);
  assert.match(job,/node scripts\/df-lift\/unavailable-owner-check.mjs/);
});
