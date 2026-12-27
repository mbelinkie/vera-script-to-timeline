import { randomUUID } from "node:crypto";
import { type BuildRequestEmail } from "@vera/project-builds";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let h: Awaited<ReturnType<typeof accountFixture>>;
const emails: BuildRequestEmail[] = [];
const gateAddress = vi.fn(() => Promise.resolve());
const sender = vi.fn(async (message: BuildRequestEmail) => { await Promise.resolve(); emails.push(message); });
const accountEmailFor = async (actorId: string) => {
  await gateAddress();
  const who = Object.entries(h.actors).find(([, actor]) => actor.principalId === actorId)?.[0];
  return who && `${who}+login@example.invalid`;
};
beforeAll(async () => {
  h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Dana", editor: "Alex" }, undefined, undefined, undefined, { buildRequestEmail: { sender: { send: sender }, accountEmailFor } });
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
  await h.restart();
  const replay = await send(input);
  expect(replay).toMatchObject({ status: 201, value: { status: "sent" } });
  expect(replay.value).not.toHaveProperty("emailStatus");
  const link = `${h.origin}/?project=${h.projectId}&buildRequest=${input.requestId}`;
  expect(emails).toEqual([{ eventId: `${h.projectId}/${input.requestId}/request_sent`, to: "editor+login@example.invalid",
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
  expect(await send(input)).toMatchObject({ status: 201, value: { status: "sent", emailStatus: "copy_message" } });
  await h.restart();
  expect(await send(input)).toMatchObject({ status: 201, value: { status: "sent", emailStatus: "copy_message" } });
  expect(await json()).toMatchObject({ status: 200, value: { request: { id: input.requestId, status: "sent", emailStatus: "copy_message" } } });
  expect((await json("", "editor")).value).not.toHaveProperty("request.emailStatus");
  expect(sender).toHaveBeenCalledTimes(1);
  expect(emails.filter(email => email.eventId === `${h.projectId}/${input.requestId}/request_sent`)).toHaveLength(1);
  await takeBack(input.requestId);
});

it.each(["taken back", "editor removed"])("does not send while the address lookup is pending if the request is %s", async outcome => {
  sender.mockClear();
  let started!: () => void;
  let resume!: () => void;
  const lookingUp = new Promise<void>(resolve => { started = resolve; });
  const addressReady = new Promise<void>(resolve => { resume = resolve; });
  gateAddress.mockImplementationOnce(() => { started(); return addressReady; });
  const input = await draft("Synthetic note.");
  const sending = send(input);
  await Promise.race([lookingUp, sending.then(() => { throw new Error("Expected a pending address lookup"); })]);
  try {
    expect(await json()).toMatchObject({ status: 200, value: { request: { id: input.requestId, status: "sent" } } });
    if (outcome === "taken back") await takeBack(input.requestId);
    else await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
  } finally {
    resume();
    expect((await sending).status).toBe(201);
  }
  const expectedStatus = outcome === "taken back" ? "taken_back" : "sent";
  expect(await send(input)).toMatchObject({ status: 201, value: { status: expectedStatus } });
  expect(sender).not.toHaveBeenCalled();
  if (outcome === "editor removed") {
    expect((await json("/" + input.requestId, "editor")).status).toBe(403);
    await takeBack(input.requestId);
  }
});
