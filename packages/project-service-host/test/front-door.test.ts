import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createFrontDoor, FRONT_DOOR_HEADER, FRONT_DOOR_SESSION_ENDED_PATH, FRONT_DOOR_WINDOW_MS, readFrontDoorSecret, signHandover,
  type Handover } from "../src/front-door.js";

const secret = randomBytes(32).toString("base64url");
const start = 1_800_000_000_000;
const origin = "http://127.0.0.1:43112";
const good = (): Handover => ({ kind: "http", method: "GET", path: "/authoring/account?x=1", issuedAt: start, sessionId: "s".repeat(43),
  expiresAt: start + 3_600_000, personId: randomUUID(), csrfToken: "c".repeat(43) });
/** A statement that speaks for no person. */
const nobody = (change: Partial<Handover>): Handover => {
  const handover = { ...good(), ...change };
  delete handover.personId;
  delete handover.csrfToken;
  return handover;
};
const incoming = (header: unknown, method = "GET", url = "/authoring/account?x=1") =>
  ({ method, url, headers: { [FRONT_DOOR_HEADER]: header } }) as unknown as IncomingMessage;
const request = (header: string, method = "GET", path = "/authoring/account?x=1") =>
  new Request(origin + path, { method, headers: { [FRONT_DOOR_HEADER]: header } });

it("takes a person only from a current, exact, correctly signed statement", async () => {
  let now = start;
  const door = createFrontDoor(secret, () => now);
  const handover = good(), header = signHandover(secret, handover);
  expect(door.admits(incoming(header), "http", false)).toBe(true);
  const session = await door.sessions.session(request(header));
  expect(session).toMatchObject({ sessionId: handover.sessionId, csrfToken: handover.csrfToken });
  const bearer = new Request(origin, { headers: { authorization: session!.authorization } });
  expect(await door.verifiedIdentity.verifyCatalogPerson(bearer)).toEqual({ personId: handover.personId });

  const other = randomBytes(32).toString("base64url");
  const [version, claims, signature] = header.split(".");
  const forgedClaims = Buffer.from(JSON.stringify({ ...handover, personId: randomUUID() })).toString("base64url");
  const upgrade = signHandover(secret, { ...handover, kind: "upgrade" });
  for (const bad of [undefined, "", upgrade, "v1.x.y", handover.personId, signHandover(other, handover), `v2.${claims}.${signature}`,
    `${version}.${forgedClaims}.${signature}`, `${header}, ${header}`, header + "x",
    ...[{ personId: "admin" }, { personId: undefined }, { csrfToken: undefined }, { sessionId: "short" }, { kind: "other" }, { extra: 1 },
      { issuedAt: "now" }, { method: "POST" }, { path: "/authoring/account" }, { kind: "asset" },
      { expiresAt: start }, { issuedAt: start - FRONT_DOOR_WINDOW_MS - 1 }, { issuedAt: start + FRONT_DOOR_WINDOW_MS + 1 }]
      .map(change => signHandover(secret, { ...handover, ...change } as Handover))]) {
    expect(door.admits(incoming(bad), "http", false), String(bad)).toBe(false);
    // The account port checks for itself; only an upgrade's own statement also opens a session there.
    if (typeof bad === "string" && bad !== upgrade) expect(await door.sessions.session(request(bad)), bad).toBeNull();
  }
  // Used elsewhere, or later, the same statement is worthless.
  expect(door.admits(incoming(header, "POST"), "http", false)).toBe(false);
  expect(door.admits(incoming(header, "GET", "/authoring/account"), "http", false)).toBe(false);
  expect(door.admits(incoming(header), "upgrade", false)).toBe(false);
  now += FRONT_DOOR_WINDOW_MS + 1;
  expect(door.admits(incoming(header), "http", false)).toBe(false);
  expect(await door.sessions.session(request(header))).toBeNull();
});

it("lets a page-file statement fetch page files and nothing else", async () => {
  const door = createFrontDoor(secret, () => start);
  const header = signHandover(secret, nobody({ kind: "asset" }));
  expect(door.admits(incoming(header), "http", true)).toBe(true);
  expect(door.admits(incoming(header), "http", false)).toBe(false);
  expect(door.admits(incoming(header), "upgrade", true)).toBe(false);
  expect(await door.sessions.session(request(header))).toBeNull();
});

it("accepts no bearer that arrived from outside or from another process", async () => {
  const door = createFrontDoor(secret), twin = createFrontDoor(secret);
  const session = await twin.sessions.session(request(signHandover(secret, { ...good(), issuedAt: Date.now(), expiresAt: Date.now() + 60_000 })));
  for (const authorization of ["", "Bearer " + randomUUID(), session!.authorization]) {
    await expect(door.verifiedIdentity.verifyCatalogPerson(new Request(origin, { headers: { authorization } }))).rejects.toMatchObject({ status: 401 });
  }
});

it("keeps a live connection's session past the window, until it ends or reaches its last moment", async () => {
  let now = start;
  const door = createFrontDoor(secret, () => now);
  const open = (sessionId: string) => request(signHandover(secret, { ...good(), kind: "upgrade", sessionId, issuedAt: now }));
  const first = open("a".repeat(43)), second = open("b".repeat(43));
  const { authorization } = (await door.sessions.session(first))!;
  expect(await door.sessions.session(second)).not.toBeNull();
  now += 10 * FRONT_DOOR_WINDOW_MS;
  expect(await door.sessions.session(first)).not.toBeNull();
  const control = nobody({ kind: "control", method: "POST", path: FRONT_DOOR_SESSION_ENDED_PATH, sessionId: "a".repeat(43), issuedAt: now });
  const end = (handover: Handover, path = FRONT_DOOR_SESSION_ENDED_PATH) =>
    door.endedSession(request(signHandover(secret, handover), "POST", path));
  // An ordinary person's statement can never end a session.
  expect(end({ ...good(), method: "POST", path: FRONT_DOOR_SESSION_ENDED_PATH, issuedAt: now })).toBeUndefined();
  expect(end(control, "/authoring/account")).toBeUndefined();
  expect(await door.sessions.session(first)).not.toBeNull();
  expect(end(control)).toBe("a".repeat(43));
  expect(await door.sessions.session(first)).toBeNull();
  await expect(door.verifiedIdentity.verifyCatalogPerson(new Request(origin, { headers: { authorization } }))).rejects.toMatchObject({ status: 401 });
  // A request already on its way when the session ended opens nothing.
  expect(await door.sessions.session(open("a".repeat(43)))).toBeNull();
  expect(await door.sessions.session(second)).not.toBeNull();
  now = start + 3_600_000;
  expect(await door.sessions.session(second)).toBeNull();
});

it("reads the secret only from a private file outside the checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-secret-"));
  try {
    const file = join(root, "secret");
    await writeFile(file, secret + "\n", { mode: 0o600 });
    expect(await readFrontDoorSecret(file, [])).toBe(secret);
    await expect(readFrontDoorSecret(file, [root])).rejects.toThrow("unsafe front-door configuration");
    await symlink(file, join(root, "link"));
    await expect(readFrontDoorSecret(join(root, "link"), [])).rejects.toThrow();
    await chmod(file, 0o644);
    await expect(readFrontDoorSecret(file, [])).rejects.toThrow();
    for (const [i, weak] of ["short", "a b".repeat(20)].entries()) {
      await writeFile(join(root, "weak" + i), weak, { mode: 0o600 });
      await expect(readFrontDoorSecret(join(root, "weak" + i), [])).rejects.toThrow();
    }
    expect(() => createFrontDoor("a".repeat(43))).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
