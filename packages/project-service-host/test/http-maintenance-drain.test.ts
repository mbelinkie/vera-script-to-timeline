import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAuthoringHandler, isPublicAssetRequest } from "../src/authoring.js";
import { HttpMaintenanceDrain } from "../src/http-maintenance-drain.js";
import { SharedAdmissionGate, type AdmissionIdentity, type AdmissionLease } from "../src/shared-admission-fence.js";

const request = {} as IncomingMessage;

it("keeps the durable HTTP lease through disconnected work and refuses new admission after close", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "shared-http-"));
  try {
    const gate = new SharedAdmissionGate(root);
    const identity: AdmissionIdentity = {
      deployment: randomUUID(),
      database: { systemIdentifier: "76543212345", databaseOid: "17890", databaseName: "synthetic" },
      epoch: 1,
    };
    const initial = await gate.initializeClosed(identity, randomUUID());
    await gate.openVerified(initial, () => Promise.resolve("a".repeat(64)));
    const startup = await gate.admit(identity, "authoring", "startup");
    const drain = new HttpMaintenanceDrain(() => gate.admit(identity, "authoring", "http"));
    const lease = await drain.acquire(request);
    expect(lease).toBeDefined();
    let finish!: () => void;
    const work = new Promise<void>(resolve => { finish = resolve; }).finally(() => drain.release(lease));
    drain.track(work);
    const closed = await gate.close(identity, randomUUID());
    await expect(drain.acquire(request)).rejects.toThrow();
    await expect(gate.assertDrained(closed)).rejects.toThrow();
    drain.stopAccepting();
    finish();
    await drain.settled();
    // The process lifetime is independent from the completed request.
    await expect(gate.assertDrained(closed)).rejects.toThrow();
    await startup.release();
    await gate.assertDrained(closed);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("releases an acquisition racing local stop without accepting work", async () => {
  let grant!: (lease: AdmissionLease) => void;
  const drain = new HttpMaintenanceDrain(() => new Promise(resolve => { grant = resolve; }));
  let releases = 0;
  const pending = drain.acquire(request);
  drain.stopAccepting();
  grant({ id: "lease", release: () => { releases++; return Promise.resolve(); } });
  await expect(pending).rejects.toThrow();
  expect(releases).toBe(1);
});

it("refuses terminal drain and further intake after an uncertain durable release", async () => {
  const drain = new HttpMaintenanceDrain(() => Promise.resolve({
    id: "lease", release: () => Promise.reject(new Error("uncertain release")),
  }));
  const lease = await drain.acquire(request);
  const work = drain.release(lease);
  drain.track(work);
  await expect(work).rejects.toThrow("uncertain release");
  await expect(drain.settled()).rejects.toThrow();
  await expect(drain.acquire(request)).rejects.toThrow();
  expect(drain.isAccepting).toBe(false);
});

it("holds a durable socket lease through its entire asynchronous departure", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "shared-socket-"));
  try {
    const gate = new SharedAdmissionGate(root);
    const identity: AdmissionIdentity = {
      deployment: randomUUID(),
      database: { systemIdentifier: "76543212345", databaseOid: "17890", databaseName: "synthetic" },
      epoch: 1,
    };
    const initial = await gate.initializeClosed(identity, randomUUID());
    await gate.openVerified(initial, () => Promise.resolve("a".repeat(64)));
    const drain = new HttpMaintenanceDrain();
    let entered!: () => void;
    const admitted = new Promise<void>(resolve => { entered = resolve; });
    let depart!: () => void;
    const departure = new Promise<void>(resolve => { depart = resolve; });
    const work = drain.socket(() => gate.admit(identity, "authoring", "socket"), () => {
      entered();
      return departure;
    });
    drain.track(work);
    try {
      await admitted;
      const closed = await gate.close(identity, randomUUID());
      drain.stopAccepting();
      await expect(gate.assertDrained(closed)).rejects.toThrow();
      await expect(drain.socket(() => gate.admit(identity, "authoring", "socket"), () => Promise.resolve())).rejects.toThrow();
      depart();
      await drain.settled();
      await gate.assertDrained(closed);
    } finally { depart(); await work; }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("releases a socket that failed, and goes on accepting others", async () => {
  const drain = new HttpMaintenanceDrain();
  let releases = 0;
  const admit = () => Promise.resolve({ id: "socket", release: () => { releases++; return Promise.resolve(); } });
  const work = drain.socket(admit, () => Promise.reject(new Error("connection reset")));
  drain.track(work);
  await expect(work).rejects.toThrow("connection reset");
  expect(releases).toBe(1);
  expect(drain.isAccepting).toBe(true);
  await drain.socket(admit, () => Promise.resolve());
  await drain.settled();
});

async function openGate(releaseWaitMs?: number) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "shared-lock-"));
  const gate = new SharedAdmissionGate(root, releaseWaitMs);
  const identity: AdmissionIdentity = {
    deployment: randomUUID(),
    database: { systemIdentifier: "76543212345", databaseOid: "17890", databaseName: "synthetic" },
    epoch: 1,
  };
  await gate.openVerified(await gate.initializeClosed(identity, randomUUID()), () => Promise.resolve("a".repeat(64)));
  const drain = new HttpMaintenanceDrain(() => gate.admit(identity, "authoring", "http"));
  return { root, gate, identity, drain, lock: join(root, "gate.lock"), leases: () => readdir(join(root, "leases")) };
}

