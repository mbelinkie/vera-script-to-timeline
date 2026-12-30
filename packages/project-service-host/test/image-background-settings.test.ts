import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  backgroundLabel, backgroundPatch, createImageBackgroundSettings, displayedBackground, readBackgroundView, sameBackground, validBackground,
  type ImageBackground,
} from "../browser/next/image-background-settings.js";

const projectId = randomUUID();
const black = { mode: "black" } as const;
const blur = { mode: "blurred_copy" } as const;
const solid = { mode: "solid", color: "#123abc" } as const;
const hash = (rev: number) => "sha256:" + rev.toString(16).padStart(64, "0");
const rawView = (rev = 0, stored: ImageBackground | null = null) => ({
  projectId, settingsRevision: rev, digest: rev ? hash(rev) : null,
  settings: rev ? { hideEncodedBars: true, ...(stored ? { imageBackground: stored } : {}) } : null,
  effective: { imageBackground: stored ?? black },
});
const view = (rev = 0, stored: ImageBackground | null = null) => Response.json(rawView(rev, stored));
const rawReceipt = (rev: number, value: ImageBackground | null, clientMutationId: string) => ({
  projectId, clientMutationId, settingsRevision: rev, digest: hash(rev),
  setting: "imageBackground", value, duplicateDelivery: false,
});
const receipt = (rev: number, value: ImageBackground | null, id: string) => Response.json(rawReceipt(rev, value, id));
const saved = "Saved 10:42 am · applies from the next build";
const conflict = () => Response.json({}, { status: 409 });
function setup(role = "producer") {
  const request = vi.fn<typeof fetch>();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  let nextId = 0;
  const mutationId = vi.fn(() => ids[nextId++]!);
  const headers = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic" };
  const controller = createImageBackgroundSettings({ projectId, headers, role, request, mutationId, now: () => new Date(2026, 11, 7, 10, 42) });
  return { request, controller, ids, headers, mutationId };
}
function body(request: ReturnType<typeof setup>["request"], i: number): unknown {
  const value = request.mock.calls[i]?.[1]?.body;
  if (typeof value !== "string") throw new TypeError("Expected a JSON PATCH body.");
  return JSON.parse(value) as unknown;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("image background wire contract", () => {
  it("accepts exact schema variants and a distinct null reset", () => {
    const id = randomUUID();
    for (const value of [black, blur, solid]) {
      expect(validBackground(value)).toBe(true);
      expect(backgroundPatch(0, value, id)).toEqual({ baseSettingsRevision: 0, setting: "imageBackground", value, clientMutationId: id });
    }
    for (const value of [{ mode: "blur" }, { mode: "black", color: "#123abc" }, { mode: "solid" },
      { mode: "solid", color: "#FFFFFF" }, { mode: "solid", color: "#abc" }, { mode: "solid", color: "#123abc", extra: true }, [], null]) {
      expect(validBackground(value)).toBe(false);
      expect(() => backgroundPatch(0, value === null ? undefined : value, id)).toThrow();
    }
    expect(backgroundPatch(3, null, id).value).toBeNull();
    expect(sameBackground(null, black)).toBe(false);
    expect(() => backgroundPatch(-1, black, id)).toThrow();
    expect(() => backgroundPatch(0, black, "bad")).toThrow();
  });
  it("validates default, stored, project and revision consistency", () => {
    const v = rawView();
    expect(readBackgroundView(v, projectId)).toEqual({ revision: 0, digest: null, value: black, stored: null });
    expect(readBackgroundView(rawView(2, black), projectId).stored).toEqual(black);
    for (const invalid of [
      { ...v, projectId: randomUUID() }, { ...v, settingsRevision: -1 }, { ...v, digest: hash(1) },
      { ...v, settings: {} }, { ...v, effective: { imageBackground: solid } },
      { ...rawView(1), settings: { imageBackground: null } },
      { ...rawView(1, blur), effective: { imageBackground: black } },
      { ...rawView(1), settings: [] }, { ...rawView(1), digest: null },
    ]) expect(() => readBackgroundView(invalid, projectId)).toThrow();
  });
});

describe("project image background controller", () => {
  it("saves only this key, confirms via readback and resets with null", async () => {
    const { controller, request, ids, headers } = setup();
    request.mockResolvedValueOnce(view());
    await controller.open();
    expect(controller.state()).toMatchObject({ current: { stored: null }, draft: black });
    controller.edit(solid);
    const readback = deferred<Response>();
    request.mockResolvedValueOnce(receipt(1, solid, ids[0]!)).mockReturnValueOnce(readback.promise);
    const saving = controller.save();
    expect(controller.state().phase).toBe("saving");
    expect(controller.state().message).not.toContain("Saved");
    await controller.save(); // no duplicate in flight
    expect(body(request, 1)).toEqual(backgroundPatch(0, solid, ids[0]!));
    expect(request.mock.calls[1]?.[1]).toMatchObject({ method: "PATCH", headers: { ...headers, "Content-Type": "application/json" },
      credentials: "same-origin", cache: "no-store", redirect: "error" });
    readback.resolve(view(2, solid)); // a later unrelated revision is allowed
    await saving;
    expect(controller.state()).toMatchObject({ phase: "ready", current: { revision: 2, stored: solid }, draft: solid, message: saved });
    request.mockResolvedValueOnce(receipt(3, null, ids[1]!)).mockResolvedValueOnce(view(3));
    await controller.save(true);
    expect(body(request, 3)).toEqual(backgroundPatch(2, null, ids[1]!));
    expect(controller.state()).toMatchObject({ phase: "ready", draft: black, current: { stored: null }, message: saved });
    expect(request.mock.calls.map(([path, init]) => [path, init?.method])).toEqual(
      ["GET", "PATCH", "GET", "PATCH", "GET"].map(method => ["/authoring/projects/" + projectId + "/settings", method]));
  });
  it("remembers the custom color through a failed reset and clears it only after verified retry", async () => {
    const { controller, request, ids } = setup();
    request.mockResolvedValueOnce(view(1, solid));
    await controller.open();
    controller.edit(blur);
    request.mockResolvedValueOnce(receipt(2, blur, ids[0]!)).mockResolvedValueOnce(view(2, blur));
    await controller.save();

    const failure = deferred<Response>();
    request.mockReturnValueOnce(failure.promise).mockResolvedValueOnce(view(2, blur));
    const resetting = controller.save(true);
    const whileSaving = controller.solidColor();
    failure.resolve(Response.json({}, { status: 503 }));
    await resetting;
    expect(controller.state()).toMatchObject({ phase: "failed", current: { value: blur } });
    expect(controller.solidColor()).toBe(solid.color);
    expect(whileSaving).toBe(solid.color);

    const readback = deferred<Response>();
    request.mockResolvedValueOnce(receipt(3, null, ids[1]!)).mockReturnValueOnce(readback.promise);
    const retrying = controller.retry();
    expect(controller.solidColor()).toBe(solid.color);
    expect(body(request, 5)).toEqual(body(request, 3));
    readback.resolve(view(3));
    await retrying;
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: null } });
    expect(controller.solidColor()).toBe("#2f353e");
  });
  it("clears the remembered color when Read current settings confirms a timed-out Reset", async () => {
    const { controller, request } = setup();
    request.mockResolvedValueOnce(view(1, solid));
    await controller.open();
    request.mockRejectedValueOnce(new DOMException("slow", "TimeoutError"));
    await controller.save(true);
    expect(controller.state().phase).toBe("uncertain");
    expect(controller.solidColor()).toBe(solid.color);

    request.mockResolvedValueOnce(view(2));
    await controller.reload();
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: null } });
    controller.edit({ mode: "solid", color: controller.solidColor() });
    expect(controller.state().draft).toEqual({ mode: "solid", color: "#2f353e" });
  });
  it.each(["editor", "researcher", "viewer", "unknown", "Producer"])("denies all mutation methods for %s", async role => {
    const { controller, request, mutationId } = setup(role);
    request.mockResolvedValueOnce(view(1, solid));
    await controller.open();
    controller.edit(blur);
    await controller.save(); await controller.save(true); await controller.retry(); await controller.resolveConflict(true);
    expect(controller.state()).toMatchObject({ writable: false, draft: solid });
    expect(request).toHaveBeenCalledTimes(1);
    expect(mutationId).not.toHaveBeenCalled();
  });
  it("keeps null reset through a 409 and uses a fresh ID only on explicit reapply", async () => {
    const { controller, request, ids } = setup();
    request.mockResolvedValueOnce(view(1, solid)); await controller.open();
    request.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(view(2, blur));
    await controller.save(true);
    expect(controller.state()).toMatchObject({ phase: "conflict", current: { stored: blur }, intended: null, draft: black,
      message: "Now in effect: Blurred copy. Your change, Black, wasn’t saved. It’s kept here so you can apply it again." });
    await controller.retry();
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(receipt(3, null, ids[1]!)).mockResolvedValueOnce(view(3));
    await controller.resolveConflict(true);
    expect(body(request, 3)).toEqual(backgroundPatch(2, null, ids[1]!));
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: null } });
  });
  it("shows a conflict when later readback diverges and Keep does not write", async () => {
    const { controller, request, ids } = setup();
    request.mockResolvedValueOnce(view()); await controller.open();
    controller.edit(solid);
    request.mockResolvedValueOnce(receipt(1, solid, ids[0]!)).mockResolvedValueOnce(view(2, blur));
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "conflict", current: { value: blur }, draft: solid, intended: solid,
      message: "Now in effect: Blurred copy. Your change, Solid color #123abc, was saved and then replaced. It’s kept here so you can apply it again." });
    await controller.resolveConflict(false);
    expect(controller.state()).toMatchObject({ phase: "ready", draft: blur });
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("replays the exact uncertain envelope only on explicit retry", async () => {
    const { controller, request, ids, mutationId } = setup();
    request.mockResolvedValueOnce(view()); await controller.open();
    controller.edit(blur);
    request.mockRejectedValueOnce(new Error("lost response")).mockRejectedValueOnce(new Error("offline"));
    await controller.save();
    expect(controller.state().phase).toBe("uncertain");
    controller.close(); await controller.open(); await controller.save();
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(Response.json({ ...rawReceipt(1, blur, ids[0]!), duplicateDelivery: true })).mockResolvedValueOnce(view(1, blur));
    await controller.retry();
    expect(body(request, 3)).toEqual(body(request, 1));
    expect(mutationId).toHaveBeenCalledTimes(1);
    expect(controller.state().message).toBe(saved);
  });
  it.each([["refused", () => Promise.resolve(Response.json({}, { status: 503 }))],
    ["lost", () => Promise.reject(new TypeError("offline"))]])("says a %s save failed only after reading the old value back", async (_, answer) => {
    const { controller, request, ids, mutationId } = setup();
    request.mockResolvedValueOnce(view(1, blur)); await controller.open(); controller.edit(solid);
    request.mockImplementationOnce(answer).mockResolvedValueOnce(view(2, blur)); // an unrelated setting moved
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "failed", current: { value: blur }, draft: solid,
      message: "Didn’t save. VERA couldn’t reach the server. Still in effect: Blurred copy." });
    expect(displayedBackground(controller.state())).toEqual(solid);
    request.mockResolvedValueOnce(receipt(3, solid, ids[0]!)).mockResolvedValueOnce(view(3, solid));
    await controller.retry();
    expect(body(request, 3)).toEqual(body(request, 1));
    expect(mutationId).toHaveBeenCalledTimes(1);
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: solid }, message: saved });
  });
  it("reports a lost save that landed, was overtaken, or timed out for what it is", async () => {
    for (const [error, readback, phase, calls] of [
      [new TypeError("lost"), view(1, solid), "ready", 3],
      [new TypeError("lost"), view(1, blur), "conflict", 3],
      [new DOMException("slow", "TimeoutError"), view(), "uncertain", 2],
    ] as const) {
      const { controller, request } = setup();
      request.mockResolvedValueOnce(view()); await controller.open(); controller.edit(solid);
      request.mockRejectedValueOnce(error).mockResolvedValueOnce(readback);
      await controller.save();
      expect(controller.state().phase).toBe(phase);
      expect(request).toHaveBeenCalledTimes(calls);
    }
  });
  it("lets a new choice replace a failed one, and the value in effect dismiss it", async () => {
    const { controller, request, ids } = setup();
    request.mockResolvedValueOnce(view()); await controller.open(); controller.edit(solid);
    request.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(view());
    await controller.save();
    controller.edit(black); await controller.save();
    expect(controller.state()).toMatchObject({ phase: "ready", draft: black, message: "" });
    await controller.retry();
    expect(request).toHaveBeenCalledTimes(3);
    controller.edit(solid);
    request.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(view());
    await controller.save();
    controller.edit(blur);
    request.mockResolvedValueOnce(receipt(1, blur, ids[2]!)).mockResolvedValueOnce(view(1, blur));
    await controller.save();
    expect(body(request, 5)).toEqual(backgroundPatch(0, blur, ids[2]!));
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: blur } });
  });
  it("rejects wrong mutation identity, key, project, value, revision, digest and duplicate flag", async () => {
    for (const override of [{ projectId: randomUUID() }, { setting: "highlightAppearance" }, { clientMutationId: randomUUID() },
      { value: black }, { value: { ...solid, extra: true } }, { settingsRevision: 0 }, { digest: "bad" }, { duplicateDelivery: "false" }]) {
      const { controller, request, ids } = setup();
      request.mockResolvedValueOnce(view()); await controller.open(); controller.edit(solid);
      request.mockResolvedValueOnce(Response.json({ ...rawReceipt(1, solid, ids[0]!), ...override }));
      await controller.save();
      expect(controller.state()).toMatchObject({ phase: "unavailable", current: { stored: null } });
      expect(controller.state().message).not.toContain("Saved");
      expect(request).toHaveBeenCalledTimes(2);
    }
  });
  it("refuses stale, inconsistent or failed readback and blocks writes until refreshed", async () => {
    for (const readback of [view(), Response.json({ ...rawView(1, solid), digest: hash(2) }), Response.json({}, { status: 503 })]) {
      const { controller, request, ids } = setup();
      request.mockResolvedValueOnce(view()); await controller.open(); controller.edit(solid);
      request.mockResolvedValueOnce(receipt(1, solid, ids[0]!)).mockResolvedValueOnce(readback);
      await controller.save();
      expect(controller.state().phase).toBe("unavailable");
      await controller.save(); await controller.retry();
      expect(request).toHaveBeenCalledTimes(3);
    }
  });
  it("blocks rejected writes and keeps verified previous value", async () => {
    const { controller, request } = setup();
    request.mockResolvedValueOnce(view(1, solid)); await controller.open(); controller.edit(blur);
    request.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "unavailable", current: { value: solid }, draft: blur });
  });
  it("aborts and suppresses readback and notifications after disposal", async () => {
    const { controller, request, ids } = setup();
    const listener = vi.fn();
    controller.subscribe(listener);
    request.mockResolvedValueOnce(view()); await controller.open(); controller.edit(solid);
    const response = deferred<Response>();
    request.mockReturnValueOnce(response.promise);
    const saving = controller.save();
    const signal = request.mock.calls[1]?.[1]?.signal;
    const count = listener.mock.calls.length;
    controller.dispose();
    expect(signal?.aborted).toBe(true);
    response.resolve(receipt(1, solid, ids[0]!));
    await saving; await controller.open(); await controller.reload(); await controller.retry();
    expect(request).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(count);
  });
});

