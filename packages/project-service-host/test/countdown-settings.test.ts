import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { WallOfTextCountdownV2 } from "@vera/contracts/v2";
import { countdownFacts, createCountdownSettings, MAX_COUNTDOWN_CLIP_BYTES } from "../browser/next/countdown-settings.js";
import { MAX_COUNTDOWN_CLIP_BYTES as HOST_LIMIT } from "../src/countdown-store.js";

const projectId = randomUUID(), assetId = randomUUID(), mutationId = randomUUID();
const format = { frameRate: "23.976", resolution: "1920x1080" } as const;
const hash = (rev: number) => "sha256:" + String(rev).repeat(64);
const clip: WallOfTextCountdownV2 = { assetId, contentHash: hash(8), folderName: "countdown", projectRelativeLocator: "countdowns/" + assetId,
  frameCount: 2, width: 1920, height: 1080 };
const view = (rev = 0, value: WallOfTextCountdownV2 | null = null, settingChange?: object) => Response.json({
  projectId, settingsRevision: rev, digest: rev ? hash(rev) : null, settings: rev ? (value ? { wallOfTextCountdown: value } : {}) : null,
  effective: { wallOfTextCountdown: value, videoFormat: format }, settingChange,
});
const receipt = (rev: number, value: WallOfTextCountdownV2 | null) => Response.json({
  projectId, settingsRevision: rev, digest: hash(rev), setting: "wallOfTextCountdown", clientMutationId: mutationId, value,
});
const file = (name: string, size = 5) => Object.assign(new File([new Uint8Array(size)], name), { webkitRelativePath: "countdown/" + name });
function setup(role = "producer", maxClipBytes?: number) {
  const request = vi.fn<typeof fetch>();
  const headers = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic" };
  const controller = createCountdownSettings({ projectId, role, headers, request, mutationId: () => mutationId,
    ...(maxClipBytes !== undefined && { maxClipBytes }) });
  return { request, controller, headers };
}
describe("countdown settings", () => {
  it("reports exact project duration and scaling", () => {
    expect(countdownFacts({ ...clip, frameCount: 120 }, format)).toEqual({ facts: "120 frames · 5.0 s at 23.976 fps · 1920 × 1080", warning: "" });
    expect(countdownFacts({ ...clip, width: 3840, height: 2160 }, format).warning).toContain("scale it down");
    expect(countdownFacts(clip, { ...format, resolution: "3840x2160" }).warning).toContain("softer");
  });
  it("copies selected PNGs in bounded chunks, ignores non-PNGs, and reads back the verified immutable setting", async () => {
    const { request, controller, headers } = setup();
    request.mockResolvedValueOnce(view()); await controller.reload();
    request.mockResolvedValueOnce(Response.json({ assetId }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ nextOffset: 262144 })).mockResolvedValueOnce(Response.json({ nextOffset: 262145 }))
      .mockResolvedValueOnce(Response.json({ nextOffset: 5 })).mockResolvedValueOnce(Response.json(clip))
      .mockResolvedValueOnce(receipt(1, clip)).mockResolvedValueOnce(view(1, clip));
    const listener = vi.fn<(state: ReturnType<typeof controller.state>) => void>(); controller.subscribe(listener);
    await controller.choose([file("f11.png", 262145), file("README.txt"), file("f10.png")]);
    expect(controller.state()).toMatchObject({ phase: "ready", current: { value: clip }, message: "Saved." });
    expect(listener.mock.calls.some(([s]) => s.phase === "checking" && s.current?.value === null)).toBe(true);
    expect(request.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ folderName: "countdown", frameCount: 2 }));
    expect(request.mock.calls[2]?.[1]).toMatchObject({ method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream",
      "x-vera-frame-name": "f11.png", "x-vera-frame-length": "262145", "x-vera-frame-offset": "0" } });
    expect((request.mock.calls[2]?.[1]?.body as Blob).size).toBe(262144);
    expect((request.mock.calls[3]?.[1]?.body as Blob).size).toBe(1);
    expect(request.mock.calls[6]?.[1]?.body).toBe(JSON.stringify({ baseSettingsRevision: 0, setting: "wallOfTextCountdown", value: clip, clientMutationId: mutationId }));
  });
  it("keeps the previous asset for all six refusals", async () => {
    for (const error of ["no_pngs", "numbering_gap", "mixed_sizes", "no_transparency", "two_sequences", "different_shape"]) {
      const { request, controller } = setup();
      request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
      if (error !== "no_pngs") request.mockResolvedValueOnce(Response.json({ error }, { status: 422 }));
      await controller.choose([file(error === "no_pngs" ? "readme.txt" : "f1.png")]);
      expect(controller.state()).toMatchObject({ phase: "refused", current: { value: clip }, refusal: { folder: "countdown" } });
      expect(request.mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);
      expect(controller.state().refusal?.reason).toBeTruthy();
    }
  });
  it("limits a clip to 1 GB in total, the same as the host", () => {
    expect(MAX_COUNTDOWN_CLIP_BYTES).toBe(1_000_000_000);
    expect(HOST_LIMIT).toBe(MAX_COUNTDOWN_CLIP_BYTES);
  });
  it.each([["just under", 9, true], ["exactly at", 10, true], ["just over", 11, false]] as const)(
    "a folder %s the limit is copied only if it fits", async (_label, bytes, fits) => {
      const { request, controller } = setup("producer", 10);
      request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
      // Stop an accepted folder at its first upload request; other files are not counted.
      request.mockRejectedValueOnce(Error("offline"));
      await controller.choose([file("f1.png"), file("f2.png", bytes - 5), file("notes.txt", 50)]);
      expect(request).toHaveBeenCalledTimes(fits ? 2 : 1);
      expect(controller.state().current?.value).toEqual(clip);
      if (fits) expect(controller.state().refusal).toBeNull();
      else {
        expect(controller.state()).toMatchObject({ phase: "refused", refusal: { folder: "countdown" } });
        expect(controller.state().refusal?.reason).toContain("more than 1 GB");
      }
    });
  it("shows the host's size refusal and keeps the chosen clip", async () => {
    const { request, controller } = setup();
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    request.mockResolvedValueOnce(Response.json({ assetId }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ error: "too_large", message: "too_large" }, { status: 422 }));
    await controller.choose([file("f1.png")]);
    expect(controller.state()).toMatchObject({ phase: "refused", current: { value: clip } });
    expect(controller.state().refusal?.reason).toContain("more than 1 GB");
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("writes thumbnail ordinal, automatic reset, then removal, with exact authenticated preview", async () => {
    const { request, controller, headers } = setup();
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    const manual = { ...clip, thumbnailFrame: 2 };
    await controller.thumbnail(3); expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(receipt(2, manual)).mockResolvedValueOnce(view(2, manual));
    await controller.thumbnail(2);
    request.mockResolvedValueOnce(new Response("png", { headers: { "Content-Type": "image/png" } }));
    expect(await (await controller.preview(manual)).text()).toBe("png");
    expect(request.mock.calls[3]).toMatchObject([`/authoring/projects/${projectId}/countdown/assets/${assetId}/frames/2`, { method: "GET", headers, cache: "no-store" }]);
    request.mockResolvedValueOnce(receipt(3, clip)).mockResolvedValueOnce(view(3, clip));
    await controller.thumbnail(null);
    expect(controller.state().current?.value).toEqual(clip);
    request.mockResolvedValueOnce(receipt(4, null)).mockResolvedValueOnce(view(4));
    await controller.remove();
    expect(controller.state()).toMatchObject({ phase: "ready", current: { value: null }, message: "Saved." });
  });
  it("does not write for non-producers, nor keep editing after denial, bad receipt, or failed readback", async () => {
    for (const role of ["editor", "viewer", "researcher", "unknown"]) {
      const { request, controller } = setup(role);
      request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
      await controller.choose([file("f1.png")]); await controller.thumbnail(2); await controller.remove();
      expect(request).toHaveBeenCalledTimes(1);
    }
    for (const result of [Response.json({}, { status: 403 }), Response.json({ projectId }), receipt(2, null)]) {
      const { request, controller } = setup();
      request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
      request.mockResolvedValueOnce(result).mockRejectedValueOnce(Error("offline"));
      await controller.remove();
      expect(controller.state()).toMatchObject({ phase: "unavailable", current: { value: clip } });
      expect(controller.state().message).not.toBe("Saved.");
      const count = request.mock.calls.length; await controller.remove(); expect(request).toHaveBeenCalledTimes(count);
    }
  });
  it("stops on stale chunk acknowledgements and never publishes a disposed callback", async () => {
    const { request, controller } = setup();
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    request.mockResolvedValueOnce(Response.json({ assetId })).mockResolvedValueOnce(Response.json({ nextOffset: 4 }));
    await controller.choose([file("f1.png")]); expect(request).toHaveBeenCalledTimes(3);
    expect(controller.state().phase).toBe("unavailable");
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    let complete!: (r: Response) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const pending = controller.choose([file("f1.png")]);
    const listener = vi.fn(); controller.subscribe(listener); controller.dispose();
    complete(Response.json({ assetId })); await pending;
    expect(listener).toHaveBeenCalledTimes(1); expect(request).toHaveBeenCalledTimes(5);
  });
  it("retries only the same mutation on explicit transport retry and reports a concurrent change", async () => {
    const { request, controller } = setup();
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    request.mockRejectedValueOnce(Error("offline")); await controller.remove();
    expect(controller.state().phase).toBe("uncertain");
    request.mockResolvedValueOnce(Response.json({}, { status: 409 })).mockResolvedValueOnce(view(2, { ...clip, thumbnailFrame: 2 }));
    await controller.retry();
    expect(request.mock.calls[1]?.[1]?.body).toBe(request.mock.calls[2]?.[1]?.body);
    expect(controller.state()).toMatchObject({ phase: "conflict", current: { value: { ...clip, thumbnailFrame: 2 } } });
    await controller.remove(); expect(request).toHaveBeenCalledTimes(4);
  });
  it("recovers the concurrent countdown's attribution when the refusal is lost", async () => {
    const { request, controller } = setup();
    request.mockResolvedValueOnce(view(1, clip)); await controller.reload();
    const currentValue = { ...clip, thumbnailFrame: 2 };
    request.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(view(3, currentValue, {
      setting: "wallOfTextCountdown", currentValue, currentSettingsRevision: 3,
      currentChangedBy: "Sam Lee", currentChangedAt: "2026-12-27T15:04:00.000Z",
    }));
    await controller.remove();
    expect(controller.state()).toMatchObject({ phase: "conflict", current: { value: currentValue } });
    expect(controller.state().message).toMatch(/The current countdown was saved by Sam Lee at \d{1,2}:\d{2} [ap]m\./u);
  });
});
