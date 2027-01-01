// One-job paid requests in the shared VERA catalog (Research #334): what this page may believe
// about them, the words for their amounts and times, and the list behind the gear's count.
import { uuid } from "./setting-controller.js";

const requestsPath = "/paid-service-requests";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const micros = value => Number.isSafeInteger(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value > 0;
const words = value => typeof value === "string" && value.trim() !== "";
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const person = value => record(value) && uuid(value.userId) && typeof value.displayName === "string";
const states = ["pending", "withdrawn", "declined", "approved", "expired", "released", "revoked", "estimate_rose", "started"];
export const paidJobs = Object.freeze({
  transcription: { name: "Online transcription", verb: "Transcribe", doing: "Transcribing online" },
  translation: { name: "Online translation", verb: "Translate", doing: "Translating online" },
});

const validSent = (sent, service) => record(sent) && (service === "transcription" ?
  sent.kind === "audio" && count(sent.seconds) : sent.kind === "transcript_text" && count(sent.estimatedCharacters));

export function readPaidRequest(value, projectId) {
  if (!record(value) || value.projectId !== projectId || !uuid(value.id) || !count(value.version) ||
      !uuid(value.source?.id) || typeof value.source.title !== "string" || !Object.hasOwn(paidJobs, value.service) ||
      !words(value.provider?.id) || !words(value.provider.displayName) || !count(value.disclosureVersion) ||
      !validSent(value.sent, value.service) || value.currency !== "USD" || !micros(value.estimateMicros) ||
      !micros(value.maximumMicros) || !person(value.requestedBy) || !(value.message === null || typeof value.message === "string") ||
      !states.includes(value.state) || !(value.decidedBy === null || person(value.decidedBy)) ||
      !(value.decisionMessage === null || typeof value.decisionMessage === "string") ||
      !(value.expiresAt === null || time(value.expiresAt)) || !(value.batchId === null || uuid(value.batchId)) ||
      !time(value.createdAt) || !time(value.updatedAt)) throw new Error("Invalid paid service request");
  return value;
}

export function readPaidRequestList(value, projectId) {
  if (!Array.isArray(value?.requests) || !(value.pendingRequestCount === undefined || micros(value.pendingRequestCount))) {
    throw new Error("Invalid paid service requests");
  }
  return { requests: value.requests.map(request => readPaidRequest(request, projectId)), pending: value.pendingRequestCount ?? 0 };
}

/** estimateMicros is null when VERA can't price the job. Nothing can be asked for or started then. */
export function readPaidEstimate(value, { service, providerId }) {
  if (value?.provider?.id !== providerId || !words(value.provider.displayName) || !count(value.disclosureVersion) ||
      value.currency !== "USD" || typeof value.fits !== "boolean") throw new Error("Invalid paid service estimate");
  if (value.estimateMicros === null || value.maximumMicros === null || value.sent === null) return { ...value, estimateMicros: null };
  if (!micros(value.estimateMicros) || !micros(value.maximumMicros) || value.maximumMicros < value.estimateMicros ||
      !validSent(value.sent, service)) throw new Error("Invalid paid service estimate");
  return value;
}

/** The provider someone may be sent to, or null. */
export function readPaidProvider(value) {
  return record(value) && words(value.id) && words(value.displayName) && count(value.disclosure?.version) &&
    words(value.disclosure.summary) ? value : null;
}

/** Producers only: the server sends these figures to nobody else. */
export function readPaidSpending(value) {
  const amounts = entry => record(entry) && micros(entry.spentMicros) && micros(entry.heldMicros);
  return amounts(value) && (value.limitMicros === null || micros(value.limitMicros)) &&
    (value.remainingMicros === null || Number.isSafeInteger(value.remainingMicros)) &&
    ["transcription", "translation", "narration"].every(service => amounts(value.byService?.[service])) ? value : null;
}

export const money = value => "$" + (value / 1_000_000).toFixed(2);
export const wholeMoney = value => value % 1_000_000 ? money(value) : "$" + value / 1_000_000;
export const about = value => value > 0 && value < 10_000 ? "less than $0.01" : "about " + money(value);

const price = value => value < 10_000 ? about(value) : "about " + wholeMoney(value);

const format = (date, options, timeZone) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone }).format(date);
export const clock = date => format(date, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = (date, timeZone) => format(date, { day: "numeric", month: "short" }, timeZone);
/** "at 10:42" today, "on 5 Dec at 10:42" on any other day. */
export const when = (value, now = new Date()) => {
  const date = new Date(value);
  return (date.toDateString() === now.toDateString() ? "at " : "on " + day(date) + " at ") + clock(date);
};
/** The last minute an approval still counts: the server ends it at the first moment of the next month. */
export const lastMinute = value => { const date = new Date(Date.parse(value) - 60_000); return day(date) + " at " + clock(date); };
/** The server's months are UTC months. */
export function month(now = new Date()) {
  const year = now.getUTCFullYear(), index = now.getUTCMonth();
  const end = new Date(Date.UTC(year, index + 1, 0)), next = new Date(Date.UTC(year, index + 1, 1));
  return { days: "1–" + day(end, "UTC"), next: day(next, "UTC") };
}
export const thisMonth = (value, now = new Date()) => new Date(value).toISOString().slice(0, 7) === now.toISOString().slice(0, 7);

export function length(seconds) {
  const total = Math.round(seconds), hours = Math.floor(total / 3600), two = value => String(value).padStart(2, "0");
  const minutes = Math.floor(total / 60) % 60;
  return (hours ? hours + ":" + two(minutes) : String(minutes)) + ":" + two(total % 60);
}
export const sentText = (sent, whole = false) => sent.kind === "audio" ?
  "The audio track" + (whole ? " of this source" : "") + " (" + length(sent.seconds) + "). Not the video, and nothing else from the project." :
  "The transcript text (about " + sent.estimatedCharacters.toLocaleString("en-US") + " characters). No audio or video" +
    (whole ? ", and nothing else from the project." : ".");

/** "Amazon Transcribe · about $1.44 per hour of audio · prices as of July 2026". short leaves the price out. */
export function providerLine({ displayName, pricing }, short = false) {
  const per = pricing?.currency === "USD" && micros(pricing.amountMicros) && pricing.quantity > 0 &&
    { audio_seconds: [3600, "per hour of audio"], characters: [1_000_000, "per million characters"] }[pricing.unit];
  if (!per || !time(pricing.effectiveAt)) return displayName;
  return displayName + (short ? "" : " · " + price(pricing.amountMicros / pricing.quantity * per[0]) + " " + per[1]) + " · prices as of " +
    format(new Date(pricing.effectiveAt), { month: "long", year: "numeric" }, "UTC");
}

/** Whether the server certainly did nothing. Anything else may have happened, so read before trying again. */
export const refusedPaid = error => error?.status >= 400 && error.status < 500 && error.status !== 408;

const refusals = {
  rights_basis_required: "Paid online work waits for the project’s rights basis. A Producer confirms it in General.",
  monthly_limit_reached: "The amount no longer fits this month’s limit.",
  paid_estimate_unavailable: "VERA can’t work out what this job costs or what is left this month, so nothing paid can run.",
  paid_estimate_changed: "The estimate or the provider’s terms changed. Check them, then try again.",
  paid_approval_used: "The paid attempt you had approval for didn’t finish. Ask for a new approval.",
  paid_request_not_open: "Someone else got to this request first. What you see now is up to date.",
  paid_request_duplicate: "There’s already an open request for this source and service.",
  paid_request_source_unavailable: "This source isn’t available for paid work in this project.",
  paid_service_not_allowed: "This project no longer allows this paid service for the person who asked.",
  project_archived: "This project is archived, so nothing paid can run.",
  not_found: "This request is no longer there.",
};
export function paidRefusal(error) {
  if (!refusedPaid(error)) return "VERA couldn’t confirm that. Check what it shows now before you try again.";
  if (error.code === "paid_estimate_rose" && micros(error.refusal?.details?.estimateMicros) && micros(error.refusal.details.maximumMicros)) {
    return "The estimate is now " + about(error.refusal.details.estimateMicros) + ", above the " +
      money(error.refusal.details.maximumMicros) + " asked for. It needs a new request for the new amount.";
  }
  return refusals[error.code] ?? (error.status === 403 ? "Your role can’t do that on this project." : "The catalog refused that.");
}

/**
 * The project's requests, for the page's life. Producers get everyone's and the count for the gear;
 * anyone else gets their own. canRead: signed in to the shared catalog, and still on the project.
 */
export function createPaidRequests({ client, projectId, isProducer, canRead, signal }) {
  let state = { requests: null, pending: 0, failed: false }, reads = 0;
  const listeners = new Set();
  const emit = next => { state = next; for (const listener of listeners) listener(state); };
  async function refresh() {
    if (signal.aborted) return;
    const read = ++reads;
    if (!canRead()) { emit({ requests: null, pending: 0, failed: false }); return; }
    let next;
    try { next = { ...readPaidRequestList(await client.settings(requestsPath, signal), projectId), failed: false }; }
    catch { next = { requests: null, pending: 0, failed: true }; }
    if (read === reads && !signal.aborted) emit(next);
  }
  // A submitted change belongs to the project, not to the section that asked for it.
  async function change(path, body, read) {
    try { return read(await client.settings(requestsPath + path, undefined, "POST", body)); }
    finally { await refresh(); }
  }
  const one = value => readPaidRequest(value, projectId);
  const act = (request, action, body) => change("/" + request.id + "/" + action, { expectedVersion: request.version, ...body }, value => {
    const saved = one(value);
    if (saved.id !== request.id || saved.version <= request.version) throw new Error("Unconfirmed paid service request");
    return saved;
  });
  return {
    refresh,
    state: () => state,
    get waiting() { return isProducer() ? state.pending : 0; },
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    async estimate(job, stop) { return readPaidEstimate(await client.settings(requestsPath + "/estimate", stop, "POST", job), job); },
    ask: body => change("", body, one),
    approve: request => act(request, "decision", { action: "approve" }),
    decline: (request, message) => act(request, "decision", { action: "decline", ...(message && { message }) }),
    revoke: request => act(request, "decision", { action: "revoke" }),
    withdraw: request => act(request, "withdraw"),
    release: request => act(request, "release"),
    /** The estimate and terms the person was shown beside Start. The server checks both again. */
    start: (request, { estimateMicros, disclosureVersion }) => change("/" + request.id + "/start",
      { expectedVersion: request.version, estimateMicros, disclosureVersion, consentAccepted: true }, readPaidRun),
  };
}

/** What a started job is doing. A source that already had what was asked for starts nothing. */
export function readPaidRun(value) {
  const item = value?.items?.[0];
  if (!uuid(value?.batch?.id) || !record(item) || typeof item.state !== "string") throw new Error("Invalid paid job");
  return { batchId: value.batch.id, nothing: item.status === "existing-transcript",
    phase: item.state === "ready_for_review" ? "done" : ["failed", "blocked", "canceled"].includes(item.state) ? "stopped" :
      item.state === "needs_language_confirmation" ? "language" : "running" };
}

/** The catalog's durable receipt for exactly this project/source/service. Never treat a bad read as absence. */
export function readPaidJobLookup(value, sourceId) {
  if (!record(value) || typeof value.blocksStart !== "boolean") throw new Error("Invalid paid job lookup");
  const item = value.job;
  if (item === null && !value.blocksStart) return { blocksStart: false, job: null };
  if (!record(item) || !uuid(item.id) || item.catalogVideoId !== sourceId || !uuid(item.batchId) ||
      item.status !== "ready" || !time(item.createdAt) || !["draft", "preflight", "needs_language_confirmation", "queued", "resolving", "acquiring",
        "transcribing", "translating", "aligning", "uploading", "canceling", "ready_for_review", "blocked", "failed", "canceled"].includes(item.state)) {
    throw new Error("Invalid paid job receipt");
  }
  return { blocksStart: value.blocksStart, job: { ...readPaidRun({ batch: { id: item.batchId }, items: [item] }), at: item.createdAt } };
}

/** A direct start, for someone the project lets start this service themselves. One submissionId never starts twice. */
export function directStart({ service, source, provider, estimate, submissionId }) {
  return {
    name: ("Paid " + service + ": " + source.title).slice(0, 160).trim(), inputs: [source.canonicalUrl], submissionId,
    targetLanguage: "en", acceptedEstimateMicros: estimate.estimateMicros,
    ...(service === "transcription" ? {
      sourcePolicy: "force-generate",
      transcriptionExecutionPolicy: { schemaVersion: 1, execution: "cloud", providerId: provider.id, fallback: "local" },
      transcriptionConsent: { providerId: provider.id, service, disclosureVersion: estimate.disclosureVersion, consentAccepted: true },
    } : {
      sourcePolicy: "prefer-existing",
      translationConsent: { provider: provider.id, disclosureVersion: estimate.disclosureVersion, transcriptTextTransferAccepted: true },
    }),
  };
}
