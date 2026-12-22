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

export const barsLabel = value => value ? "On" : "Off";
export const barsKind = settingKind({ key: "hideEncodedBars", defaultValue: false, label: barsLabel,
  valid: value => typeof value === "boolean", note: nextBuild });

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

/** onTitle and onPace hear only values the server has confirmed. */
export function createProjectSettings({ onTitle, onPace, script, ...options }) {
  const settings = {
    appearance: createAppearanceSettings(options),
    countdown: createCountdownSettings(options),
    background: createImageBackgroundSettings(options),
    title: createSettingController(titleKind, options),
    pace: createSettingController(paceKind, options),
    still: createSettingController(stillKind, options),
    motion: createSettingController(motionKind, options),
    bars: createSettingController(barsKind, options),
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
    const response = await (options.request ?? fetch)("/authoring/projects/" + options.projectId + path, {
      method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]), headers: { ...options.headers },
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
    writable: options.role === "producer",
    script,
    /** The roster, for Producers only: the server refuses it to everyone else. */
    async members() {
      const roster = await get("/members");
      if (roster?.projectId !== options.projectId || !Array.isArray(roster.members)) throw new Error("Invalid roster");
      return roster.members;
    },
    /** What builds use now, for cards that can only show it. */
    async inUse() {
      const { projectId, settings: saved, effective } = await get("/settings");
      if (projectId !== options.projectId || !record(effective?.videoFormat) || !record(effective?.narratorVoice)) throw new Error("Invalid settings receipt");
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
