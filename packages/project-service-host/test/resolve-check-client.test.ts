import { expect, it, vi } from "vitest";
import { createResolveCheck, freshResolveAttempt, latestResolveAttempt, resolveStatusText } from "../browser/next/resolve-check.js";
import { createProjectSettings } from "../browser/next/project-settings.js";

const projectId = "11111111-1111-1111-1111-111111111111";
const older = "2026-01-01T01:00:00.000Z", newer = "2026-01-02T01:00:00.000Z";
const success = { at: older, edition: "studio", version: "21.2.0.6" };
const computer = (id: string, at: string, outcome: string, lastCheck: unknown = null) =>
  ({ computerId: id, name: id, lastAttempt: { at, outcome }, lastCheck });
const stored = { computers: [computer("A", older, "checked", success), computer("B", newer, "not_running")] };
const receipt = { projectId, computer: "local-mac", checkedAt: newer, outcome: "checked", edition: "studio", version: "21.2.0.6" };
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(done => { resolve = done; });
  return { promise, resolve };
};

it("selects the latest attempt, not another computer's success, with stable ties", () => {
  expect(latestResolveAttempt({ computers: [] })).toBeNull();
  expect(latestResolveAttempt({ computers: [{ computerId: "unused", name: "Unused", lastAttempt: null, lastCheck: null }] })).toBeNull();
  const latest = latestResolveAttempt(stored);
  expect(latest).toMatchObject({ computer: "B", checkedAt: newer, outcome: "not_running", lastCheck: null });
  expect(resolveStatusText(latest, x => x)).toMatchObject({ title: "DaVinci Resolve isn’t running on B", warning: true });
  expect(resolveStatusText(latest, x => x).detail).not.toContain("Last successful");
  const same = latestResolveAttempt({ computers: [computer("A", newer, "busy", success)] });
  expect(resolveStatusText(same, x => x).detail).toContain("Last successful check: " + older);
  expect(latestResolveAttempt({ computers: [computer("B", newer, "busy"), computer("A", newer, "not_found")] })?.computer).toBe("A");
});

it("rejects invalid stored data rather than inventing a result", () => {
  for (const computers of [
    [computer("A", newer, "unknown")], [computer("A", "yesterday", "busy")],
    [computer("A", newer, "checked", success)], [computer("A", older, "busy", { ...success, at: newer })],
    [computer("A", older, "busy"), computer("A", newer, "busy")],
    [{ computerId: "A", name: "A", lastAttempt: null, lastCheck: success }],
  ]) expect(() => latestResolveAttempt({ computers })).toThrow();
});

it("validates fresh project receipts and keeps native outcomes distinct", () => {
  const attempt = freshResolveAttempt(receipt, projectId);
  expect(resolveStatusText(attempt, x => x).title).toBe("Checked " + newer + " on local-mac · DaVinci Resolve Studio 21.2.0.6");
  for (const raw of [{ ...receipt, projectId: "other" }, { ...receipt, checkedAt: "invalid" },
    { ...receipt, version: "bad" }, { ...receipt, outcome: "busy" }, { ...receipt, computer: "" }])
    expect(() => freshResolveAttempt(raw, projectId)).toThrow();
  for (const [outcome, title] of [["not_running", "isn’t running"], ["not_found", "wasn’t found"],
    ["busy", "is busy"], ["no_connection", "couldn’t connect"]]) {
    const result = freshResolveAttempt({ projectId, computer: "<local>", checkedAt: newer, outcome }, projectId);
    expect(result.lastCheck).toBeNull();
    expect(resolveStatusText(result).title).toContain(title);
    expect(resolveStatusText(result).title).toContain("<local>");
  }
});

it("loads once, coalesces three commands and preserves the previous receipt on refusal", async () => {
  const request = vi.fn<(path: string, method: string, signal: AbortSignal) => Promise<unknown>>();
  const read = deferred(), pending = deferred();
  request.mockReturnValueOnce(read.promise).mockReturnValueOnce(pending.promise);
  const c = createResolveCheck({ projectId, request, canRead: () => true, canCheck: () => true });
  const opening = c.open();
  await c.open(); await c.check();
  expect(request).toHaveBeenCalledTimes(1);
  read.resolve(stored); await opening;
  const checking = c.check();
  await c.check(); await c.check();
  expect(c.state().pending).toBe(true);
  expect(request.mock.calls.map(x => x.slice(0, 2))).toEqual([["/resolve-inventory", "GET"], ["/resolve-check", "POST"]]);
  pending.resolve(receipt); await checking;
  expect(c.state()).toMatchObject({ pending: false, attempt: { computer: "local-mac", outcome: "checked" } });
  await c.open();
  expect(request).toHaveBeenCalledTimes(2);
  request.mockRejectedValueOnce(Object.assign(new Error("private"), { status: 503 }));
  const previous = c.state().attempt;
  await c.check();
  expect(c.state()).toMatchObject({ pending: false, attempt: previous, error: expect.stringContaining("fresh Resolve check") as unknown });
  request.mockResolvedValueOnce({ projectId, computer: "local-mac", checkedAt: newer, outcome: "not_running" });
  await c.check();
  expect(c.state()).toMatchObject({ error: "", attempt: { outcome: "not_running", lastCheck: null } });
  c.dispose();
});

it("rejects late responses after role changes, unsubscribe and disposal", async () => {
  let role = "producer";
  const request = vi.fn<(path: string, method: string, signal: AbortSignal) => Promise<unknown>>();
  const c = createResolveCheck({ projectId, request, canRead: () => !!role, canCheck: () => role === "producer" });
  const initial = deferred(); request.mockReturnValueOnce(initial.promise);
  const opening = c.open(); initial.resolve(stored); await opening;
  const old = deferred(); request.mockReturnValueOnce(old.promise);
  const heard = vi.fn(); const unsubscribe = c.subscribe(heard);
  const checking = c.check(); unsubscribe(); const calls = heard.mock.calls.length;
  role = "editor"; c.accessChanged();
  expect(request.mock.calls[1]![2].aborted).toBe(true);
  old.resolve(receipt); await checking; await c.check();
  expect(heard).toHaveBeenCalledTimes(calls);
  expect(request).toHaveBeenCalledTimes(2);
  expect(c.state().attempt?.computer).toBe("B");
  role = "producer"; c.accessChanged();
  const last = deferred(); request.mockReturnValueOnce(last.promise);
  const checkingAgain = c.check(); c.dispose();
  expect(request.mock.calls[2]![2].aborted).toBe(true);
  last.resolve(receipt); await checkingAgain;
  expect(c.state().attempt?.computer).toBe("B");
  await c.check(); expect(request).toHaveBeenCalledTimes(3);
});

it("uses current same-origin headers and no body; archive cannot launch", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(stored)).mockResolvedValueOnce(Response.json(receipt));
  const settings = createProjectSettings({ projectId, role: "producer", headers: { "X-VERA-CSRF": "old" }, request });
  await settings.resolveCheck.open();
  settings.setAccess({ role: "producer", headers: { "X-VERA-CSRF": "new" } });
  await settings.resolveCheck.check();
  expect(request.mock.calls[1]).toEqual(["/authoring/projects/" + projectId + "/resolve-check",
    { method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "X-VERA-CSRF": "new" }, signal: expect.any(AbortSignal) as unknown }]);
  settings.setAccess({ role: "producer", headers: {}, archived: true });
  await settings.resolveCheck.check(); expect(request).toHaveBeenCalledTimes(2);
  settings.setAccess({ role: null, headers: {} });
  expect(settings.resolveCheck.state().attempt).toBeNull();
  settings.dispose();
});
