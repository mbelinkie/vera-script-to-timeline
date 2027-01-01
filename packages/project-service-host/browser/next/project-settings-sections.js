import { resolveStatusText } from "./resolve-check.js";
import { debt, condition } from "./unavailable-control.js";
import { mountPresenterImage } from "./presenter-image-settings.js";
// The six sections of the approved r7 Project settings panel. Wired cards save through
// project-settings.js; a control with no data behind it goes through unwired().
import { graphicBackgroundKind } from "./project-settings.js";
import { mountAppearanceCard } from "./highlight-appearance-settings.js";
import { mountCountdownRow } from "./countdown-settings.js";
import { mountImageBackgroundCard } from "./image-background-settings.js";
import { mountSpellcheckSettings } from "./spellcheck-settings.js";
import { catalogNameLimit, defaultQuoteTemplate, lowAudioLabel, motionLabel, onOffLabel, paceInUse, paceLabel, paceLimits,
  stillLabel, titleLabel, unavailableQuoteTemplate } from "./project-settings.js";
import { canEditAuthoring } from "./authoring-role.js";
import { runtimeParts } from "./footer.js";
import { assignableCatalogRoles, invitationName, membershipRoleLabel, toAuthoringMember } from "./catalog-members.js";
import { mountCatalogOwnership } from "./catalog-ownership.js";
import { mountCatalogJoinPolicy } from "./catalog-join-policy.js";
import { catalogPaidServicesReader, mountCatalogMonthlyLimit, mountCatalogServicePolicy,
  mountCatalogSourceCaptions } from "./catalog-paid-settings.js";
import { mountPaidWork } from "./paid-work.js";
import { mountCatalogDescription } from "./catalog-description.js";
import { mountCatalogKeywords } from "./catalog-keywords.js";
import { mountCatalogRightsBasis } from "./catalog-rights-basis.js";
import { mountClosureButton } from "./project-closure.js";
import { transitionDefaults, validTransitionDuration } from "./project-settings.js";
import { crossDissolve, effectForMenuId, edgeWipe, startingFrames, swish, transitionUseLines } from "./z74-transition-model.js";
import { z20Blocks } from "./z20-model.js";
import { createMemberControls, memberCodeNote } from "../member-controls.js";
import { button, card, cardHead, cardTitle, mountSetting, note, typedField, unwired } from "./settings-dom.js";

export const sections = [
  { id: "members", label: "Members", access: "View: everyone · Manage: Producers" },
  { id: "general", label: "General", access: "Name, description, rights, archive" },
  { id: "paid", label: "Paid services", access: "Who may spend, monthly limit",
    subs: [["svc-asr", "Online transcription"], ["svc-mt", "Online translation"], ["svc-tts", "Narration voices"],
      ["limit", "Monthly limit"], ["transcripts", "Transcripts"]] },
  { id: "script", label: "Research & script", access: "Timing on each setting",
    subs: [["keywords", "Keywords"], ["presenter", "Presenter image"], ["jumpcuts", "Allow jump cuts"],
      ["pace", "Narration pace"], ["cutwarn", "B-roll cut warnings", true], ["spellcheck", "Spell check"]] },
  { id: "video", label: "Video & audio", access: "Applies from the next build",
    subs: [["fmt", "Video format"], ["voice", "Narrator voice"], ["trlist", "Transitions"], ["trans", "Default transitions"],
      ["tpl", "Graphics templates"], ["wot", "Wall of Text countdown"], ["images", "Images"], ["bars", "Hide black bars"],
      ["grade", "Grade and framing", true], ["color", "Color conversion", true], ["audio-low", "Low audio level"]] },
  { id: "delivery", label: "Delivery", access: "Drive uploads, render presets",
    subs: [["drive", "Drive uploads"], ["presets", "Render presets"]] },
];

const heading = (h, title, about) => h("div", "ps-heading", null, h("span", "ps-section", null, title), h("span", "ps-about", null, about));
const later = h => h("span", "ps-later", null, "Later");
const select = (h, options, attrs = {}) => h("select", "ps-select", attrs,
  options.map(option => h("option", "", null, option)));
const field = (h, label, control) => h("label", "ps-field", null, h("span", "ps-label", null, label), control);
const when = (h, text) => h("div", "ps-when", null, h("span", "ps-when-label", null, "When it applies"), h("span", "ps-when-text", null, text));
const number = (h, attrs) => h("input", "ps-number", { type: "number", ...attrs });

function general({ h, add, settings, readOnly, askClosure, drafts }) {
  add(heading(h, "General", "Name, description, rights basis, archiving and deleting."));
  const input = h("input", "ps-text", { type: "text", "data-ps-name": "1", maxlength: String(settings.sharedCatalog ? catalogNameLimit : 300) });
  const save = button(h, "Save name", " ps-btn-gold", { "data-ps-name-save": "1" });
  const cancel = button(h, "Cancel", "", { "data-ps-name-cancel": "1" });
  const actions = h("div", "ps-actions", null, save, cancel);
  const row = card(h, "name", h("label", "ps-field ps-field-title", null, cardTitle(h, "Project name"), input),
    note(h, "One name, shown in Research, in Authoring and on the home page."));
  add(row);
  const canRename = settings.writable && !settings.archived;
  const dirty = () => canRename && settings.hasUnsavedName();
  const drawActions = () => {
    if (!dirty()) actions.remove(); else if (!actions.parentNode) row.insertBefore(actions, row.children[2] ?? null);
  };
  const setting = mountSetting(row, settings.title, { key: "name", label: titleLabel,
    draw(_s, enabled, value) {
      // Newer typing outlives a retry of the earlier name.
      // A closed project cannot accept the draft. Keep it selectable for the person
      // who dismissed the navigation warning, without restoring write controls.
      const retained = settings.archived && settings.hasUnsavedName();
      const text = (canRename || retained ? settings.nameDraft : undefined) ?? value ?? "";
      if (input.value !== text) input.value = text;
      input.readOnly = retained;
      input.disabled = !retained && (!canRename || !enabled);
      drawActions();
    } });
  const commit = () => {
    if (!canRename) return;
    const name = input.value.trim();
    if (!name) { setting.invalid("Enter a name for the project.", input); input.focus(); return; }
    settings.setNameDraft(undefined);
    settings.title.edit(name);
    // An unchanged name writes nothing, so redraw the field and buttons here.
    void settings.title.save();
    input.value = name;
    drawActions();
  };
  input.addEventListener("input", () => { if (canRename) { settings.setNameDraft(input.value); setting.invalid(""); drawActions(); } });
  input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); commit(); } });
  save.addEventListener("click", commit);
  cancel.addEventListener("click", () => {
    settings.setNameDraft(undefined); setting.invalid("");
    input.value = settings.title.state().current?.value ?? "";
    drawActions(); input.focus();
  });
  void settings.title.open();

  const releaseDescription = mountCatalogDescription({ h, add, settings, readOnly, drafts });
  const releaseRightsBasis = mountCatalogRightsBasis({ h, add, settings, readOnly, drafts });
  // Only the VERA catalog can archive or delete a project (Research #286).
  const closure = settings.closure;
  const archive = add(card(h, "archive", cardTitle(h, "Archive"),
    note(h, "Archiving makes the project read-only in Research and Authoring for everyone and takes it off the main list on the home page. Any Producer can bring it back."),
    !closure && !readOnly && unwired(button(h, "Archive project…", " ps-start"), false, condition("settings.project.archive.no-catalog"))));
  const remove = add(card(h, "delete", cardTitle(h, "Delete project"),
    note(h, "Deleting is permanent. It closes the project for everyone and can’t be undone."),
    !closure && !readOnly && unwired(button(h, "Delete project…", " ps-btn-danger ps-start"), false, condition("settings.project.delete.no-catalog"))));
  for (const row of [archive, remove]) row.setAttribute("data-audit-controller", String(!!closure));
  if (closure) for (const [kind, row] of [["archive", archive], ["delete", remove]])
    mountClosureButton(h, row, { kind, closure, writable: !readOnly, archived: settings.archived, ask: askClosure });
  return () => { setting.release(); releaseDescription?.(); releaseRightsBasis?.(); };
}

