import { deserializeAuthoringDocumentV2, indexResearchClipUsageV2 } from "@vera/contracts/authoring-v2";
import type { AuthoringResearchAccess } from "./authoring.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const reply = (priorUse: "confirmed" | "none" | "indeterminate") =>
  Response.json({ priorUse }, { headers: { "Cache-Control": "no-store" } });

/**
 * Same-origin authoring session, one explicitly scoped saved script. "none" is local
 * to that script. Only "confirmed" warrants the notice that existing script uses
 * keep their saved range until explicitly updated. Never forward upstream details.
 */
export async function handleResearchClipPriorUse(
  request: Request, research: AuthoringResearchAccess | undefined,
  readSavedHead: (request: Request) => Promise<Response>, authorization: string,
): Promise<Response> {
  if (!research) return reply("indeterminate");
  try {
    const input = await request.json() as Record<string, unknown>;
    if (!input || Object.keys(input).length !== 3) return reply("indeterminate");
    const { timelineProjectId, researchProjectId, clipId } = input;
    if (typeof timelineProjectId !== "string" || !uuid.test(timelineProjectId) ||
        typeof researchProjectId !== "string" || !uuid.test(researchProjectId) ||
        typeof clipId !== "string" || !uuid.test(clipId)) return reply("indeterminate");
    const script = timelineProjectId.toLowerCase();
    const project = researchProjectId.toLowerCase();
    const clip = clipId.toLowerCase();
    const visible = async () => (await research.catalog.projects()).some(item => item.id.toLowerCase() === project);
    await research.authorizeTimelineProject(script, "view_document");
    if (!await visible()) return reply("indeterminate");
    const candidate = await research.catalog.clip(project, clip);
    if (candidate.projectId.toLowerCase() !== project || candidate.id.toLowerCase() !== clip) return reply("indeterminate");

    // Plain authorized GET, without flushing pending collaborative edits.
    const url = new URL(`/v1/projects/${script}/document`, request.url);
    const saved = await readSavedHead(new Request(url, { headers: { authorization }, signal: request.signal }));
    if (!saved.ok) return reply("indeterminate");
    const head = await saved.json() as Record<string, unknown>;
    if (String(head.projectId).toLowerCase() !== script || !Number.isSafeInteger(head.revision) ||
        Number(head.revision) < 0 || !/^sha256:[a-f0-9]{64}$/u.test(String(head.digest))) return reply("indeterminate");
    const decoded = deserializeAuthoringDocumentV2(JSON.stringify(head.document));
    if (!decoded.ok || decoded.document.projectId.toLowerCase() !== script) return reply("indeterminate");
    const used = indexResearchClipUsageV2(decoded.document).some(item =>
      item.researchProjectId.toLowerCase() === project && item.clipId.toLowerCase() === clip && item.scriptCount > 0);

    if (!await visible()) return reply("indeterminate");
    await research.authorizeTimelineProject(script, "view_document");
    request.signal.throwIfAborted();
    return reply(used ? "confirmed" : "none");
  } catch {
    return reply("indeterminate");
  }
}
