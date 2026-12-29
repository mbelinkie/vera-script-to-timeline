import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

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
