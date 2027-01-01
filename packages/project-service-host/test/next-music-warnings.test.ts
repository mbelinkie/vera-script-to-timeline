import { expect, it, vi } from "vitest";
import { createMusicWarnings } from "../browser/next/music-warnings.js";
import { parseMusicWarnings, describeMusicWarnings, type MusicWarningsView } from "../browser/next/music-warnings-model.js";

const documentId = "12345678-1234-1234-1234-123456789abc";
const buildId = "abcdef01-1234-1234-1234-123456789abc";
const report = { buildId, documentId, documentRevision: 2, musicWarnings: [
  { code: "MUSIC_SOURCE_SHORTER", message: "<bed.wav> ended early" },
  { code: "SPEECH_OVER_NARRATION", message: "Speech clip plays over narration." },
] };
const saved = { documentId, revision: 2 };

it("distinguishes a missing build from a build with no warnings", () => {
  expect(describeMusicWarnings(parseMusicWarnings({ report: null }), null)).toEqual({
    status: "No completed build report is available for this project yet.", warnings: [],
  });
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: [] } }), saved)).toEqual({
    status: "Build abcdef01 · saved script · no sound warnings.", warnings: [],
  });
});

it("keeps messages, order, labels and the exact saved-script relationship", () => {
  const parsed = parseMusicWarnings({ report });
  expect(describeMusicWarnings(parsed, saved)).toEqual({
    status: "Build abcdef01 · saved script · 2 sound warnings.",
    warnings: [
      { label: "Sound ends early", message: "<bed.wav> ended early" },
      { label: "Speech over narration", message: "Speech clip plays over narration." },
    ],
  });
  expect(describeMusicWarnings(parsed, { ...saved, revision: 3 }).status)
    .toBe("Build abcdef01 · earlier script version · 2 sound warnings.");
  for (const basis of [null, { ...saved, revision: 1 }, { ...saved, documentId: buildId }]) {
    expect(describeMusicWarnings(parsed, basis).status)
      .toBe("Build abcdef01 · saved script version could not be confirmed · 2 sound warnings.");
  }
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: [report.musicWarnings[0]] } }), saved).status)
    .toBe("Build abcdef01 · saved script · 1 sound warning.");
});

it("shows every plain label and overflow message without inventing a total or inheriting object keys", () => {
  const warnings = [
    { code: "MUSIC_FILE_MISSING", message: "Missing" },
    { code: "MUSIC_SPAN_INVALID", message: "Cannot place" },
    { code: "MUSIC_SETTINGS_UNSUPPORTED", message: "Unsupported" },
    { code: "toString", message: "Unknown" },
    { code: "MORE_MUSIC_WARNINGS", message: "More warnings were omitted." },
  ];
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: warnings } }), saved)).toEqual({
    status: "Build abcdef01 · saved script · sound warnings.",
    warnings: [
      { label: "Sound file missing", message: "Missing" },
      { label: "Sound can’t be placed", message: "Cannot place" },
      { label: "Sound settings aren’t supported", message: "Unsupported" },
      { label: "Sound warning", message: "Unknown" },
      { label: "Additional warnings", message: "More warnings were omitted." },
    ],
  });
});

it("rejects malformed reports instead of calling them missing or warning-free", () => {
  for (const body of [
    undefined, {}, { report: undefined }, { report: [] },
    { report: { ...report, buildId: "not a UUID" } },
    { report: { ...report, documentId: "not a UUID" } },
    { report: { ...report, documentRevision: -1 } },
    { report: { ...report, documentRevision: 2.5 } },
    { report: { ...report, musicWarnings: null } },
    { report: { ...report, musicWarnings: Array(33).fill(report.musicWarnings[0]) } },
    { report: { ...report, musicWarnings: [null] } },
    { report: { ...report, musicWarnings: [{ code: "", message: "Warning" }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "" }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "x".repeat(1001) }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "invalid\ncontrol" }] } },
  ]) expect(() => parseMusicWarnings(body)).toThrow();
});

function controllerFixture() {
  let access: string | null = "actor:1";
  let basis: typeof saved | null = saved;
  let headers = { "X-VERA-CSRF": "synthetic-first" };
  const calls: { path: string; options: RequestInit; resolve: (response: Response) => void }[] = [];
  // Deliberately ignore abort: the generation and access identity must still
  // prevent a late success or failure from replacing the current display.
  const request = (path: string, options: RequestInit) => new Promise<Response>(resolve => calls.push({ path, options, resolve }));
  const draw = vi.fn<(model: MusicWarningsView, failed?: boolean) => void>(), clear = vi.fn(), loading = vi.fn();
  const controller = createMusicWarnings({ projectId: documentId, headers: () => headers,
    access: () => access, saved: () => basis, request, draw, clear, loading });
  return { controller, calls, draw, clear, loading, setBasis: (next: typeof saved | null) => { basis = next; },
    setAccess: (next: string | null) => { access = next; headers = { "X-VERA-CSRF": "synthetic-renewed" }; } };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it("uses only current read credentials and reclassifies a report on saved receipts without fetching", async () => {
  const f = controllerFixture();
  const read = f.controller.refresh();
  expect(f.calls[0]).toMatchObject({ path: "/authoring/projects/" + documentId + "/music-warnings",
    options: { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "X-VERA-CSRF": "synthetic-first" } } });
  expect(f.calls[0]!.options.body).toBeUndefined();
  f.calls[0]!.resolve(json({ report }));
  await read;
  expect(f.draw).toHaveBeenLastCalledWith(describeMusicWarnings(report, saved));
  f.setBasis({ ...saved, revision: 3 });
  f.controller.syncSaved();
  expect(f.draw.mock.lastCall?.[0].status).toContain("earlier script version");
  f.setBasis(null);
  f.controller.syncSaved();
  expect(f.draw.mock.lastCall?.[0].status).toContain("could not be confirmed");
  expect(f.calls).toHaveLength(1);

  f.setAccess("actor:2");
  f.controller.syncSaved();
  expect(f.clear).toHaveBeenCalledOnce();
  const renewed = f.controller.refresh();
  expect(f.calls[1]!.options.headers).toEqual({ "X-VERA-CSRF": "synthetic-renewed" });
  f.calls[1]!.resolve(json({ report: null }));
  await renewed;
  expect(f.draw).toHaveBeenLastCalledWith(describeMusicWarnings(null, null));
});

