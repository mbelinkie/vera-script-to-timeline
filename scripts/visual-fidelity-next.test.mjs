// DF-13 (#1137): the gate measures the new front end (/next/) on the seeded Harbor Lights project.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { appHostsFor, captureRegionApp, nextProjectUrl, startSeededApp } from "./visual-fidelity-capture.mjs";
import { blockingFailures } from "./visual-fidelity.mjs";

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

test("invalid next state plans fail only their region; a later region is measured", async () => {
  const base = { id: "default", state: "s03.default", app: { state: "next-project" } };
  const reason = "The seeded project always has Stash items.";
  const hook = { matches: (region) => region.id === "conflict", plan: () => ({ query: {} }) };
  const hooks = [hook, { ...hook }];
  const cases = [
    [{ ...base, id: "short", app: { ...base.app, unreachable: "no" } }, /app.unreachable needs a specific reason/u],
    [{ ...base, id: "typed", app: { ...base.app, unreachable: true } }, /app.unreachable needs a specific reason/u],
    [{ ...base, id: "conflict" }, /ambiguous state hook/u],
    [{ ...base, id: "contradiction", app: { ...base.app, unreachable: reason } }, /declared unreachable but the seeded app reaches it/u],
  ];
  const calls = [];
  const measure = async (plan) => {
    calls.push(plan);
    return { measured: true, pass: true };
  };
  const results = [];
  for (const [region, diagnostic] of cases) {
    const app = await captureRegionApp(region, measure, hooks);
    assert.equal(app.measured, false);
    assert.equal(app.pass, false);
    assert.equal(app.captureFailed, true);
    assert.match(app.reason, diagnostic);
    assert.ok(app.reason.includes(region.id));
    results.push({ region: region.id, viewport: "1280x800", status: "pending", selfCheck: { pass: true }, app });
  }
  assert.deepEqual(calls, [], "invalid plans never open the app");
  assert.deepEqual(await captureRegionApp(base, measure, hooks), { measured: true, pass: true });
  assert.deepEqual(calls, [{ query: {}, label: "live seeded default" }]);
  assert.deepEqual(blockingFailures(results), [], "pending capture failures are report-only");
  const locked = { ...results[0], status: "locked" };
  const failures = blockingFailures([locked, ...results.slice(1)]);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /short at 1280x800: locked region: .*app.unreachable needs a specific reason/u);
});

test("the per-region capture preserves ordinary refusal, classic capture and measurement failures", async () => {
  const base = { id: "stash", state: "s03.stash", app: { state: "next-project" } };
  const reason = "The seeded project always has Stash items.";
  const neverMeasure = () => assert.fail("unreachable region must not be measured");
  assert.deepEqual(await captureRegionApp({ ...base, app: { ...base.app, unreachable: reason } }, neverMeasure, []),
    { measured: false, reason });
  assert.deepEqual(await captureRegionApp(base, neverMeasure, []),
    { measured: false, reason: "the seeded /next/ cannot reach state s03.stash yet (no df-lift state hook)" });
  assert.deepEqual(await captureRegionApp({ ...base, id: "header.role-viewer" }, neverMeasure, []),
    { measured: false, reason: "the seeded /next/ cannot reach state s03.stash yet (no df-lift state hook)" });
  const next = { ...base, state: "s03.default" };
  assert.deepEqual(await captureRegionApp(next, async () => { throw new Error("selector missing\nextra details"); }, []),
    { measured: false, pass: false, captureFailed: true, reason: "app side could not be captured: selector missing" });
  const classic = { ...base, app: { state: "home" } };
  assert.deepEqual(await captureRegionApp(classic, async (plan) => {
    assert.equal(plan, undefined);
    return { measured: true, pass: false };
  }, [{ matches: () => assert.fail("classic capture must not resolve next state") }]), { measured: true, pass: false });
});
