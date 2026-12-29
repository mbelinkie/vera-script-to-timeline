#!/usr/bin/env node
// Lift every state of one region and emit its family: one base stylesheet, one
// module per state and a delta stylesheet only for states that have declarations
// the base does not hold. Invoked by regenerate.mjs; the argument is a manifest
// family entry, validated before any browser starts.
import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { capture as captureOnce, withCapture } from "./capture.mjs";
import { emitFamily } from "./emit.mjs";
import { familyMembers } from "./recipe.mjs";
import { driftError } from "./drift-detail.mjs";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

const output = path.join(REPOSITORY_ROOT, "packages/project-service-host/browser/next");

async function read(file) {
  try { return await readFile(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function emitFromSpec(spec, capture = captureOnce) {
  const snapshots = [];
  let rules;
  for (const member of familyMembers(spec)) {
    const { values } = parseArgs({ args: member.args, options: {
      design: { type: "string" }, entry: { type: "string", default: "default" },
      state: { type: "string", default: "default" }, selector: { type: "string" },
      name: { type: "string" }, setup: { type: "string" },
      shell: { type: "boolean" }, "stop-at": { type: "string", multiple: true }, rules: { type: "string" },
    } });
    const memberRules = Number(values.rules ?? "1");
    if (rules !== undefined && rules !== memberRules) throw Error("Family states must share one rule set: " + spec.family);
    rules = memberRules;
    snapshots.push({ name: member.state, snapshots: await capture({
      ...values, allRows: false, frame: false, shell: values.shell ?? false, stopAt: values["stop-at"] ?? [],
      ...(values.setup === undefined ? {} : { setup: JSON.parse(values.setup) }),
    }) });
  }
  return emitFamily(spec.family, snapshots, { rules });
}

export async function writeFamily(family, { check = false } = {}) {
  const put = async (name, contents) => {
    const file = path.join(output, name);
    if (check) { const old = await read(file); if (old !== contents) throw driftError(file, old, contents); } else await writeFile(file, contents);
  };
  await put(family.base.file, family.base.css);
  for (const member of family.members) {
    await put(member.name + ".generated.js", member.js);
    if (member.css !== null) await put(member.cssFile, member.css);
    else {
      const file = path.join(output, member.cssFile);
      if (check) { const old = await read(file); if (old !== undefined) throw driftError(file, old, undefined); } else await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  }
}

export async function main(args, capture) {
  const { values } = parseArgs({ args, options: { family: { type: "string" }, check: { type: "boolean" } }, strict: true });
  if (values.family === undefined) throw Error("Supply --family JSON [--check]");
  const spec = JSON.parse(values.family);
  await writeFamily(await emitFromSpec(spec, capture), { check: values.check ?? false });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await withCapture(capture => main(process.argv.slice(2), capture));
}
