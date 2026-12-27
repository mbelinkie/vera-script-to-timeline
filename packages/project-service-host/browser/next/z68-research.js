// TL1107: an explicit decision for each saved Research occurrence, not each
// source clip. The same Research clip can have several independently saved uses.
import { captureExtraSource, sameExtraSource } from "./z68-extras-model.js";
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
const stopped = message => ({ ok: false, message });

// The decision is based on the existing authorized Compare API, not the
// Library catalog (which can say a clip changed but cannot authorize Use).
// Collect decisions first: Cancel on any occurrence leaves every pin untouched.
export async function resolveExtraResearch({ source, state, compare, decide, rangeChoice, sorting = false, current = () => true }) {
  const initial = state();
  const uses = initial?.document && extraResearchUses(initial.document, source);
  if (!uses) return stopped("The saved item changed. Choose it again.");
  const decisions = [];
  for (const [index, use] of uses.entries()) {
    let view;
    try { if (use.id) view = await compare(use.id); } catch { /* unverifiable */ }
    if (!current() || !sameExtraSource(state()?.document, source)) return stopped("The saved item changed. Choose it again.");
    if (matches(view, use) && view.kind === "current") continue;
    const verified = matches(view, use) && view.kind === "update_available" &&
      Number.isSafeInteger(view.changed?.clipVersion) && view.changed.clipVersion > use.pin.clipVersion &&
      validRange(view.saved) && validRange(view.changed);
    const choice = await decide({ use, view: verified ? view : null, index, total: uses.length });
    if (!current() || !sameExtraSource(state()?.document, source)) return stopped("The saved item changed. Choose it again.");
    if (choice === "cancel") return stopped("");
    if (choice === "update") {
      if (!verified) return stopped("This Research range could not be verified. The item stays in Stash.");
      decisions.push(view);
    } else if (choice !== "keep") return stopped("");
  }
  let fresh = source;
  for (const view of decisions) {
    const before = state();
    if (!current() || !sameExtraSource(before?.document, fresh)) return stopped("The saved item changed. Choose it again.");
    const result = await rangeChoice("update", view);
    // Sorting owns the writer. Never circumvent its lease or accept a stale
    // preview. If the writer cannot update/follow, leave the saved item alone.
    if (!result?.ok || sorting) return stopped(sorting
      ? "Sorting cannot follow this range change. The item stays in Stash. Return to the script before using the current range."
      : "The Research range could not be updated. The item stays in Stash. Choose it again.");
    if (result.continuation === false)
      return stopped("The range was updated, but the saved script could not be confirmed. The item stays in Stash. Choose it again.");
    const after = state();
    const next = current() && after?.document && captureExtraSource(after.document, fresh.id);
    // The trusted range write changes exactly one revision. Do not recapture
    // an unrelated edit, newer saved source, or changed destination as consent.
    if (!next || next.projectId !== fresh.projectId || next.documentId !== fresh.documentId ||
        next.groupId !== fresh.groupId || JSON.stringify(next.ids) !== JSON.stringify(fresh.ids) ||
        after.revision !== before.revision + 1 ||
        JSON.stringify(after.document.activeDraft) !== JSON.stringify(before.document.activeDraft) ||
        savedRangeUse(after.document, view.occurrenceId)?.pin.clipVersion !== view.changed.clipVersion)
      return stopped("The range was updated, but the saved item or script changed. It stays in Stash. Choose it again.");
    fresh = next;
  }
  if (!current() || !sameExtraSource(state()?.document, fresh)) return stopped("The saved item changed. Choose it again.");
  return { ok: true, source: fresh, document: state().document, updated: decisions.length > 0 };
}

// Region-owned choice wiring. The page only exposes its current writer/read
// capabilities; it does not import or project the Extras region.
export async function resolveExtraSource(view, saved, source, sorting = false) {
  const actions = saved.scriptActions;
  if (!actions) return stopped("The saved item could not be verified. Choose it again.");
  const projectId = saved.project.projectId;
  return resolveExtraResearch({ source, sorting, current: actions.captureCurrent(), state: actions.state,
    async compare(id) {
      const response = await actions.request("/authoring/projects/" + projectId + "/research-choices/" + encodeURIComponent(id),
        { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { ...actions.headers() }, signal: AbortSignal.timeout(40_000) });
      return response.ok ? await response.json() : null;
    },
    decide: choice => extraResearchNotice(view.document, source.id, choice),
    async rangeChoice(choice, comparison) {
      const result = await actions.rangeChoice(choice, comparison,
        { selector: '[data-xrestore=' + JSON.stringify(source.id) + ']' });
      // Follow the existing saved-page barrier before recapturing a source.
      if (result.ok && choice === "update") {
        try { await actions.followSaved(); }
        catch { return { ...result, continuation: false }; }
      }
      return result;
    },
  });
}

export async function confirmSortingSources(view, saved, sources) {
  for (const source of sources) {
    const result = await resolveExtraSource(view, saved, source, true);
    if (!result.ok) {
      if (result.message) view.alert(result.message);
      return false;
    }
  }
  return true;
}

/** TL1107's amber notice lives with the saved item. During the Sorting
 * acceptance modal it lives inside that modal, whose other choices are paused. */
export function extraResearchNotice(document, sourceId, { use, view, index, total }) {
  const active = document.activeElement;
  const sortingDialog = document.querySelector("[data-z56-dialog][open]");
  const item = [...document.querySelectorAll("[data-z68-extras] [data-sitem]")].find(node => node.getAttribute("data-sitem") === sourceId);
  const host = sortingDialog ?? item?.querySelector("[data-sbox]");
  // If the item or decision is no longer visible, never offer a detached write.
  if (!host) return Promise.resolve("cancel");
  const notice = document.createElement("div");
  notice.setAttribute("data-z68-research-notice", "");
  notice.setAttribute("data-stale", use.id ?? sourceId);
  notice.setAttribute("role", "group");
  const heading = document.createElement("strong");
  heading.textContent = view ? "Changed in Research" : "Research range could not be verified";
  notice.setAttribute("aria-label", heading.textContent);
  const text = document.createElement("p");
  const pin = use.pin;
  const saved = pin.loggedSelection;
  const old = validRange({ startMs: saved?.exportStartMs, endMs: saved?.exportEndMs })
    ? { startMs: saved.exportStartMs, endMs: saved.exportEndMs } : null;
  const ranges = view ? rangePair(view.saved, view.changed) : old ? rangePair(old, old) : null;
  text.textContent = (total > 1 ? "Clip " + (index + 1) + " of " + total + ". " : "") +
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
      if (choice !== "cancel") node.setAttribute(choice === "update" ? "data-stale-a" : "data-stale-b", use.id ?? sourceId);
      node.addEventListener("click", () => done(choice)); actions.append(node);
      return node;
    };
    if (view) button("update", "Use " + ranges.changed);
    button("keep", ranges ? "Keep " + ranges.saved : "Keep saved");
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
