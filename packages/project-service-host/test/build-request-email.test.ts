import { randomUUID } from "node:crypto";
import { type BuildRequestEmail } from "@vera/project-builds";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let h: Awaited<ReturnType<typeof accountFixture>>;
const emails: BuildRequestEmail[] = [];
const gateAddress = vi.fn(() => Promise.resolve());
const sender = vi.fn(async (message: BuildRequestEmail) => { await Promise.resolve(); emails.push(message); });
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const addresses = { owner: "account-715@example.invalid", editor: "account-309@example.invalid" };
beforeAll(async () => {
  h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Dana", editor: "Alex" }, undefined, undefined, undefined, { buildRequestEmail: { sender: { send: sender }, accounts: addresses, beforeDirectoryRead: gateAddress } });
});
afterAll(async () => { await h?.stop(); });

const projectPath = () => "/authoring/projects/" + h.projectId + "/build-requests";
const json = async (path = "", who = "owner", data?: unknown) => {
  const response = await h.request(projectPath() + path, who, data === undefined ? {} : { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  return { status: response.status, value: await response.json() as unknown };
};
const send = (input: unknown) => json("", "owner", input);
const takeBack = async (id: string) => {
  const response = await h.request(projectPath() + "/" + id + "/take-back", "owner", { method: "POST" });
  expect(response.status).toBe(200);
};
async function draft(note: string) {
  const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
  return { requestId: randomUUID(), editorId: h.actors.editor!.principalId,
    kind: "finished_video", note, sourceRevision: head.revision, sourceDigest: head.digest };
}

it("composes one request email to the assigned account across simultaneous retries and restart", async () => {
  const input = await draft("Please check the ending.");
  const sent = await Promise.all([send(input), send(input)]);
  for (const response of sent) expect(response).toMatchObject({ status: 201, value: { status: "sent" } });
  await expect.poll(() => emails.length).toBe(1);
  await expect.poll(() => emailState(input.requestId)).toBe("sent");
  await h.restart();
  const replay = await send(input);
  expect(replay).toMatchObject({ status: 201, value: { status: "sent" } });
  expect(replay.value).not.toHaveProperty("emailStatus");
  const link = `${h.origin}/?project=${h.projectId}&buildRequest=${input.requestId}`;
  expect(emails).toEqual([{ eventId: `${h.projectId}/${input.requestId}/request_sent`, to: addresses.editor,
    subject: "Dana asked you for a finished video",
    text: "Dana asked you for a finished video\n\nPlease check the ending.\n\nOpen script: " + link }]);
  expect((await fetch(h.origin + "/v1/projects/" + h.projectId + "/build-requests/" + input.requestId)).status).toBe(401);
  expect((await json("/" + input.requestId, "outsider")).status).toBe(403);
  await takeBack(input.requestId);
  expect(await send(input)).toMatchObject({ status: 201, value: { status: "taken_back" } });
  expect(sender).toHaveBeenCalledTimes(1);
});

it("offers Copy message when acceptance is uncertain and preserves the attempt across restart", async () => {
  sender.mockClear();
  sender.mockImplementationOnce(async (message) => {
    await Promise.resolve();
    emails.push(message);
    throw new Error("Synthetic loss of the delivery response");
  });
  const input = await draft("Use the other ending.");
  expect(await send(input)).toMatchObject({ status: 201, value: { status: "sent" } });
  await expect.poll(async () => (await json()).value).toMatchObject({ request: { emailStatus: "copy_message" } });
  await h.restart();
  expect(await send(input)).toMatchObject({ status: 201, value: { status: "sent", emailStatus: "copy_message" } });
  expect(await json()).toMatchObject({ status: 200, value: { request: { id: input.requestId, status: "sent", emailStatus: "copy_message" } } });
  expect((await json("", "editor")).value).not.toHaveProperty("request.emailStatus");
  expect(sender).toHaveBeenCalledTimes(1);
  expect(emails.filter(email => email.eventId === `${h.projectId}/${input.requestId}/request_sent`)).toHaveLength(1);
  await takeBack(input.requestId);
});

async function emailState(id: string): Promise<string> {
  const db = await h.pool.connect();
  try {
    return (await db.query<{ request_email: string }>(
      "SELECT request_email FROM stt_build_requests WHERE id=$1", [id])).rows[0]!.request_email;
  } finally { db.release?.(); }
}

it("recovers a saved request on startup without a POST replay when the first lookup was interrupted", async () => {
  sender.mockClear();
  const lookup = latch(), release = latch();
  gateAddress.mockImplementationOnce(() => { lookup.resolve(); return release.promise; });
  const input = await draft("Recover this saved handoff.");
  try {
    expect((await send(input)).status).toBe(201);
    await lookup.promise;
    expect(await emailState(input.requestId)).toBe("pending");
    expect(sender).not.toHaveBeenCalled();
    await h.restart();
    await expect.poll(() => emailState(input.requestId)).toBe("sent");
    expect(sender).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: addresses.editor }), expect.any(AbortSignal));
  } finally { release.resolve(); }
  await takeBack(input.requestId);
});

it("offers Copy message when the signed-in recipient has no fresh verified address", async () => {
  sender.mockClear();
  const db = await h.pool.connect();
  try {
    await db.query("UPDATE public.verified_member_emails SET observed_at=now()-interval '2 days' WHERE email=$1", [addresses.editor]);
  } finally { db.release?.(); }
  try {
    const input = await draft("No current address.");
    expect((await send(input)).status).toBe(201);
    await expect.poll(async () => (await json()).value).toMatchObject({ request: { id: input.requestId, emailStatus: "copy_message" } });
    expect(sender).not.toHaveBeenCalled();
    await takeBack(input.requestId);
  } finally {
    const db = await h.pool.connect();
    try { await db.query("UPDATE public.verified_member_emails SET observed_at=now() WHERE email=$1", [addresses.editor]); }
    finally { db.release?.(); }
  }
});

it.each(["taken back", "editor removed"])("does not send while the address lookup is pending if the request is %s", async outcome => {
  sender.mockClear();
  const lookup = latch(), release = latch();
  gateAddress.mockImplementationOnce(() => { lookup.resolve(); return release.promise; });
  const input = await draft("Synthetic note.");
  try {
    expect((await send(input)).status).toBe(201);
    await lookup.promise;
    expect(await json()).toMatchObject({ status: 200, value: { request: { id: input.requestId, status: "sent" } } });
    if (outcome === "taken back") await takeBack(input.requestId);
    else await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
  } finally { release.resolve(); }
  if (outcome === "editor removed") {
    await expect.poll(async () => (await json()).value).toMatchObject({ request: { emailStatus: "copy_message" } });
    expect((await json("/" + input.requestId, "editor")).status).toBe(403);
    await takeBack(input.requestId);
  } else {
    expect(await send(input)).toMatchObject({ status: 201, value: { status: "taken_back" } });
    expect((await json("/" + input.requestId, "editor")).status).toBe(404);
  }
  expect(sender).not.toHaveBeenCalled();
});
