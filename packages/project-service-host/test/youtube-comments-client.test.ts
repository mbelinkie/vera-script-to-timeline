import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createYouTubeCommentsClient } from "../browser/next/youtube-comments-client.js";
import { canShowComment, commentIsFresh, moreCommentsLabel, validCard, watchHref } from "../browser/next/youtube-comments-model.js";
import { readProjectSession } from "../browser/next/read-project.js";

const actorId = randomUUID(), projectId = randomUUID(), reservationId = randomUUID();
const endpoint = "/api/session/youtube-comments";
const identity = { authenticated: true, registered: true, youtubeComments: true, user: { id: actorId, displayName: "Research Name", email: "fixture@example.invalid" }, csrfToken: "research-token" };
const now = Date.parse("2026-12-29T12:00:00Z");
const card = { reservationId, videoId: "abcdefghijk", title: "Synthetic title",
  comment: { id: "comment", author: "Viewer", text: "<b>plain text</b>", publishedAt: new Date(now - 1).toISOString(), avatar: "https://example.invalid/avatar" },
  more: 8, faces: [{ author: "Other" }], showGuidance: true };
const sessionResponse = () => Response.json(identity);
function client(request: typeof fetch, options: { supported?: boolean; actorId?: string | null; current?: () => boolean; lifetime?: AbortSignal } = {}) {
  return createYouTubeCommentsClient({ actorId, supported: true, current: () => true, lifetime: new AbortController().signal, request, ...options });
}

it("uses only the five fixed account endpoints, lazy matched session reads and Research CSRF", async () => {
  const request = vi.fn<typeof fetch>((url, init) => {
    expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    if (url === "/api/session") {
      expect(init?.method).toBe("GET");
      expect(init?.headers).toBeUndefined();
      return Promise.resolve(sessionResponse());
    }
    expect(new Headers(init?.headers).get("X-VERA-CSRF")).toBe("research-token");
    expect(new Headers(init?.headers).has("X-VERA-Session")).toBe(false);
    if (init?.body) expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    if (url === endpoint) return Promise.resolve(Response.json({ enabled: init?.method === "GET" }));
    if (url === endpoint + "/guidance") return Promise.resolve(Response.json({ show: true }));
    return Promise.resolve(Response.json({ card }));
  });
  const api = client(request);
  expect(request).not.toHaveBeenCalled();
  expect(await api.read()).toBe(true);
  expect(await api.set(false)).toBe(false);
  expect(await api.claim()).toEqual(card);
  expect(await api.present(reservationId)).toEqual(card);
  expect(await api.guidance()).toBe(true);
  expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
    ["/api/session", "GET", undefined], [endpoint, "GET", undefined],
    ["/api/session", "GET", undefined], [endpoint, "PATCH", '{"enabled":false}'],
    ["/api/session", "GET", undefined], [endpoint + "/claim", "POST", "{}"],
    ["/api/session", "GET", undefined], [endpoint + "/present", "POST", JSON.stringify({ reservationId })],
    ["/api/session", "GET", undefined], [endpoint + "/guidance", "POST", "{}"],
  ]);
});

it("refuses local/unsupported/inactive accounts before any read, and invalid commands before dispatch", async () => {
  const request = vi.fn<typeof fetch>();
  for (const options of [{ supported: false }, { actorId: null }, { actorId: "local" }, { current: () => false }, { lifetime: AbortSignal.abort() }]) {
    await expect(client(request, options).claim()).rejects.toThrow();
  }
  await expect(client(request).present("../claim")).rejects.toThrow("Invalid reservation");
  await expect(client(request).set("false" as unknown as boolean)).rejects.toThrow("Invalid preference");
  expect(request).not.toHaveBeenCalled();
});

