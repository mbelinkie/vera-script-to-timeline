// Runs the /next/ seeded acceptance test with only the named region seed checks' hooks.
// Usage: npm run df:next-acceptance:only -- z34   (full id z34-connectors or short form z34)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveSeedSelection, seedCheckIds } from "./seed-dispatch.mjs";

const here = new URL(".", import.meta.url);
const ids = await seedCheckIds(here);
let selected;
try {
  selected = resolveSeedSelection(ids, process.argv.slice(2));
} catch (error) {
  console.error("df:next-acceptance:only: " + error.message);
  console.error("Usage: npm run df:next-acceptance:only -- <region id>... (full id or short form such as z35)");
  process.exit(2);
}
console.log("df:next-acceptance:only running seed checks: " + selected.join(", "));
const child = spawn(process.execPath, ["--test", fileURLToPath(new URL("next-seed.test.mjs", here))], {
  stdio: "inherit",
  env: { ...process.env, DF_NEXT_ACCEPTANCE_ONLY: selected.join(",") },
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
