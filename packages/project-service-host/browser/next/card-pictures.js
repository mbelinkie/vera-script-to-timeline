// Card pictures for /next/. Reads go only through existing authorized host
// routes with the same verified headers readProject used. Any failure is null,
// so callers keep the design's own empty look.
const pictureTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const authoringPath = /^\/authoring\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u;

const uuidPart = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const clipPicturePath = new RegExp(
  "^/authoring/research/" + uuidPart + "/projects/" + uuidPart +
  "/clips/" + uuidPart + "/picture\\?version=([1-9][0-9]*)$", "u");
const quotePicturePath = new RegExp(
  "^/authoring/research/" + uuidPart + "/quote-pictures/" + uuidPart + "\\?revision=" + uuidPart + "$", "u");
const validClipPicturePath = path => {
  if (typeof path !== "string") return false;
  const match = clipPicturePath.exec(path);
  return Boolean(match && match[0] === path && Number.isSafeInteger(Number(match[1])));
};

// One page asks for every footage card's picture. Over HTTP/2 the browser would send
// them all together, ahead of the script's own reads and saves (Research #890).
const picturesAtOnce = 6;

// Decode before publishing: a declared MIME type is not proof of a raster.
async function decodeRaster(blob) {
  const bitmap = await createImageBitmap(blob);
  try { return bitmap.width > 0 && bitmap.height > 0; }
  finally { bitmap.close(); }
}

// Native decoding cannot be cancelled, but an optional picture must not hold
// its caller past the request deadline or the lifetime of its project.
function decodeBeforeAbort(decode, blob, signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = ok => {
      signal.removeEventListener("abort", abort);
      resolve(ok);
    };
    const abort = () => finish(false);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => signal.aborted ? false : decode(blob))
      .then(ok => finish(!signal.aborted && ok === true), () => finish(false));
  });
}

export function createCardPictures({ headers, request = fetch, timeoutMs = 45_000, decode = decodeRaster }) {
  const cache = new Map();
  const controller = new AbortController();
  const queue = [];
  let running = 0;
  async function fetchPicture(path, body, method = "POST") {
    if (running < picturesAtOnce) running++;
    else await new Promise(resolve => queue.push(resolve));
    try {
      if (controller.signal.aborted) return null;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      const response = await request(path, {
        method,
        headers: method === "POST" ? { ...headers, "Content-Type": "application/json" } : { ...headers },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal,
      });
      const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
      if (!response.ok || !pictureTypes.has(type)) {
        // A denied Viewer frame can otherwise stay in flight until the abort timer.
        await response.body?.cancel();
        return null;
      }
      const blob = await response.blob();
      if (signal.aborted || blob.size === 0) return null;
      const raster = blob.type === type ? blob : blob.slice(0, blob.size, type);
      if (!(await decodeBeforeAbort(decode, raster, signal))) return null;
      // A data: URL, not a blob: URL: painting a blob: background shows up as a
      // request, and /next/ keeps its requests to the ones it really makes.
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (signal.aborted) return null;
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      return `data:${type};base64,${btoa(binary)}`;
    } catch {
      return null;
    } finally {
      // The next in line takes this place over.
      const next = queue.shift();
      if (next) next();
      else running--;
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
    loadQuotePicture(path) {
      if (controller.signal.aborted || typeof path !== "string" || !quotePicturePath.test(path)) return Promise.resolve(null);
      const key = "GET\n" + path;
      if (!cache.has(key)) cache.set(key, fetchPicture(path, undefined, "GET").then(url => {
        if (!url) cache.delete(key);
        return url;
      }));
      return cache.get(key);
    },
    dispose() {
      controller.abort();
      cache.clear();
    },
  };
}
