// Disposable saved projects for classic Clip Breaker fidelity; no build is launched.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PrincipalRef } from "@vera/contracts";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import type { ProjectDocumentService } from "@vera/project-documents";

const samples = {
  short: "Cold open: the harbour at dawn. Fade in title.",
  empty: "VERA", // A valid saved near-empty narration (<3 words).
};

// The approved long example depicts narration, authored quote overlays and
// graphic copy. Seed those as actual saved rows, rather than coloring sample
// words or injecting a model wall in the capture.
const passages = [
  { graphic: "Carrow Point, 1961", text: "For forty years, one keeper climbed the hundred and twelve steps of the Carrow Point light every night at dusk, whatever the weather. She kept a logbook in a careful, slanting hand: wind, sea state, ships passed, and the oil she burned.", quote: "You don't get lonely. You get busy." },
  { graphic: "MAP: the northern coast", text: "Most entries are three words. Some run for pages, like the storm of '74 when the lamp failed and she turned the lens by hand until dawn. Nobody asked her to. The boats kept their course until the morning.", quote: "Calm. Clear. Two trawlers." },
  { graphic: "Logbook, 9 March 1974", text: "The light was automated in 1999. She was there to switch it off. The logbook stayed on the shelf beside the window, and the boats below still followed the same route past the headland in the dark.", quote: "The ships didn't know it was me." },
];

function narration(text: string, orderKey: string): NarrationBlockV2 {
  return {
    type: "narration", id: randomUUID(), orderKey, version: 1, state: "active", text,
    tokens: [...text.matchAll(/\S+/gu)].map(word => ({
      id: randomUUID(), value: word[0], startOffset: word.index, endOffset: word.index + word[0].length,
    })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: randomUUID() },
        sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain" },
      playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", notes: [],
  };
}

function graphic(text: string, orderKey: string): VisualOnlyBlockV2 {
  return { type: "visual_only", id: randomUUID(), orderKey, version: 1,
    payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text }, audioPolicy: "mute" },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 2000 } };
}

export function buildClipBreakerDocument(variant: "long" | "short" | "empty"): ScriptDocumentV2 {
  const { document } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  document.projectId = randomUUID();
  document.id = randomUUID();
  document.title = `Synthetic Clip Breaker ${variant}`;
  if (variant !== "long") {
    document.activeDraft.blocks = [narration(samples[variant], "a0")];
    return document;
  }
  document.activeDraft.blocks = passages.flatMap(({ graphic: title, text, quote }, i) => {
    const row = narration(text, `a${i * 2 + 1}`);
    const background = row.primaryVisualSequence!.slots[0];
    if (background?.kind !== "content" || background.payload.kind !== "visual") throw Error("Missing sample quote background");
    const first = row.tokens[0]!;
    row.overlayEvents.push({
      id: randomUUID(), version: 1,
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: randomUUID(), revisionId: randomUUID() },
        sourceUsage: null, framingPolicy: "native", audioPolicy: "mute" },
      timing: { kind: "timed", start: { kind: "word", anchor: { blockId: row.id, tokenId: first.id,
        affinity: "before", quotedWord: first.value, anchorVersion: row.version } }, durationMs: 1000 },
      quoteBox: { researchQuoteId: randomUUID(), displayText: quote, speakerName: "Synthetic speaker", speakerTitle: "",
        citationText: "Synthetic logbook", italicSpan: null, templateRevision: "sha256:" + "a".repeat(64),
        backgroundPayloadId: background.payload.payloadId },
    });
    return [graphic(title, `a${i * 2}`), row];
  });
  return document;
}

export async function seedClipBreakerFixtures(documents: ProjectDocumentService, owner: PrincipalRef) {
  const entries = await Promise.all((["long", "short", "empty"] as const).map(async variant => {
    const document = buildClipBreakerDocument(variant);
    const projectId = document.projectId;
    const receipt = await documents.createProject(owner, {
      projectId, title: document.title, clientRequestId: randomUUID(), document,
    });
    return [variant, { projectId, revision: receipt.documentRevision, digest: receipt.documentDigest }] as const;
  }));
  return Object.fromEntries(entries);
}
