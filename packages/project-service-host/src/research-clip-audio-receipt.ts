import { createHmac, timingSafeEqual } from "node:crypto";
import type { RowAudioSourceV2 } from "@vera/contracts/v2";

export const RECEIPT_LIMIT = 64 * 1024;
const RECEIPT_TTL_MS = 10 * 60_000;

interface PreparedClipAudio {
  identity: string;
  selection: string;
  source: RowAudioSourceV2;
  durationSamples: number;
}

/** Only the issuing authoring handler can authenticate a receipt. It is not
 * authorization to place: the handler must still recheck identity, selection,
 * access and the exact live clip pin before accepting the prepared source. */
export function clipAudioReceiptCodec(key: Buffer, origin: string, purpose: "clip" | "stash" | "stash-verified" = "clip") {
  const mac = (encoded: string) => createHmac("sha256", key)
    .update(`vera-${purpose === "clip" ? "clip-audio" : purpose === "stash" ? "stash-audio" : "stash-audio-verified"}-prepared-v1\0`).update(origin).update("\0").update(encoded).digest();
  return {
    seal(payload: PreparedClipAudio): string {
      const encoded = Buffer.from(JSON.stringify({ payload, expiresAt: Date.now() + RECEIPT_TTL_MS }))
        .toString("base64url");
      if (encoded.length + 65 > RECEIPT_LIMIT) throw new Error("Prepared audio receipt is too large.");
      return encoded + "." + mac(encoded).toString("hex");
    },
    open(value: unknown): PreparedClipAudio | null {
      if (typeof value !== "string" || value.length > RECEIPT_LIMIT) return null;
      const match = /^([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/u.exec(value);
      if (!match || !timingSafeEqual(mac(match[1]!), Buffer.from(match[2]!, "hex"))) return null;
      // Parse only authenticated server-issued JSON, never client-supplied source.
      try {
        const { payload, expiresAt } = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8")) as {
          payload: PreparedClipAudio; expiresAt: number;
        };
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
            !payload || !/^[a-f0-9]{64}$/u.test(payload.identity) || !/^[a-f0-9]{64}$/u.test(payload.selection) ||
            !Number.isSafeInteger(payload.durationSamples) || payload.durationSamples <= 0 ||
            !(purpose === "clip" ? payload.source?.researchClipAudio : payload.source?.researchClipAudio || payload.source?.researchSelection)) return null;
        return payload;
      } catch {
        return null;
      }
    },
  };
}
