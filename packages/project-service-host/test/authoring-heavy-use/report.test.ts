import { expect, it, vi } from "vitest";
import { browserRss, observe, within } from "./measure.js";
import { HeavyUseReport } from "./report.js";

it("includes a deliberately lost word, an error and a slow action in the summary", () => {
  const report = new HeavyUseReport(2494, 60, "postgres");
  const now = vi.spyOn(report, "now");
  now.mockReturnValue(1000);
  const typing = report.action("typing", "editor", "row-12");
  now.mockReturnValue(2600);
  report.timing("typing", typing, 1000, true);
  report.audit("database Draft", [{ id: "row-12", text: "harbor bell" }], [{ id: "row-12", text: "harbor" }], [typing]);
  report.error("browser", new Error("Deliberate write error"), typing);
  const summary = report.summary({ first: 0, last: 60 * 60_000 });
  expect(summary).toContain("**1 text discrepancies · 0 structural discrepancies · 1 errors · 1 slow actions**");
  expect(summary).toContain('| words | 2600 | #1 typing / editor | row-12 | database Draft: Missing: ["bell"]');
  expect(summary).toContain("| error | 2600 | #1 typing / editor | row-12 | browser: Deliberate write error");
  expect(summary).toContain("| slow | 1000 | #1 typing / editor | row-12 | 1600 ms (observed)");
  expect(summary).toContain("| typing | 1 | 0 | 1600 / 1600 / 1600 | 1600 / 1600 / 1600 | — | 1 |");
});

it("reports late samples separately and keeps timeout counts out of percentiles", () => {
  const report = new HeavyUseReport(63, 60, "memory");
  const now = vi.spyOn(report, "now");
  now.mockReturnValue(200);
  const open = report.action("open", "owner");
  report.timing("open", open, 100, true);
  now.mockReturnValue(3_301_100);
  report.timing("open", open, 3_300_000, true);
  now.mockReturnValue(3_305_000);
  report.timing("open", open, 3_300_000, false);
  expect(report.summary({ first: 0, last: 3_600_000 })).toContain(
    "| open | 2 | 1 | 100 / 1100 / 1100 | 100 / 100 / 100 | 1100 / 1100 / 1100 | 1 |",
  );
});

it("retains the last value on a measurement timeout and recognizes a successful sample", async () => {
  expect(await observe(() => Promise.resolve("before"), text => text === "after", 0)).toMatchObject({ value: "before", matched: false });
  expect(await observe(() => Promise.resolve("after"), text => text === "after", 0)).toMatchObject({ value: "after", matched: true });
});

it("sums only Chromium descendant RSS, including grandchildren listed before the browser", () => {
  expect(browserRss("22 21 5120 chrome\n21 10 10240 headless_shell\n75 1 2048 chrome\n10 1 4096 node", 10)).toBe(15);
});

it("bounds an unresponsive measurement", async () => {
  await expect(within(new Promise<never>(() => {}), 10)).rejects.toThrow("Observation did not respond in 10 ms");
});
