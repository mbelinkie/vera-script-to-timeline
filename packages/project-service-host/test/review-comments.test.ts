import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";
import { examples } from "./review-pilot/examples.js";
import { id } from "./review-pilot/harbor.js";

const moduleUrl = new URL("../browser/next/review-comments.js", import.meta.url);
const { reviewCommentLocations } = await import(moduleUrl.href) as {
  reviewCommentLocations: (change: object, sides: object) => { key: string }[];
};

describe("review comment anchors", () => {
  const change = examples.C17a!("") as {
    base: ScriptDocumentV2; script: ScriptDocumentV2; resolve: ScriptDocumentV2; combined: ScriptDocumentV2;
  };
  const row = change.script.activeDraft.blocks.find(block => block.id === id(15));
  if (row?.type !== "narration") throw new Error("Expected narration in C17a");
  const first = row.tokens.findIndex(token => token.value === "words");
  const tokens = row.tokens.slice(first, first + 3);
  const comments = [{ id: id(1500), resolved: false, attachment: {
    status: "attached", quotedText: "words that are",
    anchor: { kind: "text", blockId: row.id, startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id },
    tokens: tokens.map(({ id, value }) => ({ id, value })),
  } }];

  it("keeps an anchor on words added by the script after the shared snapshot", () => {
    expect(reviewCommentLocations({ ...change, comments }, {})).toEqual([]);
  });

  it("marks the same words if Resolve edited them after the shared snapshot", () => {
    expect(reviewCommentLocations({ ...change, base: change.script, combined: undefined, comments }, {}))
      .toMatchObject([{ key: "edited" }]);
  });

  it("marks the same words if the proposed result loses them", () => {
    expect(reviewCommentLocations({ ...change, combined: change.resolve, comments }, {}))
      .toMatchObject([{ key: "edited" }]);
  });
});
