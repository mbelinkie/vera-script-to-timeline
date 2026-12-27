/* global Response, Headers, URLSearchParams */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isAuthoringRole, canEditAuthoring, isAuthoringReadOnly } from "../../packages/project-service-host/browser/next/authoring-role.js";
import { readProjectSession, readScriptPresenceAccess } from "../../packages/project-service-host/browser/next/read-project.js";
import rowsRegion from "../../packages/project-service-host/browser/next/50-z20-rows.region.js";

const roles = ["producer", "editor", "researcher", "viewer"];
const invalidRoles = [null, undefined, "owner", "administrator", "Researcher", "__proto__", {}, ["editor"]];
const projectId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const otherId = "00000000-0000-4000-8000-000000000003";
const project = { projectId, title: "Synthetic" };
const document = { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } };
const head = { projectId, document, revision: 0, digest: "sha256:" + "a".repeat(64) };

test("only the four verified Authoring roles decode; only Producer and Editor can edit", () => {
  for (const role of [...roles, ...invalidRoles]) {
    assert.equal(isAuthoringRole(role), roles.includes(role));
    assert.equal(canEditAuthoring(role), role === "producer" || role === "editor");
    assert.equal(isAuthoringReadOnly(role), role !== "producer" && role !== "editor");
  }
});

test("saved receipt and presence refresh use same-actor, positive-generation, four-role access only", async () => {
  const cases = [
    ...roles.map(role => ({ actorId, role, membershipVersion: 2 })),
    ...invalidRoles.map(role => ({ actorId, role, membershipVersion: 2 })),
    { actorId: otherId, role: "researcher", membershipVersion: 2 },
    { actorId, role: "researcher", membershipVersion: 0 },
    { actorId, role: "researcher", membershipVersion: 1.5 },
  ];
  for (const access of cases) {
    const calls = [];
    const request = async (path, init) => {
      calls.push(path);
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-VERA-Session"), null);
      if (path === "/authoring/account") return Response.json({ mode: "account", actorId, csrfToken: "synthetic" });
      assert.equal(headers.get("X-VERA-CSRF"), "synthetic");
      if (path.endsWith("/access")) return Response.json(access);
      if (path.endsWith("/members")) return Response.json({ projectId, members: [access,
        { actorId: otherId, role: "researcher", membershipVersion: 1 }] });
      return path.endsWith("/document") ? Response.json(head) : Response.json({ project });
    };
    const valid = roles.includes(access.role) && access.actorId === actorId &&
      Number.isSafeInteger(access.membershipVersion) && access.membershipVersion > 0;
    const result = await readProjectSession(projectId, "", request, { includeHeaderContext: true });
    assert.deepEqual(result.savedProject.headerContext, { mode: "account", role: valid ? access.role : null,
      memberCount: valid && access.role === "producer" ? 2 : null });
    assert.deepEqual(result.savedProject.head, head);
    assert.equal(result.actorId, valid ? actorId : null);
    assert.equal(result.membershipVersion, valid ? access.membershipVersion : null);
    assert.deepEqual(result.accountAccess, valid ? access : null);
    assert.equal(calls.some(path => path.endsWith("/members")), valid && access.role === "producer");
    assert.deepEqual(await readScriptPresenceAccess(projectId, actorId, request), valid
      ? { projectId, ...access, csrfToken: "synthetic" } : null);
  }
});

test("live Z20 region passes the actual saved role, not a requested URL role, into row and section chrome", () => {
  for (const role of [...roles, null, "unknown"]) {
    for (const compact of [false, true]) {
      const listeners = new Set();
      const media = { matches: compact, addEventListener: (_, fn) => listeners.add(fn),
        removeEventListener: (_, fn) => listeners.delete(fn) };
      const node = tag => ({
        tag, attrs: {}, children: [], append(...children) { this.children.push(...children); },
        setAttribute(key, value) { this.attrs[key] = value; },
        remove() { this.removed = true; },
      });
      const dom = {
        defaultView: { getComputedStyle: () => ({ getPropertyValue: () => "1100px" }), matchMedia: () => media },
        createTextNode: text => ({ text }),
        createElement: tag => node(tag), createElementNS: (_, tag) => node(tag),
      };
      const frame = { ...node("div"), ownerDocument: dom };
      const slots = new Map(), cleanups = [];
      rowsRegion.mount({ savedProject: { headerContext: { role }, head: { document: {
        activeDraft: { blocks: [{ id: "h", type: "section", title: "Heading" },
          { id: "r", type: "direction", text: "Saved row" }] },
      } } }, params: new URLSearchParams("role=producer&panel=stash"), slots, requireSlot: () => frame, defer: fn => cleanups.push(fn) });
      const root = slots.get("z20Root");
      const [heading, row] = root.children;
      const writer = role === "producer" || role === "editor";
      assert.equal(heading.attrs["data-df-lift"], writer ? "z20-section" : "z20-section-viewer");
      assert.equal(row.children[1].children[0].attrs["data-df-lift"], writer ? "z20-rowstrip" : "z20-rowstrip-viewer");
      assert.equal(heading.attrs["data-df-variant"], compact ? "1024x768" : "1280x800");
      cleanups.forEach(fn => fn());
      assert.equal(root.removed, true);
      assert.equal(listeners.size, 0);
      assert.equal(slots.has("z20Root"), false);
    }
  }
});
