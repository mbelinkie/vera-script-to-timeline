// Disposable saved projects for classic Clip Breaker fidelity; no build is launched.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { ProjectDocumentService } from "@vera/project-documents";

const samples = {
  long: Array.from({ length: 180 }, (_, i) => `passage${i} with readable words.`).join(" "),
  short: "Cold open: the harbour at dawn. Fade in title.",
  empty: "VERA", // A valid saved near-empty narration (<3 words).
};

export async function seedClipBreakerFixtures(documents: ProjectDocumentService, owner: PrincipalRef) {
  const entries = await Promise.all(Object.entries(samples).map(async ([variant, text]) => {
    const { document } = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
    document.projectId = randomUUID();
    document.id = randomUUID();
    document.title = `Synthetic Clip Breaker ${variant}`;
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected synthetic narration fixture");
    row.text = text;
    row.tokens = [...text.matchAll(/\S+/gu)].map(word => ({
      id: randomUUID(), value: word[0], startOffset: word.index, endOffset: word.index + word[0].length,
    }));
    const receipt = await documents.createProject(owner, {
      projectId: document.projectId, title: document.title, clientRequestId: randomUUID(), document,
    });
    return [variant, { projectId: document.projectId, revision: receipt.documentRevision, digest: receipt.documentDigest }] as const;
  }));
  return Object.fromEntries(entries);
}
