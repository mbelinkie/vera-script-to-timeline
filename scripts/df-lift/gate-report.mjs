// Retain the existing gate's exact report in managed-checkout stdout before
// its disposable filesystem is removed. Never reinterpret or waive failures.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";

const viewport = process.argv[2];
if (!Object.hasOwn(VIEWPORTS, viewport)) throw Error("Supply an approved viewport");
const file = path.join(REPOSITORY_ROOT, "out", "fidelity", "next-" + viewport, "report.json");
const raw = await readFile(file, "utf8");
const report = JSON.parse(raw);
if (!report.results.some((result) => result.region === "s03.dfz-next-frame.default" && result.viewport === viewport)) {
  throw Error("The unchanged gate did not report the foundation at " + viewport);
}
process.stdout.write(raw);
if (!report.pass) process.exitCode = 1;
