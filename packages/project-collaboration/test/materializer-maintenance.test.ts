import type { ProjectAuthorizationService, SqlPool } from "@vera/project-authorization";
import type { ProjectDocumentService } from "@vera/project-documents";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectCollaborationService, type CollaborationOptions, type LiveStatus } from "../src/service.js";

const projectId = "12345678-1234-4234-8234-123456789abc";
const status: LiveStatus = { projectId, liveSequence: 3, stateVector: "", documentRevision: 2,
  ideasRevision: 0, materialization: "current", buildable: true, diagnostics: [] };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(options: CollaborationOptions, proven = true) {
  const query = vi.fn((sql: string) => Promise.resolve({ rows: sql.includes("AS proven") ? [{ proven }] : [] }));
  const pool = { connect: () => Promise.resolve({ query }) } as unknown as SqlPool;
  const service = new ProjectCollaborationService(pool, { sharedCatalog: true } as ProjectAuthorizationService,
    {} as ProjectDocumentService, { materializeDelayMs: 50, ...options });
  const schedule = () => (service as unknown as { schedule(id: string): void }).schedule(projectId);
  const flush = vi.spyOn(service, "flush").mockResolvedValue(status);
  return { service, schedule, flush, query };
}
afterEach(() => { vi.useRealTimers(); });

it("tracks pending admission across drain, then proves saved heads before release", async () => {
  vi.useFakeTimers();
  const acquisition = deferred<{ release(): Promise<void> }>();
  const write = deferred<LiveStatus>();
  const release = vi.fn(() => Promise.resolve());
  const admit = vi.fn(() => acquisition.promise);
  const { service, schedule, flush, query } = fixture({ materializerAdmission: admit });
  flush.mockReturnValue(write.promise);
  schedule();
  await vi.advanceTimersByTimeAsync(50);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(flush).not.toHaveBeenCalled();
  service.beginDrain();
  const settled = vi.fn();
  const closing = service.close(true).then(settled);
  schedule();
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).not.toHaveBeenCalled();
  expect(admit).toHaveBeenCalledTimes(1);
  acquisition.resolve({ release });
  await vi.advanceTimersByTimeAsync(0);
  expect(flush).toHaveBeenCalledWith(projectId);
  expect(release).not.toHaveBeenCalled();
  expect(settled).not.toHaveBeenCalled();
  write.resolve(status);
  await closing;
  expect(query).toHaveBeenCalledWith(expect.stringContaining("h.materialized_sequence >= $2"), [projectId, 3, 2, 0]);
  expect(query.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]!);
  expect(release).toHaveBeenCalledTimes(1);
  expect(settled).toHaveBeenCalledTimes(1);
});

it("cancels unadmitted timers at drain and refuses DB work on denied acquisition", async () => {
  vi.useFakeTimers();
  const admit = vi.fn(() => Promise.reject(new Error("CLOSED")));
  const { service, schedule, flush } = fixture({ materializerAdmission: admit });
  schedule();
  await vi.advanceTimersByTimeAsync(50);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(flush).not.toHaveBeenCalled();
  schedule();
  service.beginDrain();
  await vi.advanceTimersByTimeAsync(100);
  await service.close(true);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(flush).not.toHaveBeenCalled();
});

it.each(["write", "readback", "release"])("refuses terminal drain on uncertain %s", async failure => {
  vi.useFakeTimers();
  const release = vi.fn(() => failure === "release" ? Promise.reject(new Error("uncertain release")) : Promise.resolve());
  const stopIntake = vi.fn();
  const { service, schedule, flush } = fixture({ materializerAdmission: () => Promise.resolve({ release }),
    onMaterializerUncertain: stopIntake }, failure !== "readback");
  if (failure === "write") flush.mockRejectedValue(new Error("uncertain commit"));
  schedule();
  await vi.advanceTimersByTimeAsync(50);
  expect(stopIntake).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(failure === "release" ? 1 : 0);
  await expect(service.close(true)).rejects.toThrow("Shared background materialization incomplete");
  schedule();
  await vi.advanceTimersByTimeAsync(100);
  expect(flush).toHaveBeenCalledTimes(1);
});