describe("background card projection", () => {
  it("never displays a speculative default before a verified read or a rejected write as saved", async () => {
    const { controller, request } = setup();
    expect(displayedBackground(controller.state())).toBeNull();
    request.mockResolvedValueOnce(view(1, blur));
    await controller.open();
    expect(displayedBackground(controller.state())).toEqual(blur);
    controller.edit(solid);
    const delayed = deferred<Response>();
    request.mockReturnValueOnce(delayed.promise);
    const saving = controller.save();
    expect(displayedBackground(controller.state())).toEqual(solid);
    delayed.resolve(Response.json({}, { status: 403 }));
    await saving;
    expect(controller.state().phase).toBe("unavailable");
    expect(displayedBackground(controller.state())).toEqual(blur);
    expect(backgroundLabel(blur)).toBe("Blurred copy");
    expect(backgroundLabel(solid)).toBe("Solid color #123abc");
    expect(backgroundLabel(null)).toBe("Black");
  });
  it("retains verified value and disables implicit retries across a closed, failed card", async () => {
    const { controller, request } = setup();
    request.mockResolvedValueOnce(view());
    await controller.open();
    controller.edit(solid);
    request.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    await controller.save();
    expect(displayedBackground(controller.state())).toEqual(black);
    controller.close();
    await controller.open();
    expect(controller.state().phase).toBe("uncertain");
    expect(request).toHaveBeenCalledTimes(3);
  });
});
