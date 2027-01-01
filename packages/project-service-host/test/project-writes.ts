import { randomUUID } from "node:crypto";
import type { PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import type { ProjectDocumentService } from "@vera/project-documents";

export type Write = { method: string; path: string; body?: unknown };

/** Browser-only editing commands name the script in the body instead of the path. */
export const browserCommands = ["/command", "/visual-command", "/research-insert", "/research-trim", "/research-stash",
  "/research-replace", "/research-audio-insert", "/research-still-insert", "/research-quote-insert",
  "/research-quote-box-edit", "/research-quote-display-default", "/youtube-presentation"] as const;

/** One valid request for every kind of project write, shared by the local and catalog role tests. */
export async function projectWrites(h: { documents: ProjectDocumentService; projectId: string; document: ScriptDocumentV2;
  owner: PrincipalRef; outsiderId: string }): Promise<Write[]> {
  const checkpointId = randomUUID();
  await h.documents.createCheckpoint(h.projectId, h.owner, {
    checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Saved",
  });
  const settings = await h.documents.getSettings(h.projectId, h.owner);
  const { ideas: outline } = await h.documents.getIdeas(h.projectId, h.owner);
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
    { method: "POST", path: "/dictionary/words", body: { word: "Ada" } },
    { method: "DELETE", path: "/dictionary/words/Ada" },
    { method: "POST", path: "/checkpoints", body: { checkpointId: randomUUID(), ...id(), sourceRevision: 0, name: "Changed" } },
    { method: "POST", path: `/checkpoints/${checkpointId}/approve`, body: id() },
    { method: "POST", path: `/checkpoints/${checkpointId}/restore`, body: { expectedRevision: 0, ...id() } },
    { method: "PATCH", path: `/members/${h.outsiderId}`, body: { role: "editor" } },
    { method: "POST", path: "/write-session", body: {} },
    { method: "POST", path: "/agent-pairing-offers", body: { agentLabel: "Local Mac", protocolVersion: AGENT_PROTOCOL_VERSION } },
  ];
}
