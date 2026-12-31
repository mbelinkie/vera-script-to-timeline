// Isolated synthetic reader checks and mutation sensitivity. Only disposable
// module copies are changed; the tracked reader and its tests stay intact.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { readProject } from "../../packages/project-service-host/browser/next/read-project.js";

const reader = new URL("../../packages/project-service-host/browser/next/read-project.js", import.meta.url);

async function verify(read) {
  const projectId = randomUUID();
  const actorId = randomUUID();
  const access = { actorId, role: "producer", membershipVersion: 1 };
  const project = { projectId, title: "Synthetic saved title" };
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const roster = { projectId, members: [access] };
  const cases = [
    { access, roster, role: "producer", count: 1, rosterRead: true },
    { access: { ...access, actorId: randomUUID() }, roster, role: null, count: null, rosterRead: false },
    { access: { ...access, role: "editor" }, roster, role: "editor", count: null, rosterRead: false },
    { access, roster: { ...roster, projectId: randomUUID() }, role: "producer", count: null, rosterRead: true },
    { access, roster: { ...roster, members: [access, access] }, role: "producer", count: null, rosterRead: true },
    { access, roster: { ...roster, members: [{ ...access, membershipVersion: 2 }] }, role: "producer", count: null, rosterRead: true },
  ];
  for (const entry of cases) {
    const calls = [];
    const request = (url, options) => {
      calls.push(url);
      assert.equal(options.method, "GET");
      assert.equal(options.credentials, "same-origin");
      if (url === "/authoring/account") return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: "synthetic" }));
      assert.equal(options.headers["X-VERA-CSRF"], "synthetic");
      if (url.endsWith("/access")) return Promise.resolve(Response.json(entry.access));
      if (url.endsWith("/members")) return Promise.resolve(Response.json(entry.roster));
      return Promise.resolve(url.endsWith("/document") ? Response.json(head) : Response.json({ project }));
    };
    const result = await read(projectId, "", request, { includeHeaderContext: true });
    assert.deepEqual(result.head, head);
    assert.deepEqual(result.headerContext, { mode: "account", role: entry.role, memberCount: entry.count });
    assert.equal(calls.some((url) => url.endsWith("/members")), entry.rosterRead);
  }
}

test("Z10 new context guards preserve authorization and saved data; disposable mutants are detected", async () => {
  await verify(readProject);
  const source = await readFile(reader, "utf8");
  const scratch = await mkdtemp(path.join(os.tmpdir(), "z10-guards-"));
  const mutations = [
    ["account actor match", "(identity.mode === \"local\" || access.actorId === identity.actorId)", "true"],
    ["producer-only roster", 'if (access.role === "producer")', "if (true)"],
    ["roster project ID", "roster?.projectId === projectId", "true"],
    ["roster distinct actors", "new Set(roster.members.map((member) => member.actorId)).size === roster.members.length", "true"],
    ["roster actor version", "member.membershipVersion === access.membershipVersion", "true"],
  ];
  try {
    // Keep the reader's real, unmodified relative dependencies alongside each mutant.
    for (const dependency of ["z22-data.js", "narration-data.js", "authoring-role.js", "youtube-comments-model.js"]) {
      await copyFile(new URL(dependency, reader), path.join(scratch, dependency));
    }
    for (const [index, [name, original, replacement]] of mutations.entries()) {
      assert.equal(source.split(original).length, 2, "unique mutation target: " + name);
      const file = path.join(scratch, "mutant-" + index + ".mjs");
      await writeFile(file, source.replace(original, replacement));
      const mutant = await import(pathToFileURL(file).href);
      await assert.rejects(() => verify(mutant.readProject), { code: "ERR_ASSERTION" }, name);
      console.log("Z10 rejected disposable mutation:", name);
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  await verify(readProject);
  assert.equal(await readFile(reader, "utf8"), source, "tracked reader unchanged");
});
