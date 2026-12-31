import { expect, it } from "vitest";
import type { PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
// @ts-expect-error The browser module is plain JavaScript.
import { planPresenterRow as buildPlan } from "../browser/next/presenter-row-plan.js";

const planPresenterRow = buildPlan as (options: object) => Promise<{
  plan: PreviewPlanV2;
  files: Map<string, { audio?: { url: string; startSeconds: number } }>;
  moments: { waveform?: { start: number; length: number } }[];
}>;

it("keeps the sound in an audio-only cut that extends one frame past the samples", async () => {
  const recordingId = "recording";
  const playback = { spans: [{ kind: "take", group: 0, recordingId, sentence: 1,
    takeId: "take", takeNumber: 1, framing: null, startFrame: 24, endFrame: 48 }] };
  const asset = { frameCount: 47, frameRate: { numerator: 24, denominator: 1 },
    atFrameZero: { audio: { numerator: 0, denominator: 1 } }, audioDuration: { numerator: 47, denominator: 24 } };
  const { plan, files, moments } = await planPresenterRow({
    playback, recordings: [{ recordingId, name: "Reading", frameRate: "24/1", hasPicture: false }],
    read: () => Promise.resolve(asset), path: "/presenter-recordings", row: { rowId: "row" },
    timeline: { width: 1920, height: 1080 }, documentId: "script",
  });

  expect(plan.durationFrames).toBe(48000);
  expect(plan.sounds).toMatchObject([{ startFrame: 0, endFrame: 46000, pictureId: "presenter-0" }]);
  expect(files.get("presenter-0")?.audio).toEqual({ url: "/presenter-recordings/recording/preview/audio", startSeconds: 1 });
  expect(moments[0]?.waveform).toMatchObject({ start: 1, length: 1 });
});

it("uses only four seconds on each side of the cut and keeps the exact recording clock", async () => {
  const recordingId = "recording";
  const left = { kind: "take", group: 0, recordingId, rowId: "previous", sentence: 1,
    takeId: "first", takeNumber: 1, framing: "wide", startFrame: 24, endFrame: 168 };
  const right = { ...left, group: 1, rowId: "row", takeId: "second", takeNumber: 2, framing: "tight", startFrame: 240, endFrame: 384 };
  const { plan, files } = await planPresenterRow({
    playback: { spans: [left, right], joinIndex: 1 },
    recordings: [{ recordingId, name: "Reading", frameRate: "24/1", hasPicture: false }],
    read: () => Promise.resolve({ frameCount: 480, frameRate: { numerator: 24, denominator: 1 },
      atFrameZero: { audio: { numerator: 0, denominator: 1 } }, audioDuration: { numerator: 20, denominator: 1 } }),
    path: "/presenter-recordings", row: { rowId: "row" }, timeline: { width: 1920, height: 1080 }, documentId: "script",
  });
  expect(plan.durationFrames).toBe(8 * 48000);
  expect(plan.sounds).toMatchObject([{ startFrame: 0, endFrame: 4 * 48000 }, { startFrame: 4 * 48000, endFrame: 8 * 48000 }]);
  expect([...files.values()].map(file => file.audio?.startSeconds)).toEqual([3, 10]);
});
