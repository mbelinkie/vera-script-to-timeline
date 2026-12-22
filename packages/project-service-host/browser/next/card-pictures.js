// Card pictures for /next/. Reads go only through existing authorized host
// routes with the same verified headers readProject used. Any failure is null,
// so callers keep the design's own empty look.
const pictureTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const authoringPath = /^\/authoring\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u;

const uuidPart = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const clipPicturePath = new RegExp(
  "^/authoring/research/" + uuidPart + "/projects/" + uuidPart +
  "/clips/" + uuidPart + "/picture\\?version=([1-9][0-9]*)$", "u");
const validClipPicturePath = path => {
  if (typeof path !== "string") return false;
  const match = clipPicturePath.exec(path);
  return Boolean(match && match[0] === path && Number.isSafeInteger(Number(match[1])));
};

export function createCardPictures({ headers, request = fetch, timeoutMs = 45_000 }) {
  const cache = new Map();
  const controller = new AbortController();
  async function fetchPicture(path, body, method = "POST") {
    try {
      const response = await request(path, {
        method,
        headers: method === "POST" ? { ...headers, "Content-Type": "application/json" } : { ...headers },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
      });
      const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
      if (!response.ok || !pictureTypes.has(type)) {
        // A denied Viewer frame can otherwise stay in flight until the abort timer.
        await response.body?.cancel();
        return null;
      }
      const blob = await response.blob();
      if (controller.signal.aborted || blob.size === 0) return null;
      // A data: URL, not a blob: URL: painting a blob: background shows up as a
      // request, and /next/ keeps its requests to the ones it really makes.
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (controller.signal.aborted) return null;
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      return `data:${type};base64,${btoa(binary)}`;
    } catch {
      return null;
    }
  }
  return {
    /** Resolves to a data: URL for an allowed image, otherwise null. Never throws. */
    load(path, body) {
      if (controller.signal.aborted || typeof path !== "string" || !authoringPath.test(path) ||
          !body || typeof body !== "object" || Array.isArray(body)) return Promise.resolve(null);
      const key = "POST\n" + path + "\n" + JSON.stringify(body);
      if (!cache.has(key)) cache.set(key, fetchPicture(path, body));
      return cache.get(key);
    },
    /** Read the current verified cut picture for one saved version, or null. */
    loadClipPicture(path) {
      if (controller.signal.aborted || !validClipPicturePath(path)) return Promise.resolve(null);
      const key = "GET\n" + path;
      if (!cache.has(key)) cache.set(key, fetchPicture(path, undefined, "GET"));
      return cache.get(key);
    },
    dispose() {
      controller.abort();
      cache.clear();
    },
  };
}
