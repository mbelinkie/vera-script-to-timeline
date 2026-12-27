import { readdir } from "node:fs/promises";

// The root npm script already runs seed-anchor separately. The seeded browser
// runner and gate diagnostics have their own commands and evidence lifecycles.
const separate = new Set(["lift.test.mjs", "seed-anchor.test.mjs", "next-seed.test.mjs"]);

export function pureTestNames(names) {
  const selected = names.filter(name =>
    /^[a-z0-9][a-z0-9-]*\.test\.mjs$/u.test(name) &&
    !separate.has(name) && !name.endsWith("-gate.test.mjs")
  ).sort();
  if (new Set(selected).size !== selected.length) throw new Error("Duplicate pure test filename");
  return selected;
}

export async function importPureTests(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = pureTestNames(entries.map(entry => entry.name));
  const regular = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  for (const name of names) {
    if (!regular.has(name)) throw new Error("Not a regular pure test file: " + name);
  }
  for (const name of names) {
    await import(new URL(name, directory).href);
  }
}