const policies = ["Off", "Approval required", "Producers", "Producers and Editors", "Everyone except Viewers"];
function paid(context) {
  const { h, add, readOnly, settings } = context;
  const release = [];
  // Requests, approvals, figures and one source's job, where the shared catalog holds them (Research #334).
  const top = h("div", "ps-paid-part"), source = h("div", "ps-paid-part"), places = {};
  let work;
  context = { ...context, onSaved: () => work?.changed() };
  const readServices = catalogPaidServicesReader(settings.catalogSettings);
  add(heading(h, "Paid services", "What this project may spend money on, and who can."));
  add(note(h, "Free tools on each person’s computer always come first and need no permission. Each paid service has its own permission, and nothing is charged until someone sees the estimate and starts a job."));
  if (settings.catalogSettings) add(top);
  const service = (sub, name, about, policy, meaning, key) => {
    const who = select(h, policies, { "aria-label": "Who can start a job: " + name });
    who.selectedIndex = policy;
    const live = key && settings.catalogSettings;
    who.setAttribute("data-catalog-control", sub);
    const explanation = note(h, meaning, " ps-light");
    const row = add(card(h, sub, cardHead(h, name), note(h, about),
      h("label", "ps-row", null, h("span", "ps-label", null, "Who can start a job"), live ? who : unwired(who, readOnly, { "svc-asr": condition("settings.catalog.paid-transcription.no-client"), "svc-mt": condition("settings.catalog.paid-translation.no-client"), "svc-tts": debt("settings.paid.narration") }[sub])), explanation));
    row.setAttribute("data-audit-catalog-client", String(!!settings.catalogSettings));
    if (live) {
      const place = places[key] = { head: row.querySelector(".ps-head"), spent: h("span", "ps-figure"), provider: h("div", "ps-paid-part"), you: note(h, "") };
      place.you.hidden = true;
      explanation.after(place.you);
      row.querySelector("label").before(place.provider);
    }
    if (live) release.push(mountCatalogServicePolicy(context, row, { service: key, field: who, meaning: explanation, readServices }));
  };
  const approval = "Approval required: each job needs a Producer’s approval. Anyone except Viewers asks from the source, one job at a time, and sees the estimate first.";
  service("svc-asr", "Online transcription", "For sources with no captions in a language the free local transcriber can’t read, or when it’s too slow.", 1, approval, "transcription");
  service("svc-mt", "Online translation", "For language pairs no free local pack covers.", 1, approval, "translation");
  service("svc-tts", "Narration voices", "Natural paid voices for the temporary narration. A free basic voice on this computer comes later.", 3,
    "Producers and Editors start jobs after seeing the estimate. Anyone else except Viewers can ask a Producer to approve one job.");
  const capped = h("input", "", { type: "radio", name: "ps-limit", "data-catalog-control": "monthly-limit" });
  const uncapped = h("input", "", { type: "radio", name: "ps-limit", checked: true, "data-catalog-control": "no-limit" });
  const amount = h("input", "ps-number ps-dollars", {
    type: "text", inputmode: "decimal", disabled: true, "aria-label": "Monthly limit in dollars",
  });
  const summary = h("span", "ps-about ps-light", null, "No monthly limit is set.");
  const limit = (label, input) => h("label", "ps-limit", null,
    settings.catalogSettings ? input : unwired(input, readOnly, input === capped ? condition("settings.catalog.monthly-limit.no-client") : condition("settings.catalog.no-limit.no-client")), label);
  const limitCard = add(card(h, "limit", cardTitle(h, "Monthly limit"),
    note(h, "One limit for the whole project, across all three services. Running, queued and approved jobs hold their amount, so two people can’t both use the same dollars. At the limit, paid work pauses and VERA uses the free route wherever one exists; transcripts, translations and narration already made stay available."),
    h("div", "ps-limits", { role: "radiogroup", "aria-label": "Monthly limit" }, limit("No limit", uncapped), limit("Limit to", capped),
      h("span", "ps-amount", null, h("span", "ps-dollar", null, "$"), amount, note(h, "a month"))),
    summary));
  const spend = h("div", "ps-paid-part"), warn = h("div", "ps-paid-part");
  if (settings.catalogSettings) { summary.before(spend); summary.after(warn); }
  limitCard.setAttribute("data-audit-catalog-client", String(!!settings.catalogSettings));
  if (settings.catalogSettings) release.push(mountCatalogMonthlyLimit(context, limitCard, { capped, uncapped, amount, summary, readServices }));
  const captions = h("input", "ps-flush", {
    type: "checkbox", checked: !settings.catalogSettings, "data-catalog-control": "source-captions",
  });
  const transcripts = add(card(h, "transcripts", cardTitle(h, "Transcripts"), note(h, "The order VERA tries for every source:"),
    h("span", "ps-order", null, "Captions that come with the source → free transcription on this computer → paid online (if allowed above)"),
    h("label", "ps-choice", null, settings.catalogSettings ? captions :
      unwired(captions, readOnly, condition("settings.catalog.source-captions.no-client")), "Prefer captions that come with the source"),
    note(h, "When a source comes with captions, VERA reads them first.")));
  transcripts.setAttribute("data-audit-catalog-client", String(!!settings.catalogSettings));
  if (settings.catalogSettings) release.push(mountCatalogSourceCaptions(context, transcripts, captions));
  if (settings.catalogSettings) {
    // Not one of r7's cards: r7 puts this on the source's own screen, which is in Research. Last, so every approved card keeps its place.
    add(source);
    work = mountPaidWork(context, { readServices, top, services: places, limit: { spend, words: summary, warn }, source });
    release.push(work.release);
  }
  return keep => { for (const dispose of release) dispose(keep); };
}

