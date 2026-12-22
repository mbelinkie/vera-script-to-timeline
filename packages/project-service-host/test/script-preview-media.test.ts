import { describe, expect, it, vi } from "vitest";
import { ScriptPreviewQueue, previewKey } from "../src/script-preview-media.js";
import type { CachedPreview, VerifiedPreviewSource } from "../src/script-preview-media.js";

const source = (digit: string): VerifiedPreviewSource => ({
  kind: "photo",
  original: { path: "/private/original.png", contentHash: "sha256:" + digit.repeat(64), sizeBytes: 200 },
  proof: {},
});
const result = (s: VerifiedPreviewSource): CachedPreview => ({
  key: previewKey(s), artifacts: { "photo.webp": { path: "/private/cache/photo.webp", contentHash: s.original.contentHash, sizeBytes: 20 } },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

describe("script preview background queue", () => {
  it("returns original while preparing, shares one encode and rechecks each consumer", async () => {
    const s = source("a"), pending = deferred<CachedPreview>();
    const worker = { lookup: vi.fn(() => Promise.resolve(null)), prepare: vi.fn(() => pending.promise) };
    const queue = new ScriptPreviewQueue(worker);
    const verifyA = vi.fn(() => Promise.resolve(s)), verifyB = vi.fn(() => Promise.resolve(s));
    const [a, b] = await Promise.all([queue.request("a", 9, verifyA), queue.request("b", 1, verifyB)]);
    expect(a.original).toEqual(s.original);
    await tick();
    expect(worker.prepare).toHaveBeenCalledTimes(1);
    queue.cancel("a");
    expect(await a.completion).toEqual({ kind: "cancelled" });
    pending.resolve(result(s));
    expect(await b.completion).toEqual({ kind: "ready", preview: result(s) });
    expect(verifyB).toHaveBeenCalledTimes(2);
    queue.close();
  });

  it("reuses a cache hit without encoding and queues a new source hash", async () => {
    const a = source("a"), b = source("b");
    const worker = {
      lookup: vi.fn((s: VerifiedPreviewSource) => Promise.resolve(s === a ? result(a) : null)),
      prepare: vi.fn((s: VerifiedPreviewSource) => Promise.resolve(result(s))),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 0, () => Promise.resolve(a));
    expect(await first.completion).toEqual({ kind: "ready", preview: result(a) });
    expect(worker.prepare).not.toHaveBeenCalled();
    const second = await queue.request("a", 0, () => Promise.resolve(b));
    expect(first.key).not.toBe(second.key);
    expect(await second.completion).toEqual({ kind: "ready", preview: result(b) });
    expect(worker.prepare).toHaveBeenCalledTimes(1);
  });

  it("prioritizes nearest queued jobs and aborts only when the last consumer leaves", async () => {
    const a = source("a"), b = source("b"), c = source("c");
    const hold = deferred<CachedPreview>();
    const worker = {
      lookup: vi.fn(() => Promise.resolve(null)),
      prepare: vi.fn((s: VerifiedPreviewSource, signal: AbortSignal) => {
        signal.throwIfAborted();
        return s === a ? hold.promise : Promise.resolve(result(s));
      }),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 0, () => Promise.resolve(a));
    await tick();
    const same = await queue.request("same", 0, () => Promise.resolve(a));
    const signal = worker.prepare.mock.calls[0]![1];
    const farther = await queue.request("b", 9, () => Promise.resolve(b));
    const nearer = await queue.request("c", 5, () => Promise.resolve(c));
    queue.reprioritize("b", 1);
    queue.cancel("a");
    expect(signal.aborted).toBe(false);
    queue.cancel("same");
    expect(signal.aborted).toBe(true);
    expect(await first.completion).toEqual({ kind: "cancelled" });
    expect(await same.completion).toEqual({ kind: "cancelled" });
    hold.resolve(result(a));
    await Promise.all([nearer.completion, farther.completion]);
    expect(worker.prepare.mock.calls.map(call => call[0])).toEqual([a, b, c]);
  });

  it("does not give stale or revoked consumers readiness or fallback", async () => {
    const a = source("a"), b = source("b");
    const hold = deferred<CachedPreview>();
    const queue = new ScriptPreviewQueue({ lookup: () => Promise.resolve(null), prepare: () => hold.promise });
    let current = a;
    let allowed = true;
    const [changed, revoked] = await Promise.all([
      queue.request("changed", 1, () => Promise.resolve(current)),
      queue.request("revoked", 1, () => allowed ? Promise.resolve(a) : Promise.reject(new Error("revoked"))),
    ]);
    current = b;
    allowed = false;
    hold.resolve(result(a));
    expect(await changed.completion).toEqual({ kind: "unavailable" });
    expect(await revoked.completion).toEqual({ kind: "unavailable" });
  });

  it("falls back after a worker failure and bounds consumers including verification", async () => {
    const a = source("a"), hold = deferred<VerifiedPreviewSource>();
    const queue = new ScriptPreviewQueue({
      lookup: () => Promise.resolve(null), prepare: () => Promise.reject(new Error("disk full")),
    }, 1);
    const first = queue.request("a", 1, () => hold.promise);
    await expect(queue.request("b", 1, () => Promise.resolve(a))).rejects.toThrow("queue full");
    hold.resolve(a);
    const ticket = await first;
    expect(await ticket.completion).toEqual({ kind: "original", reason: "preparation-failed" });
    queue.close();
    await expect(queue.request("c", 1, () => Promise.resolve(a))).rejects.toThrow("Invalid preview request");
  });

  it("does not join a cancelled generation even if its worker finishes late", async () => {
    const a = source("a"), hold = deferred<CachedPreview>();
    const worker = {
      lookup: vi.fn(() => Promise.resolve(null)),
      prepare: vi.fn<() => Promise<CachedPreview>>().mockImplementationOnce(() => hold.promise).mockImplementation(() => Promise.resolve(result(a))),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 1, () => Promise.resolve(a));
    await tick();
    const second = await queue.request("a", 1, () => Promise.resolve(a));
    expect(await first.completion).toEqual({ kind: "cancelled" });
    hold.resolve(result(a));
    expect(await second.completion).toEqual({ kind: "ready", preview: result(a) });
    expect(worker.prepare).toHaveBeenCalledTimes(2);
  });
});
