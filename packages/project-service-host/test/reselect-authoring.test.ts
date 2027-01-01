import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { createAuthoringHandler } from "../src/authoring.js";

it("admits only the exact DF-51 swap shape through the shared command route", async () => {
  const { document } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const row = document.activeDraft.blocks[0];
  if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration");
  const sequence = row.primaryVisualSequence;
  const first = sequence.slots[0];
  if (first?.kind !== "content" || first.payload.kind !== "visual") throw new Error("missing visual");
  const token = row.tokens[0]!;
  row.text = "hello hello";
  const secondToken = { ...token, id: randomUUID(), startOffset: 6, endOffset: 11 };
  row.tokens.push(secondToken);
  const second = {
    ...first, id: randomUUID(), relation: { kind: "sequential" as const },
    boundaryBefore: { kind: "spoken_word" as const, anchor: {
      blockId: row.id, tokenId: secondToken.id, quotedWord: secondToken.value, affinity: "before" as const, anchorVersion: 1,
    } },
    payload: { ...first.payload, payloadId: randomUUID() },
  };
  sequence.slots.push(second);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  const original = structuredClone(document);
  const origin = "http://127.0.0.1:38429";
  const upstream = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })));
  const host = createAuthoringHandler(origin, "Bearer synthetic", upstream);
  const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };
  const enrolled = await host.handle(new Request(origin + "/authoring/session", {
    method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
  }));
  const { sessionProof } = await enrolled!.json() as { sessionProof: string };
  const post = async (path: string, body: unknown) => (await host.handle(new Request(origin + "/authoring/" + path, {
    method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify(body),
  })))!;
  const command = { kind: "swap_ranges", blockId: row.id, firstSlotId: first.id, secondSlotId: second.id };
  const body = { document, expectedSequenceVersion: sequence.version, command };
  const preview = await post("visual-preview", body);
  expect(preview.status).toBe(200);
  const projected = await preview.json() as { ok: boolean; document: ScriptDocumentV2 };
  expect(projected.ok).toBe(true);

  for (const invalid of [{ ...command, slotId: first.id }, { ...command, secondSlotId: first.id },
    { kind: command.kind, blockId: row.id, firstSlotId: first.id }, { ...command, secondSlotId: "" }]) {
    expect((await post("command", { ...body, command: invalid })).status).toBe(400);
  }
  const stale = await post("command", { ...body, expectedSequenceVersion: sequence.version + 1 });
  expect(stale.status).toBe(200);
  expect(await stale.json()).toMatchObject({ ok: false, document: original, diagnostics: [{ code: "SEQUENCE_VERSION_STALE" }] });
  const accepted = await post("command", body);
  expect(accepted.status).toBe(200);
  const result = await accepted.json() as { ok: boolean; document: ScriptDocumentV2 };
  expect(result.ok).toBe(true);
  expect(result.document).toEqual(projected.document);
  const updated = result.document.activeDraft.blocks[0];
  if (updated?.type !== "narration") throw new Error("missing result row");
  expect(updated.primaryVisualSequence?.slots).toMatchObject([
    { id: first.id, payload: second.payload, boundaryBefore: first.boundaryBefore },
    { id: second.id, payload: first.payload, boundaryBefore: second.boundaryBefore },
  ]);
  expect(document).toEqual(original);
  expect(upstream).not.toHaveBeenCalled();
});
