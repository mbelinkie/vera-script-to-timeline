import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { NarrationBlockV2, PresenterAnalysisSubmissionV1, PresenterAnalysisV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { presenterWordMarkV2 } from "@vera/contracts/presenter-choices";
import { expect } from "vitest";
import type { PresenterImportConfig } from "../src/presenter-import.js";
import { accountFixture } from "./account-fixture.js";

const sample = JSON.parse(readFileSync(new URL("../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")) as {
  script: ScriptDocumentV2; submissions: PresenterAnalysisSubmissionV1[];
};

export const takesPath = (projectId: string) => `/authoring/projects/${projectId}/presenter-recordings/takes`;
export const narrationRow = (document: ScriptDocumentV2, index: number) =>
  document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration")[index]!;

export function choose(row: NarrationBlockV2, readingId: string, words: readonly { id: string }[]) {
  const choice = { id: randomUUID(), readingId, chosenBy: "editor" as const,
    words: { startTokenId: words[0]!.id, endTokenId: words.at(-1)!.id, from: 0, to: words.length - 1,
      wordMarks: words.map(({ id }) => presenterWordMarkV2(id)).join("") } };
  row.presenterReadings = row.presenterReadings ? [...row.presenterReadings, choice] : [choice];
}

export async function takesFixture(crowded = false, imports?: PresenterImportConfig) {
  const seed = structuredClone(sample.script);
  if (crowded) {
    const row = narrationRow(seed, 0);
    const extra = narrationRow(seed, 1);
    const picture = extra.primaryVisualSequence?.slots[0];
    if (picture?.kind !== "content") throw new Error("Expected a picture slot in the fixture");
    picture.payload = { kind: "undefined", payloadId: randomUUID(), description: "The bell" };
    for (let repeat = 0; repeat < 10; repeat++) {
      const offset = row.text.length + 1;
      row.text += " " + extra.text;
      row.tokens.push(...extra.tokens.map(token => ({ ...token, id: randomUUID(),
        startOffset: token.startOffset + offset, endOffset: token.endOffset + offset })));
    }
  }
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, undefined, seed, undefined, undefined, imports && { imports, edit: () => {} });
  const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
  return {
    ...h, saved,
    async save(document: ScriptDocumentV2) {
      const { revision } = await saved();
      return h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: revision, clientMutationId: randomUUID(), document });
    },
    async publish(index: number, keepTake: (take: PresenterAnalysisSubmissionV1["takes"][number]) => boolean = () => true) {
      const { digest, revision, document } = await saved();
      const submission = { ...sample.submissions[index]!, projectId: h.projectId,
        takes: sample.submissions[index]!.takes.filter(keepTake),
        script: { documentId: document.id, revision, digest } };
      const response = await fetch(h.origin + `/v1/projects/${h.projectId}/presenter-recordings/analyses`, {
        method: "POST", headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
        body: JSON.stringify(submission),
      });
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json() as { analysis: PresenterAnalysisV1 }).analysis;
    },
  };
}
