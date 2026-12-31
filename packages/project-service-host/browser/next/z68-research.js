// TL1107: an explicit decision for each saved Research occurrence, not each
// source clip. The same Research clip can have several independently saved uses.
import { captureExtraSource, sameExtraSource } from "./z68-extras-model.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
import { savedRangeUse, rangePair } from "./z36-range-model.js";

export function extraResearchUses(document, source) {
  if (!sameExtraSource(document, source)) return null;
  const rows = (document.stash ?? []).flatMap(bundle => bundle.rows).filter(row => source.ids.includes(row.id));
  const uses = [];
  const add = (id, pin) => { if (pin) uses.push({ id, pin }); };
  const visual = (id, owner) => add(id, owner.researchClip);
  for (const row of rows) {
    if (row.type === "visual_only") {
      visual(row.id, row);
      for (const child of row.additionalVisuals ?? []) visual(child.payload?.payloadId, child);
    } else if (row.type === "narration") {
      const clip = row.attachedFootage?.clip;
      if (clip) visual(clip.id, clip);
      for (const owner of [...(row.primaryVisualSequence?.slots ?? []), ...(row.unattachedVisuals ?? []), ...(row.overlayEvents ?? [])])
        add(owner.payload?.payloadId, owner.payload?.researchClip);
    }
  }
  return uses;
}

const matches = (view, use) => !!view && typeof use.id === "string" &&
  view.occurrenceId?.toLowerCase() === use.id.toLowerCase() &&
  view.researchProjectId === use.pin.researchProjectId && view.clipId === use.pin.clipId &&
  view.saved?.clipVersion === use.pin.clipVersion;
const validRange = range => Number.isSafeInteger(range?.startMs) && range.startMs >= 0 &&
  Number.isSafeInteger(range.endMs) && range.endMs > range.startMs;
const sameReview = (a, b) => a.occurrenceId === b.occurrenceId && a.saved.clipVersion === b.saved.clipVersion &&
  a.changed.clipVersion === b.changed.clipVersion && a.changed.startMs === b.changed.startMs && a.changed.endMs === b.changed.endMs;
const stopped = message => ({ ok: false, message });

// The decision is based on the existing authorized Compare API, not the
// Library catalog (which can say a clip changed but cannot authorize Use).
// Collect decisions first: Cancel on any occurrence leaves every pin untouched.
// Nothing is written here. `updates` are the ranges the writer chose to use; whoever
// places the item saves them in the same revision, so it is one Undo (#2229).
export async function resolveExtraResearch({ source, state, compare, decide, current = () => true }) {
  const initial = state();
  const uses = initial?.document && extraResearchUses(initial.document, source);
  if (!uses) return stopped("The saved item changed. Choose it again.");
  const updates = [];
  for (const [index, use] of uses.entries()) {
    let view;
    try { if (use.id) view = await compare(use.id); } catch { /* unverifiable */ }
    if (!current() || !sameExtraSource(state()?.document, source)) return stopped("The saved item changed. Choose it again.");
    if (matches(view, use) && view.kind === "current") continue;
    const verified = matches(view, use) && view.kind === "update_available" &&
      Number.isSafeInteger(view.changed?.clipVersion) && view.changed.clipVersion > use.pin.clipVersion &&
      validRange(view.saved) && validRange(view.changed);
    // Chosen when the item joined Sorting, and Research still logs that exact range.
    if (verified && source.updates?.some(chosen => sameReview(chosen, view))) { updates.push(view); continue; }
    const choice = await decide({ use, view: verified ? view : null, index, total: uses.length });
    if (!current() || !sameExtraSource(state()?.document, source)) return stopped("The saved item changed. Choose it again.");
    if (choice === "cancel") return stopped("");
    if (choice === "update") {
      if (!verified) return stopped("This Research range could not be verified. The item stays in Stash.");
      updates.push(view);
    } else if (choice !== "keep") return stopped("");
  }
  return { ok: true, source: { ...source, updates }, updates };
}

