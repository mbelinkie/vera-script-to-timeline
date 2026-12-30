import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it, vi } from "vitest";

import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { runResearchMediaWorker } from "../src/research-media-authoring.js";

it.each(["resolve", "library_segment", "prepare_clip_audio"])("terminates the spawned %s worker on abort without changing ordinary calls", async action => {
  const directory = await mkdtemp(join(tmpdir(), "vera-worker-abort-"));
  const marker = join(directory, "started");
  const worker = join(directory, "worker");
  const controller = new AbortController();
  let pid: number | undefined;
  try {
    await writeFile(worker, `#!/usr/bin/env node
const fs = require("node:fs");
let input = "";
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  if (JSON.parse(input).wait) {
    fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));
    setTimeout(() => process.exit(1), 10000);
  } else {
    process.stdout.write("ok");
  }
});
`, { mode: 0o700 });
    const config = { projectId: "fixture", mediaRoot: directory, cwd: directory, python: worker };
    const result = runResearchMediaWorker(config, { action, wait: true }, undefined, controller.signal);
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    try {
      await vi.waitFor(async () => {
        const startedPid = Number(await readFile(marker, "utf8"));
        expect(Number.isSafeInteger(startedPid) && startedPid > 0).toBe(true);
        pid = startedPid;
      }, { timeout: 2000 });
      controller.abort();
      await rejected;
      await vi.waitFor(() => {
        expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
      }, { timeout: 2000 });
      pid = undefined;
      expect((await runResearchMediaWorker(config, { wait: false })).toString()).toBe("ok");
      await expect(runResearchMediaWorker(config, { action, wait: true }, undefined, controller.signal))
        .rejects.toMatchObject({ name: "AbortError" });
    } finally {
      controller.abort();
      if (pid !== undefined) {
        try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
      }
      await result.catch(() => undefined);
      await rejected.catch(() => undefined);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("stops the Authoring audio preparation worker during a busy wait before it can retry the cut", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "vera-cut-abort-")));
  const marker = join(directory, "waiting");
  const worker = join(directory, "worker");
  const driver = join(directory, "worker.py");
  const repository = fileURLToPath(new URL("../../../", import.meta.url));
  const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
  const candidate = { ...researchCandidate(), video: {
    youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01", title: "Fixture clip",
  } };
  const clipPath = `/api/projects/${candidate.projectId}/clips`;
  const cutRequests: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    if (request.method === "POST") cutRequests.push(request.url!);
    if (request.method === "POST" && request.url === clipPath + "/cut") {
      response.writeHead(503, { "Content-Type": "application/json", "Retry-After": "30" });
      response.end(JSON.stringify({ error: { code: "clip_cuts_busy" } }));
    } else if (request.method === "GET" && request.url === clipPath + "/" + candidate.id) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(candidate));
    } else {
      response.writeHead(404).end();
    }
  });
  const controller = new AbortController();
  let pid: number | undefined;
  let handled: ReturnType<ReturnType<typeof createAuthoringHandler>["handle"]> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing Research fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    const { document } = JSON.parse(await readFile(join(repository,
      "tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json"), "utf8")) as { document: ScriptDocumentV2 };
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await writeFile(worker, `#!/bin/sh\nexec ${shellQuote(python)} ${shellQuote(driver)} "$@"\n`, { mode: 0o700 });
    // Signal the actual Python retry sleep so aborting cannot race the first POST.
    await writeFile(driver, `import os
import sys
from pathlib import Path
from vera_timeline_agent import prep_media_research, research_authoring_media

real_sleep = prep_media_research.sleep
def mark_wait(seconds):
    assert seconds == 30
    Path(${JSON.stringify(marker)}).write_text(str(os.getpid()))
    real_sleep(seconds)

prep_media_research.sleep = mark_wait
sys.argv = sys.argv[2:]
sys.exit(research_authoring_media.main())
`);
    await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
      document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
    }));
    const authorizeTimelineProject = () => Promise.resolve();
    const projects = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })));
    const host = createAuthoringHandler(origin, "Bearer fake-editor", projects, {
      authorizeTimelineProject,
      catalog: {
        projects: () => Promise.resolve([{ id: candidate.projectId, name: "Fixture Research" }]),
        clips: () => Promise.resolve([candidate]),
        clip: () => Promise.resolve(candidate),
        clipAudioCredentials: { origin, currentBearer: () => Promise.resolve("fake-research") },
      },
    }, false, authorizeTimelineProject, {
      projectId: document.projectId, mediaRoot: directory, exportRoot: directory, preparedInputs: directory,
      cwd: repository, python: worker,
    });
    const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };
    const enrolled = await host.handle(new Request(origin + "/authoring/session", {
      method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
    }));
    const { sessionProof } = await enrolled!.json() as { sessionProof: string };
    handled = host.handle(new Request(origin + "/authoring/research-clip-audio-prepare", {
      method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, signal: controller.signal,
      body: JSON.stringify({
        timelineProjectId: document.projectId, document, researchProjectId: candidate.projectId,
        clipId: candidate.id, clipVersion: candidate.version, cueId: researchId(710010),
        expectedDocumentRevision: document.rowEditRevision ?? 0,
        authorizationConfirmed: true, acknowledgeNarrationOverlap: true,
        placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id },
      }),
    }));
    await vi.waitFor(async () => {
      const startedPid = Number(await readFile(marker, "utf8"));
      expect(Number.isSafeInteger(startedPid) && startedPid > 0).toBe(true);
      pid = startedPid;
    }, { timeout: 4000 });
    expect(cutRequests).toEqual([clipPath + "/cut"]);
    controller.abort();
    await vi.waitFor(() => {
      expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
    }, { timeout: 2000 });
    pid = undefined;
    expect((await handled)?.status).toBe(503);
    expect(cutRequests).toEqual([clipPath + "/cut"]);
    expect(projects).not.toHaveBeenCalled();
  } finally {
    controller.abort();
    if (pid !== undefined) {
      try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
    }
    await handled?.catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}, 10000);
