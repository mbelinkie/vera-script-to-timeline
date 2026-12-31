import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { openDesign } from "../visual-fidelity-capture.mjs";
import { executePlan, familyMembers, familyOutputs, generatedFiles, outputsFor, planCommands, readManifests } from "./regenerate.mjs";

const args = name => ["--design", "s03-r36", "--state", "s03.default",
  "--selector", "[data-prose]", "--name", name];
const manifests = [
  { region: "a", commands: [args("one")] },
  { region: "b", commands: [[...args("frame"), "--mode", "frame"]] },
];
const files = ["one.generated.js", "one.generated.css", "frame.generated.css"];

test("every checked-in generated artifact has exactly one lift command and vice versa", async () => {
  const commands = await readManifests(fileURLToPath(new URL("./regions/", import.meta.url)));
  const actual = await generatedFiles(fileURLToPath(new URL(
    "../../packages/project-service-host/browser/next/", import.meta.url)));
  assert.ok(actual.length > 0);
  assert.ok(planCommands(commands, actual).length > 0);
});

test("complete bidirectional inventory; frame CSS-only and all variants accounted for", () => {
  assert.deepEqual(outputsFor(manifests[1].commands[0]), ["frame.generated.css"]);
  assert.equal(planCommands(manifests, files).length, 2);
  assert.throws(() => planCommands(manifests.slice(1), files), /missing command for: one/);
  assert.throws(() => planCommands(manifests, files.filter(f => f !== "one.generated.js")),
    /command names missing file: one.generated.js/);
  assert.throws(() => planCommands(manifests, [...files, "frame.generated.js"]), /missing command for: frame.generated.js/);
  assert.throws(() => planCommands([...manifests, { region: "c", commands: [args("one")] }], files), /Duplicate lift ownership/);
  assert.throws(() => planCommands(manifests, [...files, "nested/other.generated.css"]), /missing command for/);
});

test("target selection still validates all regions; --check is appended without editing argv", () => {
  const result = planCommands(manifests, files, { region: "a", check: true });
  assert.deepEqual(result, [{ region: "a", args: [...args("one"), "--check"] }]);
  assert.deepEqual(manifests[0].commands[0], args("one"));
  assert.throws(() => planCommands(manifests, files.slice(0, 2), { region: "a" }), /frame.generated.css/);
  assert.throws(() => planCommands(manifests, files, { region: "unknown" }), /Unknown region/);
});

test("argv is data only, no arbitrary output, audit, embedded check or malformed setup", async () => {
  for (const bad of [[...args("one"), "--check"], [...args("one"), "--all-rows"],
    [...args("one"), "--report", "out/anything"], args("../escape"),
    [...args("one"), "--name", "other"], [...args("one"), "--setup", "[]"],
    [...args("one"), "--mode", "frame", "--shell"]]) {
    assert.throws(() => outputsFor(bad));
  }
  const setup = JSON.stringify([{ action: "press", key: "Space" }]);
  const vector = [...args("one"), "--setup", setup, "--stop-at", "[data-x]", "--stop-at", "[data-y]"];
  assert.deepEqual(outputsFor(vector), ["one.generated.css", "one.generated.js"]);
  const calls = [];
  await executePlan([{ region: "a", args: [...vector, "--check"] }], (script, argv) => calls.push({ script, argv }));
  assert.deepEqual(calls, [{ script: "cli.mjs", argv: [...vector, "--check"] }]);
  let count = 0;
  await assert.rejects(executePlan(planCommands(manifests, files), () => {
    count++; throw Error("Recipe rejected");
  }), /Lift failed/);
  assert.equal(count, 1);
});

