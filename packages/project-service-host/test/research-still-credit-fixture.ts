import { randomUUID } from "node:crypto";

// Synthetic kept still; no provider requests or actual media.
export function creditStill(payloadId: string = randomUUID()) {
  return { kind: "visual" as const, payloadId, pictureKind: "image" as const,
      source: { kind: "media_reference" as const, mediaReferenceId: randomUUID() }, sourceUsage: null, audioPolicy: "mute" as const,
      researchStill: { researchProjectId: randomUUID(), itemId: randomUUID(), itemVersion: 3, sourceId: randomUUID(),
        title: "Harbor at dawn", credit: "Synthetic archive", licence: "CC BY",
        provenance: { kind: "url" as const, sourceUrl: "https://offline.example.invalid/still.webp", inputSha256: "a".repeat(64) },
        original: { versionId: "original-v1", sha256: "a".repeat(64), byteCount: 34, mimeType: "image/webp" as const, width: 1, height: 1 } } };
}
