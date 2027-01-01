import { createPresenterImage } from "./presenter-image.js";
import { createIntroOutro } from "./z83-intro-outro-data.js";
// Everything the Project settings panel reads and saves, for one verified project session.
import { createSpellcheckSettings } from "./spellcheck-settings-model.js";
import { createSettingController, sameJson, settingKind, uuid } from "./setting-controller.js";
import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE } from "../../../contracts/browser/graphic-background-effect.js";
import { createAppearanceSettings } from "./highlight-appearance-settings.js";
import { createCountdownSettings } from "./countdown-settings.js";
import { createImageBackgroundSettings } from "./image-background-settings.js";
import { createCatalogMembers } from "./catalog-members.js";
import { createCatalogSettingsClient } from "./catalog-settings-client.js";
import { createPaidRequests } from "./paid-requests.js";
import { createProjectClosure } from "./project-closure.js";
import { createResolveCheck } from "./resolve-check.js";
import { validMember } from "./read-project.js";
import { crossDissolve, startingFrames } from "./z74-transition-model.js";

export const transitionDefaults = [["presenterToBroll", "Presenter → B-roll"], ["brollToPresenter", "B-roll → Presenter"], ["brollToBroll", "B-roll → B-roll"]];
export const validTransitionDuration = frames => Number.isSafeInteger(frames) && frames >= 2 && frames % 2 === 0;
const transitionValue = script => ({
  entries: (script?.scriptSettings?.transitionMenu ?? [crossDissolve]).map(id => ({ id, startingDurationFrames: startingFrames(id) })),
  defaults: Object.fromEntries(transitionDefaults.map(([key]) => [key, null])),
});
const sameTransitions = (a, b) => !!a && !!b && a.entries.length === b.entries.length &&
  a.entries.every((entry, index) => sameJson(entry, b.entries[index])) && sameJson(a.defaults, b.defaults);
export function transitionKind(script = () => undefined) {
  const valid = value => record(value) && Array.isArray(value.entries) && record(value.defaults) &&
    value.entries.every(entry => record(entry) && typeof entry.id === "string" &&
      validTransitionDuration(entry.startingDurationFrames)) &&
    new Set(value.entries.map(entry => entry.id)).size === value.entries.length &&
    transitionDefaults.every(([key]) => value.defaults[key] === null || value.entries.some(entry => entry.id === value.defaults[key]));
  const base = settingKind({ key: "transitions", valid, defaultValue: transitionValue(), same: sameTransitions,
    label: value => value ? value.entries.length + " transition effects" : "project transition list" });
  return { ...base,
    conflictRefusal(body) {
      if (body?.operationCode === "TRANSITION_IS_DEFAULT") return "Clear the default for " +
        (typeof body.defaults === "string" ? body.defaults : "the cut kinds using this effect") + " before removing this effect.";
    },
    read(view, projectId) {
    const current = base.read(view, projectId);
    return current.stored === null ? { ...current, value: transitionValue(script()) } : current;
  } };
}

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const graphicBackgroundKind = settingKind({
  key: "graphicBackgroundAppearance", effective: true,
  defaultValue: DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE,
  valid: value => record(value) && Object.keys(value).length === 2 &&
    ["blur", "darken"].every(key => Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1),
  label: value => value ? `Blur ${Math.round(value.blur * 1000) / 10}%, Darken ${Math.round(value.darken * 1000) / 10}%` : "Default amounts",
});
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

export const lowAudioLabel = value => (value ?? -15) + " dB";
export const lowAudioKind = settingKind({ key: "rowAudioLowAttenuationDb", effective: true, defaultValue: -15,
  valid: value => Number.isFinite(value) && value >= -60 && value <= 0, label: lowAudioLabel, note: nextBuild });

export const defaultQuoteTemplate = "EV24 Quote Box (default)";
export const unavailableQuoteTemplate = "Saved template unavailable — choose a replacement";
const quoteRevision = value => typeof value === "string" && /^revision_[a-f0-9]{24}$/u.test(value);

const validTitle = (value, longest = 300) => typeof value === "string" && value.length >= 1 && value.length <= longest && value.trim() === value;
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

/** The VERA catalog's own limit for a project's name. */
export const catalogNameLimit = 160;
/** Where the catalog owns the name, only its shorter limit differs for the field. */
export const catalogTitleKind = { ...titleKind, valid: value => validTitle(value, catalogNameLimit) };

/**
 * Sends the name field's save to the VERA catalog, the one place a name is stored (Research #286).
 * Reads stay in Authoring, which shows the catalog's name. Research has its own session and
 * anti-forgery token, so first make sure it is signed in as the person using this page.
 */