test("disk discovery rejects malformed recipes and finds nested generated files", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "df-lift-inventory-"));
  try {
    const recipes = path.join(temp, "recipes");
    const next = path.join(temp, "next");
    await mkdir(recipes);
    await mkdir(path.join(next, "nested"), { recursive: true });
    await writeFile(path.join(recipes, "a.lift.json"), JSON.stringify({ commands: [args("one")] }));
    await writeFile(path.join(next, "one.generated.css"), "");
    await writeFile(path.join(next, "one.generated.js"), "");
    await writeFile(path.join(next, "nested", "extra.generated.js"), "");
    await writeFile(path.join(next, "ordinary.js"), "");
    const actual = await generatedFiles(next);
    assert.deepEqual(actual, ["nested/extra.generated.js", "one.generated.css", "one.generated.js"]);
    assert.throws(() => planCommands(manifests.slice(0, 1), actual), /nested\/extra.generated.js/);
    assert.deepEqual(await readManifests(recipes), manifests.slice(0, 1));
    await writeFile(path.join(recipes, "bad.lift.json"), JSON.stringify({ commands: [], unexpected: true }));
    await assert.rejects(readManifests(recipes), /Invalid manifest shape/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

const family = {
  family: "fam", args: ["--design", "s03-r36", "--selector", "[data-x]"],
  states: [{ name: "a", args: ["--state", "s03.a"] }, { name: "b", args: ["--state", "s03.b"] }],
};
const familyFiles = ["fam-base.generated.css", "fam-a.generated.js", "fam-b.generated.js"];

test("a family owns a base, a module per state and an optional delta per state", async () => {
  assert.deepEqual(familyOutputs(family), { required: familyFiles, optional: ["fam-a.generated.css", "fam-b.generated.css"] });
  assert.deepEqual(familyMembers(family).map(member => member.args), [
    ["--design", "s03-r36", "--selector", "[data-x]", "--state", "s03.a", "--name", "fam-a"],
    ["--design", "s03-r36", "--selector", "[data-x]", "--state", "s03.b", "--name", "fam-b"],
  ]);
  const manifest = [{ region: "f", commands: [family] }];
  const [item] = planCommands(manifest, familyFiles);
  assert.equal(item.script, "family.mjs");
  assert.deepEqual(item.args, ["--family", JSON.stringify(family)]);
  assert.deepEqual(planCommands(manifest, familyFiles, { check: true })[0].args.at(-1), "--check");
  assert.equal(planCommands(manifest, [...familyFiles, "fam-a.generated.css", "fam-b.generated.css"]).length, 1, "deltas may exist");
  assert.throws(() => planCommands(manifest, familyFiles.slice(1)), /command names missing file: fam-base.generated.css/);
  assert.throws(() => planCommands(manifest, [...familyFiles, "fam-c.generated.css"]), /missing command for: fam-c.generated.css/);
  assert.throws(() => planCommands([...manifest, { region: "g", commands: [args("fam-a")] }], [...familyFiles, "fam-a.generated.css"]), /Duplicate lift ownership/);
  const plan = planCommands([...manifests, ...manifest], [...files, ...familyFiles], { check: true });
  assert.deepEqual(plan.map(item => item.region), ["a", "b", "f"]);
  const calls = [];
  await executePlan(plan, (script, argv) => calls.push({ script, argv }));
  assert.deepEqual(calls.map(({ script, argv }) => [script, argv]), plan.map(({ script = "cli.mjs", args }) => [script, args]));
});

test("two recipe captures share verified resources and each closes a fresh context", async () => {
  const design = { id: "s03-r36", entries: { default: "index.html" }, viewports: ["1280x800"] };
  const events = [];
  const noop = () => {};
  let nextContext = 0;
  const resources = {
    loadFidelityInputs: async () => ({ references: { designs: [design], runtime: {} }, states: { states: [] } }),
    verifyReferences: async () => { events.push("verify"); return { pass: true }; },
    stageDesign: async () => { events.push("stage"); return fileURLToPath(new URL("./fixture", import.meta.url)); },
    launchBrowser: async () => {
      events.push("launch");
      return {
        newContext: async () => {
          const id = ++nextContext;
          events.push("open context " + id);
          return {
            route: noop,
            newPage: async () => ({
              addInitScript: noop, on: noop, goto: noop, mouse: { move: noop },
              clock: { install: noop, pauseAt: noop },
              locator: () => ({ first: () => ({ waitFor: noop }) }),
              evaluate: async (_capture, { selector }) => ({ root: selector, context: id }),
            }),
            close: async () => { events.push("close context " + id); },
          };
        },
        close: async () => { events.push("close browser"); },
      };
    },
    loadRenderer: async () => ({
      startStaticServer: async () => {
        events.push("start server");
        return { baseUrl: "http://127.0.0.1", async close() { events.push("close server"); } };
      },
      openDesign,
      pauseClock: noop,
      settle: async () => ({ stable: true }),
    }),
  };
  const plan = planCommands(manifests, files, { check: true });
  const captures = [];
  await executePlan(plan, async (_script, argv, capture) => {
    const selector = "#" + argv[argv.indexOf("--name") + 1];
    captures.push(...await capture({ design: design.id, selector }));
  }, resources);
  assert.deepEqual(captures, [
    { viewport: "1280x800", root: "#one", context: 1 },
    { viewport: "1280x800", root: "#frame", context: 2 },
  ]);
  assert.deepEqual(events, ["verify", "stage", "start server", "launch", "open context 1", "close context 1",
    "open context 2", "close context 2", "close browser", "close server"]);
});

test("invalid family entries are refused before any browser starts", () => {
  const state = family.states[0];
  for (const invalid of [
    { ...family, states: [state] }, { ...family, extra: true }, { ...family, family: "Bad Name" },
    { ...family, states: [state, state] }, { ...family, states: [state, { name: "base", args: ["--state", "s03.b"] }] },
    { ...family, states: [state, { name: "b", args: ["--state", "s03.b"], extra: 1 }] },
    { ...family, args: [...family.args, "--mode", "frame"] }, { ...family, args: ["--design", "s03-r36"] },
  ]) assert.throws(() => familyMembers(invalid), /Invalid|template|Duplicate/);
});

test("shards split the plan by whole region and together cover it exactly", () => {
  const many = ["a", "b", "c", "d", "e"].map(region => ({ region, commands: [args(region + "x")] }));
  const outs = many.flatMap(m => outputsFor(m.commands[0]));
  const whole = planCommands(many, outs);
  const parts = [1, 2, 3].map(index => planCommands(many, outs, { shard: { index, total: 3 } }));
  assert.deepEqual(parts.flat().map(p => p.region).sort(), whole.map(p => p.region).sort());
  assert.deepEqual(parts[0].map(p => p.region), ["a", "d"]);
  // The inventory check still runs in every shard.
  assert.throws(() => planCommands(many, outs.slice(1), { shard: { index: 3, total: 3 } }), /command names missing file/);
});