const minutes = seconds => { const s = Math.round(seconds); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
export function paceNow(document, pace, localFiles) {
  if (!document || !pace) return "";
  const { words, seconds, untimed } = runtimeParts(document, localFiles);
  return words + (words === 1 ? " spoken word ÷ " : " spoken words ÷ ") + pace.wpm + " wpm = " + minutes(words * 60 / pace.wpm) + " of narration. Visual-only rows add " +
    minutes(seconds) + "." + (untimed ? " " + (untimed === 1 ? "1 visual-only row has no set length and adds" :
      untimed + " visual-only rows have no set length and add") + " nothing until timed." : "") +
    " Visuals over narration add no time; stage directions aren’t counted.";
}

// The design's own neutral silhouettes. Set here because region CSS may not hold addresses.
const silhouettes = {
  Wide: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22%20height%3D%2290%22%20fill%3D%22%232b3038%22%2F%3E%3Cpath%20d%3D%22M0%2071h160%22%20stroke%3D%22%233f4650%22%20stroke-width%3D%222%22%2F%3E%3Cpath%20d%3D%22M9%209h13M9%209v11M151%209h-13M151%209v11M9%2081h13M151%2081h-13%22%20stroke%3D%22%234b525c%22%20stroke-width%3D%222%22%20fill%3D%22none%22%2F%3E%3Ccircle%20cx%3D%2280%22%20cy%3D%2233%22%20r%3D%229%22%20fill%3D%22%23626b78%22%2F%3E%3Cpath%20d%3D%22M63%2090c0-12%207.6-19%2017-19s17%207%2017%2019z%22%20fill%3D%22%23626b78%22%2F%3E%3C%2Fsvg%3E",
  Tight: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20160%2090%22%3E%3Crect%20width%3D%22160%22%20height%3D%2290%22%20fill%3D%22%232b3038%22%2F%3E%3Ccircle%20cx%3D%2280%22%20cy%3D%2229%22%20r%3D%2224%22%20fill%3D%22%23626b78%22%2F%3E%3Cpath%20d%3D%22M26%2090c0-23%2024-35%2054-35s54%2012%2054%2035z%22%20fill%3D%22%23626b78%22%2F%3E%3C%2Fsvg%3E",
};

function script({ h, add, settings, readOnly, drafts, parent }) {
  let live = true;
  add(heading(h, "Research & script", "What people see while they research and write. Each setting says when a change shows up."));
  const keywords = add(card(h, "keywords", cardHead(h, "Keywords"),
    note(h, "VERA marks these words in transcripts in Research, so the team can focus on what matters. They aren’t Labels: Labels are what people put on Library items. Matching ignores capitals and finds whole words and phrases; a phrase set to one language only matches transcripts in that language."),
    when(h, "Marks Research transcripts after it’s saved. Match counts update in the background.")));
  const releaseKeywords = mountCatalogKeywords(keywords, { h, settings, readOnly });
  const frame = name => {
    const picture = h("div", "ps-silhouette", { role: "img", "aria-label": "No presenter image. Neutral " + name + " silhouette." });
    picture.style.backgroundImage = 'url("' + silhouettes[name] + '")';
    return h("div", "ps-crop", null, h("span", "ps-label", null, name), picture);
  };
  const crops = h("div", "ps-crops", null, frame("Wide"), frame("Tight"));
  const photo = note(h, "The previews show neutral silhouettes until you add a photo.");
  crops.style.visibility = photo.style.visibility = "hidden";
  const presenter = add(card(h, "presenter", cardTitle(h, "Presenter image"),
    note(h, "One photo of the presenter."),
    when(h, "Updates the Wide and Tight previews when saved."),
    crops, photo));
  const releasePresenter = mountPresenterImage({ h, row: presenter, settings, readOnly, crops, emptyNote: photo });

  // Not in r7. Presenter takes (#90) will read it.
  const jumpCuts = h("input", "", { type: "checkbox", "data-ps-jump-cuts": "1" });
  const jumpCutsRow = card(h, "jumpcuts", h("div", "ps-head", null, h("label", "ps-choice ps-title", null, jumpCuts, "Allow jump cuts")),
    note(h, "A jump cut joins two takes of the presenter on camera with the same framing. While this is off, VERA will flag jump cuts and suggest ways to avoid them. Turning it on stops only those flags and suggestions: every cut is still listed. Off by default."),
    when(h, "When you choose presenter takes, once they arrive in VERA. It never changes the script or the built video."));
  add(jumpCutsRow);
  jumpCuts.addEventListener("change", () => { settings.jumpCuts.edit(jumpCuts.checked); void settings.jumpCuts.save(); });
  const jumpCutsSetting = mountSetting(jumpCutsRow, settings.jumpCuts, { key: "jumpcuts", title: "Allow jump cuts", label: onOffLabel,
    isDefault: value => value === false,
    draw(_s, enabled, value) { jumpCuts.checked = value === true; jumpCuts.disabled = !enabled; } });
  void settings.jumpCuts.open();

  const inUse = h("div", "ps-in-use", { role: "status", "data-r34pace-inuse": "1" });
  const manual = h("input", "", { type: "radio", name: "ps-pace", "data-r34pace-mode": "manual" });
  const wpm = number(h, { "data-r34pace-wpm": "1", min: String(paceLimits.low), max: String(paceLimits.high), step: "1",
    "aria-label": "Manual narration pace, words per minute", placeholder: "e.g. 150" });
  const footage = h("input", "", { type: "radio", name: "ps-pace", "data-r34pace-mode": "footage" });
  const sampleChoice = select(h, [], { "data-r34pace-sample": "1" });
  const sampleField = field(h, "Timed speech sample", sampleChoice);
  const excerpt = h("span", "ps-sample-excerpt");
  const facts = note(h, "");
  const sampleDetails = h("div", "ps-sample-details", { "data-r34sample": "1" }, excerpt, facts);
  const measure = button(h, "Measure pace from this sample", "", { "data-r34pace-measure": "1" });
  const use = button(h, "", " ps-btn-use", { "data-r34pace-use": "1" });
  const measured = h("strong"), sum = note(h, ""), applied = h("span", "ps-check", null, "In use");
  const result = h("div", "ps-actions ps-wrap", { "data-r34pace-result": "1", role: "status" }, measured, sum, use, applied);
  const sampleStatus = h("span", "ps-note", { role: "status" });
  const samplesPanel = h("div", "ps-pace-samples", { "data-r34pace-foot": "1", hidden: true },
    sampleStatus, sampleField, sampleDetails, measure, result,
    note(h, "Until a measured pace is in use, the manual pace applies. Samples are timed transcripts of the narrator’s own speech; bracketed directions are not counted."));
  const now = h("span", "ps-now-text", { "data-r34pace-now": "1" });
  const row = card(h, "pace",
    h("div", "ps-tight", null, cardTitle(h, "Narration pace"), note(h, "Used to estimate runtime from spoken words. The estimate shows in the Authoring footer."),
      when(h, "Updates the script’s runtime estimate when it’s saved.")),
    inUse,
    h("fieldset", "ps-fieldset", null, h("legend", "ps-caps ps-legend", null, "Pace source"),
      h("label", "ps-choice ps-wrap", null, manual, "Manual pace", wpm, h("span", "ps-unit", null, "words per minute")),
      h("label", "ps-choice", null, footage, "Calculate from footage")),
    samplesPanel,
    h("div", "ps-now", null, h("span", "ps-caps", null, "This project now"), now));
  add(row);
  const saveManual = (value, source = current?.source) => {
    if (!current) return;
    settings.pace.edit({ ...current, source, manualWordsPerMinute: value });
    void settings.pace.save();
  };
  const typed = typedField(wpm, { drafts, key: "pace", save: saveManual, invalid: (...args) => setting.invalid(...args),
    parse: input => /^\d+$/u.test(input.value) && Number(input.value) >= paceLimits.low && Number(input.value) <= paceLimits.high
      ? { value: Number(input.value) } : { error: "Enter a whole number from 60 to 260 words per minute." } });
  let browsing, samples, loading = false, unread = false, previewId, current, canUse, conflicted = false;
  const sampleName = sample => sample.recordingName + " · Take " + sample.takeNumber;
  const sampleNames = new Map();
  function selectSavedSample() {
    const id = current?.measured?.sampleMediaReferenceId;
    if (sampleNames.has(id)) sampleChoice.value = id;
  }
  const selectedSample = () => samples?.find(sample => sample.takeId === sampleChoice.value);
  function drawSample() {
    const sample = selectedSample(), activeId = current?.source === "measured" && current.measured.sampleMediaReferenceId;
    const isActive = !!sample && activeId === sample.takeId;
    const showResult = sample && (isActive || previewId === sample.takeId);
    const usable = sample && sample.wordsPerMinute >= paceLimits.low && sample.wordsPerMinute <= paceLimits.high;
    sampleStatus.textContent = loading ? "Loading timed speech samples…" : unread ? "Could not load timed speech samples." :
      !samples?.length ? "No timed speech samples are available for this project." :
      activeId && !samples.some(item => item.takeId === activeId) ? "The saved speech sample is unavailable." : "";
    sampleStatus.hidden = !sampleStatus.textContent;
    sampleField.hidden = !samples?.length;
    sampleChoice.disabled = !canUse;
    sampleDetails.hidden = !sample;
    measure.hidden = !sample || !!showResult || readOnly;
    measure.disabled = !canUse;
    result.hidden = !showResult;
    if (!sample) return;
    excerpt.textContent = sample.excerpt ? "“" + sample.excerpt + "”" : "";
    const length = sample.durationMs < 1000 ? sample.durationMs / 1000 + " s" : minutes(sample.durationMs / 1000);
    facts.textContent = [sampleNames.get(sample.takeId), sample.shotOn, length + " long",
      sample.spokenWords + (sample.spokenWords === 1 ? " spoken word" : " spoken words")].filter(Boolean).join(" · ");
    const measurement = isActive ? current.measured : sample;
    measured.textContent = "Measured: " + measurement.wordsPerMinute + " wpm";
    sum.textContent = measurement.spokenWords + (measurement.spokenWords === 1 ? " word ÷ " : " words ÷ ") +
      (measurement.durationMs / 60_000).toFixed(measurement.durationMs < 6000 ? 4 : 2) + " min" +
      (!isActive && !usable ? " · Enter a pace from 60 to 260 words per minute." : "");
    use.textContent = "Use " + measurement.wordsPerMinute + " wpm";
    use.hidden = readOnly || isActive || !usable;
    use.disabled = !canUse;
    applied.hidden = !isActive;
  }
  function loadSamples() {
    if (samples || loading) return;
    loading = true;
    unread = false;
    settings.paceSamples().then(list => {
      if (!live) return;
      samples = list;
      const counts = new Map();
      for (const sample of list) {
        const name = sampleName(sample);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      sampleChoice.replaceChildren(...list.map(sample => {
        const name = sampleName(sample);
        const label = counts.get(name) > 1 ? name + " · " + sample.startMs / 1000 + " s" : name;
        sampleNames.set(sample.takeId, label);
        return h("option", "", { value: sample.takeId }, label);
      }));
      selectSavedSample();
    }).catch(() => { unread = true; }).finally(() => {
      loading = false;
      if (live) drawSample();
    });
  }
  function drawPaceSource() {
    const fromFootage = browsing ?? (current?.source === "measured");
    footage.checked = fromFootage;
    manual.checked = !!current && !fromFootage;
    samplesPanel.hidden = !fromFootage;
    if (fromFootage && !unread) loadSamples();
    drawSample();
  }
  manual.addEventListener("change", () => {
    if (!manual.checked || !current) return;
    browsing = false;
    saveManual(current.manualWordsPerMinute, "manual");
    drawPaceSource();
  });
  footage.addEventListener("change", () => {
    browsing = true;
    unread = false;
    drawPaceSource();
  });
  sampleChoice.addEventListener("change", () => { previewId = undefined; drawSample(); });
  measure.addEventListener("click", () => {
    previewId = selectedSample()?.takeId;
    drawSample();
    (use.hidden ? sampleChoice : use).focus();
  });
  use.addEventListener("click", () => {
    const sample = selectedSample();
    if (!canUse || !sample || sample.takeId !== previewId) return;
    const { takeId, spokenWords, durationMs, wordsPerMinute } = sample;
    settings.pace.edit({ source: "measured", manualWordsPerMinute: current.manualWordsPerMinute,
      measured: { sampleMediaReferenceId: takeId, spokenWords, durationMs, wordsPerMinute } });
    void settings.pace.save();
  });
  const setting = mountSetting(row, settings.pace, { key: "pace", label: paceLabel,
    draw(s, enabled, value) {
      current = s.current?.value;
      canUse = enabled;
      if (s.phase === "conflict" || (conflicted && s.phase === "ready")) {
        browsing = undefined;
        previewId = undefined;
        selectSavedSample();
      } else if (current && browsing === (current.source === "measured")) {
        browsing = undefined;
      }
      if (s.phase === "conflict" || s.phase === "ready") conflicted = s.phase === "conflict";
      const pace = paceInUse(current ?? null);
      inUse.textContent = pace ? "Pace in use: " + pace.wpm + " wpm · " + pace.source : "";
      inUse.hidden = !pace;
      now.textContent = paceNow(settings.script?.(), pace, settings.localFiles?.());
      typed.draw(value ? String(value.manualWordsPerMinute) : "", s.writable);
      manual.disabled = wpm.disabled = footage.disabled = !enabled;
      drawPaceSource();
    } });
  void settings.pace.open();

  const frames = value => number(h, { value, disabled: true });
  add(card(h, "cutwarn", h("div", "ps-head", null, cardTitle(h, "B-roll cut warnings"), later(h)),
    note(h, "Will warn when a chosen B-roll range comes close to a cut inside its source clip, and can slide the range clear of the cut."),
    h("label", "ps-choice ps-wrap ps-muted", null, "Warn within", frames("12"), "frames of a cut"),
    h("label", "ps-choice ps-wrap ps-muted", null, h("input", "", { type: "checkbox", disabled: true }),
      "Slide the range automatically when it’s within", frames("3"), "frames")));
  const releaseSpellcheck = mountSpellcheckSettings(parent, settings.dictionary);
  return keep => {
    live = false;
    releaseKeywords?.();
    releasePresenter();
    typed.release(keep);
    setting.release();
    jumpCutsSetting.release();
    releaseSpellcheck();
  };
}

const rates = { "23.976": "23.976 fps (default)", "25": "25 fps", "29.97": "29.97 fps", "30": "30 fps" };
const resolutions = { "1920x1080": "1920 × 1080 (default)", "3840x2160": "3840 × 2160" };
const voices = { "inworld-arthur-tts-2-en-us-v1": "Arthur (default)" };
function resolveRow(h, settings, readOnly, id, releases) {
  const line = h("span", "ps-resolve-line", { "data-res-line": "1", role: "status" });
  const detail = h("span", "ps-resolve-detail", { role: "status" });
  const check = !readOnly && !settings.archived && button(h, "Check Resolve again", " ps-btn-small", { "data-res-check": id });
  const row = h("div", "ps-resolve", { "data-res-status": id }, line, detail, check);
  check && check.addEventListener("click", () => void settings.resolveCheck.check());
  releases.push(settings.resolveCheck.subscribe(({ attempt, loading, pending, error }) => {
    const status = resolveStatusText(attempt);
    const warning = !!error || status.warning;
    row.toggleAttribute("data-res-offline", warning);
    line.textContent = error || (loading ? "Reading previous Resolve check…" : pending ? "Checking Resolve…" : status.title);
    detail.textContent = error || pending ? (attempt ? "Previous result: " + status.title + (status.detail ? " · " + status.detail : "") : "") : status.detail;
    detail.hidden = !detail.textContent;
    if (check) {
      // Keep focus on the same button; the project controller rejects duplicate clicks.
      check.setAttribute("aria-disabled", String(pending || loading));
      check.textContent = pending ? "Checking Resolve…" : "Check Resolve again";
    }
  }));
  return row;
}
function video({ h, add, settings, readOnly, parent, drafts }) {
  let live = true;
  const releases = [];
  add(heading(h, "Video & audio", "How the built video looks and sounds in DaVinci Resolve. Nothing here changes the script."));
  add(h("div", "ps-scope", null, h("span", "ps-caps", null, "Applies from the next build"),
    h("span", "ps-about ps-bright", null, "The next build and later use these settings. Earlier builds keep the settings they were built with.")));
  const fps = select(h, Object.values(rates)), size = select(h, Object.values(resolutions)), sound = select(h, ["48 kHz"]);
  const voice = select(h, Object.values(voices), { "aria-label": "Narrator voice", class: "ps-select ps-voice" });
  const quoteChoice = select(h, [], { class: "ps-select ps-start", disabled: true });
  for (const [control, identity] of [[fps, debt("settings.video.frame-rate")], [size, debt("settings.video.resolution")], [sound, debt("settings.video.sample-rate")], [voice, debt("settings.voice.choose")]]) { unwired(control, readOnly, identity); control.selectedIndex = -1; }
  add(card(h, "fmt", cardHead(h, "Video format"),
    h("div", "ps-formats", null, field(h, "Frame rate", fps), field(h, "Resolution", size), field(h, "Audio sample rate", sound)),
    note(h, "Timelines already built keep their format.")));
  add(card(h, "voice", cardHead(h, "Narrator voice"),
    note(h, "A temporary voice reads the narration until the real voice-over is recorded. Choosing a voice costs nothing: narration is voiced when someone builds, Build shows the estimate first, and rows already voiced are reused while their text is unchanged."),
    h("div", "ps-actions ps-wrap", null, voice, unwired(button(h, "▶ Play sample"), false, debt("settings.voice.sample")))));
  settings.inUse().then(({ videoFormat, narratorVoice }) => {
    if (!live) return;
    fps.selectedIndex = Object.keys(rates).indexOf(videoFormat.frameRate);
    size.selectedIndex = Object.keys(resolutions).indexOf(videoFormat.resolution);
    sound.selectedIndex = videoFormat.audioSampleRateHz === 48000 ? 0 : -1;
    voice.selectedIndex = Object.keys(voices).indexOf(narratorVoice.profileId);
  }).catch(() => { /* The choices stay blank; an unread value is never shown as the default. */ });

  const offered = () => h("span", "ps-offered", null, "In Authoring, this changes what’s offered as soon as it’s saved. The video uses it from the next build.");
  const transitionList = h("div", "ps-stack");
  const defaultList = h("div", "ps-cuts");
  const transitionRow = add(card(h, "trlist", cardHead(h, "Transitions"), offered(),
    note(h, "The short list this project uses, chosen from what DaVinci Resolve reports. Only effects VERA has tested in Resolve can be added. When someone applies a transition to a cut in the script, they choose from this list. Each has a starting duration."),
    resolveRow(h, settings, readOnly, "tr", releases), transitionList));
  add(card(h, "trans", cardHead(h, "Default transitions"), offered(),
    note(h, "Every new cut starts as Cut. Applying a transition offers the default for that kind of cut. Changing a starting duration here affects future choices, not existing occurrences."),
    defaultList));
  let catalog = [], transitionSetting, removing;
  const controller = settings.transitions;
  const nameOf = id => effectForMenuId(id) ?? id;
  const drawTransitions = (_state, enabled, value) => {
    enabled = enabled && _state.phase === "ready" && !readOnly && settings.writable && !settings.archived;
    transitionList.replaceChildren(); defaultList.replaceChildren();
    if (!value) { transitionList.append(note(h, "Reading project transitions…")); return; }
    const change = edit => {
      if (!enabled || !settings.writable || settings.archived || controller.state().phase !== "ready") return;
      const next = structuredClone(value); edit(next); removing = undefined;
      transitionSetting?.invalid("");
      controller.edit(next); void controller.save();
    };
    const usesOf = id => {
      const script = settings.script?.();
      if (!script) return null;
      return transitionUseLines(script, id, new Map(z20Blocks(script).map(block => [block.id, block.name])));
    };
    const removeEntry = index => change(next => { next.entries.splice(index, 1); });
    const action = (label, fn, disabled, accessible = label) => {
      const el = button(h, label, " ps-btn-small", { disabled: !enabled || disabled, "aria-label": accessible });
      el.addEventListener("click", fn); return el;
    };
    for (const [index, entry] of value.entries.entries()) {
      const duration = number(h, { min: "2", step: "2", value: String(entry.startingDurationFrames),
        disabled: !enabled || entry.id === edgeWipe, "aria-label": nameOf(entry.id) + " starting duration in frames" });
      duration.addEventListener("change", () => {
        if (!validTransitionDuration(duration.valueAsNumber)) {
          transitionSetting?.invalid("Enter a positive even number of frames.", duration); return;
        }
        change(next => { next.entries[index].startingDurationFrames = duration.valueAsNumber; });
      });
      const used = transitionDefaults.filter(([key]) => value.defaults[key] === entry.id);
      const move = delta => change(next => { [next.entries[index], next.entries[index + delta]] = [next.entries[index + delta], next.entries[index]]; });
      transitionList.append(h("div", "ps-actions ps-wrap", null, h("span", "ps-option-name", null, nameOf(entry.id)),
        duration, h("span", "ps-frames", null, "frames"),
        action("↑", () => move(-1), index === 0, "Move " + nameOf(entry.id) + " up"),
        action("↓", () => move(1), index === value.entries.length - 1, "Move " + nameOf(entry.id) + " down"),
        action("Remove", () => {
          // S18 4a: only an effect that is in use, or whose uses can't be read, asks first.
          if (usesOf(entry.id)?.length === 0) { removeEntry(index); return; }
          removing = entry.id; drawTransitions(_state, enabled, value);
          transitionList.querySelector("[data-ps-remove-ask] button")?.focus();
        }, used.length > 0, "Remove " + nameOf(entry.id))));
      if (removing === entry.id) {
        const uses = usesOf(entry.id), name = nameOf(entry.id), wipe = entry.id === edgeWipe && uses?.length !== 0;
        const places = uses && uses.length + (uses.length === 1 ? " divider" : " dividers");
        const cancel = () => {
          removing = undefined; drawTransitions(_state, enabled, value);
          transitionList.querySelector(`[aria-label="Remove ${name}"]`)?.focus();
        };
        const remove = action("Remove from list", () => removeEntry(index), used.length > 0);
        remove.classList.add("ps-btn-gold");
        transitionList.append(h("div", "ps-remove" + (wipe ? " ps-remove-refused" : ""), { role: "alert", "data-ps-remove-ask": entry.id },
          h("span", "ps-remove-head", null, uses ? name + " is used at " + places + ". " +
            (wipe ? "VERA can’t keep it exactly." : uses.length === 1 ? "It stays exactly as set." : "Each stays exactly as set.") :
            "VERA can’t read where " + name + " is used."),
          (uses ?? []).map(use => h("span", "ps-remove-use", null, "· " + use)),
          h("span", "ps-remove-note", null, wipe ?
            "There’s no proof that an Edge Wipe and its angle survive a timeline update. Change " +
              (uses?.length === 1 ? "that divider" : "those dividers") + " to Cut first, or keep Edge Wipe in the list." :
            "Existing uses keep their own settings. New dividers can’t choose it."),
          h("div", "ps-actions ps-wrap", null, !wipe && remove, action(wipe ? "Keep Edge Wipe in the list" : "Cancel", cancel, false))));
      }
      if (used.length) transitionList.append(note(h, "Clear the default for " + used.map(([, label]) => label).join(", ") + " before removing this effect."));
    }
    transitionList.append(note(h, "Removing an effect from the list leaves saved occurrences unchanged. Remove a transition at its divider to change that cut."));
    for (const entry of catalog.filter(entry => !value.entries.some(saved => saved.id === entry.id))) {
      // Every project starts with Cross Dissolve, so whoever removed it can always put it back.
      // Swish, like it, is decided at each cut and again by the Build, not by a Resolve target here.
      const addable = entry.id === crossDissolve || entry.id === swish || entry.availability?.available;
      transitionList.append(action("Add " + nameOf(entry.id), () => change(next => {
        next.entries.push({ id: entry.id, startingDurationFrames: startingFrames(entry.id) });
      }), !addable));
      if (!addable) transitionList.append(note(h, entry.availability?.reason ?? "Not available."));
    }
    for (const [key, label] of transitionDefaults) {
      const chooser = h("select", "ps-select", { disabled: !enabled, "aria-label": "Default transition, " + label },
        h("option", "", { value: "" }, "No default"),
        value.entries.map(entry => h("option", "", { value: entry.id }, nameOf(entry.id))));
      chooser.value = value.defaults[key] ?? "";
      chooser.addEventListener("change", () => change(next => { next.defaults[key] = chooser.value || null; }));
      const entry = value.entries.find(entry => entry.id === value.defaults[key]);
      defaultList.append(h("div", "ps-cut", null, h("span", "ps-option-name", null, label), chooser,
        h("span", "ps-frames", null, entry ? entry.startingDurationFrames + " frames" : "—")));
    }
    defaultList.append(action("Apply to all three", () => change(next => {
      for (const [key] of transitionDefaults) next.defaults[key] = value.defaults.presenterToBroll;
    }), false));
  };
  if (controller) {
    transitionSetting = mountSetting(transitionRow, controller, { key: "transitions", label: value => value ? value.entries.length + " transition effects" : "project transition list", draw: drawTransitions });
    void controller.open();
    settings.transitionCatalog().then(entries => {
      if (!live) return;
      catalog = entries;
      const state = controller.state();
      drawTransitions(state, state.writable && state.phase === "ready", state.current?.value);
    }).catch(() => {});
  }
  const template = (title, choice, needs) => h("div", "ps-template", null,
    h("div", "ps-preview", { "aria-hidden": "true" }, h("span", "ps-preview-text", null, "preview")),
    h("div", "ps-template-choice", null, h("label", "ps-field", null, h("span", "ps-label", null, title),
      choice, note(h, needs))));
  const quote = template("Quote box", quoteChoice, "Needs fields for quote, speaker name, speaker title and citation.");
  const unavailable = h("span", "ps-note", { role: "status" }, "The saved template is unavailable. New quotes cannot use it.");
  add(card(h, "tpl", cardHead(h, "Graphics templates"),
    note(h, "Read from DaVinci Resolve. To add a template, save it as a Fusion title template. Save in Resolve, then Check Resolve again. Each quote box or lower third in the script can still use its own."),
    resolveRow(h, settings, readOnly, "tpl", releases),
    quote, template("Lower third", unwired(select(h, ["EV24 Lower Third (default)"], { class: "ps-select ps-start" }), readOnly, debt("settings.templates.lower-third")),
      "Needs fields for name and title.")));
  const quoteFields = quote.querySelector(".ps-template-choice");
  quoteFields.append(unavailable);
  const quoteSetting = mountSetting(quoteFields, settings.quoteTemplate, { key: "tplQ", label: settings.quoteTemplateLabel,
    draw(_s, enabled, value) {
      const choices = settings.quoteChoices;
      const missing = !!value && !choices.has(value);
      quoteChoice.replaceChildren(h("option", "", { value: "" }, defaultQuoteTemplate),
        ...[...choices].map(([id, label]) => h("option", "", { value: id }, label)),
        missing && h("option", "", { value, disabled: true }, unavailableQuoteTemplate));
      if (value === null) quoteChoice.selectedIndex = -1;
      else quoteChoice.value = value;
      quoteChoice.disabled = !enabled;
      unavailable.hidden = !missing;
    } });
  quoteChoice.addEventListener("change", () => {
    const value = quoteChoice.value;
    settings.quoteTemplate.edit(value);
    void settings.quoteTemplate.save(value === "");
  });
  void settings.quoteTemplate.open();
  add(card(h, "tplfile", h("div", "ps-head", null, cardTitle(h, "Add a template from a file"), later(h)),
    note(h, "Will install a template file (.setting or .drfx) into Resolve, so it appears in the lists above."),
    button(h, "Add from file…", " ps-start", { disabled: true })));
  releases.push(mountCountdownRow(parent, settings.countdown));

  add(h("div", "ps-group", { "data-sub": "images", tabindex: "-1" }, h("span", "ps-caps", null, "Images"),
    note(h, "How stills behave when nothing else sets it.")));
  const still = number(h, { "data-ps-still": "1", min: "1", max: "30", step: "0.5", "aria-label": "Still length in seconds" });
  const stillRow = card(h, "still", cardHead(h, "Still length"),
    note(h, "How long a still with no narration lasts when nothing else sets its length."),
    h("label", "ps-choice ps-wrap", null, "Lasts", still, h("span", "ps-unit", null, "seconds")));
  add(stillRow);
  const typed = typedField(still, { drafts, key: "still", invalid: (...args) => stillSetting.invalid(...args),
    parse: input => input.valueAsNumber >= 1 && input.valueAsNumber <= 30 ? { value: Math.round(input.valueAsNumber * 1000) } :
      { error: "Enter a length from 1 to 30 seconds." },
    save(value) { settings.still.edit(value); void settings.still.save(); } });
  const stillSetting = mountSetting(stillRow, settings.still, { key: "still", title: "Still length", label: stillLabel,
    isDefault: value => value === 3000,
    draw(s, enabled, value) { typed.draw(value === null ? "" : String(value / 1000), s.writable); still.disabled = !enabled; } });

  const automatic = h("input", "", { type: "radio", name: "ps-motion", value: "automatic" });
  const none = h("input", "", { type: "radio", name: "ps-motion", value: "none" });
  const motionRow = card(h, "motion", cardHead(h, "Image motion"),
    h("div", "ps-radios ps-plain", { role: "radiogroup", "aria-label": "Image motion" },
      h("label", "ps-choice", null, automatic, "Automatic zoom (default)"), h("label", "ps-choice", null, none, "None")),
    note(h, "Each visual can still override it."));
  add(motionRow);
  automatic.addEventListener("change", () => { if (automatic.checked) void settings.motion.save(true); });
  none.addEventListener("change", () => { if (none.checked) { settings.motion.edit({ mode: "none" }); void settings.motion.save(); } });
  const motion = mountSetting(motionRow, settings.motion, { key: "motion", title: "Image motion", label: motionLabel,
    isDefault: value => value.mode === "automatic",
    draw(_s, enabled, value) {
      none.checked = value?.mode === "none"; automatic.checked = value !== null && value.mode !== "none";
      none.disabled = automatic.disabled = !enabled;
    } });
  releases.push(mountImageBackgroundCard(parent, settings.background));

  const bars = h("input", "", { type: "checkbox", "data-ps-bars": "1" });
  const barsRow = card(h, "bars", h("div", "ps-head", null, h("label", "ps-choice ps-title", null, bars, "Hide black bars in footage")),
    note(h, "When a clip or still already has black bars, VERA zooms and centers it to fill the frame without stretching. It skips clips where the bars are unclear or change, a framing set on a clip wins, and the source media is never changed. Build results list the clips it changed and the ones it skipped. Off by default."));
  add(barsRow);
  bars.addEventListener("change", () => { settings.bars.edit(bars.checked); void settings.bars.save(); });
  const barsSetting = mountSetting(barsRow, settings.bars, { key: "bars", title: "Hide black bars", label: onOffLabel,
    isDefault: value => value === false,
    draw(_s, enabled, value) { bars.checked = value === true; bars.disabled = !enabled; } });
  for (const setting of [settings.still, settings.motion, settings.bars]) void setting.open();

  add(card(h, "grade", h("div", "ps-head", null, cardTitle(h, "Grade and framing per recording"), later(h)),
    note(h, "When presenter footage arrives, each recording will get its own color grade and its own Wide and Tight framing, set when it’s brought in. Recordings from the same shoot day start with the same settings."),
    button(h, "Set up recordings…", " ps-start", { disabled: true })));
  add(card(h, "color", h("div", "ps-head", null, cardTitle(h, "Color conversion"), later(h)),
    note(h, "Will set how camera footage’s color is converted for the timeline."),
    h("label", "ps-choice ps-muted", null, "Camera color", select(h, ["Automatic"], { disabled: true }))));
  // Not in r7. Kept last so every approved card keeps its place.
  releases.push(mountAppearanceCard(parent, settings.appearance));
  const backdrop = settings.graphicBackground;
  const amounts = ["blur", "darken"].map(key => {
    const label = key === "blur" ? "Blur" : "Darken";
    const input = h("input", "", { type: "range", min: "0", max: key === "blur" ? "5" : "100", step: "0.1", "aria-label": label + " starting amount" });
    const value = h("span", "ps-unit", null, "");
    return { key, input, value, node: h("label", "ps-choice ps-wrap", null, label, input, value) };
  });
  const backdropRow = card(h, "graphic-background", cardHead(h, "Graphic background"),
    note(h, "Starting amounts for new quote boxes and tables. Existing graphics stay unchanged."),
    ...amounts.map(item => item.node));
  add(backdropRow);
  const backdropSetting = mountSetting(backdropRow, backdrop, {
    key: "graphic-background", title: "Graphic background", label: graphicBackgroundKind.label,
    isDefault: value => graphicBackgroundKind.same(value, graphicBackgroundKind.defaultValue),
    draw(_s, enabled, value) {
      for (const item of amounts) {
        item.input.disabled = !enabled;
        item.input.value = String((value?.[item.key] ?? graphicBackgroundKind.defaultValue[item.key]) * 100);
        item.value.textContent = item.input.value + "%";
      }
    },
  });
  for (const item of amounts) {
    item.input.addEventListener("input", () => { item.value.textContent = item.input.value + "%"; });
    item.input.addEventListener("change", () => {
      const value = Object.fromEntries(amounts.map(({ key, input }) => [key, Number(input.value) / 100]));
      backdrop.edit(value); void backdrop.save();
    });
  }
  void backdrop.open();
  releases.push(() => backdropSetting.release());
  const low = number(h, { min: "-60", max: "0", step: "any", "aria-label": "Low audio attenuation in dB" });
  const lowRow = card(h, "audio-low", cardHead(h, "Low audio level"),
    note(h, "Attenuation relative to Full for audio cues. Applies to previews and the next build. Default: −15 dB."),
    h("label", "ps-choice ps-wrap", null, "Low", low, h("span", "ps-unit", null, "dB")));
  add(lowRow);
  const lowTyped = typedField(low, { drafts, key: "audio-low", invalid: (...args) => lowSetting.invalid(...args),
    parse: input => Number.isFinite(input.valueAsNumber) && input.valueAsNumber >= -60 && input.valueAsNumber <= 0
      ? { value: input.valueAsNumber } : { error: "Enter an attenuation from −60 to 0 dB." },
    save(value) { settings.lowAudio.edit(value); void settings.lowAudio.save(); } });
  const lowSetting = mountSetting(lowRow, settings.lowAudio, { key: "audio-low", title: "Low audio level", label: lowAudioLabel,
    isDefault: value => value === -15,
    draw(s, enabled, value) { lowTyped.draw(value === null ? "" : String(value), s.writable); low.disabled = !enabled; } });
  void settings.lowAudio.open();
  return keep => {
    live = false; transitionSetting?.release(); typed.release(keep); lowTyped.release(keep);
    for (const setting of [quoteSetting, stillSetting, motion, barsSetting, lowSetting]) setting.release();
    for (const release of releases) release();
  };
}

function delivery({ h, add, settings, readOnly }) {
  const releases = [];
  add(heading(h, "Delivery", "Where optional Drive uploads from Build go."));
  const fact = (label, value) => [h("span", "ps-fact", null, label), h("span", "ps-anywhere", null, value)];
  add(card(h, "drive", cardTitle(h, "Drive uploads"),
    h("div", "ps-facts", null, fact("Drive account", "Not connected"), fact("Upload folder", "—")),
    !readOnly && h("div", "ps-actions ps-wrap", null, unwired(button(h, "Connect Google Drive…", " ps-btn-drive"), false, debt("settings.delivery.connect-drive"))),
    note(h, "Each build still asks whether to upload. Uploads go to this folder and aren’t shared.")));
  add(card(h, "presets", cardHead(h, "Render presets"),
    note(h, "Presets are made and saved in DaVinci Resolve. Choose the few this project’s builds can use; only presets VERA has tested to render MP4 can be added. In Build, Render MP4 starts off, with the default already chosen for when someone turns it on. Applies from the next build."),
    resolveRow(h, settings, readOnly, "pr", releases),
    note(h, "No presets chosen. Builds still make the timeline; Render MP4 is unavailable in Build until a preset is chosen."),
    !readOnly && unwired(button(h, "Add from Resolve…", " ps-start"), false, debt("settings.render-presets.add"))));
  return () => { for (const release of releases) release(); };
}

const groups = [
  ["producer", "Producers", "Everything in both modes, including settings, managing members, approving and releasing.", "Can write the script"],
  ["editor", "Editors", "Research and write the script. Can’t change shared settings or manage members."],
  ["researcher", "Researchers", "Everything in Research. In Authoring, read and comment only.", "Research and read"],
  ["viewer", "Viewers", "Read both modes. Comment in Authoring."],
];
const roleNames = { producer: "Producer", editor: "Editor", researcher: "Researcher", viewer: "Viewer" };
function members({ h, add, settings, actorId, readOnly }) {
  let live = true;
  let readNumber = 0;
  const summary = h("span", "ps-about", { role: "status" }, readOnly ? "Only Producers manage members." : "");
  add(h("div", "ps-heading", null, h("span", "ps-section", null, "Members"), summary));
  const list = h("div", "ps-roster");
  const feedback = h("span", "ps-note", { role: "status" });
  const management = settings.canManageMembers ? createMemberControls({
    feedback, changeMember: settings.changeMember, reportAdd: settings.reportMemberAdd, runAdd: settings.runMemberAdd,
    classes: { form: "ps-actions ps-member-form", input: "ps-text ps-grow", select: "ps-select", button: "ps-btn" },
  }) : null;
  const catalog = !readOnly && settings.canManageCatalogMembers ? settings.catalogMembers : null;
  let inviteEmail, inviteRole, inviteButton, retry, stopCatalog, releaseOwnership, join;
  const catalogRoleField = (label, value) => {
    const field = h("select", "ps-select", { "aria-label": label },
      assignableCatalogRoles.map(role => h("option", "", { value: role }, membershipRoleLabel(role))));
    field.value = value;
    return field;
  };
  if (management) {
    add(h("div", "ps-invite", null, cardTitle(h, "Manage access"), note(h, memberCodeNote), management.form, feedback));
  } else if (catalog) {
    inviteEmail = h("input", "ps-text ps-grow", { type: "email", "aria-label": "Email address to invite", placeholder: "name@example.org" });
    inviteRole = catalogRoleField("Role for the invitation", "researcher");
    inviteRole.classList.add("ps-btn-tall");
    inviteButton = button(h, "Invite", " ps-btn-gold ps-btn-tall");
    retry = button(h, "Retry reading members");
    retry.hidden = true;
    const draft = () => catalog.setDraft(inviteEmail.value, inviteRole.value);
    inviteEmail.addEventListener("input", draft);
    inviteRole.addEventListener("change", draft);
    const submit = () => { draft(); void catalog.invite(inviteEmail.value, inviteRole.value); };
    inviteButton.addEventListener("click", submit);
    inviteEmail.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); if (!inviteButton.disabled) submit(); }
    });
    retry.addEventListener("click", () => void catalog.refresh());
    add(h("div", "ps-invite", null, h("span", "ps-caps", null, "Invite by email"),
      h("div", "ps-actions", null, inviteEmail, inviteRole, inviteButton),
      note(h, "They show here as pending until they accept."), feedback, retry));
  } else if (!readOnly && settings.sharedCatalog) {
    summary.textContent = "Verified Producer access is required to manage shared members.";
  }
  function memberRole(member, name) {
    const raw = member.catalogMember;
    if (!catalog || !raw) return select(h, [roleNames[member.role]], {
      "aria-label": "Role for " + name, disabled: true,
    });
    if (raw.role === "owner") {
      const field = h("select", "ps-select", { "aria-label": "Role for " + name, title: "The owner can’t be demoted.", disabled: true },
        h("option", "", { value: "owner" }, "Producer"));
      return field;
    }
    const field = catalogRoleField("Role for " + name, raw.role);
    field.setAttribute("data-catalog-role", "");
    field.addEventListener("change", () => {
      const role = field.value;
      field.value = raw.role;
      if (!field.disabled) void catalog.changeRole(raw, role);
    });
    return field;
  }
  function drawRoster(roster, invitations = []) {
      list.replaceChildren();
      const known = roster.filter(member => Object.hasOwn(roleNames, member.role));
      const writers = known.filter(member => canEditAuthoring(member.role)).length;
      summary.textContent = known.length + (known.length === 1 ? " member" : " members") + " · " + writers + " can write the script";
      for (const [role, title, can, band] of groups) {
        const people = known.filter(member => member.role === role);
        if (band) list.append(h("span", "ps-band", null, band + " · " + (role === "researcher" ? known.length - writers : writers)));
        list.append(h("div", "ps-group-head", null, h("span", "ps-group-title", null, title + " · " + people.length), h("span", "ps-group-can", null, can)),
          h("ul", "ps-people", { "aria-label": title + " · " + people.length }, people.map(member => {
            const name = member.displayName ?? "Member " + member.actorId.slice(0, 8);
            const initials = name.split(/\s+/u).map(word => word[0]).slice(0, 2).join("").toUpperCase();
            const label = name + (member.actorId === actorId ? " (you)" : "");
            return h("li", "ps-person", management ? { "aria-label": label + " · " + member.actorId } : null,
              h("span", "ps-initials", { "aria-hidden": "true" }, initials),
              h("span", "ps-person-name", null, label, management && h("br"), management && h("code", "", null, member.actorId)),
              management ? h("div", "ps-actions ps-member-actions", null, management.roleControls(member, roleNames[role])) :
                memberRole(member, name));
          })));
      }
      if (invitations.length) list.append(
        h("div", "ps-group-head", null, h("span", "ps-group-title", null, "Pending invitations · " + invitations.length)),
        h("ul", "ps-people", { "aria-label": "Pending invitations" }, invitations.map(invitation =>
          h("li", "ps-person", null, h("span", "ps-initials", { "aria-hidden": "true" }, "…"),
            h("span", "ps-person-name", null, invitationName(invitation)),
            h("span", "ps-note", null, membershipRoleLabel(invitation.role) + " · Pending")))));
  }
  async function loadRoster(pending) {
    if (!live) return;
    const read = ++readNumber;
    try {
      const roster = await (pending ?? settings.members());
      if (!live || read !== readNumber) return;
      drawRoster(roster);
    } catch {
      if (!live || read !== readNumber) return;
      list.replaceChildren();
      summary.textContent = "Could not read the members.";
    }
  }
  const stop = management && settings.onRosterChange(loadRoster);
  const stopFeedback = management && settings.onMemberAddFeedback((message, pending) => {
    if (feedback.textContent !== message) feedback.textContent = message;
    management.setAddPending(pending);
  });
  if (!readOnly && !settings.sharedCatalog) void loadRoster();
  add(list);
  releaseOwnership = management ? undefined :
    mountCatalogOwnership({ h, add, settings, actorId, readOnly, onTransfer: () =>
      Promise.all([join?.refresh(), catalog?.refresh()]) });
  join = mountCatalogJoinPolicy({ h, add, settings, readOnly });
  if (catalog) {
    let previous, revision = catalog.state().revision;
    void catalog.refresh();
    stopCatalog = catalog.subscribe(state => {
      if (!live) return;
      if (previous !== state.snapshot) {
        previous = state.snapshot;
        if (previous) drawRoster(previous.members.map(toAuthoringMember), previous.invitations);
        else list.replaceChildren();
      }
      if (!state.snapshot) summary.textContent = state.busy ? "Reading shared members…" : "Could not read the members.";
      const disabled = state.busy || !state.snapshot || !settings.canManageCatalogMembers;
      inviteEmail.disabled = inviteRole.disabled = inviteButton.disabled = disabled;
      for (const field of list.querySelectorAll("[data-catalog-role]")) field.disabled = disabled;
      if (inviteEmail.value !== state.draft.email) inviteEmail.value = state.draft.email;
      if (inviteRole.value !== state.draft.role) inviteRole.value = state.draft.role;
      feedback.textContent = state.message;
      feedback.hidden = !state.message;
      retry.hidden = state.busy || !!state.snapshot || !settings.canManageCatalogMembers;
      if (revision !== state.revision) {
        revision = state.revision;
        void releaseOwnership?.refresh();
        void join?.refresh();
      }
    });
  }
  return () => { live = false; stop?.(); stopFeedback?.(); stopCatalog?.(); releaseOwnership?.release(); join?.release(); };
}

/** Fill the panel body with one section. Returns its cleanup; cleanup(true) keeps half-typed values in drafts. */
export function mountSection(id, context) {
  return ({ members, general, paid, script, video, delivery })[id](context) ?? (() => {});
}
