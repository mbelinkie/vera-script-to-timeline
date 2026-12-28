import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createCatalogSettingsClient } from "../browser/next/catalog-settings-client.js";
import {
  assignableCatalogRoles, catalogInviteCommand, catalogRoleCommand, invitationName,
  membershipFailure, membershipRoleLabel, readCatalogInvitation, readCatalogInvitations, toAuthoringMember,
  type CatalogMember,
} from "../browser/next/catalog-members.js";

const projectId = randomUUID(), actorId = randomUUID(), userId = randomUUID(), key = randomUUID();
const member: CatalogMember = { projectId, userId, role: "editor", version: 7, displayName: "Synthetic Editor" };
const receipt = {
  id: randomUUID(), projectId, projectName: "Synthetic project",
  invitee: { id: userId, handle: "synthetic_editor" },
  inviter: { id: actorId, handle: "synthetic_owner" },
  role: "researcher", state: "pending", version: 1,
  createdAt: "2026-12-28T10:00:00.000Z", updatedAt: "2026-12-28T10:00:00.000Z",
  expiresAt: "2027-01-04T10:00:00.000Z",
};
const session = () => Response.json({ authenticated: true, user: { id: actorId }, csrfToken: "research-csrf" });
const setup = () => {
  const request = vi.fn<typeof fetch>();
  return { request, client: createCatalogSettingsClient({ projectId, actorId, request }) };
};
const path = "/api/projects/" + projectId;

function assertCommand(request: ReturnType<typeof vi.fn<typeof fetch>>, url: string, method: string, body?: unknown) {
  expect(request.mock.calls[0]?.[0]).toBe("/api/session");
  expect(request.mock.calls[0]?.[1]).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
  expect(request.mock.calls[1]?.[0]).toBe(path + url);
  const init = request.mock.calls[1]?.[1];
  expect(init).toMatchObject({ method, credentials: "same-origin", cache: "no-store", redirect: "error" });
  expect(new Headers(init?.headers).get("X-VERA-CSRF")).toBe("research-csrf");
  if (body === undefined) {
    expect(init?.body).toBeUndefined();
  } else {
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    if (typeof init?.body !== "string") throw new Error("Expected a serialized JSON command");
    expect(JSON.parse(init.body)).toEqual(body);
  }
}

