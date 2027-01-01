// Paid services beyond their settings (r7, docs/prototypes/issue-1106): a Producer's requests and
// approvals, this month's spending, and one source's estimate, request and Start.
import { button, card, cardTitle, note, show } from "./settings-dom.js";
import { about, directStart, lastMinute, length, money, month, paidJobs, paidRefusal, providerLine, readPaidProvider,
  readPaidJobLookup, readPaidRun, readPaidSpending, refusedPaid, sentText, thisMonth, when, wholeMoney } from "./paid-requests.js";
import { uuid } from "./setting-controller.js";

const roleNames = { owner: "Producer", administrator: "Producer", editor: "Editor", researcher: "Researcher", viewer: "Viewer" };
const colors = { transcription: "oklch(0.74 0.1 75)", translation: "oklch(0.74 0.1 200)", narration: "oklch(0.74 0.1 310)" };
const stripes = "repeating-linear-gradient(135deg,#9aa1ab 0 3px,#4a5260 3px 6px)";
const first = person => person.displayName.trim().split(/\s+/u)[0] || "This person";
const nameOf = person => person?.displayName.trim() || "A Producer";
const facts = (h, rows, attrs) => h("dl", "ps-job-facts", attrs, rows.flatMap(([name, text]) => [h("dt", "", null, name), h("dd", "", null, text)]));

/** Redraw part of a card, keeping keyboard focus on the same control when it is still there. */
function redraw(place, nodes) {
  const doc = place.ownerDocument, held = place.contains(doc.activeElement) ? doc.activeElement : null;
  const key = held?.getAttribute("data-key"), at = held?.tagName === "TEXTAREA" ? [held.selectionStart, held.selectionEnd] : null;
  place.replaceChildren(...nodes.filter(Boolean));
  if (!held) return;
  const next = key && [...place.querySelectorAll("[data-key]")].find(node => node.getAttribute("data-key") === key && !node.disabled);
  const target = next || place.closest(".ps-card") || place.closest(".ps-dialog");
  target?.focus({ preventScroll: true });
  if (next && at) next.setSelectionRange(...at);
}

/** "Ask a Producer for online transcription". Nothing is sent to a provider from here. */
function createAsk(h, { job, estimate, again, tight, message, send, onMessage, onCancel, onDone }) {
  let busy = false, over = false;
  const field = h("textarea", "ps-textarea", { rows: "3", maxlength: "500", placeholder: "What you need it for", "data-paid-message": "1" });
  field.value = message;
  field.addEventListener("input", () => onMessage(field.value));
  const submit = button(h, "Send request", " ps-btn-gold", { "data-paid-send": "1" });
  const cancelButton = button(h, "Cancel");
  const problemText = h("span"), problem = h("div", "ps-failed", { role: "alert" }, problemText);
  const body = h("div", "ps-ask-body", null,
    h("span", "ps-ask-lead", null, "Paid services cost this project money, so a Producer approves each job. Nothing is sent or charged until a Producer approves and you start it from this source."),
    facts(h, [["Provider", job.providerText], ["Sent", sentText(estimate.sent, true)], ["Estimate", about(estimate.estimateMicros)],
      ["Asking for", "Up to " + money(estimate.maximumMicros) + ", this job only. If the estimate rises above that, you’ll ask again."],
      ["Then", "If a Producer approves, you start it from this source."]]),
    tight && h("span", "ps-job-block", null, "This is more than is left this month, so a Producer would also need to raise the limit."),
    h("label", "ps-field", null, h("span", "ps-label", null, "Message to the Producers · optional"), field));
  const root = h("div", "ps-dialog ps-ask", { role: "dialog", "aria-modal": "true", "aria-labelledby": "ps-ask-title", tabindex: "-1" },
    h("div", "ps-ask-head", null, h("span", "ps-ask-title", { id: "ps-ask-title" },
      (again ? "Ask again for " : "Ask a Producer for ") + paidJobs[job.service].name.toLowerCase())),
    body, h("div", "ps-ask-foot", null, submit, cancelButton));
  const cancel = () => { if (!busy) onCancel(); };
  cancelButton.addEventListener("click", cancel);
  submit.addEventListener("click", async () => {
    if (busy || over) return;
    busy = true;
    problem.remove();
    submit.textContent = "Sending…";
    for (const control of [submit, cancelButton]) control.setAttribute("aria-disabled", "true");
    let failure;
    try { await send(field.value.trim()); } catch (error) { failure = error; }
    busy = false;
    if (over) return;
    if (!failure || refusedPaid(failure)) { onDone(failure); return; }
    submit.textContent = "Send request";
    for (const control of [submit, cancelButton]) control.removeAttribute("aria-disabled");
    problemText.textContent = "VERA couldn’t confirm your request. Send it again to check: it can’t ask twice.";
    body.append(problem);
    problem.scrollIntoView({ block: "nearest" });
  });
  return { root, scrim: h("div", "ps-scrim", null, root), cancel, open: () => field.focus(), release() { over = true; } };
}

/**
 * readServices is the section's shared read of /paid-services. services holds each paid card's
 * places for its figures. ask(create, from) puts a question over the panel.
 */
