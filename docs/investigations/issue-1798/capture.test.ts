import { it } from "vitest";

it.skipIf(!process.env.PDF_PROBE_CAPTURE)("captures the PDF and PNG controls", async () => {
  await import("./probe.mts");
}, 120_000);
