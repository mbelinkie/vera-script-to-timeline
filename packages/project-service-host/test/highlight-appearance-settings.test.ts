import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HIGHLIGHT_APPEARANCE, resolveHighlightAppearance } from "@vera/contracts/highlight-appearance";
import { appearanceLimits, appearancePatch, createAppearanceSettings } from "../browser/next/highlight-appearance-settings.js";

const projectId = randomUUID();
const mutationId = randomUUID();
const custom = { dimPercent: 70, featherPageUnits: 12 };
const zero = { dimPercent: 0, featherPageUnits: 0 };
const defaults = DEFAULT_HIGHLIGHT_APPEARANCE;
const hash = (rev: number) => "sha256:" + String(rev).repeat(64);
const view = (rev = 0, stored: typeof custom | null = null, settingChange?: object) => Response.json({
  projectId, settingsRevision: rev, digest: rev ? hash(rev) : null,
  settings: rev ? (stored ? { highlightAppearance: stored } : {}) : null,
  effective: { highlightAppearance: stored ?? defaults }, settingChange,
});
const receipt = (rev: number, value: typeof custom | null) => Response.json({
  projectId, clientMutationId: mutationId, settingsRevision: rev, digest: hash(rev),
  setting: "highlightAppearance", value, duplicateDelivery: false,
});
function setup(role = "producer") {
  const request = vi.fn<typeof fetch>();
  const headers = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic" };
  return { request, headers, controller: createAppearanceSettings({ projectId, headers, role, request, mutationId: () => mutationId }) };
}

