import { randomUUID } from "node:crypto";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Write = { method: string; path: string; body?: unknown };

const readOnly = ["researcher", "viewer"] as const;
const text = (value: unknown) => JSON.stringify(value);

// Every table, not only the script: a refused write must leave nothing behind.
async function stored(h: Fixture) {
  const tables = await h.db.query<{ name: string }>("SELECT table_name AS name FROM information_schema.tables " +
    "WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name");
  const contents: Record<string, unknown[]> = {};
  for (const { name } of tables.rows) {
    contents[name] = (await h.db.query<{ row: string }>(`SELECT t::text AS row FROM "${name}" t ORDER BY 1`))
      .rows.map(({ row }) => row);
  }
  return contents;
}

async function writes(h: Fixture): Promise<Write[]> {
  const checkpointId = randomUUID();
  await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
    checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Saved",
  });
  const settings = await h.documents.getSettings(h.projectId, h.actors.owner!);
  const { ideas: outline } = await h.documents.getIdeas(h.projectId, h.actors.owner!);
  const idea = { id: randomUUID(), parentId: null, orderKey: "a", text: "Idea", state: "open" as const,
    linkedDraftBlockIds: [], collapsed: false, version: 1 };
  const ideas = { ...outline, items: [idea] };
  const id = () => ({ clientMutationId: randomUUID() });
  return [
    { method: "PUT", path: "/document", body: { expectedRevision: 0, ...id(), document: { ...h.document, title: "Changed" } } },
    { method: "POST", path: "/document/extras-operations", body: { expectedRevision: 0, ...id(),
      operation: { kind: "stash_rows", rowIds: [h.document.activeDraft.blocks[0]!.id], bundleId: randomUUID() } } },
    { method: "PATCH", path: "", body: { expectedProjectVersion: 1, ...id(), title: "Changed" } },
    { method: "PUT", path: "/settings", body: { expectedSettingsRevision: settings.settingsRevision, ...id(), settings: {
      schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: h.projectId, version: 1,
      settingsHash: "sha256:" + "b".repeat(64) } } },
    { method: "PATCH", path: "/settings", body: { baseSettingsRevision: settings.settingsRevision, ...id(),
      setting: "hideEncodedBars", value: true } },
    { method: "PUT", path: "/ideas", body: { expectedIdeasRevision: 0, ...id(), ideas } },
    { method: "POST", path: "/ideas/promotions", body: { expectedIdeasRevision: 1, expectedRevision: 1, ...id(),
      ideaId: idea.id, draftBlockId: randomUUID(), orderKey: "a",
      destination: { sectionId: null, afterRowId: null, beforeRowId: h.document.activeDraft.blocks[0]!.id } } },
    { method: "POST", path: "/checkpoints", body: { checkpointId: randomUUID(), ...id(), sourceRevision: 0, name: "Changed" } },
    { method: "POST", path: `/checkpoints/${checkpointId}/approve`, body: id() },
    { method: "POST", path: `/checkpoints/${checkpointId}/restore`, body: { expectedRevision: 0, ...id() } },
    { method: "PATCH", path: `/members/${h.actors.outsider!.principalId}`, body: { role: "editor" } },
    { method: "POST", path: "/write-session", body: {} },
    { method: "POST", path: "/agent-pairing-offers", body: { agentLabel: "Local Mac", protocolVersion: AGENT_PROTOCOL_VERSION } },
  ];
}

it("refuses every Authoring write from a Researcher or Viewer on the server and stores nothing", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const attempts = await writes(h);
    const direct = (who: string, { method, path, body }: Write) => fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, {
      method, headers: { authorization: h.bearers[who]!, "content-type": "application/json" }, body: text(body),
    });
    const browser = (who: string, { method, path, body }: Write, lease?: string) =>
      h.request(`/authoring/projects/${h.projectId}${path}`, who, {
        method, body: text(body), headers: { "content-type": "application/json", ...(lease && { "x-vera-write-session": lease }) },
      });
    // A real, open Editor lease must be worthless to anybody else.
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await stored(h);
    for (const who of readOnly) {
      for (const attempt of attempts) {
        const name = `${who} ${attempt.method} ${attempt.path || "/"}`;
        expect((await direct(who, attempt)).status, name + " by API").toBe(403);
        // The browser gateway does not expose build-agent pairing at all.
        const hidden = attempt.path === "/agent-pairing-offers";
        const refused = async (value?: string) => {
          const { status } = await browser(who, attempt, value);
          expect(hidden ? [403, 404] : [403], name + " by browser").toContain(status);
        };
        await refused();
        await refused(lease);
      }
      // Browser-only editing commands name the script in the body instead of the path.
      for (const path of ["/command", "/visual-command", "/research-insert", "/research-trim", "/research-stash",
        "/research-replace", "/research-audio-insert", "/research-still-insert", "/research-quote-insert",
        "/research-quote-box-edit", "/research-quote-display-default", "/youtube-presentation"]) {
        for (const value of [undefined, lease]) {
          const response = await h.request("/authoring" + path, who, { method: "POST",
            headers: { "content-type": "application/json", ...(value && { "x-vera-write-session": value }) },
            body: text({ timelineProjectId: h.projectId, document: h.document }) });
          expect(response.status, `${who} ${path}`).toBe(403);
        }
      }
    }
    expect(await stored(h)).toEqual(before);

    // The same requests get past the permission check for a Producer, so the
    // refusals above are about the role and not a malformed or unknown route.
    for (const attempt of attempts) {
      const { status } = await direct("owner", attempt);
      expect([400, 401, 403, 404, 503], `owner ${attempt.method} ${attempt.path}`).not.toContain(status);
    }
  } finally { await h.stop(); }
}, 90_000);

it("refuses live script changes from a Researcher or Viewer and never sends them to an Editor", async () => {
  const h = await accountFixture();
  const clients: CollaborationClient[] = [];
  const sockets: Awaited<ReturnType<typeof connectCollaborationSocket>>[] = [];
  const join = async (who: string) => {
    const client = new CollaborationClient();
    clients.push(client);
    sockets.push(await connectCollaborationSocket(client,
      `${h.origin.replace("http", "ws")}/v1/projects/${h.projectId}/collaboration`,
      { authorization: h.bearers[who]! }));
    await client.whenSynced();
    return client;
  };
  const append = (client: CollaborationClient, words: string) => client.change((root) => {
    const { document } = root as unknown as { document: ScriptDocumentV2 };
    document.activeDraft.blocks.find((block) => block.type === "narration")!.text += words;
  });
  try {
    await h.addResearcher();
    const editor = await join("editor");
    for (const who of readOnly) {
      const client = await join(who);
      expect(client.canEdit).toBe(false);
      append(client, ` Refused ${who} change.`);
      await expect.poll(() => client.failure).toBe("action_not_allowed");
    }
    // The Editor's own change arriving proves the connection was live throughout.
    append(editor, " Accepted editor change.");
    await expect.poll(async () => text(await h.documents.getDocument(h.projectId, h.actors.owner!)), { timeout: 20_000 })
      .toContain("Accepted editor change.");
    expect(text(editor.read())).not.toContain("Refused");
    expect(text(await h.documents.getDocument(h.projectId, h.actors.owner!))).not.toContain("Refused");
  } finally {
    for (const socket of sockets) { socket.close(); await socket.closed; }
    for (const client of clients) client.destroy();
    await h.stop();
  }
}, 90_000);
