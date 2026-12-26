import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { checkUnavailableOwners, githubIssueLookup } from "./unavailable-owner-check.mjs";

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
test("bounded API retry and safe missing/auth diagnostics", async () => {
  const make = (status, body) => ({status, ok:status === 200, json:async()=>body});
  let calls = 0;
  const lookup = githubIssueLookup({ delay:async()=>{}, fetcher:async()=>++calls === 1 ? make(503) : make(200,issue) });
  assert.equal(await lookup("endpoint"), issue);
  assert.equal(calls, 2);
  for (const [status, pattern] of [[404,/missing or inaccessible/],[403,/HTTP 403/],[503,/HTTP 503/]]) {
    let attempts = 0;
    await assert.rejects(githubIssueLookup({delay:async()=>{}, fetcher:async()=>{ attempts++; return make(status); }})("endpoint"), pattern);
    assert.equal(attempts, status === 503 ? 2 : 1);
  }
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