export function catalogRename(actorId, request = fetch) {
  return async (path, init) => {
    if (init.method !== "PATCH") return request(path, init);
    const { title, expectedProjectVersion, clientMutationId } = JSON.parse(init.body);
    const { credentials, cache, redirect, signal } = init;
    const shared = { credentials, cache, redirect, signal };
    const session = await request("/api/session", { ...shared, method: "GET" });
    const identity = session.ok ? await session.json() : null;
    if (!actorId || identity?.authenticated !== true || identity.user?.id !== actorId || typeof identity.csrfToken !== "string") {
      return new Response(null, { status: 403 });
    }
    const projectId = path.slice(path.lastIndexOf("/") + 1);
    const response = await request("/api/projects/" + projectId, { ...shared, method: "PATCH",
      headers: { "Content-Type": "application/json", "X-VERA-CSRF": identity.csrfToken },
      body: JSON.stringify({ name: title, expectedVersion: expectedProjectVersion, idempotencyKey: clientMutationId }) });
    if (response.status === 409) {
      const { error } = await response.clone().json().catch(() => ({})) ?? {};
      if (error?.code !== "stale_change" || !record(error.current)) return response;
      const { name, version, changedBy, changedAt } = error.current;
      return Response.json({ currentValue: name, currentProjectVersion: version,
        currentChangedBy: changedBy, currentChangedAt: changedAt }, { status: 409 });
    }
    if (!response.ok) return response;
    const saved = await response.json();
    return Response.json({ clientMutationId, project: { projectId: saved?.id, title: saved?.name, projectVersion: saved?.version } });
  };
}

/**
 * onTitle and onPace hear only values the server has confirmed.
 * sharedCatalog: the VERA catalog owns the project's name, so the field saves it there, as actorId.
 */
