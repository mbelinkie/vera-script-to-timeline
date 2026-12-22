import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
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
