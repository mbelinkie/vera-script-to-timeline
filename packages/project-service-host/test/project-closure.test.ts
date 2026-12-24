import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createProjectClosure, leaveForProjects, mayClose } from "../browser/next/project-closure.js";

const projectId = randomUUID(), actorId = randomUUID();
const own = (state: string, extra: object = {}) => ({ membership: { projectId, userId: actorId, role: "owner", ...extra },
  project: { id: projectId, name: "Synthetic", version: 4, state } });
const session = { user: { id: actorId }, csrfToken: "research" };
/** Research's answers in order, after a session answer for each request. */
const closure = (answers: (Response | Error)[], identity: object = session) => {
  const sent: { path: string; init: RequestInit }[] = [];
  const request = vi.fn<typeof fetch>((path, init) => {
    if (path === "/api/session") return Promise.resolve(Response.json(identity));
    sent.push({ path: path as string, init: init! });
    const next = answers.shift()!;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { sent, closure: createProjectClosure({ projectId, actorId, request }) };
};
const refused = (status: number, code: string) => Response.json({ error: { code } }, { status });

describe("archiving and deleting from Authoring (Research #286)", () => {
  it("lets a Producer archive and only the owner delete", () => {
    const roles = ["owner", "administrator", "editor", "researcher", "viewer", "producer", ""];
    expect(roles.filter(role => mayClose("archive", role))).toEqual(["owner", "administrator"]);
    expect(roles.filter(role => mayClose("delete", role))).toEqual(["owner"]);
  });

  it("says it worked only when the project now shows it", async () => {
    const receipt = (state: string, id = projectId) => Response.json({ id, state });
    const cases: ["archive" | "delete", (Response | Error)[], string][] = [
      ["archive", [receipt("archived"), Response.json(own("archived"))], "done"],
      // The server repeats its first answer; someone has restored the project since.
      ["archive", [receipt("archived"), Response.json(own("active"))], "changed"],
      ["archive", [receipt("archived"), new TypeError("offline")], "unknown"],
      ["delete", [receipt("closed")], "done"],
      ["delete", [receipt("archived")], "unknown"],
      ["delete", [receipt("closed", randomUUID())], "unknown"],
      ["delete", [refused(409, "conflict")], "changed"],
      // Research answers a stranger and too small a role alike, so the role decides.
      ["delete", [refused(403, "project_access_denied"), Response.json(own("active", { role: "administrator" }))], "refused"],
      ["archive", [refused(403, "project_access_denied"), Response.json(own("active", { role: "editor" }))], "refused"],
      // Deleted in another tab, or this person was removed.
      ["delete", [refused(403, "project_access_denied"), refused(403, "project_access_denied")], "gone"],
      ["delete", [refused(403, "forbidden"), Response.json(own("active"))], "unknown"],
      ["delete", [refused(403, "forbidden"), new TypeError("offline")], "unknown"],
      ["archive", [refused(429, "x")], "unknown"],
      // Perhaps this very request, sent before and still running.
      ["delete", [refused(409, "project_busy")], "busy"],
      ["delete", [refused(503, "unavailable")], "unknown"],
      ["delete", [new TypeError("offline")], "unknown"],
    ];
    for (const [kind, answers, outcome] of cases) expect(await closure(answers).closure.change(kind, 4, "key")).toBe(outcome);
    const { sent, closure: one } = closure([receipt("closed")]);
    await one.change("delete", 4, "key");
    expect(sent.map(({ path }) => path)).toEqual([`/api/projects/${projectId}/state/delete`]);
    expect(new Headers(sent[0]!.init.headers).get("x-vera-csrf")).toBe("research");
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({ expectedVersion: 4, idempotencyKey: "key" });
  });

  it("sends nothing while Research is signed in as someone else, or as nobody", async () => {
    for (const identity of [{ user: { id: randomUUID() }, csrfToken: "x" }, { authenticated: false }]) {
      const { sent, closure: one } = closure([], identity);
      expect(await one.change("delete", 4, "key")).toBe("unknown");
      await expect(one.read()).rejects.toThrow();
      expect(sent).toEqual([]);
    }
  });

  it("takes only the catalog's own refusal for a closed project", async () => {
    expect(await closure([refused(403, "project_access_denied")]).closure.read()).toBe("gone");
    for (const answer of [refused(403, "csrf"), refused(404, "project_access_denied"), refused(500, "x"), Response.json({}),
      Response.json(own("closed")), Response.json(own("active", { userId: randomUUID() }))])
      await expect(closure([answer]).closure.read()).rejects.toThrow();
  });

  it("leaves with a note for this person, and still leaves without storage", () => {
    const setItem = vi.fn(), assign = vi.fn();
    leaveForProjects({ sessionStorage: { setItem }, location: { assign } }, { actorId, kind: "gone", name: "Synthetic", interrupted: true });
    expect(setItem).toHaveBeenCalledWith("vera:project-left", JSON.stringify({ userId: actorId, kind: "gone", name: "Synthetic", interrupted: true }));
    setItem.mockImplementation(() => { throw new Error("full"); });
    leaveForProjects({ sessionStorage: { setItem }, location: { assign } }, { actorId, kind: "deleted", name: "Synthetic" });
    expect(assign.mock.calls).toEqual([["/"], ["/"]]);
  });
});
