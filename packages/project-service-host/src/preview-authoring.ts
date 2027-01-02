/** Script preview requests from the Authoring page (#1922). Read-only: any project member may preview. */
import { readEv24AutomaticText } from "@vera/contracts/ev24-lower-third";
import { LEGACY_VISUAL_HOLD_MS } from "@vera/contracts/authoring-v2";
import { videoFormatTimeline, type EffectiveProjectSettings, type DocumentView } from "@vera/project-documents";

import { buildPreviewPlanV2, type PreviewPlanInputV2 } from "@vera/contracts/preview-plan-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { previewSoundResponse, type PreviewNarration, type PreviewPlanBase } from "./preview-narration.js";

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const PLAN = new RegExp(`^/projects/(${ID})/preview-plan(?:/from/(${ID}))?$`, "u");
const CACHED = new RegExp(`^/projects/(${ID})/preview-plan/cached(?:/from/(${ID}))?$`, "u");
const SOUND = new RegExp(`^/projects/(${ID})/(?:preview-narration|preview-plan/cached/audio)/(generated|computer)/([0-9a-f-]{36,64})$`, "u");

/**
 * `GET projects/:id/preview-plan[/from/:rowId]` answers `{ revision, digest, plan, preparing, countdownAssetId? }`; the last names the
 * artwork whose frames `GET projects/:id/countdown/assets/:assetId/frames/:ordinal` returns.
 * `GET projects/:id/preview-narration/:voice/:audioId` answers the WAV named by a narration sound's `voice` and `audioId`.
 * Play all reads the same cached WAV at `preview-plan/cached/audio/:voice/:audioId`.
 */
export const isPreviewRoute = (path: string, method: string): boolean => method === "GET" && (PLAN.test(path) || CACHED.test(path) || SOUND.test(path));

/** The saved project settings that change what the preview shows. */
type PreviewSettings = Partial<Pick<PreviewPlanInputV2, "visualOnlyStillDurationMs" | "imageMotionDefault">>;

let lowerThirdText: ReturnType<typeof readEv24AutomaticText> | undefined;

/** The host's narration, and its read of the last saved script that never turns a pending edit into a saved revision. */
export interface ScriptSpeech { narration: PreviewNarration; readSaved: (request: Request) => Promise<Response> }

/** `read` is the signed-in person's own project access; `readSaved` never turns a pending edit into a saved revision. */
export async function handlePreview(request: Request, path: string, narration: PreviewNarration,
  read: (path: string) => Promise<Response>, readSaved: (path: string) => Promise<Response>): Promise<Response> {
  const unavailable = (): Response => Response.json({ error: "preview_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  try {
    const sound = SOUND.exec(path);
    if (sound) {
      const access = await read(`/v1/projects/${sound[1]}/access`);
      if (!access.ok) return access;
      const file = await narration.file(sound[1]!, sound[2] as "generated" | "computer", sound[3]!);
      return file ? await previewSoundResponse(file, request.headers.get("range"))
        : Response.json({ error: "preview_sound_not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const cached = CACHED.exec(path);
    const [, projectId, fromRowId] = cached ?? PLAN.exec(path)!;
    const [saved, stored] = await Promise.all([readSaved(`/v1/projects/${projectId}/document`), readSaved(`/v1/projects/${projectId}/settings`)]);
    if (!saved.ok) return saved;
    if (!stored.ok) return stored;
    const { document, revision, digest } = await saved.json() as DocumentView;
    const { settings, effective } = await stored.json() as { settings: PreviewSettings | null; effective: EffectiveProjectSettings };
    const countdown = effective.wallOfTextCountdown;
    const timeline = videoFormatTimeline(effective.videoFormat);
    const speech = await narration.plan(previewBase(document, settings, effective), fromRowId, cached !== null);
    return Response.json({ revision, digest, ...speech, ...(cached ? { timeline } : {}),
      ...(countdown ? { countdownAssetId: countdown.assetId } : {}) }, { headers: { "Cache-Control": "no-store" } });
  } catch { return unavailable(); }
}

/** One settings/clock basis for script playback and the read-only cue editor.
 * Opening the editor never starts a computer voice job. */
function previewBase(document: ScriptDocumentV2, settings: PreviewSettings | null,
  effective: EffectiveProjectSettings): PreviewPlanBase {
  const { narrationPace: pace, wallOfTextCountdown: countdown } = effective;
  try { lowerThirdText ??= readEv24AutomaticText(); } catch { /* optional graphic text */ }
  return { document, frameRate: videoFormatTimeline(effective.videoFormat).frameRate,
    wordsPerMinute: pace.source === "measured" && pace.measured ? pace.measured.wordsPerMinute : pace.manualWordsPerMinute,
    visualOnlyStillDurationMs: settings?.visualOnlyStillDurationMs ?? LEGACY_VISUAL_HOLD_MS,
    ...(settings?.imageMotionDefault ? { imageMotionDefault: settings.imageMotionDefault } : {}),
    rowAudioLowAttenuationDb: effective.rowAudioLowAttenuationDb,
    ...(lowerThirdText ? { lowerThirdText } : {}),
    ...(countdown ? { countdownAssetFrames: countdown.frameCount } : {}) };
}

export async function presentationPreviewPlan(document: ScriptDocumentV2,
  settings: PreviewSettings | null, effective: EffectiveProjectSettings,
  narration?: PreviewNarration) {
  const base = previewBase(document, settings, effective);
  return narration ? (await narration.plan(base, undefined, true)).plan : buildPreviewPlanV2(base);
}
