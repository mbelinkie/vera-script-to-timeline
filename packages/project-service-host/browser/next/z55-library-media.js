import { isAuthoringRole } from "./authoring-role.js";

// The only capability used here is the existing authenticated session. Never
// accept a URL, media path, pin or binding from a card or from preferences.
export function createLibraryMediaRead({ requestHeaders, actorId, role, projectId, card, request = fetch }) {
  let cutId;
  const identity = { timelineProjectId: projectId, researchProjectId: card.projectId,
    clipId: card.clipId, clipVersion: card.clipVersion };
  const options = signal => ({ headers: { ...requestHeaders }, credentials: "same-origin", cache: "no-store",
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
  async function checkActor(signal) {
    const response = await request("/authoring/projects/" + projectId + "/access", { ...options(signal), method: "GET" });
    if (!response.ok) throw new Error("Library access unavailable.");
    const access = await response.json();
    if (access?.actorId !== actorId || !isAuthoringRole(access.role) || access.role !== role ||
        !Number.isSafeInteger(access.membershipVersion) || access.membershipVersion < 1) throw new Error("Library access changed.");
    signal.throwIfAborted();
  }
  return async (action, fields, signal) => {
    if (action === "segment" && !cutId) throw new Error("The verified cut is unavailable.");
    await checkActor(signal);
    const body = { ...identity, action, ...(action === "frame" ? { frame: fields.frame } :
      action === "preview" || action === "segment" ? { startFrame: fields.start, endFrame: fields.end,
        ...(action === "segment" ? { mediaReferenceId: cutId } : {}) } : {}) };
    const init = options(signal);
    const response = await request("/authoring/research-library-media", { ...init, method: "POST",
      headers: { ...init.headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error("Verified Library media unavailable.");
    const mime = response.headers.get("content-type")?.split(";")[0];
    if (mime !== ({ describe: "application/json", frame: "image/png", preview: "video/mp4", segment: "video/mp4" })[action]) {
      throw new Error("Unexpected Library media response.");
    }
    if (action !== "describe" && (!cutId || response.headers.get("X-VERA-Library-Cut") !== cutId)) {
      throw new Error("The verified cut changed.");
    }
    const result = action === "describe" ? await response.json() : await response.blob();
    await checkActor(signal);
    if (action === "describe") {
      if (cutId && result?.mediaReferenceId !== cutId) throw new Error("The verified cut changed.");
      cutId = result?.mediaReferenceId;
    }
    return result;
  };
}
