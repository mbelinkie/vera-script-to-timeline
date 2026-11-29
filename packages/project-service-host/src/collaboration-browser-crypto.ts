import { digest } from "lib0/hash/sha256";

// The local narration transform uses synchronous SHA-256 to derive the same
// stable token and placement IDs as the server. This adapter is bundle-only.
export function createHash(algorithm: string) {
  if (algorithm !== "sha256") throw new Error("Unsupported authoring hash");
  const chunks: Uint8Array[] = [];
  const hash = {
    update(value: string | Uint8Array, encoding?: string) {
      if (encoding !== undefined && encoding !== "utf8") throw new Error("Unsupported authoring encoding");
      chunks.push(typeof value === "string" ? new TextEncoder().encode(value) : value);
      return hash;
    },
    digest() {
      const size = chunks.reduce((length, bytes) => length + bytes.length, 0);
      const input = new Uint8Array(size);
      let offset = 0;
      for (const bytes of chunks) { input.set(bytes, offset); offset += bytes.length; }
      const bytes = digest(input);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    },
  };
  return hash;
}

export const randomUUID = () => crypto.randomUUID();