it("requires authenticated registered matched capable Research account with Research CSRF every time", async () => {
  for (const bad of [
    { ...identity, authenticated: false }, { ...identity, registered: false }, { ...identity, registered: undefined },
    { ...identity, youtubeComments: false }, { ...identity, youtubeComments: undefined },
    { ...identity, user: { id: randomUUID() } }, { ...identity, csrfToken: " " }, { ...identity, csrfToken: undefined }, null,
  ]) {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(bad));
    await expect(client(request).claim()).rejects.toThrow("Comments account unavailable");
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/session"]);
  }
  for (const reply of [Response.json(identity, { status: 401 }), Response.json(identity, { status: 403 }), new Response("invalid JSON")]) {
    const request = vi.fn<typeof fetch>().mockResolvedValue(reply);
    await expect(client(request).present(reservationId)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it("rejects malformed or foreign receipts and never retries refused presentation", async () => {
  for (const bad of [
    {}, { card: false }, { card: { ...card, reservationId: randomUUID() } },
    { card: { ...card, videoId: "javascript:" } }, { card: { ...card, title: "" } },
    { card: { ...card, comment: { ...card.comment, publishedAt: "2026-02-30T00:00:00Z" } } },
    { card: { ...card, comment: { ...card.comment, avatar: "http://example.invalid" } } },
    { card: { ...card, more: -1 } }, { card: { ...card, faces: Array(4).fill({ author: "x" }) } },
    { card: { ...card, showGuidance: "true" } },
  ]) {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(sessionResponse()).mockResolvedValueOnce(Response.json(bad));
    await expect(client(request).present(reservationId)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  }
  for (const response of [Response.json({}, { status: 401 }), Response.json({}, { status: 403 }), new Response("broken")]) {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(sessionResponse()).mockResolvedValueOnce(response);
    await expect(client(request).present(reservationId)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  }
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(sessionResponse()).mockResolvedValueOnce(Response.json({ card: null }));
  expect(await client(request).present(reservationId)).toBeNull();
  for (const [data, action] of [
    [{ enabled: "false" }, "read"], [{ enabled: true }, "set"], [{ show: 1 }, "guidance"],
  ] as const) {
    const req = vi.fn<typeof fetch>().mockResolvedValueOnce(sessionResponse()).mockResolvedValueOnce(Response.json(data));
    const api = client(req);
    await expect(action === "set" ? api.set(false) : api[action]()).rejects.toThrow();
  }
});

it("checks account and lifetime after each await even if the transport ignores cancellation", async () => {
  for (const stage of ["session fetch", "session json", "endpoint fetch", "endpoint json"]) {
    for (const abort of [false, true]) {
      const lifetime = new AbortController();
      let active = true;
      const change = () => { if (abort) lifetime.abort(); else active = false; };
      const session = sessionResponse(), result = Response.json({ card });
      if (stage === "session json") vi.spyOn(session, "json").mockImplementation(() => { change(); return Promise.resolve(identity); });
      if (stage === "endpoint json") vi.spyOn(result, "json").mockImplementation(() => { change(); return Promise.resolve({ card }); });
      const request = vi.fn<typeof fetch>(url => {
        if (url === "/api/session") {
          if (stage === "session fetch") change();
          return Promise.resolve(session);
        }
        if (stage === "endpoint fetch") change();
        return Promise.resolve(result);
      });
      await expect(client(request, { lifetime: lifetime.signal, current: () => active }).present(reservationId)).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(stage.startsWith("session") ? 1 : 2);
    }
  }
});

it("validates the wire and safe watch link, freshness, idle and count boundaries", () => {
  expect(validCard(card)).toBe(true);
  expect(validCard({ ...card, comment: { ...card.comment, publishedAt: "2026-12-29T13:00:00+01:00" } })).toBe(true);
  expect(validCard({ ...card, comment: { ...card.comment, avatar: "https://user:pass@example.invalid" } })).toBe(false);
  expect(validCard({ ...card, comment: { ...card.comment, id: "" } })).toBe(false);
  for (const [age, fresh] of [[0, true], [59 * 60000, true], [60 * 60000, false], [-1, false]] as const) {
    expect(commentIsFresh({ comment: { publishedAt: new Date(now - age).toISOString() } }, now)).toBe(fresh);
  }
  const state = { now: 30000, lastKey: 0, composing: false, playing: false, windowOpen: false, visible: true };
  expect(canShowComment(state)).toBe(true);
  expect(canShowComment({ ...state, now: 29999 })).toBe(false);
  for (const key of ["composing", "playing", "windowOpen"] as const) expect(canShowComment({ ...state, [key]: true })).toBe(false);
  expect(canShowComment({ ...state, visible: false })).toBe(false);
  expect([0, 1, 8, 100].map(moreCommentsLabel)).toEqual(["", "+1 more", "+8 more", "99+ more"]);
  expect(watchHref(card.videoId)).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  expect(() => watchHref("javascript:alert(1)")).toThrow();
});

it("projects matched capability separately from the saved/header receipt and preserves older optional profiles", async () => {
  const path = "/authoring/projects/" + projectId;
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const profile = { ...identity, plannedDowntime: { canManage: true, editorPath: "/?plannedDowntime=edit" } };
  for (const [research, local, shared, matched, expected] of [
    [profile, false, true, true, true],
    [{ ...profile, youtubeComments: undefined, registered: undefined, csrfToken: undefined }, false, true, true, false],
    [{ ...profile, registered: false }, false, true, true, false],
    [{ ...profile, csrfToken: "" }, false, true, true, false],
    [{ ...profile, user: { id: randomUUID() } }, false, true, false, false],
    [profile, true, false, false, false],
    [profile, false, false, false, false],
  ] as const) {
    const request = vi.fn<typeof fetch>(url => {
      if (url === "/authoring/account") return Promise.resolve(local ? Response.json({ mode: "local" }, { status: 404 })
        : Response.json({ mode: "account", actorId, csrfToken: "authoring-token", membershipManagedByCatalog: shared }));
      if (url === path + "/access") return Promise.resolve(Response.json({ actorId, role: "viewer", membershipVersion: 1, admissionGeneration: "1", displayName: "Authoring Name" }));
      if (url === path + "/document") return Promise.resolve(Response.json(head));
      if (url === path) return Promise.resolve(Response.json({ project: { projectId, title: "Synthetic" } }));
      if (url === "/api/session") return Promise.resolve(Response.json(research));
      return Promise.reject(new Error("Unexpected request"));
    });
    const receipt = await readProjectSession(projectId, "a".repeat(64), request, { includeHeaderContext: true });
    expect(receipt.youtubeComments).toBe(expected ? true : undefined);
    expect(receipt.savedProject.head).toEqual(head);
    expect(receipt.savedProject.headerContext).not.toHaveProperty("youtubeComments");
    expect(JSON.stringify(receipt.savedProject)).not.toContain("research-token");
    if (matched) expect(receipt.savedProject.headerContext).toMatchObject({
      accountName: "Research Name", accountEmail: "fixture@example.invalid", downtimeEditorPath: "/?plannedDowntime=edit",
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "/authoring/account", path, path + "/document", path + "/access", ...(!local && shared ? ["/api/session"] : []),
    ]);
  }
});
