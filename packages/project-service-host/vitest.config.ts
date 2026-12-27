import path from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { balancedShards } from "../../scripts/ci-balance.mjs";
import durations from "./test/test-durations.json" with { type: "json" };

// CI's --shard=i/N splits the files by their recorded seconds (Vitest's own split is by path hash,
// which put most browser suites in one shard). Without --shard every file runs, as before.
export class BalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const key = (file: TestSpecification) => path.relative(root, file.moduleId).split(path.sep).join("/");
    const mine = new Set(balancedShards(files.map(key), durations, shard.count)[shard.index - 1]);
    return files.filter(file => mine.has(key(file)));
  }
}

// The browser authoring suite polls state that is produced by the local service, a Python
// media-binding subprocess and Chromium. vitest's 1 s default poll budget is too tight for a
// loaded or thermally throttled host; a poll still returns as soon as its condition holds, so a
// longer budget only changes how long a genuine failure takes to report.
export default defineConfig({ test: {
  expect: { poll: { timeout: 15_000, interval: 50 } },
  sequence: { sequencer: BalancedSequencer },
} });