// Review responses are per saved occurrence, never a lookup by display text.
export function quoteReviewChoice(item, response, choice) {
  if (!item?.originalQuoteCue || response?.itemId !== item.id || !same(response.saved, item.quote) ||
      !/^[0-9a-f]{64}$/u.test(response.proof ?? "")) return null;
  if (response.kind === "removed")
    return choice === "restore_removed" ? { kind: "removed", proof: response.proof } : null;
  const saved = item.quote, current = response.current;
  if (!current || !["researchProjectId", "researchSourceId", "researchQuoteId"].every(key => current[key] === saved[key]) ||
      !Number.isSafeInteger(response.version) || current.researchQuoteVersion !== response.version ||
      typeof current.displayText !== "string") return null;
  if (response.kind === "current" && response.version === saved.researchQuoteVersion)
    return { kind: "current", version: response.version, proof: response.proof };
  if (response.kind === "changed" && response.version > saved.researchQuoteVersion &&
      ["use_current", "keep_saved"].includes(choice))
    return { kind: "changed", version: response.version, choice, proof: response.proof };
  return null;
}

export async function resolveExtraQuote({ source, state, compare, decide, current = () => true }) {
  const stillCurrent = () => current() && sameExtraSource(state()?.document, source);
  const initial = state()?.document;
  if (!stillCurrent()) return stopped("The saved quote changed. Choose it again.");
  const item = initial.stashResearchItems?.find(item => item.id === source.id);
  let response;
  try { response = await compare(item.id); } catch { /* unavailable */ }
  if (!stillCurrent()) return stopped("The saved quote changed. Choose it again.");
  // Validate both possible review shapes before allowing any UI choice.
  const candidate = quoteReviewChoice(item, response, response?.kind === "removed" ? "restore_removed" : "keep_saved");
  if (!candidate) return stopped("The saved quote could not be verified in Research. It stays in Stash.");
  const choice = candidate.kind === "current" ? null : await decide(response);
  if (!stillCurrent()) return stopped("The saved quote changed. Choose it again.");
  if (choice === "cancel") return stopped("");
  const review = quoteReviewChoice(item, response, choice);
  if (!review) return stopped("Choose the reviewed wording.");
  const wording = review.choice === "use_current" ? response.current : response.saved;
  const expected = { ...wording, templateRevision: item.quote.templateRevision };
  delete expected.templateProjectRevisionId;
  if (item.quote.templateProjectRevisionId !== undefined) expected.templateProjectRevisionId = item.quote.templateProjectRevisionId;
  delete expected.sourceRemoved;
  if (review.kind === "removed") expected.sourceRemoved = true;
  return { ok: true, source: { ...source, quoteReview: review, quoteExpected: expected }, updates: [] };
}

// Region-owned choice wiring. The page only exposes its current writer/read
// capabilities; it does not import or project the Extras region.
export async function resolveExtraSource(view, saved, source) {
  const actions = saved.scriptActions;
  if (!actions) return stopped("The saved item could not be verified. Choose it again.");
  const projectId = saved.project.projectId;
  if (source.quoteCue) return resolveExtraQuote({ source, current: actions.captureCurrent(), state: actions.state,
    async compare(id) {
      const common = { credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { ...actions.headers() }, signal: AbortSignal.timeout(40_000) };
      const headResponse = await actions.request("/authoring/projects/" + projectId + "/document", { ...common, method: "GET" });
      const head = headResponse.ok && await headResponse.json();
      if (!head || !sameExtraSource(head.document, source)) return null;
      const response = await actions.request("/authoring/research-stash", { ...common, method: "POST",
        headers: { ...common.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "review_quote", timelineProjectId: projectId, document: head.document,
          expectedDocumentRevision: head.document.rowEditRevision ?? 0, itemId: id }) });
      return response.ok ? await response.json() : null;
    },
    decide: response => extraResearchNotice(view.document, source.id, { quote: response }),
  });
  return resolveExtraResearch({ source, current: actions.captureCurrent(), state: actions.state,
    async compare(id) {
      const response = await actions.request("/authoring/projects/" + projectId + "/research-choices/" + encodeURIComponent(id),
        { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { ...actions.headers() }, signal: AbortSignal.timeout(40_000) });
      return response.ok ? await response.json() : null;
    },
    decide: choice => extraResearchNotice(view.document, source.id, choice),
  });
}