describe("catalog member contract", () => {
  it("keeps raw role, version and project scope separate from the Authoring label", () => {
    expect(assignableCatalogRoles).toEqual(["administrator", "editor", "researcher", "viewer"]);
    expect(membershipRoleLabel("owner")).toBe("Producer");
    expect(membershipRoleLabel("administrator")).toBe("Producer");
    expect(membershipRoleLabel("researcher")).toBe("Researcher");
    expect(membershipRoleLabel("producer")).toBe("");
    expect(toAuthoringMember({ ...member, role: "administrator" })).toEqual({
      actorId: userId, role: "producer", displayName: member.displayName,
      catalogMember: { ...member, role: "administrator" },
    });
    expect(catalogRoleCommand(member, "administrator", projectId)).toEqual({ role: "administrator", expectedVersion: 7 });
  });
  it("rejects owner demotion, invalid roles and versions, missing or foreign scope and bad target", () => {
    for (const invalid of [
      { ...member, role: "owner" }, { ...member, role: "producer" }, { ...member, version: 0 },
      { ...member, version: -1 }, { ...member, version: 1.5 }, { ...member, version: Number.MAX_SAFE_INTEGER + 1 },
      { ...member, version: "7" }, { ...member, projectId: randomUUID() },
      { ...member, projectId: undefined }, { ...member, userId: "not-a-uuid" },
    ]) expect(() => catalogRoleCommand(invalid, "viewer", projectId)).toThrow();
    for (const role of ["owner", "producer", "", null]) expect(() => catalogRoleCommand(member, role, projectId)).toThrow();
  });
  it("normalizes an email, preserves the key and rejects invalid invite commands", () => {
    expect(catalogInviteCommand("  Person@Example.org  ", "researcher", key)).toEqual({
      email: "person@example.org", role: "researcher", idempotencyKey: key, expiresInDays: 7,
    });
    for (const email of ["", "not-an-email", "a@b", "a b@example.org", "a".repeat(255) + "@example.org"])
      expect(() => catalogInviteCommand(email, "editor", key)).toThrow();
    for (const role of ["owner", "producer", null]) expect(() => catalogInviteCommand("a@example.org", role, key)).toThrow();
    expect(() => catalogInviteCommand("a@example.org", "editor", "wrong")).toThrow();
  });
  it("validates all invitation rows before keeping pending only, strips arbitrary fields and labels safely", () => {
    const pending = { ...receipt, invitedEmail: "person@example.org", extra: "ignored",
      invitee: { ...receipt.invitee, displayName: "Person", extra: "ignored" } };
    const [entry] = readCatalogInvitations([pending, { ...receipt, id: randomUUID(), state: "accepted" }], projectId);
    expect(entry).toEqual({ id: receipt.id, projectId, invitee: { id: userId, handle: "synthetic_editor", displayName: "Person" },
      invitedEmail: "person@example.org", role: "researcher", state: "pending", version: 1, expiresAt: receipt.expiresAt });
    expect(invitationName(entry!)).toBe("person@example.org");
    expect(invitationName(readCatalogInvitation({ ...receipt, invitee: { ...receipt.invitee, displayName: "Person" } }, projectId))).toBe("Person");
    expect(invitationName(readCatalogInvitation(receipt, projectId))).toBe("@synthetic_editor");
    expect(invitationName(readCatalogInvitation({ ...receipt, invitee: { id: userId, handle: "user_0123456789abcdef0123" } }, projectId))).toBe("Email unavailable");
    expect(() => readCatalogInvitations([receipt, { ...receipt, state: "accepted" }], projectId)).toThrow("Duplicate");
    expect(() => readCatalogInvitations([receipt, { ...receipt, id: randomUUID(), projectId: randomUUID(), state: "accepted" }], projectId)).toThrow();
    for (const bad of [
      { ...receipt, projectId: randomUUID() }, { ...receipt, id: "invalid" }, { ...receipt, projectName: "" },
      { ...receipt, invitee: { id: userId, handle: "" } }, { ...receipt, inviter: { id: "bad", handle: "owner" } },
      { ...receipt, role: "owner" }, { ...receipt, state: "unknown" }, { ...receipt, version: 0 },
      { ...receipt, expiresAt: "tomorrow" }, { ...receipt, createdAt: "yesterday" },
      { ...receipt, updatedAt: null }, { ...receipt, invitedEmail: "not-email" },
    ]) expect(() => readCatalogInvitation(bad, projectId)).toThrow();
  });
});