it("admits and releases a burst of concurrent requests through the real gate", async () => {
  const { root, gate, identity, drain, leases } = await openGate();
  try {
    let bursting = true;
    const running = Promise.allSettled(Array.from({ length: 25 }, async () => {
      await drain.release(await drain.acquire(request));
    })).finally(() => { bursting = false; });
    // Another service on the same lock must still get its turns.
    const other = new SharedAdmissionGate(root);
    let turns = 0;
    while (bursting) { await (await other.admit(identity, "research", "http")).release(); turns++; }
    const burst = await running;
    expect(turns).toBeGreaterThan(0);
    expect(burst.filter(result => result.status === "rejected")).toHaveLength(0);
    expect(drain.isAccepting).toBe(true);
    expect(await leases()).toEqual([]);
    await gate.assertDrained(await gate.close(identity, randomUUID()));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

it("recovers a release that only timed out waiting for the lock, holding the drain until then", async () => {
  const { root, gate, identity, drain, lock, leases } = await openGate();
  try {
    const lease = await drain.acquire(request);
    // Another process holds the short lock for longer than one attempt.
    await mkdir(lock, { mode: 0o700 });
    let released = false;
    const work = drain.release(lease).then(() => { released = true; });
    drain.track(work);
    void work.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(released).toBe(false);
    expect(await leases()).toHaveLength(1);
    await rmdir(lock);
    await work;
    expect(drain.isAccepting).toBe(true);
    expect(await leases()).toEqual([]);
    await drain.settled();
    await gate.assertDrained(await gate.close(identity, randomUUID()));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);

it("fails closed when the lock never frees, and at once when the release itself fails", async () => {
  const stuck = await openGate(100);
  const altered = await openGate();
  try {
    const waiting = await stuck.drain.acquire(request);
    await mkdir(stuck.lock, { mode: 0o700 });
    await expect(stuck.drain.release(waiting)).rejects.toThrow();
    expect(stuck.drain.isAccepting).toBe(false);
    expect(await stuck.leases()).toHaveLength(1);
    await expect(stuck.drain.settled()).rejects.toThrow();

    const lease = await altered.drain.acquire(request);
    const [name] = await altered.leases();
    await writeFile(join(altered.root, "leases", name!), "{}", { mode: 0o600 });
    const started = Date.now();
    await expect(altered.drain.release(lease)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(altered.drain.isAccepting).toBe(false);
    expect(await altered.leases()).toHaveLength(1);
  } finally {
    await rm(stuck.root, { recursive: true, force: true });
    await rm(altered.root, { recursive: true, force: true });
  }
}, 15_000);

it("exempts only page files from the lease; every account, API and write request still takes one", async () => {
  const index = await readFile(new URL("../browser/next/index.html", import.meta.url), "utf8");
  const linked = [...index.matchAll(/(?:src|href)="(\/next\/[^"]+|\.\/[^"]+)"/gu)].map(match => match[1]!.replace(/^\.\//u, "/next/"));
  expect(linked.length).toBeGreaterThan(0);
  const files = ["/", "/home.js", "/home.css", "/next/", "/next/regions-index.js", "/ev24-table-schema.js", ...linked];
  const origin = "http://127.0.0.1:4100";
  // Each exempt file is served without the project API ever being called.
  const handler = createAuthoringHandler(origin, "unused", () => Promise.reject(new Error("a page file reached the API")));
  for (const path of files) {
    expect(isPublicAssetRequest("GET", path), path).toBe(true);
    expect((await handler.handle(new Request(origin + path)))?.status, path).toBe(200);
  }
  expect(isPublicAssetRequest("GET", "/classic")).toBe(true);
  expect((await handler.handle(new Request(origin + "/classic")))?.status).toBe(308);
  const project = randomUUID();
  for (const path of ["/authoring/account", `/authoring/projects/${project}/document`, `/authoring/projects/${project}/access`,
    "/problem-reports", `/v1/projects/${project}/document`, "/v1/agent-pairing/consume", `/v1/agent/projects/${project}/queue`,
    "/unknown", "/nextdoor"]) expect(isPublicAssetRequest("GET", path), path).toBe(false);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", undefined]) {
    for (const path of files) expect(isPublicAssetRequest(method, path)).toBe(false);
  }
});