export function createProjectSettings({ onTitle, onPace, onCountdown, script, sharedCatalog = false, signedIn = false, actorId, onClosed, onDictionaryChanged, ...options }) {
  // Shared by every setting below, and changed in place by setAccess.
  const access = options;
  let quoteChoices = new Map();
  const quoteTemplateLabel = id => id ? quoteChoices.get(id) ?? unavailableQuoteTemplate : defaultQuoteTemplate;
  const quoteKind = settingKind({ key: "quoteTemplateProjectRevisionId", defaultValue: "", label: quoteTemplateLabel,
    valid: value => value === "" || quoteRevision(value), readFailure: "Could not load project quote templates." });
  const quoteRequest = async (path, init) => {
    const send = access.request ?? fetch;
    if (init.method !== "GET") return send(path, init);
    // Options and their settings revision come from the same authorized read.
    const response = await send(path.replace(/\/settings(?:\?.*)?$/u, "/quote-template-options"), init);
    if (!response.ok) return response;
    const { projectId, settings, choices } = await response.json();
    if (projectId !== access.projectId || !Array.isArray(choices) || !choices.every(choice =>
      record(choice) && choice.projectId === projectId && quoteRevision(choice.projectRevisionId) &&
      typeof choice.displayName === "string" && typeof choice.revisionLabel === "string" &&
      ["separate", "combined"].includes(choice.attribution))) throw new Error("Invalid quote template options");
    const view = settings === null ? { projectId, settingsRevision: 0, digest: null, settings: null } : settings;
    quoteKind.read(view, projectId);
    quoteChoices = new Map(choices.map(choice => [choice.projectRevisionId,
      choice.displayName + " · " + choice.revisionLabel + " (" + choice.attribution + " attribution)"]));
    return Response.json(view);
  };
  const settings = {
    presenterImage: createPresenterImage(access),
    introOutro: createIntroOutro(access),
    dictionary: createSpellcheckSettings(access, onDictionaryChanged),
    appearance: createAppearanceSettings(access),
    graphicBackground: createSettingController(graphicBackgroundKind, access),
    countdown: createCountdownSettings(access),
    background: createImageBackgroundSettings(access),
    title: sharedCatalog ? createSettingController(catalogTitleKind, access, { request: catalogRename(actorId, access.request) }) :
      createSettingController(titleKind, access),
    pace: createSettingController(paceKind, access),
    still: createSettingController(stillKind, access),
    motion: createSettingController(motionKind, access),
    bars: createSettingController(barsKind, access),
    jumpCuts: createSettingController(jumpCutsKind, access),
    lowAudio: createSettingController(lowAudioKind, access),
    transitions: createSettingController(transitionKind(script), access),
    quoteTemplate: createSettingController(quoteKind, access, { request: quoteRequest }),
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
  // A change of artwork the server has confirmed; the first read only says what it was.
  let artwork;
  if (onCountdown) settings.countdown.subscribe(({ phase, current }) => {
    if (phase !== "ready" || !current) return;
    const next = current.value?.assetId ?? null, before = artwork;
    artwork = next;
    if (before !== undefined && before !== next) onCountdown();
  });
  const request = async (path, method = "GET", body, signal) => {
    const response = await (access.request ?? fetch)("/authoring/projects/" + access.projectId + path, {
      method, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000), ...(signal ? [signal] : [])]),
      headers: { ...access.headers, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Object.assign(new Error("Unavailable"), { status: response.status });
    return response;
  };
  const get = async path => (await request(path)).json();
  const resolveCheck = createResolveCheck({ projectId: access.projectId,
    request: async (path, method, signal) => (await request(path, method, undefined, signal)).json(),
    canCheck: () => access.role === "producer" && !access.archived,
    canRead: () => ["producer", "editor", "viewer", "researcher"].includes(access.role),
  });
  const canManageMembers = () => signedIn && !sharedCatalog && access.role === "producer" && !access.archived;
  const canManageCatalogMembers = () => signedIn && sharedCatalog && uuid(actorId) && uuid(access.projectId) &&
    access.role === "producer" && !access.archived && !lifetime.signal.aborted;
  const catalogSettings = sharedCatalog ? createCatalogSettingsClient({ projectId: access.projectId, actorId, request: access.request }) : null;
  const catalogMembers = catalogSettings && createCatalogMembers({ client: catalogSettings, projectId: access.projectId,
    actorId, allowed: canManageCatalogMembers, signal: lifetime.signal, recheckAccess: recheckMemberAccess });
  const paidRequests = catalogSettings && createPaidRequests({ client: catalogSettings, projectId: access.projectId, signal: lifetime.signal,
    isProducer: () => access.role === "producer", canRead: () => signedIn && uuid(actorId) && !!access.role });
  const denied = error => error?.status === 401 || error?.status === 403;
  const rosterListeners = new Set();
  const memberFeedbackListeners = new Set();
  let memberAddFeedback = "";
  let memberAddPending = false;
  const emitMemberAdd = () => {
    for (const listener of memberFeedbackListeners) listener(memberAddFeedback, memberAddPending);
  };
  async function members() {
    const roster = await get("/members");
    if (roster?.projectId !== access.projectId || !Array.isArray(roster.members)) throw new Error("Invalid roster");
    return roster.members;
  }

  // The name is explicitly saved, unlike fields that save on blur. Keep the raw input
  // with the project lifetime so the navigation guard can see it even after a role redraw.
  let nameDraft;
  let view = { open: false, section: "general", sub: null };
  const listeners = new Set();
  const emit = patch => {
    if (lifetime.signal.aborted) return;
    view = { ...view, ...patch };
    for (const listener of listeners) listener(view);
  };
  function setAccess({ role, headers, archived = false }) {
    const moved = role !== access.role || archived !== !!access.archived;
    Object.assign(access, { role, headers, archived });
    if (!canManageMembers()) memberAddFeedback = "";
    catalogMembers?.accessChanged();
    void settings.dictionary.setAccess({ role, headers, archived });
    if (moved) { void paidRequests?.refresh(); resolveCheck.accessChanged(); if (view.open) void resolveCheck.open(); emit({}); }
  }
  async function recheckMemberAccess() {
    let fresh;
    try {
      fresh = await get("/access");
      if (!validMember(fresh)) return;
    } catch (error) {
      if (!denied(error)) return;
    }
    if (!lifetime.signal.aborted && (canManageMembers() || canManageCatalogMembers())) {
      const sameActor = fresh && fresh.actorId === actorId;
      setAccess({ role: sameActor ? fresh.role : null, headers: access.headers, archived: sameActor && fresh.archived === true });
    }
  }
  return {
    ...settings,
    resolveCheck,
    quoteTemplateLabel,
    get quoteChoices() { return quoteChoices; },
    get role() { return access.role; },
    get writable() { return access.role === "producer"; },
    get canManageMembers() { return canManageMembers(); },
    get archived() { return access.archived === true; },
    sharedCatalog,
    get canManageCatalogMembers() { return canManageCatalogMembers(); },
    catalogSettings, catalogMembers, paidRequests,
    get nameDraft() { return nameDraft; },
    setNameDraft(value) { nameDraft = value; },
    hasUnsavedName: () => nameDraft !== undefined && nameDraft !== settings.title.state().current?.value,
    /** Archive and Delete, which only the VERA catalog can do. onClosed hears that this person did one. */
    closure: sharedCatalog ? createProjectClosure({ projectId: access.projectId, actorId, request: access.request }) : null,
    onClosed: left => onClosed?.(left),
    /** A live role change keeps the open panel and everything typed in it. */
    setAccess,
    script,
    async transitionCatalog() {
      const document = script?.();
      if (!document || document.projectId !== access.projectId) throw new Error("Missing script");
      const response = await (access.request ?? fetch)("/authoring/projection", {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
        headers: { ...access.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ document, includeTransitionMenu: true }),
      });
      if (!response.ok) throw new Error("Transition availability unavailable");
      const { transitionMenu } = await response.json();
      if (!Array.isArray(transitionMenu?.inMenu) || !Array.isArray(transitionMenu?.outsideMenu)) throw new Error("Invalid transition catalog");
      return [...transitionMenu.inMenu, ...transitionMenu.outsideMenu];
    },
    /** The roster, for Producers only: the server refuses it to everyone else. */
    members,
    async paceSamples() {
      const { projectId, samples } = await get("/presenter-recordings/pace-samples");
      if (projectId !== access.projectId || !Array.isArray(samples) || !samples.every(sample =>
        record(sample) && uuid(sample.takeId) && typeof sample.recordingName === "string" &&
        typeof sample.excerpt === "string" && (sample.shotOn === null || typeof sample.shotOn === "string") &&
        [sample.takeNumber, sample.startMs, sample.durationMs, sample.spokenWords, sample.wordsPerMinute]
          .every(value => Number.isSafeInteger(value) && value >= 0))) throw new Error("Invalid speech samples");
      return samples;
    },
    onRosterChange(listener) { rosterListeners.add(listener); return () => rosterListeners.delete(listener); },
    onMemberAddFeedback(listener) {
      memberFeedbackListeners.add(listener);
      listener(memberAddFeedback, memberAddPending);
      return () => memberFeedbackListeners.delete(listener);
    },
    async runMemberAdd(submit) {
      if (memberAddPending || lifetime.signal.aborted || !canManageMembers()) return;
      memberAddPending = true;
      emitMemberAdd();
      try { await submit(); }
      finally {
        memberAddPending = false;
        emitMemberAdd();
      }
    },
    reportMemberAdd(message) {
      if (lifetime.signal.aborted || !canManageMembers()) return;
      memberAddFeedback = message;
      emitMemberAdd();
    },
    async changeMember(id, role) {
      if (!canManageMembers()) throw new Error("Member management unavailable");
      let ambiguous = false;
      try {
        await request("/members/" + encodeURIComponent(id), "PATCH", { role });
      } catch (error) {
        if (denied(error)) await recheckMemberAccess();
        if (lifetime.signal.aborted || (error?.status < 500 && error.status !== 408)) throw error;
        ambiguous = true;
      }
      if (lifetime.signal.aborted) return;
      // A write can outlive its section. Share its fresh read with whichever roster is open now.
      const pending = members();
      for (const listener of rosterListeners) listener(pending);
      let roster;
      try { roster = await pending; }
      catch (error) {
        if (denied(error)) await recheckMemberAccess();
        if (ambiguous) return "unconfirmed";
      }
      if (!ambiguous) return;
      if (!roster.every(validMember)) return "unconfirmed";
      if ((roster.find(member => member.actorId === id.toLowerCase())?.role ?? null) !== role) return "different";
    },
    /** What builds use now, for cards that can only show it. */
    async inUse() {
      const { projectId, effective } = await get("/settings");
      if (projectId !== access.projectId || !record(effective?.videoFormat) || !record(effective?.narratorVoice)) throw new Error("Invalid settings receipt");
      return { videoFormat: effective.videoFormat, narratorVoice: effective.narratorVoice };
    },
    view: () => view,
    subscribe(listener) { listeners.add(listener); listener(view); return () => listeners.delete(listener); },
    show(section = view.section, sub = null) { void resolveCheck.open(); emit({ open: true, section, sub }); },
    close() { emit({ open: false, sub: null }); },
    dispose() {
      lifetime.abort(); resolveCheck.dispose(); listeners.clear(); rosterListeners.clear(); memberFeedbackListeners.clear();
      for (const setting of Object.values(settings)) setting.dispose();
    },
  };
}
