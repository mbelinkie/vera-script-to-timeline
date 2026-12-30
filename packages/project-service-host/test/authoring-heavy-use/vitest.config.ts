import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["test/authoring-heavy-use/load.benchmark.ts"], maxWorkers: 1 } });
