// DF-13 (#1137): the gate measures the new front end (/next/) on the seeded Harbor Lights project.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { NEXT_READY_TIMEOUT_MS, appHostsFor, nextProjectUrl, startSeededApp } from "./visual-fidelity-capture.mjs";

const seeded = { origin: "http://127.0.0.1:41234", projectId: "c7120289-0914-5a17-a07c-00c5e7ce3dff", saved: { revision: 119 } };
const fakePage = (state) => ({ context: () => ({ storageState: async () => state }) });

test("seeds once and keeps the seeded host open until the gate stops it", async () => {
  const events = [];
  const seedRun = async (afterSeed) => {
    events.push("seeding");
    await afterSeed({ ...seeded, page: fakePage({ origins: [{ origin: seeded.origin, localStorage: [] }] }) });
    events.push("host closed");
    return { projectId: seeded.projectId };
  };
  const app = await startSeededApp(seedRun);
  assert.equal(app.origin, seeded.origin);
  assert.equal(app.projectId, seeded.projectId);
  assert.equal(app.revision, 119);
  assert.deepEqual(app.storageState, { origins: [{ origin: seeded.origin, localStorage: [] }] });
  await tick();
  assert.deepEqual(events, ["seeding"], "the host stays up while the gate measures");
  await app.stop();
  assert.deepEqual(events, ["seeding", "host closed"]);
});

test("a seed that fails, or ends without reaching the project, fails the start", async () => {
  await assert.rejects(startSeededApp(async () => { throw new Error("the fidelity host exited (1)"); }), /host exited/u);
  await assert.rejects(startSeededApp(async () => ({})), /without opening the project/u);
});

test("the gate starts only the hosts its selected regions need", () => {
  const region = (state) => ({ id: state ?? "none", app: state ? { state } : null });
  assert.deepEqual(appHostsFor([region(null)]), { classic: false, next: false });
  assert.deepEqual(appHostsFor([region("new-project"), region("home")]), { classic: true, next: false });
  assert.deepEqual(appHostsFor([region("next-project")]), { classic: false, next: true });
  assert.deepEqual(appHostsFor([region("next-project"), region("new-project")]), { classic: true, next: true });
});

test("the next-project state opens /next/ on the seeded project", () => {
  assert.equal(nextProjectUrl(seeded), "http://127.0.0.1:41234/next/?project=c7120289-0914-5a17-a07c-00c5e7ce3dff");
});

test("a /next/ state comes from the df-lift state hooks, and an unreachable one says why", async () => {
  const { nextStatePlan } = await import("./visual-fidelity-capture.mjs");
  const base = { id: "s03.dfz-frame.default", state: "s03.default", app: { state: "next-project" } };
  assert.deepEqual((await nextStatePlan(base, [])).plan.query, {});
  const hook = { matches: (region) => region.id === "s03.dfz-z45.comments", plan: () => ({ query: { "z11-state": "comments" } }) };
  const comments = { ...base, id: "s03.dfz-z45.comments", state: "s03.comments" };
  assert.deepEqual((await nextStatePlan(comments, [hook])).plan.query, { "z11-state": "comments" });
  assert.equal(nextProjectUrl(seeded, { "z11-state": "comments" }),
    "http://127.0.0.1:41234/next/?project=c7120289-0914-5a17-a07c-00c5e7ce3dff&z11-state=comments");
  const stash = await nextStatePlan({ ...base, id: "s03.dfz-z44.stash", state: "s03.stash" }, [hook]);
  assert.equal(stash.plan, null);
  assert.match(stash.reason, /cannot reach state s03.stash/u);
  const declared = await nextStatePlan({ ...base, state: "s03.stash-empty",
    app: { state: "next-project", unreachable: "The seeded project always has Stash items." } }, []);
  assert.equal(declared.reason, "The seeded project always has Stash items.");
});

test("the /next/ ready wait outlasts the app's three chained 12 s Research reads (#1384)", async () => {
  const appReadTimeoutMs = 12_000;
  for (const file of ["read-project.js", "z42-catalog.js"]) {
    const source = await readFile(path.join(import.meta.dirname, "../packages/project-service-host/browser/next", file), "utf8");
    assert.match(source, /AbortSignal\.timeout\(12_000\)/u, `${file} still times out a read at 12 s`);
  }
  assert.ok(NEXT_READY_TIMEOUT_MS > 3 * appReadTimeoutMs, "ready wait exceeds the chained read timeouts");
  assert.ok(Number.isFinite(NEXT_READY_TIMEOUT_MS), "a page that never becomes ready still fails");
});