it("discards obsolete successes, clears on malformed and denied reads, then recovers", async () => {
  const f = controllerFixture();
  const old = f.controller.refresh(), latest = f.controller.refresh();
  expect(f.calls[0]!.options.signal?.aborted).toBe(true);
  f.calls[1]!.resolve(json({ report }));
  await latest;
  f.calls[0]!.resolve(json({ report: null }));
  await old;
  expect(f.draw).toHaveBeenCalledOnce();
  expect(f.draw).toHaveBeenLastCalledWith(describeMusicWarnings(report, saved));
  for (const response of [json({ report: { ...report, musicWarnings: null } }), json({ report }, 403)]) {
    const read = f.controller.refresh();
    f.calls.at(-1)!.resolve(response);
    await read;
    expect(f.draw).toHaveBeenLastCalledWith({ status: "Latest build warnings could not be loaded.", warnings: [] }, true);
    f.controller.syncSaved();
    expect(f.draw).toHaveBeenLastCalledWith({ status: "Latest build warnings could not be loaded.", warnings: [] }, true);
  }
  const recovered = f.controller.refresh();
  f.calls.at(-1)!.resolve(json({ report: { ...report, musicWarnings: [] } }));
  await recovered;
  expect(f.draw.mock.lastCall?.[0].status).toContain("no sound warnings");
});

it("refuses a response under a changed receipt and cannot resurrect after suspension or stop", async () => {
  const f = controllerFixture();
  const obsoleteAccess = f.controller.refresh();
  f.setAccess("actor:2");
  f.calls[0]!.resolve(json({ report }));
  await obsoleteAccess;
  expect(f.draw).not.toHaveBeenCalled();

  const held = f.controller.refresh();
  f.controller.suspend();
  expect(f.clear).toHaveBeenCalledOnce();
  f.calls[1]!.resolve(json({ report }));
  await held;
  expect(f.draw).not.toHaveBeenCalled();
  const resumed = f.controller.refresh();
  f.calls[2]!.resolve(json({ report }));
  await resumed;
  expect(f.draw).toHaveBeenCalledOnce();

  const closing = f.controller.refresh();
  f.controller.stop();
  expect(f.clear).toHaveBeenCalledTimes(2);
  f.calls[3]!.resolve(json({ report }));
  await closing;
  await f.controller.refresh();
  expect(f.calls).toHaveLength(4);
  expect(f.draw).toHaveBeenCalledOnce();
});

it("preserves confirmed warnings during same-access refresh, never across access changes or rejection", async () => {
  const f = controllerFixture();
  const initial = f.controller.refresh();
  expect(f.loading).toHaveBeenCalledOnce();
  f.calls[0]!.resolve(json({ report }));
  await initial;
  const held = f.controller.refresh();
  expect(f.loading).toHaveBeenCalledOnce();
  expect(f.clear).not.toHaveBeenCalled();
  expect(f.draw).toHaveBeenLastCalledWith(describeMusicWarnings(report, saved));
  f.setBasis({ ...saved, revision: 3 });
  f.controller.syncSaved();
  expect(f.draw.mock.lastCall?.[0].status).toContain("earlier script version");
  f.setAccess("actor:2");
  const renewed = f.controller.refresh();
  expect(f.clear).toHaveBeenCalledOnce();
  expect(f.loading).toHaveBeenCalledTimes(2);
  f.calls[1]!.resolve(json({ report }));
  await held;
  expect(f.draw).toHaveBeenCalledTimes(2);
  f.calls[2]!.resolve(json({ report }));
  await renewed;
  const denied = f.controller.refresh();
  expect(f.loading).toHaveBeenCalledTimes(2);
  f.calls[3]!.resolve(json({ report }, 403));
  await denied;
  expect(f.draw).toHaveBeenLastCalledWith({ status: "Latest build warnings could not be loaded.", warnings: [] }, true);
  f.controller.syncSaved();
  expect(f.draw.mock.lastCall?.[1]).toBe(true);
  const retry = f.controller.refresh();
  expect(f.loading).toHaveBeenCalledTimes(3);
  f.calls[4]!.resolve(json({ report: null }));
  await retry;
  expect(f.draw).toHaveBeenLastCalledWith(describeMusicWarnings(null, { ...saved, revision: 3 }));
});
