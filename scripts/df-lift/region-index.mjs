// The region list for Node. The browser gets the same list from the host, which
// builds /next/regions-index.js on request (src/next-assets.ts).
import { readdir } from "node:fs/promises";

const entryPattern = /^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.region\.js$/u;
export function regionEntries(names) {
  const candidates = names.filter(name => name.endsWith(".region.js")).sort();
  if (!candidates.length) throw new Error("No region entries");
  for (const name of candidates) {
    if (!entryPattern.test(name)) throw new Error("Invalid region entry: " + name);
  }
  if (new Set(candidates).size !== candidates.length) throw new Error("Duplicate region entry");
  return candidates;
}

const nextDirectory = new URL("../../packages/project-service-host/browser/next/", import.meta.url);

export async function loadRegions(directory = nextDirectory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = regionEntries(entries.map(entry => entry.name));
  const regular = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  const modules = [];
  for (const name of names) {
    if (!regular.has(name)) throw new Error("Not a regular region entry: " + name);
    modules.push((await import(new URL(name, directory).href)).default);
  }
  return Object.freeze(modules);
}
