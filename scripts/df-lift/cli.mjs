#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { capture } from "./capture.mjs";
import { auditSnapshots } from "./normalize.mjs";
import { emitFrame, emitStructure, emitTemplate } from "./emit.mjs";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { driftError } from "./drift-detail.mjs";

export async function main(args, runCapture = capture) {
  const { values } = parseArgs({ args, options: {
    design: { type: "string" }, entry: { type: "string", default: "default" },
    state: { type: "string", default: "default" }, selector: { type: "string" },
    mode: { type: "string", default: "template" }, name: { type: "string" },
    setup: { type: "string" }, rules: { type: "string" },
    shell: { type: "boolean" }, "stop-at": { type: "string", multiple: true },
    "all-rows": { type: "boolean" }, "require-logical": { type: "string", multiple: true }, report: { type: "string" }, check: { type: "boolean" },
  } });
  const allRows = values["all-rows"] ?? false;
  const frame = values.mode === "frame";
  const structure = values.mode === "structure";
  const rules = Number(values.rules ?? "1");
  const stopAt = values["stop-at"] ?? [];
  const shell = values.shell ?? false;
  if (stopAt.some((selector) => !selector.trim()) || (stopAt.length && (allRows || frame)) || (shell && (allRows || frame)) || (allRows && values.setup) || !values.design || !["template", "frame", "structure"].includes(values.mode) ||
      (values.rules !== undefined && (!["1", "2"].includes(values.rules) || values.mode !== "template")) || (structure && (shell || stopAt.length || allRows)) ||
      (allRows ? Boolean(values.selector || values.name || frame || values.check) :
        !values.selector || values["require-logical"] || (frame && values.setup) || !/^[a-z][a-z0-9-]*$/u.test(values.name ?? ""))) {
    throw Error("Supply --design ID [--entry KEY] [--state ID] and either --all-rows or --selector SELECTOR --name NAME [--mode frame | --mode structure | --rules 2 | --setup JSON | --shell | --stop-at SELECTOR ...] [--check]");
  }
  const snapshots = await runCapture({ ...values, allRows, frame, shell, stopAt, ...(values.setup === undefined ? {} : { setup: JSON.parse(values.setup) }) });
  const output = path.join(REPOSITORY_ROOT, "packages/project-service-host/browser/next");
  const write = async (file, contents) => {
    if (values.check) {
      const old = await readFile(file, "utf8").catch(() => undefined);
      if (old !== contents) throw driftError(file, old, contents);
    } else await writeFile(file, contents);
  };
  if (allRows) {
    const report = { design: values.design, entry: values.entry, state: values.state, viewports: auditSnapshots(snapshots) };
    for (const view of report.viewports) for (const logical of values["require-logical"] ?? []) {
      if (!view.rows.some((row) => row.logical === logical)) throw Error("Missing required logical row " + logical + " at " + view.viewport);
    }
    if (values.report) {
      const file = path.resolve(REPOSITORY_ROOT, values.report);
      const out = path.join(REPOSITORY_ROOT, "out") + path.sep;
      if (!file.startsWith(out)) throw Error("Audit reports must be under out/");
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(report, null, 2) + "\n");
    }
    for (const view of report.viewports) {
      console.log(`${report.design} ${view.viewport}: ${view.occurrenceCount} top-level rows, ${view.bandCount} row bands`);
      for (const row of view.rows) console.log(JSON.stringify(row));
    }
  } else if (structure) {
    await write(path.join(output, values.name + ".generated.js"), emitStructure(values.name, snapshots).js);
  } else if (frame) {
    await write(path.join(output, values.name + ".generated.css"), emitFrame(snapshots));
  } else {
    const result = emitTemplate(values.name, snapshots, { rules });
    await write(path.join(output, values.name + ".generated.css"), result.css);
    await write(path.join(output, values.name + ".generated.js"), result.js);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
