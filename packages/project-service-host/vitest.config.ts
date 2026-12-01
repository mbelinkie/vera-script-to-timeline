import { defineConfig } from "vitest/config";

// The browser authoring suite polls state that is produced by the local service, a Python
// media-binding subprocess and Chromium. vitest's 1 s default poll budget is too tight for a
// loaded or thermally throttled host; a poll still returns as soon as its condition holds, so a
// longer budget only changes how long a genuine failure takes to report.
export default defineConfig({ test: { expect: { poll: { timeout: 15_000, interval: 50 } } } });
