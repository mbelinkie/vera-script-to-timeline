import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";

// CI splits the TypeScript tests across jobs. The big service-host suite gets
// its own sharded jobs; every other workspace is selected by exclusion, so a
// new package with a `test` script runs without anyone editing the workflow.
export function testWorkspaces(root) {
  const names = [];
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const pkg = JSON.parse(readFileSync(join(root, "packages", entry.name, "package.json"), "utf8"));
      if (pkg.scripts?.test) names.push(pkg.name);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return names.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const except = process.argv.slice(2).filter((_, i, a) => a[i - 1] === "--except");
  const selected = testWorkspaces(root).filter((name) => !except.includes(name));
  const args = ["run", "test", ...selected.flatMap((name) => ["-w", name])];
  console.log(`npm ${args.join(" ")}`);
  process.exit(selected.length ? spawnSync("npm", args, { stdio: "inherit" }).status ?? 1 : 1);
}
