// Everything the Project settings panel reads and saves, for one verified project session.
import { createSettingController, sameJson, settingKind, uuid } from "./setting-controller.js";
import { createAppearanceSettings } from "./highlight-appearance-settings.js";
import { createCountdownSettings } from "./countdown-settings.js";
import { createImageBackgroundSettings } from "./image-background-settings.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const nextBuild = " · applies from the next build";
const within = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

export const paceLimits = Object.freeze({ low: 60, high: 260 });
const validPace = value => record(value) && within(value.manualWordsPerMinute, paceLimits.low, paceLimits.high) &&
  (value.source === "manual" || (value.source === "measured" && record(value.measured))) &&
  (value.measured === undefined || (record(value.measured) && within(value.measured.wordsPerMinute, paceLimits.low, paceLimits.high)));
/** The words per minute the runtime estimate uses. */
export const paceInUse = value => value && { source: value.source,
  wpm: value.source === "measured" ? value.measured.wordsPerMinute : value.manualWordsPerMinute };
export const paceLabel = value => paceInUse(value ?? paceKind.defaultValue).wpm + " wpm";
export const paceKind = settingKind({ key: "narrationPace", effective: true, valid: validPace, label: paceLabel,
  defaultValue: { source: "manual", manualWordsPerMinute: 150 } });

// With nothing saved, a still holds for LEGACY_VISUAL_HOLD_MS, not the design's sample 5 seconds.
export const stillLabel = value => (value ?? 3000) / 1000 + " s";
export const stillKind = settingKind({ key: "visualOnlyStillDurationMs", defaultValue: 3000, label: stillLabel,
  valid: value => Number.isSafeInteger(value) && value > 0, note: nextBuild });

// Nothing saved is VERA's own automatic zoom, so choosing it clears the setting.
export const motionLabel = value => value?.mode === "none" ? "None" : "Automatic zoom";
export const motionKind = settingKind({ key: "imageMotionDefault", defaultValue: { mode: "automatic" }, label: motionLabel,
  valid: value => record(value) && ["none", "automatic", "native_dynamic_zoom"].includes(value.mode), note: nextBuild });

export const onOffLabel = value => value ? "On" : "Off";
export const barsKind = settingKind({ key: "hideEncodedBars", defaultValue: false, label: onOffLabel,
  valid: value => typeof value === "boolean", note: nextBuild });

// Only what VERA flags and suggests: no build reads it, so it says nothing about the next build.
export const jumpCutsKind = settingKind({ key: "allowJumpCuts", effective: true, defaultValue: false, label: onOffLabel,
  valid: value => typeof value === "boolean" });

const validTitle = value => typeof value === "string" && value.length >= 1 && value.length <= 300 && value.trim() === value;
export const titleLabel = value => "“" + value + "”";
/** The project's own name has its own address and version, not a key in the settings document. */
export const titleKind = {
  valid: validTitle, label: titleLabel, note: "", same: Object.is, defaultValue: "",
  path: projectId => "/authoring/projects/" + projectId,
  read(view, projectId) {
    const project = view?.project;
    if (!record(project) || project.projectId !== projectId || !Number.isSafeInteger(project.projectVersion) ||
        project.projectVersion < 1 || !validTitle(project.title)) throw new Error("Invalid project receipt");
    return { revision: project.projectVersion, digest: null, value: project.title, stored: project.title };
  },
  patch(expectedProjectVersion, title, clientMutationId) {
    if (!validTitle(title) || !uuid(clientMutationId)) throw new TypeError("Invalid project name.");
    return { expectedProjectVersion, clientMutationId, title };
  },
  valueOf: patch => patch.title,
  accept(receipt, projectId, patch) {
    if (receipt?.clientMutationId !== patch.clientMutationId) throw new Error("Invalid project receipt");
    const { revision, value } = titleKind.read(receipt, projectId);
    if (value !== patch.title || revision <= patch.expectedProjectVersion) throw new Error("Invalid project receipt");
    return { revision, digest: null };
  },
};

/**
 * onTitle and onPace hear only values the server has confirmed.
 * sharedCatalog: the VERA catalog owns the project's name, so it can only be shown here.
 */
export function createProjectSettings({ onTitle, onPace, script, sharedCatalog = false, ...options }) {
  // Shared by every setting below, and changed in place by setAccess.
  const access = options;
  const settings = {
    appearance: createAppearanceSettings(access),
    countdown: createCountdownSettings(access),
    background: createImageBackgroundSettings(access),
    title: createSettingController(titleKind, access, { readOnly: sharedCatalog }),
    pace: createSettingController(paceKind, access),
    still: createSettingController(stillKind, access),
    motion: createSettingController(motionKind, access),
    bars: createSettingController(barsKind, access),
    jumpCuts: createSettingController(jumpCutsKind, access),
  };
  const lifetime = new AbortController();
  const follow = (controller, hear) => {
    let last = null;
    controller.subscribe(({ current }) => {
      if (!current || sameJson(current.value, last)) return;
      last = current.value;
      hear?.(current.value);
    });
  };
  follow(settings.title, onTitle);
  follow(settings.pace, onPace);
  const get = async path => {
    const response = await (access.request ?? fetch)("/authoring/projects/" + access.projectId + path, {
      method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]), headers: { ...access.headers },
    });
    if (!response.ok) throw new Error("Unavailable");
    return response.json();
  };
  let view = { open: false, section: "general", sub: null };
  const listeners = new Set();
  const emit = patch => {
    if (lifetime.signal.aborted) return;
    view = { ...view, ...patch };
    for (const listener of listeners) listener(view);
  };
  return {
    ...settings,
    get writable() { return access.role === "producer"; },
    sharedCatalog,
    /** A live role change keeps the open panel and everything typed in it. */
    setAccess({ role, headers }) { Object.assign(access, { role, headers }); },
    script,
    /** The roster, for Producers only: the server refuses it to everyone else. */
    async members() {
      const roster = await get("/members");
      if (roster?.projectId !== access.projectId || !Array.isArray(roster.members)) throw new Error("Invalid roster");
      return roster.members;
    },
    /** What builds use now, for cards that can only show it. */
    async inUse() {
      const { projectId, settings: saved, effective } = await get("/settings");
      if (projectId !== access.projectId || !record(effective?.videoFormat) || !record(effective?.narratorVoice)) throw new Error("Invalid settings receipt");
      return { videoFormat: effective.videoFormat, narratorVoice: effective.narratorVoice,
        presenterPhoto: !!saved?.presenterStill, quoteTemplate: !!saved?.quoteTemplateProjectRevisionId };
    },
    view: () => view,
    subscribe(listener) { listeners.add(listener); listener(view); return () => listeners.delete(listener); },
    show(section = view.section, sub = null) { emit({ open: true, section, sub }); },
    close() { emit({ open: false, sub: null }); },
    dispose() {
      lifetime.abort(); listeners.clear();
      for (const setting of Object.values(settings)) setting.dispose();
    },
  };
}
