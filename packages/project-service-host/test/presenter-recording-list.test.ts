import type { PresenterStatusView } from "@vera/project-documents";
import { expect, it, vi } from "vitest";
import { recordedScript, type RecordedState } from "./presenter-recording-fixture.js";

vi.setConfig({ testTimeout: 60_000 });

async function read(state: RecordedState) {
  const h = await recordedScript(state);
  try {
    const [viewer, editor] = await Promise.all(["viewer", "editor"].map(async who => {
      const reply = await h.request(`/authoring/projects/${h.projectId}/presenter-recordings/status`, who);
      expect(reply.status).toBe(200);
      return await reply.text();
    }));
    expect(viewer).toBe(editor);
    return JSON.parse(viewer!) as PresenterStatusView;
  } finally { await h.stop(); }
}

it("lists the pictures' eleven passages, with their words, what changed and when", async () => {
  const status = await read("some");
  expect(status.entries.map(({ kind, picture, quote, changed, changedAt, addedAt, availability }) => [kind, picture,
    quote.length > 90 ? quote.slice(0, 30) : quote, changed.map(([from, to]) => quote.slice(from, to)).join("|"),
    (changedAt ?? addedAt ?? "").slice(0, 10), availability])).toEqual([
    ["changed", "voice_only", "From the end of the pier, you can watch it slide past the pilings.", "From the end of the pier, you", "2026-12-09", "available"],
    ["changed", "voice_only", "A ferry wake can push water into the housing for only a few seconds.", "into", "2026-12-10", "offline"],
    ["video_missing", "on_camera", "and the buildup around the sensor opening sits just below it.", "", "", null],
    ["changed", "on_camera", "Across the channel, the keeper checks the same instrument against a third gauge.", "third", "2026-12-13", "available"],
    ["changed", "voice_only", "For a moment, the two readings drift apart.", "readings drift apart", "2026-12-13", "available"],
    ["changed", "voice_only", "At first, the flow looks steady enough to account for the normal readings.", "account for", "2026-12-11", "available"],
    ["never_recorded", "voice_only", "The first line shows the water", "", "", null],
    ["changed", "voice_only", "In its first three months, the video attracted more than 50,000 views.", "three", "2026-12-12", "available"],
    ["never_recorded", "on_camera", "We still need a closer view of", "", "2026-12-02", null],
    ["never_recorded", "on_camera", "The lesson is simple: before t", "", "", null],
    ["never_recorded", null, "The final maintenance report a", "", "", null],
  ]);
  expect(status.sections.map(({ title, entries }) => [title, entries]))
    .toEqual([["Why the Signal Changes", 6], ["Following the Evidence", 3], ["Closing the Loop", 2]]);
  expect(status).toMatchObject({ nothingRecorded: false, lastShotOn: "2026-11-14" });
});

it("before the first shoot there is one entry a row and nothing to date; with everything recorded there is none", async () => {
  const [unshot, done] = await Promise.all([read("unshot"), read("done")]);
  expect(unshot.entries).toHaveLength(18);
  expect(unshot.entries.every(({ kind, changedAt, addedAt }) => kind === "never_recorded" && changedAt === null && addedAt === null)).toBe(true);
  expect(unshot).toMatchObject({ nothingRecorded: true, lastShotOn: null });
  // Stage directions are never quoted.
  expect(unshot.entries.map(({ quote }) => quote).join(" ")).not.toMatch(/[[\]]/u);
  expect(done).toMatchObject({ entries: [], nothingRecorded: false });
});
