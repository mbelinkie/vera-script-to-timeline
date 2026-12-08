// Card pictures for /next/. Reads go only through existing authorized host
// routes with the same verified headers readProject used. Any failure is null,
// so callers keep the design's own empty look.
const pictureTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const authoringPath = /^\/authoring\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u;

export function createCardPictures({ headers, request = fetch, urls = URL, timeoutMs = 45_000 }) {
  const cache = new Map();
  const objectUrls = new Set();
  const controller = new AbortController();
  async function fetchPicture(path, body) {
    try {
      const response = await request(path, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
      });
      const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
      if (!response.ok || !pictureTypes.has(type)) return null;
      const blob = await response.blob();
      if (controller.signal.aborted || blob.size === 0) return null;
      const url = urls.createObjectURL(blob.type === type ? blob : new Blob([blob], { type }));
      objectUrls.add(url);
      return url;
    } catch {
      return null;
    }
  }
  return {
    /** Resolves to an object URL for an allowed image, otherwise null. Never throws. */
    load(path, body) {
      if (controller.signal.aborted || typeof path !== "string" || !authoringPath.test(path) ||
          !body || typeof body !== "object" || Array.isArray(body)) return Promise.resolve(null);
      const key = path + "\n" + JSON.stringify(body);
      if (!cache.has(key)) cache.set(key, fetchPicture(path, body));
      return cache.get(key);
    },
    dispose() {
      controller.abort();
      cache.clear();
      for (const url of objectUrls) urls.revokeObjectURL(url);
      objectUrls.clear();
    },
  };
}