export function mountPaidWork({ h, settings, drafts, readOnly, actorId, ask }, { readServices, top, services, limit, source }) {
  const client = settings.catalogSettings, requests = settings.paidRequests;
  const lifetime = new AbortController(), { signal } = lifetime;
  const memory = drafts.paid ??= { runs: new Map(), asks: new Map(), over: new Set() };
  const producer = !readOnly && settings.writable, canAct = () => producer && settings.writable && !settings.archived;
  let entries = new Map(), spending = null, capped, rights = null, members = null, list = requests.state(), message = "", acting = false;

  // ---- What the page knows ----
  const available = () => spending && spending.limitMicros !== null ? Math.max(0, spending.remainingMicros ?? 0) : null;
  const reached = () => !!spending && spending.limitMicros !== null && spending.spentMicros >= spending.limitMicros;
  const producers = () => {
    const names = (members ?? []).filter(({ role }) => role === "administrator").concat((members ?? []).filter(({ role }) => role === "owner"))
      .map(person => person.displayName);
    return names.length ? names.join(" or ") : "";
  };
  const whoConfirms = () => producers() ? producers() + (producers().includes(" or ") ? " (Producers)" : " (Producer)") : "A Producer";
  async function readFigures() {
    let value;
    try { value = await readServices(path => client.settings(path, signal)); } catch { value = null; }
    if (signal.aborted) return;
    entries = new Map((Array.isArray(value?.services) ? value.services : []).map(entry => [entry?.service, entry]));
    spending = producer ? readPaidSpending(value?.spending) : null;
    capped = value?.monthlyLimit?.limitMicros;
    drawFigures(); drawDecisions(); job.settle();
  }
  async function readRights() {
    try { rights = (await client.rightsBasis(signal)).state; } catch { rights = null; }
    if (!signal.aborted) { drawDecisions(); job.draw(); }
  }

  // ---- Figures inside the approved cards ----
  function drawFigures() {
    for (const [service, place] of Object.entries(services)) {
      const entry = entries.get(service), provider = readPaidProvider(entry?.provider);
      const spent = spending && provider && spending.byService[service].spentMicros;
      show(place.spent, Number.isSafeInteger(spent), place.head);
      place.spent.textContent = "This month " + money(spent || 0);
      const lower = paidJobs[service].name.toLowerCase();
      place.provider.replaceChildren(...!entry ? [] : [provider ? h("span", "ps-provider", { "data-paid-provider": "1" }, providerLine(provider)) :
        h("div", "ps-kw-status", { "data-paid-no-provider": "1" }, "No provider is set up for " + lower +
          " on this VERA host, so nobody can start a job or ask for one, whatever is chosen here. The host’s administrator sets providers up." +
          (service === "translation" ? " Free translation packs still work." : " Free transcription still works."))]);
      const you = producer || !provider ? "" : { not_for_viewers: "Viewers never use paid services.", off: "For you: off.",
        allowed: "For you: allowed. You’ll see the estimate before any job starts.",
        approval_required: "For you: approval required. Ask a Producer from the source, one job at a time. You’ll see the estimate first." }[entry.forYou] ?? "";
      place.you.textContent = you;
      place.you.hidden = !you;
    }
    limit.words.hidden = !!spending;
    if (!spending) { limit.spend.replaceChildren(); limit.warn.replaceChildren(); return; }
    const { spentMicros: spent, heldMicros: held, limitMicros: cap } = spending, left = available(), now = month();
    const line = money(spent) + " spent" + (held ? " · " + money(held) + " held" : "") +
      (cap === null ? " · no limit" : " · " + money(left) + " available of " + wholeMoney(cap));
    const colored = (tag, style) => { const node = h("span", tag, { "aria-hidden": "true" }); Object.assign(node.style, style); return node; };
    const share = value => "0 0 " + Math.min(100, value / cap * 100).toFixed(2) + "%";
    const each = Object.entries(colors).map(([service, color]) => [service, color, spending.byService[service].spentMicros]);
    const names = { ...Object.fromEntries(Object.entries(paidJobs).map(([key, { name }]) => [key, name])), narration: "Narration voices" };
    limit.spend.replaceChildren(h("div", "ps-spend", { "data-paid-spend": "1" }, h("span", "ps-spend-line", null, line),
      cap > 0 && h("div", "ps-spend-bar", { role: "img", "aria-label": line },
        each.map(([, color, amount]) => colored("", { flex: share(amount), background: color })), colored("", { flex: share(held), background: stripes })),
      h("div", "ps-spend-legend", null, [...each.map(([service, color, amount]) => [names[service] + " " + money(amount), color]),
        ...held ? [["Held " + money(held), stripes]] : []].map(([label, background]) =>
        h("span", "ps-spend-key", null, colored("ps-spend-swatch", { background }), label))),
      h("span", "ps-figure", null, "This month, " + now.days + " · resets on the 1st")));
    const used = cap ? (spent + held) / cap : 0;
    limit.warn.replaceChildren(...reached() ? [h("div", "ps-conflict", { role: "status", "data-paid-reached": "1" },
      h("span", "ps-conflict-title", null, "Monthly limit reached: " + money(spent) + " of " + wholeMoney(cap)),
      h("span", "", null, "Paid work is paused until " + now.next + " and VERA uses the free route wherever one exists. Transcripts, translations and narration already made stay available, and nothing already paid for is lost. Raise the limit to resume now."))] :
      used >= .8 ? [h("div", "ps-warn", { role: "status", "data-paid-close": "1" },
        h("span", "ps-conflict-title", null, Math.floor(used * 100) + "% of this month’s limit is spent or held"),
        h("span", "", null, money(left) + " is left for new paid jobs. At the limit, paid work pauses and VERA uses the free route wherever one exists."))] : []);
  }

  // ---- Requests and approvals, for Producers ----
  const status = h("span", "ps-kw-status ps-gap", { role: "status", tabindex: "-1", "data-paid-status": "1", "data-key": "status" });
  const say = text => { message = text; status.textContent = text; };
  async function decide(request, action, done) {
    if (acting || !canAct()) return;
    acting = true;
    drawDecisions();
    let text;
    try { text = done(await action()); } catch (error) { text = (refusedPaid(error) ? "Nothing was changed. " : "") + paidRefusal(error); }
    acting = false;
    if (signal.aborted) return;
    say(text);
    drawDecisions();
    const next = top.querySelector("[data-req-approve]:not(:disabled)");
    (next ?? status).focus({ preventScroll: true });
    status.scrollIntoView({ block: "nearest" });
    void readFigures();
  }
  const what = request => paidJobs[request.service].name.toLowerCase() + " of “" + request.source.title + "”";
  function blocked(request) {
    const name = paidJobs[request.service].name.toLowerCase(), left = available();
    if (rights === "not_confirmed") return "Waits for the rights basis. Confirm it in General first.";
    if (entries.has(request.service) && !readPaidProvider(entries.get(request.service).provider)) return "No provider is set up for " + name + " on this host.";
    if (reached()) return "The monthly limit is reached. Raise it to approve.";
    return left !== null && request.maximumMicros > left ? "Up to " + money(request.maximumMicros) + " won’t fit: " + money(left) +
      " is left this month after what’s spent and held. Raise the limit to approve, or decline." : "";
  }
  function requestItem(request) {
    const who = first(request.requestedBy), role = roleNames[(members ?? []).find(({ userId }) => userId === request.requestedBy.userId)?.role];
    const block = blocked(request), most = money(request.maximumMicros), declining = memory.declining?.id === request.id;
    const approve = button(h, "Approve up to " + most, " ps-btn-gold", { "data-req-approve": request.id, "data-key": "approve" + request.id, disabled: !!block || acting,
      "aria-label": "Approve up to " + most + ": " + paidJobs[request.service].name.toLowerCase() + " for “" + request.source.title + "”, asked by " + nameOf(request.requestedBy) });
    approve.addEventListener("click", () => void decide(request, () => requests.approve(request), saved =>
      "Approved up to " + most + " for " + who + "’s " + what(request) + ". " + who + " starts it from the source; nothing runs until then. The " + most +
      " is reserved against this month’s limit until it starts or until " + lastMinute(saved.expiresAt) + ". " + who +
      " can release it, and you can revoke it before it starts. If the estimate rises above it, " + who + " has to ask again."));
    const decline = button(h, "Decline…", "", { "data-req-decline": request.id, "data-key": "decline" + request.id, disabled: acting,
      "aria-label": "Decline " + nameOf(request.requestedBy) + "’s request" });
    decline.addEventListener("click", () => {
      memory.declining = { id: request.id, text: "" };
      drawDecisions();
      top.querySelector("[data-req-message]")?.focus();
    });
    return h("li", "ps-job", { "data-req": request.id },
      h("div", "ps-job-head", null, h("span", "ps-option-name", null, nameOf(request.requestedBy) + (role ? " · " + role : "")),
        h("span", "ps-figure", null, "Asked " + when(request.createdAt))),
      h("span", "ps-job-what", null, paidJobs[request.service].name + " for “" + request.source.title + "”"),
      facts(h, [["Sent", sentText(request.sent)], ["Provider", providerText(request)], ["Estimate", about(request.estimateMicros)],
        ["Approves", "Up to " + most + ", this job only. " + who + " starts it."]]),
      request.message && h("span", "ps-job-message", null, "“" + request.message + "”"),
      canAct() && block && h("span", "ps-job-block", { "data-req-block": "1" }, block),
      canAct() && !declining && h("div", "ps-actions ps-wrap", null, approve, decline),
      canAct() && declining && declineForm(request, who));
  }
  function declineForm(request, who) {
    const field = h("textarea", "ps-textarea", { rows: "2", maxlength: "500", "data-req-message": "1", "data-key": "message" });
    field.value = memory.declining.text;
    field.addEventListener("input", () => { if (memory.declining) memory.declining.text = field.value; });
    const go = button(h, "Decline", " ps-btn-danger", { "data-req-decline-go": "1", "data-key": "go", disabled: acting });
    go.addEventListener("click", () => {
      const text = field.value.trim();
      void decide(request, async () => {
        const saved = await requests.decline(request, text);
        memory.declining = undefined;
        return saved;
      }, () => "Declined " + who + "’s request for “" + request.source.title + "”." + (text ? " Your message goes with it." : "") + " Nothing was charged.");
    });
    const back = button(h, "Cancel", "", { "data-key": "back", disabled: acting });
    const close = () => {
      memory.declining = undefined;
      drawDecisions();
      top.querySelector('[data-req-decline="' + request.id + '"]')?.focus();
    };
    back.addEventListener("click", close);
    const form = h("div", "ps-kw-form", { role: "group", "aria-label": "Decline the request", "data-req-declining": "1" },
      h("label", "ps-field", null, h("span", "ps-label", null, "Message to " + who + " · optional"), field), h("div", "ps-actions", null, go, back));
    // Escape closes the question first, and Project settings the next time.
    form.addEventListener("keydown", event => {
      if (event.key !== "Escape" || acting) return;
      event.preventDefault(); event.stopPropagation(); close();
    });
    return form;
  }
  function approvalItem(request) {
    const who = first(request.requestedBy), most = money(request.maximumMicros);
    const revoke = canAct() && button(h, "Revoke", "", { "data-appr-revoke": request.id, "data-key": "revoke" + request.id, disabled: acting,
      "aria-label": "Revoke " + who + "’s approval for “" + request.source.title + "”, " + most + " reserved" });
    revoke && revoke.addEventListener("click", () => void decide(request, () => requests.revoke(request), () =>
      "Revoked " + who + "’s approval for " + what(request) + " before it started. The " + most + " reserved for it is available again. " +
      who + "’s Start no longer runs the job. Nothing was charged."));
    return h("li", "ps-approval", { "data-appr": request.id }, h("div", "ps-option-text", null,
      h("span", "ps-option-name ps-anywhere", null, nameOf(request.requestedBy) + " · " + paidJobs[request.service].name + " for “" + request.source.title + "”"),
      note(h, "Approved by " + nameOf(request.decidedBy) + " " + when(request.decidedAt ?? request.updatedAt) + " · up to " + most + " reserved · expires " +
        lastMinute(request.expiresAt) + " if not started")), revoke);
  }
  function providerText(request) {
    const provider = readPaidProvider(entries.get(request.service)?.provider);
    return provider?.id === request.provider.id ? providerLine(provider, true) : request.provider.displayName;
  }
  function drawDecisions() {
    if (signal.aborted) return;
    const waiting = producer ? (list.requests ?? []).filter(({ state }) => state === "pending") : [];
    const approved = producer ? (list.requests ?? []).filter(({ state }) => state === "approved") : [];
    if (memory.declining && list.requests && !waiting.some(({ id }) => id === memory.declining.id)) memory.declining = undefined;
    const usable = [...entries.values()].some(entry => Object.hasOwn(paidJobs, entry?.service) && readPaidProvider(entry.provider));
    const confirm = canAct() && button(h, "Confirm the rights basis", " ps-start", { "data-key": "rights", "data-paid-go-rights": "1" });
    confirm && confirm.addEventListener("click", () => settings.show("general", "rights"));
    const retry = button(h, "Try again", " ps-start", { "data-key": "retry" });
    retry.addEventListener("click", () => void requests.refresh());
    redraw(top, [
      message && status,
      rights === "not_confirmed" && (usable || waiting.length > 0) && h("div", "ps-conflict ps-gap", { "data-paid-rights": "1" },
        h("span", "ps-conflict-title", null, "Paid online work waits for the rights basis"),
        h("span", "", null, "Nothing can be sent to a paid online service until the project’s rights basis is confirmed. " +
          (canAct() ? "Confirm it in General." : whoConfirms() + " can confirm it in General.")), confirm),
      producer && list.failed && usable && h("div", "ps-failed ps-gap", { role: "alert" }, h("span", "", null, "VERA couldn’t read this project’s requests for paid services."), retry),
      waiting.length > 0 && h("div", "ps-card ps-waiting", { "data-sub": "requests", tabindex: "-1" },
        h("div", "ps-head ps-start", null, cardTitle(h, "Requests"), h("span", "ps-count", { "data-req-count": "1" }, String(Math.max(list.pending, waiting.length)))),
        note(h, "Each request is for one job on one source. Approve once covers that job, up to the amount shown, and holds that amount against this month’s limit. The person who asked starts it."),
        h("ul", "ps-jobs", { "aria-label": "Requests" }, waiting.map(requestItem))),
      approved.length > 0 && h("div", "ps-card", { "data-sub": "approved", tabindex: "-1" }, cardTitle(h, "Approved, not started"),
        note(h, "Each approval reserves its maximum against this month’s limit until the job starts or the approval expires. Revoke one that isn’t needed: the reserved amount becomes available again, and the requester’s Start no longer runs the job."),
        h("ul", "ps-jobs", { "aria-label": "Approved, not started" }, approved.map(approvalItem))),
    ]);
  }

  const job = mountSourceJob();
  const stop = requests.subscribe(next => { list = next; drawDecisions(); job.settle(); });
  void readFigures();
  void readRights();
  void requests.refresh();
  client.members(signal).then(people => { members = people; if (!signal.aborted) { drawDecisions(); job.draw(); } }).catch(() => { /* The names stay general. */ });
  return {
    /** A saved permission or limit changes what fits and who may start. */
    changed: () => void readFigures(),
    release() { lifetime.abort(); stop(); },
  };

  // ---- One source: the estimate, then Start or Ask a Producer ----
  function mountSourceJob() {
    const chosen = memory.chosen ??= { source: "", service: "" };
    const sourceChoice = h("select", "ps-select", { "data-paid-source": "1" });
    const serviceChoice = h("select", "ps-select", { "data-paid-service": "1" });
    const place = h("div", "ps-stack", { "data-paid-job": "1" }), readNote = h("span", "ps-note", { role: "status" });
    const again = button(h, "Try again", " ps-start");
    const panel = card(h, "one-job", cardTitle(h, "Paid work on one source"),
      note(h, "Choose a source and what it needs. You see what is sent and the estimate first, and nothing is sent or charged until you choose Start."),
      h("div", "ps-formats", null, h("label", "ps-field", null, h("span", "ps-label", null, "Source"), sourceChoice),
        h("label", "ps-field", null, h("span", "ps-label", null, "What it needs"), serviceChoice)), readNote, place);
    let sources = null, reading = false, estimate = null, asked = "", stopEstimate, confirming = false, busy = false, problem = "", runs = new Map(), notice = "";
    let lookupKey = "", lookup = null, stopLookup, uncertainStart = "";
    const canStart = () => lookupKey === key() && lookup?.blocksStart === false;
    const usable = () => settings.archived ? [] : Object.keys(paidJobs).filter(service => {
      const entry = entries.get(service);
      return readPaidProvider(entry?.provider) && ["allowed", "approval_required"].includes(entry.forYou);
    });
    // An open request can still be taken back after the project stops allowing its service.
    const offers = () => settings.archived ? [] : Object.keys(paidJobs).filter(service => usable().includes(service) ||
      (list.requests ?? []).some(request => request.service === service && request.requestedBy.userId === actorId && ["pending", "approved"].includes(request.state)));
    const key = () => chosen.source + " " + chosen.service;
    const latest = () => (list.requests ?? []).filter(request => request.requestedBy.userId === actorId &&
      request.source.id === chosen.source && request.service === chosen.service)
      .sort((a, b) => Number(["pending", "approved"].includes(b.state)) - Number(["pending", "approved"].includes(a.state)) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    async function readSources() {
      if (sources || reading) return;
      reading = true;
      readNote.textContent = "Reading this project’s sources…";
      again.remove();
      try {
        const videos = await client.settings("/videos", signal);
        if (!Array.isArray(videos) || !videos.every(video => uuid(video?.id) && typeof video.title === "string" && typeof video.canonicalUrl === "string")) throw new Error("Invalid sources");
        sources = videos;
        readNote.textContent = videos.length ? "" : "This project has no YouTube sources yet. Paid online work reads YouTube sources only.";
      } catch {
        if (signal.aborted) return;
        readNote.textContent = "VERA couldn’t read this project’s sources.";
        readNote.after(again);
      }
      reading = false;
      if (!signal.aborted) settle();
    }
    again.addEventListener("click", () => void readSources());
    /** What the page knows changed: offer the right choices and read what the chosen source needs next. */
    function settle() {
      if (signal.aborted) return;
      const offered = offers();
      show(panel, offered.length > 0, source);
      if (!offered.length) {
        stopLookup?.abort(); lookupKey = ""; lookup = null;
        return;
      }
      void readSources();
      if (!offered.includes(chosen.service)) chosen.service = offered[0];
      if (sources && !sources.some(({ id }) => id === chosen.source)) chosen.source = "";
      const options = (field, list, value) => {
        field.replaceChildren(...list.map(([id, label]) => h("option", "", { value: id }, label)));
        field.value = value;
      };
      if (serviceChoice.ownerDocument.activeElement !== serviceChoice || serviceChoice.options.length !== offered.length) {
        options(serviceChoice, offered.map(id => [id, id === "transcription" ? "Online transcription" : "Online translation into English"]), chosen.service);
      }
      if (sources && sourceChoice.options.length !== sources.length + 1) {
        options(sourceChoice, [["", "Choose a source"], ...sources.map(({ id, title }) => [id, title])], chosen.source);
      }
      sourceChoice.disabled = !sources?.length;
      const provider = readPaidProvider(entries.get(chosen.service)?.provider);
      // The estimate's fits result applies to the limit in force when it was read.
      const wanted = chosen.source && provider ? JSON.stringify([key(), provider.id, provider.disclosure.version, capped]) : "";
      if (wanted !== asked) { asked = wanted; void readEstimate(); }
      const selected = chosen.source ? key() : "";
      if (selected !== lookupKey) { lookupKey = selected; void readLookup(); }
      const run = latest()?.state === "started" ? latest().batchId : memory.runs.get(key())?.batchId;
      if (run && !runs.has(run)) void readRun(run);
      draw();
    }
    async function readLookup() {
      stopLookup?.abort();
      lookup = null; confirming = false;
      if (!lookupKey) return;
      const at = lookupKey, sourceId = chosen.source, service = chosen.service;
      const stopping = stopLookup = new AbortController();
      let next;
      try {
        const query = new URLSearchParams({ sourceId, service });
        next = readPaidJobLookup(await client.settings("/paid-service-jobs?" + query, AbortSignal.any([signal, stopping.signal])), sourceId);
      } catch { next = { failed: true }; }
      if (stopping.signal.aborted || signal.aborted || at !== lookupKey) return;
      lookup = next;
      if (next.blocksStart) {
        if (memory.starting?.at === at) memory.starting = undefined;
        if (uncertainStart === at) {
          problem = ""; notice = "Recovered the existing job. Nothing was started again.";
        }
      }
      if (!next.failed) uncertainStart = "";
      draw();
    }
    async function readEstimate() {
      stopEstimate?.abort();
      estimate = null; confirming = false;
      if (!asked) return;
      const stopping = stopEstimate = new AbortController(), provider = readPaidProvider(entries.get(chosen.service).provider);
      let next;
      try {
        next = await requests.estimate({ sourceId: chosen.source, service: chosen.service, providerId: provider.id }, AbortSignal.any([signal, stopping.signal]));
      } catch (error) { next = { failed: refusedPaid(error) ? paidRefusal(error) : "VERA couldn’t work out the estimate." }; }
      if (stopping.signal.aborted || signal.aborted) return;
      // The terms beside Start must be the ones this estimate is for.
      if (!next.failed && next.disclosureVersion !== provider.disclosure.version) {
        next = { failed: "What this provider receives has just changed." };
        void readFigures();
      }
      estimate = next;
      draw();
    }
    async function readRun(batchId) {
      runs.set(batchId, null);
      try { runs.set(batchId, readPaidRun(await client.settings("/transcription-batches/" + batchId, signal))); }
      catch { runs.set(batchId, { batchId, phase: "unread" }); }
      draw();
    }
    for (const [field, name] of [[sourceChoice, "source"], [serviceChoice, "service"]]) field.addEventListener("change", () => {
      chosen[name] = field.value;
      problem = notice = ""; confirming = false; uncertainStart = "";
      settle();
    });
    async function act(action, after, starting = false) {
      if (busy) return;
      busy = true; problem = notice = "";
      draw();
      try { notice = await action() ?? ""; }
      catch (error) {
        problem = paidRefusal(error);
        if (starting) uncertainStart = key();
        if (["paid_estimate_changed", "paid_estimate_rose"].includes(error?.code)) asked = "";
      }
      busy = false; confirming = false;
      if (signal.aborted) return;
      // A successful or lost Start response (including a conflict) must be reconciled from the catalog.
      lookupKey = "";
      settle();
      void readFigures();
      (after && place.querySelector(after) || place.querySelector("[data-paid-state]") || panel).focus({ preventScroll: true });
    }
    function openAsk(from, isAgain) {
      const service = chosen.service, sourceId = chosen.source, at = key(), shown = estimate;
      const provider = readPaidProvider(entries.get(service).provider);
      const draft = memory.asks.get(at) ?? { id: crypto.randomUUID(), message: "" };
      memory.asks.set(at, draft);
      ask((onCancel, finish) => createAsk(h, {
        job: { service, providerText: providerLine(provider) }, estimate: shown, again: isAgain, tight: !shown.fits, message: draft.message,
        onMessage: text => { draft.message = text; }, onCancel,
        send: text => requests.ask({ sourceId, service, providerId: provider.id, disclosureVersion: shown.disclosureVersion,
          estimateMicros: shown.estimateMicros, maximumMicros: shown.maximumMicros, idempotencyKey: draft.id, ...(text && { message: text }) }),
        onDone(failure) {
          // A definite answer ends this request's key. An unconfirmed one keeps it, so it can't ask twice.
          if (failure) draft.id = crypto.randomUUID(); else memory.asks.delete(at);
          finish();
          problem = failure ? paidRefusal(failure) : "";
          notice = "";
          if (failure?.code === "paid_estimate_changed") asked = "";
          settle();
          (place.querySelector('[data-paid-act="withdraw"]') ?? place.querySelector("[data-paid-state]") ?? panel).focus({ preventScroll: true });
        },
      }), from);
    }
    async function startDirectly() {
      if (!canStart()) throw new Error("Existing paid job not checked");
      const at = key(), service = chosen.service, provider = readPaidProvider(entries.get(service).provider), shown = estimate;
      const video = sources.find(({ id }) => id === chosen.source);
      // Kept until the server answers for certain, so a second try joins the first instead of paying again.
      const start = memory.starting?.at === at && memory.starting.amount === shown.estimateMicros ? memory.starting :
        memory.starting = { at, amount: shown.estimateMicros, id: crypto.randomUUID() };
      let run;
      try {
        run = readPaidRun(await client.settings("/transcription-batches", undefined, "POST",
          directStart({ service, source: video, provider, estimate: shown, submissionId: start.id })));
      } catch (error) {
        if (refusedPaid(error)) memory.starting = undefined;
        throw error;
      }
      memory.starting = undefined;
      runs.set(run.batchId, run);
      memory.runs.set(at, { batchId: run.batchId, at: new Date().toISOString(), estimateMicros: shown.estimateMicros, provider: provider.displayName });
    }
    const act1 = (label, name, look, go, attrs = {}) => {
      const node = button(h, label, look, { "data-paid-act": name, "data-key": name, disabled: busy, ...attrs });
      node.addEventListener("click", () => go(node));
      return node;
    };
    function draw() {
      if (signal.aborted) return;
      const video = sources?.find(({ id }) => id === chosen.source);
      sourceChoice.disabled = busy || !sources?.length;
      serviceChoice.disabled = busy;
      if (!video || !offers().includes(chosen.service)) { place.replaceChildren(); return; }
      const service = chosen.service, words = paidJobs[service], lower = words.name.toLowerCase(), entry = entries.get(service);
      const provider = readPaidProvider(entry?.provider), request = latest(), allowed = entry?.forYou === "allowed", left = available();
      const priced = !!estimate && !estimate.failed && estimate.estimateMicros !== null;
      const over = priced && (left === null ? !estimate.fits : estimate.estimateMicros > left);
      const limitText = capped === null ? "This project has no monthly limit." : spending ? money(left ?? 0) + " left this month after " + money(spending.spentMicros) +
        " spent" + (spending.heldMicros ? " and " + money(spending.heldMicros) + " held" : "") + ". " + (over ? "This job doesn’t fit." : money(estimate?.estimateMicros ?? 0) + " is held while it runs.") :
        over ? "More than this project has left under its monthly limit this month." : "Fits this project’s monthly limit. The estimate is held while it runs.";
      const provided = ["Provider", provider && providerLine(provider)];
      const about1 = priced ? [provided, ["Sent", sentText(estimate.sent, true)], ["Estimate", about(estimate.estimateMicros)]] : [];
      // The server needs this person's acceptance of the provider's own terms, so they stand beside Start.
      const terms = ["Terms", provider?.disclosure.summary + " Choosing Start accepts this."];
      const own = memory.runs.get(key()), openRequest = request && ["pending", "approved"].includes(request.state);
      const startedByRequest = request?.state === "started" && (!own || Date.parse(request.updatedAt) > Date.parse(own.at));
      const durable = lookup?.job, blocksStart = lookup?.blocksStart === true;
      // A blocking receipt wins over page memory, open requests, newer other-service jobs and month changes.
      const recovered = durable && (blocksStart || durable.phase === "stopped" && !memory.over.has(durable.batchId));
      const batch = recovered ? durable.batchId : startedByRequest ? request.batchId : own?.batchId;
      const run = recovered ? durable : !openRequest && batch && !memory.over.has(batch) ? runs.get(batch) ?? { phase: "reading" } : null;
      const runAt = run && (recovered ? durable.at : startedByRequest ? request.updatedAt : own.at);
      const closed = request && ["declined", "revoked", "released", "expired", "estimate_rose"].includes(request.state) && !allowed && thisMonth(request.updatedAt);
      // A new request's answer must not be hidden by an eligible stopped job.
      // A blocking receipt still wins, and an older answer cannot hide newer work.
      const newerAnswer = closed && !blocksStart && run?.phase === "stopped" &&
        Date.parse(request.createdAt) >= Date.parse(runAt);
      const running = !newerAnswer && (blocksStart || recovered || run && !run.nothing && (run.phase !== "stopped" || thisMonth(runAt)) && (run.phase !== "done" || thisMonth(runAt)));
      const rose = request?.state === "approved" && priced && estimate.estimateMicros > request.maximumMicros;
      const changedTerms = request?.state === "approved" && priced && estimate.disclosureVersion !== request.disclosureVersion;
      const most = request && money(request.maximumMicros), decider = nameOf(request?.decidedBy);
      const askButton = (label, isAgain) => act1(label, "ask", "", node => openAsk(node, isAgain), { "aria-haspopup": "dialog", disabled: busy || !priced });
      const back = "The " + most + " reserved for it is available to the project again. Nothing was sent or charged.";
      let mode, title, tone = "", why, rows = null, actions = [], aria = "What " + lower + " would do";
      const release = () => act1("Release approval", "release", "", () => void act(() => requests.release(request).then(() => "")), {
        "aria-label": "Release the approval and its " + most + " reservation" });
      const withdraw = () => act1("Withdraw request", "withdraw", "", () => void act(() => requests.withdraw(request).then(() => "You withdrew the request. Nothing was sent or charged.")));
      const openAction = () => request?.state === "approved" ? [release()] : request?.state === "pending" ? [withdraw()] : [];
      if (!lookup || lookup.failed) {
        mode = lookup?.failed ? "lookup-error" : "checking-job";
        title = lookup?.failed ? "Couldn’t check for an existing job" : "Checking for existing paid work…";
        why = lookup?.failed ? "VERA can’t confirm that this source has no existing paid job. Check again before starting." : "";
        actions = [...(lookup?.failed ? [act1("Try again", "lookup", "", () => { lookupKey = ""; settle(); })] : []), ...openAction()];
      } else if (!blocksStart && request?.state === "pending") {
        mode = "waiting"; title = "Waiting for a Producer"; tone = "wait";
        why = "You asked " + when(request.createdAt) + " for " + lower + ", up to " + most + " (estimated " + about(request.estimateMicros) + "). " +
          (producers() || "Any Producer") + " can approve it, and you’ll see the answer here. Nothing is sent or charged yet.";
        actions = [withdraw()];
      } else if (!blocksStart && request?.state === "approved") {
        const releaseButton = release();
        mode = "approved"; aria = "Approval";
        if (rose || changedTerms) {
          mode = "rose"; title = "Needs a new approval"; tone = "wait";
          why = rose ? decider + " approved up to " + most + ", but the estimate is now " + about(estimate.estimateMicros) + ". Release this approval, then ask again for the new amount." :
            "What this provider receives has changed since " + decider + " approved this. Release this approval, then ask again.";
          actions = [releaseButton];
        } else {
          title = "Approved · ready for you to start"; tone = "go";
          why = decider + " approved " + lower + " for this source. Nothing runs until you start it. If you no longer need it, release the approval so the reserved amount goes back to the project." +
            (estimate?.failed ? " It can’t start now: " + estimate.failed : "");
          rows = priced && [["Reserved", "Up to " + most + " of this project’s monthly limit, for this job only"],
            ["Expires", lastMinute(request.expiresAt) + " if it hasn’t started. Then the reservation is released."], ...about1, terms];
          actions = [act1(priced ? "Start · " + about(estimate.estimateMicros) : "Start", "start", " ps-btn-gold", () => void act(async () => {
            if (!canStart()) throw new Error("Existing paid job not checked");
            const started = await requests.start(request, estimate);
            runs.set(started.batchId, started);
          }, undefined, true), { disabled: busy || !canStart() || !priced || rights === "not_confirmed", ...(priced && { "aria-label": "Start " + lower + ", " + about(estimate.estimateMicros) }) }), releaseButton];
        }
      } else if (running) {
        const from = request?.state === "started" && request.batchId === batch ? { provider: request.provider.displayName, estimateMicros: request.estimateMicros } :
          own?.batchId === batch ? own : null;
        const began = "Started " + when(runAt).replace(/^(?:at|on) /u, "") +
          (from ? " · " + from.provider + " · " + about(from.estimateMicros) : " · existing paid job");
        mode = run.phase; [title, tone, why] = {
          reading: [words.doing, "go", began + "."], unread: ["Started", "go", began + ". VERA couldn’t read how it’s going. Research shows the job."],
          running: [words.doing, "go", began + ", held against this month’s limit until it finishes."],
          language: ["Waiting for a language check", "wait", began + ". Confirm the source’s language in Research so it can go on."],
          done: [words.name + " finished", "go", began + ". The transcript is ready to review in Research."],
          stopped: [words.name + " stopped", "wait", began + (blocksStart ? ". Recover the existing paid work in Research; don’t start another job." : ". The job ended before it finished. Research shows why.")],
        }[run.phase];
        actions = openAction();
        if (run.phase === "stopped" && !blocksStart && !openRequest) actions = [allowed ? act1("See the estimate again…", "again", "", () => {
          memory.over.add(batch);
          // An explicitly eligible stopped job may get a new submission ID, even after a lost receipt.
          if (memory.starting?.at === key()) memory.starting = undefined;
          draw(); place.querySelector("[data-paid-state]")?.focus();
        }) : askButton("Ask again…", true)];
      } else if (rights === "not_confirmed") {
        mode = "rights"; title = "Waiting for the rights basis"; tone = "wait";
        why = "Sending a source to a paid online service waits until the project’s rights basis is confirmed. " +
          (canAct() ? "You can confirm it." : whoConfirms() + " can confirm it in Project settings › General.");
        if (canAct()) actions = [act1("Confirm the rights basis", "rights", "", () => settings.show("general", "rights"))];
      } else if (closed) {
        const at = when(request.decidedAt ?? request.updatedAt);
        mode = request.state; actions = [askButton("Ask again…", true)];
        [title, why, tone = ""] = {
          declined: ["Request declined", decider + " declined it " + at + (request.decisionMessage ? ": “" + request.decisionMessage + "”" : ".") + " Nothing was sent or charged."],
          revoked: ["Approval revoked", decider + " revoked the approval before the job started. " + back],
          released: ["Approval released", "You released the approval " + when(request.updatedAt) + ". " + back],
          expired: ["Approval expired", "The approval ended before the job started. " + back],
          estimate_rose: ["Needs a new approval", "The estimate rose above the " + most + " asked for. Ask again for the new amount. Nothing was sent or charged.", "wait"],
        }[request.state];
      } else if (!estimate) {
        mode = "estimating"; title = "Working out the estimate…"; why = "";
      } else if (!priced) {
        mode = "unpriced"; title = "No estimate"; tone = "wait";
        why = (estimate.failed ?? "VERA can’t price this job, because it couldn’t read the source’s length from YouTube or the provider has no price.") +
          " Without an estimate nothing paid can be asked for or started.";
        actions = [act1("Try again", "estimate", "", () => { asked = ""; settle(); })];
      } else if (!allowed) {
        mode = "ask"; title = words.name + ": approval required"; rows = [...about1, ["Monthly limit", limitText]];
        why = words.name + " needs a Producer’s approval on this project. Here’s what it would do. Nothing is sent until a Producer approves and you start it.";
        actions = [askButton("Ask a Producer…", false)];
      } else if (over) {
        mode = "over"; title = "Can’t start " + lower; tone = "wait"; rows = [...about1, ["Monthly limit", limitText]];
        why = "The estimate is " + about(estimate.estimateMicros) + ", which is more than this project has left under its monthly limit this month. " +
          (canAct() ? "You can raise the limit above." : "A Producer can raise the limit.");
        actions = [canAct() ? act1("Change the monthly limit…", "limit", "", () => settings.show("paid", "limit")) : askButton("Ask a Producer…", false)];
      } else if (confirming) {
        mode = "confirm"; title = "Before you start"; aria = "Before you start"; rows = [...about1, ["Monthly limit", limitText], terms];
        why = "Here’s what " + lower + " will do before you start it.";
        actions = [act1("Start · " + about(estimate.estimateMicros), "start", " ps-btn-gold", () => void act(startDirectly, undefined, true), { disabled: busy || !canStart() }),
          act1("Cancel", "cancel", "", () => { confirming = false; draw(); place.querySelector('[data-paid-act="online"]')?.focus(); })];
      } else {
        mode = "can"; title = run?.nothing ? "This source already has a transcript" : words.name + ": allowed for you";
        why = run?.nothing ? "It already has what you asked for, so nothing was started or charged." : "You can " + words.verb.toLowerCase() + " it online; you’ll see the estimate first.";
        actions = [act1(words.verb + " online…", "online", "", () => { confirming = true; draw(); place.querySelector("[data-paid-facts]")?.focus(); })];
      }
      redraw(place, [h("div", "ps-source-job", { "data-paid-mode": mode },
        h("div", "ps-job-head", null, h("span", "ps-source-name", null, video.title), h("span", "ps-figure", null, [
          Number.isSafeInteger(video.durationMs) && video.durationMs > 0 && length(video.durationMs / 1000), languageName(video.sourceLanguage)].filter(Boolean).join(" · "))),
        h("span", "ps-source-state" + (tone && " ps-source-" + tone), { "data-paid-state": "1", "data-key": "state", role: "status", tabindex: "-1" }, busy ? "Working…" : title),
        notice && h("span", "ps-source-why", null, notice),
        why && h("span", "ps-source-why", { "data-paid-why": "1" }, why),
        mode === "waiting" && request.message && note(h, "Your message: “" + request.message + "”"),
        rows && facts(h, rows, { "data-paid-facts": "1", "data-key": "facts", tabindex: "-1", "aria-label": aria }),
        problem && h("div", "ps-failed", { role: "alert" }, h("span", "", null, problem)),
        actions.length > 0 && h("div", "ps-actions ps-wrap", null, actions),
        mode === "over" && note(h, "Transcripts, translations and narration already made stay available."))]);
    }
    return { draw, settle };
  }
}

const languages = new Intl.DisplayNames("en", { type: "language", fallback: "none" });
function languageName(tag) {
  try { return tag && languages.of(tag) || ""; } catch { return ""; }
}
