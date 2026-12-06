import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executePlan, generatedFiles, outputsFor, planCommands, readManifests } from "./regenerate.mjs";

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

test("argv is data only, no arbitrary output, audit, embedded check or malformed setup", () => {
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
  executePlan([{ region: "a", args: [...vector, "--check"] }], (binary, argv, options) => {
    calls.push({ binary, argv, options }); return { status: 0 };
  });
  assert.equal(calls[0].binary, process.execPath);
  assert.deepEqual(calls[0].argv.slice(1), [...vector, "--check"]);
  assert.equal(calls[0].options.shell, false);
  let count = 0;
  assert.throws(() => executePlan(planCommands(manifests, files), () => {
    count++; return { status: 2 };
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