describe("verified Research membership transport", () => {
  it("uses an exact versioned PATCH and an actual 204, without extra identity fields", async () => {
    const { client, request } = setup();
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.changeMemberRole(member, "viewer");
    assertCommand(request, "/members/" + userId, "PATCH", { role: "viewer", expectedVersion: 7 });
  });
  it("reads scoped roster rows and drops contact details without losing the membership version", async () => {
    const { client, request } = setup();
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json([{ ...member, verifiedEmail: "private@example.org" }]));
    expect(await client.members()).toEqual([member]);
    assertCommand(request, "/members", "GET");
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json([{ ...member, projectId: randomUUID() }]));
    await expect(client.members()).rejects.toThrow("Invalid catalog roster");
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json([member, member]));
    await expect(client.members()).rejects.toThrow("Invalid catalog roster");
  });
  it("sends the exact by-email POST, requires 201 and preserves a retry's idempotency key", async () => {
    const { client, request } = setup();
    request.mockResolvedValueOnce(session()).mockRejectedValueOnce(new Error("Lost response"));
    await expect(client.inviteByEmail(" person@example.org ", "researcher", key)).rejects.toThrow("Lost response");
    assertCommand(request, "/members/by-email", "POST", { email: "person@example.org", role: "researcher", idempotencyKey: key, expiresInDays: 7 });
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
    expect(await client.inviteByEmail("person@example.org", "researcher", key)).toMatchObject({ id: receipt.id, state: "pending", role: "researcher" });
    expect(request.mock.calls[3]?.[1]?.body).toBe(request.mock.calls[1]?.[1]?.body);
  });
  it("requests managed invitation names and returns only actual pending rows", async () => {
    const { client, request } = setup();
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json([receipt, { ...receipt, id: randomUUID(), state: "expired" }]));
    expect(await client.invitations()).toMatchObject([{ id: receipt.id, state: "pending" }]);
    assertCommand(request, "/invitations?names=1&inviteeNames=1", "GET");
  });
  it.each([
    { authenticated: true, user: { id: randomUUID() }, csrfToken: "other" },
    { authenticated: false, user: { id: actorId }, csrfToken: "other" },
    { authenticated: true, user: { id: actorId }, csrfToken: " " },
  ])("sends no catalog membership request for an unverified Research session", async identity => {
    const { client, request } = setup();
    for (const command of [
      () => client.inviteByEmail("person@example.org", "researcher", key),
      () => client.changeMemberRole(member, "viewer"), () => client.invitations(), () => client.members(),
    ]) {
      request.mockResolvedValueOnce(Response.json(identity));
      await expect(command()).rejects.toThrow("Catalog session changed");
    }
    expect(request.mock.calls.map(([url]) => url)).toEqual(Array(4).fill("/api/session"));
  });
  it("rejects invalid scope/role/version before sending even a session request", async () => {
    const { client, request } = setup();
    await expect(client.changeMemberRole({ ...member, projectId: randomUUID() }, "viewer")).rejects.toThrow();
    await expect(client.changeMemberRole({ ...member, role: "owner" }, "viewer")).rejects.toThrow();
    await expect(client.changeMemberRole({ ...member, version: 0 }, "viewer")).rejects.toThrow();
    await expect(client.inviteByEmail("person@example.org", "owner", key)).rejects.toThrow();
    await expect(createCatalogSettingsClient({ projectId: "invalid", actorId, request }).invitations()).rejects.toThrow();
    await expect(createCatalogSettingsClient({ projectId, request }).members()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("rejects wrong status and malformed, foreign, wrong-role or non-pending invitation receipts", async () => {
    const { client, request } = setup();
    for (const response of [
      Response.json(receipt), Response.json(null, { status: 201 }),
      Response.json({ ...receipt, projectId: randomUUID() }, { status: 201 }),
      Response.json({ ...receipt, role: "viewer" }, { status: 201 }),
      Response.json({ ...receipt, state: "accepted" }, { status: 201 }),
      Response.json({ ...receipt, invitedEmail: "person@example.org" }, { status: 201 }),
      Response.json({ ...receipt, invitee: { id: actorId, handle: "owner" }, inviter: { id: randomUUID(), handle: "other_owner" } }, { status: 201 }),
    ]) {
      request.mockResolvedValueOnce(session()).mockResolvedValueOnce(response);
      await expect(client.inviteByEmail("person@example.org", "researcher", key)).rejects.toThrow();
    }
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json(null));
    await expect(client.changeMemberRole(member, "viewer")).rejects.toThrow("Invalid catalog receipt status");
  });
  it.each([
    [403, "forbidden", "Not allowed", "refused"],
    [409, "stale_change", "Stale", "another session"],
    [409, "conflict", "This user is already a project member.", "already a project member"],
    [409, "conflict", "A pending invitation already proposes another role.", "pending invitation"],
    [429, "member_grant_rate_limited", "Slow down", "10 minutes"],
    [404, "member_account_unavailable", "No account", "No invitation was sent"],
    [500, "internal_error", "private internal details", "Could not confirm"],
  ] as const)("keeps structured %s refusals and does not report a successful change", async (status, code, message, feedback) => {
    const { client, request } = setup();
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json({ error: { code, message } }, { status }));
    const error = await client.inviteByEmail("person@example.org", "researcher", key).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ status, code });
    expect(membershipFailure(error, "invite")).toContain(feedback);
    expect(request).toHaveBeenCalledTimes(2);
    if (status === 500) expect(membershipFailure(error, "invite")).not.toContain(message);
  });
});
