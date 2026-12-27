import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

// #1184: the names in the account notices come with the person's own access and nobody else's.
it("tells a person their own name and who changed their role, while that role stands", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Mira Chen", editor: "Jonah Lind", researcher: "wren@example.invalid" });
  try {
    const access = async (who: string) => await (await h.request(`/authoring/projects/${h.projectId}/access`, who)).json() as Record<string, unknown>;
    const editor = h.actors.editor!.principalId;
    // Being added is not a change of role.
    expect(await access("editor")).toEqual({ actorId: editor, role: "editor", membershipVersion: 1, displayName: "Jonah Lind" });
    await h.auth.changeMembership(h.projectId, h.actors.owner!, editor, "viewer");
    expect(await access("editor")).toEqual({ actorId: editor, role: "viewer", membershipVersion: 2, displayName: "Jonah Lind", roleChangedBy: "Mira Chen" });
    await h.auth.changeMembership(h.projectId, h.actors.owner!, editor, null);
    expect((await h.request(`/authoring/projects/${h.projectId}/access`, "editor")).status).toBe(403);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, editor, "viewer");
    expect(await access("editor")).not.toHaveProperty("roleChangedBy");
    // An email address is never passed on as a name, and a person without one is left unnamed.
    await h.addResearcher();
    expect(await access("researcher")).not.toHaveProperty("displayName");
    expect(await access("viewer")).not.toHaveProperty("displayName");
  } finally { await h.stop(); }
}, 60_000);