export async function confirmSortingSources(view, saved, sources, use = () => {}) {
  for (const source of sources) {
    // The exact quote proof is revalidated by the protected replay on Accept;
    // a changed source refuses acceptance rather than silently changing text.
    if (source.quoteCue) continue;
    const result = await resolveExtraSource(view, saved, source);
    if (!result.ok) {
      if (result.message) view.alert(result.message);
      return false;
    }
    use(source.id, result.updates);
  }
  return true;
}

/** TL1107's amber notice lives with the saved item. During the Sorting
 * acceptance modal it lives inside that modal, whose other choices are paused. */
export function extraResearchNotice(document, sourceId, { use, view, index, total, quote }) {
  const active = document.activeElement;
  const sortingDialog = document.querySelector("[data-z56-dialog][open]");
  const item = [...document.querySelectorAll("[data-z68-extras] [data-sitem]")].find(node => node.getAttribute("data-sitem") === sourceId);
  const host = sortingDialog ?? item?.querySelector("[data-sbox]");
  // If the item or decision is no longer visible, never offer a detached write.
  if (!host) return Promise.resolve("cancel");
  const notice = document.createElement("div");
  notice.setAttribute("data-z68-research-notice", "");
  notice.setAttribute("data-stale", use?.id ?? sourceId);
  notice.setAttribute("role", "group");
  const heading = document.createElement("strong");
  heading.textContent = quote?.kind === "removed" ? "Removed from Research" : quote || view ? "Changed in Research" : "Research range could not be verified";
  notice.setAttribute("aria-label", heading.textContent);
  const text = document.createElement("p");
  const pin = use?.pin;
  const saved = pin?.loggedSelection;
  const old = validRange({ startMs: saved?.exportStartMs, endMs: saved?.exportEndMs })
    ? { startMs: saved.exportStartMs, endMs: saved.exportEndMs } : null;
  const ranges = view ? rangePair(view.saved, view.changed) : old ? rangePair(old, old) : null;
  if (quote) text.textContent = quote.kind === "removed" ? "Research removed this quote. You can restore the saved text, marked as removed: “" + quote.saved.displayText + "”." :
    "Research now says: “" + quote.current.displayText + "”. Stash keeps: “" + quote.saved.displayText + "”. Choose which wording to restore.";
  else text.textContent = (total > 1 ? "Clip " + (index + 1) + " of " + total + ". " : "") +
    (pin.video?.title ? pin.video.title + ". " : "") + (view
      ? "Research now logs " + ranges.changed + ". Stash keeps " + ranges.saved + ". Choose one to restore it."
      : "Stash keeps the saved source" + (ranges ? " (" + ranges.saved + ")" : "") + ". Keep it or cancel.");
  const actions = document.createElement("div");
  notice.append(heading, text, actions);
  return new Promise(resolve => {
    let finished = false;
    const observer = new document.defaultView.MutationObserver(() => {
      if (!notice.isConnected) done("cancel");
    });
    const done = choice => {
      if (finished) return;
      finished = true;
      observer.disconnect();
      notice.remove();
      if (active?.isConnected && !active.disabled) active.focus({ preventScroll: true });
      resolve(choice);
    };
    const button = (choice, label) => {
      const node = document.createElement("button");
      node.type = "button"; node.textContent = label; node.dataset.z68ResearchChoice = choice;
      if (choice !== "cancel") node.setAttribute(["update", "use_current", "restore_removed"].includes(choice) ? "data-stale-a" : "data-stale-b", use?.id ?? sourceId);
      node.addEventListener("click", () => done(choice)); actions.append(node);
      return node;
    };
    if (quote?.kind === "removed") button("restore_removed", "Restore");
    else if (quote) {
      button("use_current", "Use current text");
      button("keep_saved", "Keep this text");
    } else {
      if (view) button("update", "Use " + ranges.changed);
      button("keep", ranges ? "Keep " + ranges.saved : "Keep saved");
    }
    const cancel = button("cancel", "Cancel");
    notice.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); done("cancel"); }
    });
    if (sortingDialog) host.append(notice);
    else host.insertBefore(notice, host.children[1] ?? null);
    observer.observe(document.body, { childList: true, subtree: true });
    notice.scrollIntoView({ block: "nearest" });
    cancel.focus({ preventScroll: true });
  });
}