describe("project Highlight appearance gear", () => {
  it("matches the shared integer bounds and accepts zero and null reset", () => {
    for (const value of [zero, custom, defaults, appearanceLimits]) {
      expect(appearancePatch(0, value, mutationId).value).toEqual(resolveHighlightAppearance(value));
    }
    for (const value of [{ dimPercent: 101, featherPageUnits: 0 }, { dimPercent: 0, featherPageUnits: 41 },
      { dimPercent: -1, featherPageUnits: 0 }, { dimPercent: 0.5, featherPageUnits: 0 },
      { dimPercent: NaN, featherPageUnits: 0 }, { ...custom, extra: true }]) {
      expect(() => appearancePatch(0, value, mutationId)).toThrow();
      expect(() => resolveHighlightAppearance(value)).toThrow();
    }
    expect(appearancePatch(2, null, mutationId)).toEqual({ baseSettingsRevision: 2, setting: "highlightAppearance", value: null, clientMutationId: mutationId });
  });
  it("reads defaults without writing, saves exactly one per-key PATCH, reads back and resets", async () => {
    const { controller, request, headers } = setup();
    request.mockResolvedValueOnce(view());
    await controller.open();
    expect(controller.state().draft).toEqual(defaults);
    expect(request).toHaveBeenCalledTimes(1);
    controller.edit("dimPercent", 0); controller.edit("featherPageUnits", 0);
    request.mockResolvedValueOnce(receipt(1, zero)).mockResolvedValueOnce(view(1, zero));
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "ready", draft: zero, message: "Saved." });
    expect(request.mock.calls[1]?.[1]).toMatchObject({ method: "PATCH", headers: { ...headers, "Content-Type": "application/json" },
      credentials: "same-origin", cache: "no-store", redirect: "error",
      body: JSON.stringify(appearancePatch(0, zero, mutationId)) });
    controller.close(); request.mockResolvedValueOnce(view(1, zero)); await controller.open();
    expect(controller.state().draft).toEqual(zero);
    request.mockResolvedValueOnce(receipt(2, null)).mockResolvedValueOnce(view(2));
    await controller.save(true);
    expect(controller.state()).toMatchObject({ draft: defaults, message: "Defaults restored." });
    expect(request.mock.calls.map(([path, init]) => [path, init?.method])).toEqual(
      ["GET", "PATCH", "GET", "GET", "PATCH", "GET"].map(method => ["/authoring/projects/" + projectId + "/settings", method]));
    expect(request.mock.calls[4]?.[1]?.body).toBe(JSON.stringify(appearancePatch(1, null, mutationId)));
  });
  it("preserves draft on conflict and requires an explicit resolution before another write", async () => {
    const { controller, request } = setup();
    request.mockResolvedValueOnce(view()); await controller.open();
    controller.edit("dimPercent", 70); controller.edit("featherPageUnits", 12);
    request.mockResolvedValueOnce(Response.json({}, { status: 409 })).mockResolvedValueOnce(view(1, zero));
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "conflict", draft: custom, current: { value: zero } });
    await controller.save(); expect(request).toHaveBeenCalledTimes(3);
    controller.resolveConflict(true);
    expect(controller.state().draft).toEqual(custom);
    request.mockResolvedValueOnce(receipt(2, custom)).mockResolvedValueOnce(view(2, custom));
    await controller.save();
    expect(request.mock.calls[3]?.[1]?.body).toBe(JSON.stringify(appearancePatch(1, custom, mutationId)));
  });
  it("recovers time-only attribution for the current appearance when the refusal is lost", async () => {
    const { controller, request } = setup();
    request.mockResolvedValueOnce(view()); await controller.open();
    controller.edit("dimPercent", custom.dimPercent);
    request.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(view(2, zero, {
      setting: "highlightAppearance", currentValue: zero, currentSettingsRevision: 2,
      currentChangedBy: null, currentChangedAt: "2026-12-27T15:04:00.000Z",
    }));
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "conflict", current: { value: zero } });
    expect(controller.state().message).toMatch(/The current values were saved at \d{1,2}:\d{2} [ap]m\./u);
  });
  it("never writes for read-only roles, invalid drafts, or failed reads", async () => {
    for (const role of ["editor", "viewer", "unknown"]) {
      const { controller, request } = setup(role);
      request.mockResolvedValueOnce(view(1, custom)); await controller.open();
      controller.edit("dimPercent", 0); await controller.save(); await controller.save(true);
      expect(controller.state().draft).toEqual(custom); expect(request).toHaveBeenCalledTimes(1);
    }
    const { controller, request } = setup();
    request.mockResolvedValueOnce(Response.json({}, { status: 403 })); await controller.open();
    await controller.save(); expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(view()); await controller.reload();
    controller.edit("dimPercent", 101); await controller.save(); expect(request).toHaveBeenCalledTimes(2);
  });
  it("does not claim saved on denial, malformed receipts or failed readback", async () => {
    for (const result of [() => Response.json({}, { status: 403 }), () => Response.json({ projectId }), () => receipt(1, custom)]) {
      const { controller, request } = setup();
      request.mockResolvedValueOnce(view()); await controller.open();
      controller.edit("dimPercent", 70); controller.edit("featherPageUnits", 12);
      request.mockResolvedValueOnce(result()).mockRejectedValueOnce(new Error("offline"));
      await controller.save();
      expect(controller.state()).toMatchObject({ phase: "unavailable", draft: custom });
      expect(controller.state().message).not.toBe("Saved.");
      const count = request.mock.calls.length;
      await controller.save(); expect(request).toHaveBeenCalledTimes(count);
    }
  });
  it("does not publish a pending response after disposal", async () => {
    const { controller, request } = setup();
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = controller.open();
    const listener = vi.fn(); controller.subscribe(listener); controller.dispose();
    finish(view()); await pending;
    expect(listener).toHaveBeenCalledTimes(1);
    expect(controller.state().current).toBeNull();
  });
});

it("reuses the exact mutation envelope only on explicit transport retry", async () => {
  const { controller, request } = setup();
  request.mockResolvedValueOnce(view()); await controller.open();
  controller.edit("dimPercent", 70); controller.edit("featherPageUnits", 12);
  request.mockRejectedValueOnce(new Error("connection lost"));
  await controller.save();
  expect(controller.state()).toMatchObject({ phase: "uncertain", draft: custom });
  await controller.save();
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce(receipt(1, custom)).mockResolvedValueOnce(view(1, custom));
  await controller.retry();
  expect(request.mock.calls[1]?.[1]?.body).toBe(request.mock.calls[2]?.[1]?.body);
  expect(controller.state()).toMatchObject({ phase: "ready", draft: custom, message: "Saved." });
});
