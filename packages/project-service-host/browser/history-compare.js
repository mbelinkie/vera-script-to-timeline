// Read-only comparison of two acknowledged, immutable revisions. The server's
// semantic changes remain authoritative (including relative order, #717).
const MAX_EXCERPT = 480;
const MAX_VISIBLE_CHANGES = 200;
const fieldLabels = {
  order: "Relative row order", orderKey: "Order key", type: "Row type",
  text: "Prose", content: "Content", tokens: "Word identities / anchors",
  primaryVisualSequence: "Picture cards / boundaries", overlayEvents: "Overlay cards / timing anchors",
  payload: "Card properties", additionalVisuals: "Additional picture cards",
  visualOnlyTiming: "Card timing", placement: "Placement / anchors",
  displayAttachment: "Display attachment / anchors", annotations: "Annotations / anchors",
  rowReferences: "Row references / anchors", rowTransitions: "Transitions",
  rowAudioSpans: "Audio spans / anchors",
  presenterReadings: "Take choices", presenterPickups: "Pickups", presenterCuts: "Cut flags and settings",
  presenterShortlist: "Shortlisted takes", presenterRemoved: "Take choices of deleted sentences", state: "Row state",
  title: "Title", version: "Entity version", notes: "Notes", role: "Card role",
};
const surfaceLabels = { document: "Document", draft_block: "Row", supporting_item: "Supporting card" };
const kindLabels = { added: "Added", removed: "Removed", modified: "Modified", reordered: "Reordered" };
const labelField = field => Object.hasOwn(fieldLabels, field) ? fieldLabels[field] : field.replace(/([a-z])([A-Z])/g, "$1 $2");

function excerpt(value, start) {
  if (value === null) return { text: null, truncated: false };
  const chars = Array.from(value);
  const offset = Math.min(Math.max(0, start - 80), Math.max(0, chars.length - MAX_EXCERPT));
  const end = Math.min(chars.length, offset + MAX_EXCERPT);
  return { text: (offset ? "…" : "") + chars.slice(offset, end).join("") + (end < chars.length ? "…" : ""),
    truncated: offset > 0 || end < chars.length };
}
function prosePair(before, after) {
  if (before === after || (before === null && after === null)) return null;
  const a = Array.from(before ?? ""), b = Array.from(after ?? "");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  return { before: excerpt(before, start), after: excerpt(after, start) };
}

function index(document, surface) {
  const items = surface === "draft_block" ? document.activeDraft.blocks :
    surface === "supporting_item" ? document.activeDraft.supportingItems : [document];
  return new Map(items.map((item, i) => [item.id, { item, position: i + 1 }]));
}
function prose(item, surface) {
  if (!item) return null;
  const value = surface === "document" ? item.title : surface === "supporting_item" ? item.content : item.type === "section" ? item.title : item.text;
  return typeof value === "string" ? value : null;
}
function validRevision(view, projectId, revision, documentId) {
  return view?.projectId === projectId && view.revision === revision &&
    view.attribution?.revision === revision && view.attribution.digest === view.digest &&
    view.document?.projectId === projectId && view.document.id === documentId;
}

/** Load only the named checkpoint's source and the explicitly supplied saved head. */
export async function loadHistoryComparison({ projectId, checkpoint, savedHead, getRevision, compareRevisions }) {
  const validNumber = n => Number.isSafeInteger(n) && n >= 0;
  if (!projectId || (checkpoint.projectId !== undefined && checkpoint.projectId !== projectId) ||
      !validNumber(checkpoint.sourceRevision) || !validNumber(savedHead)) throw new Error("Saved comparison unavailable");
  const fromRevision = checkpoint.sourceRevision;
  const [before, after, diff] = await Promise.all([
    getRevision(projectId, fromRevision),
    getRevision(projectId, savedHead),
    compareRevisions(projectId, fromRevision, savedHead),
  ]);
  if (!validRevision(before, projectId, fromRevision, checkpoint.documentId) ||
      !validRevision(after, projectId, savedHead, checkpoint.documentId) ||
      before.digest !== checkpoint.sourceDigest || diff?.projectId !== projectId ||
      diff.from?.revision !== fromRevision || diff.from.digest !== before.digest ||
      diff.to?.revision !== savedHead || diff.to.digest !== after.digest ||
      !Array.isArray(diff.changes) || !validNumber(diff.totalChanges) ||
      diff.totalChanges < diff.changes.length || diff.truncated !== (diff.totalChanges > diff.changes.length)) {
    throw new Error("Saved comparison unavailable");
  }
  const surfaces = ["document", "draft_block", "supporting_item"];
  const left = new Map(surfaces.map(s => [s, index(before.document, s)]));
  const right = new Map(surfaces.map(s => [s, index(after.document, s)]));
  const changes = diff.changes.slice(0, MAX_VISIBLE_CHANGES).map(change => {
    const a = left.get(change.surface)?.get(change.entityId);
    const b = right.get(change.surface)?.get(change.entityId);
    if (!surfaces.includes(change.surface) || !Object.hasOwn(kindLabels, change.kind) ||
        (change.kind === "added" ? a || !b : change.kind === "removed" ? !a || b : !a || !b)) {
      throw new Error("Saved comparison unavailable");
    }
    const position = change.surface === "document" ? "" :
      a && b && a.position !== b.position && change.fields.includes("order")
        ? " " + a.position + " → " + b.position : " " + (b ?? a).position;
    return {
      heading: kindLabels[change.kind] + " " + surfaceLabels[change.surface] + position,
      fields: change.fields.map(labelField),
      prose: prosePair(prose(a?.item, change.surface), prose(b?.item, change.surface)),
    };
  });
  return { changes, totalChanges: diff.totalChanges, truncated: diff.truncated || diff.totalChanges > changes.length };
}

/** The owner calls select on context/selection changes and destroy on removal.
 * Optional checkpoints are the authorized picker choices supplied by the owner;
 * the selected checkpoint is always included. Only the results region changes
 * while a selection loads, so keyboard focus stays on the native picker.
 */
export function mountHistoryCompare({ root, projectId, checkpoint, savedHead, getRevision, compareRevisions, checkpoints = [] }) {
  const node = (tag, text = "") => {
    const el = root.ownerDocument.createElement(tag);
    el.textContent = text;
    return el;
  };
  const section = node("section"); section.className = "history-compare";
  const heading = node("h3");
  const label = node("label", "Checkpoint");
  const picker = node("select"); label.append(picker);
  const approval = node("p");
  const result = node("div"); result.setAttribute("aria-live", "polite");
  section.append(heading, label, approval, result);
  root.replaceChildren(section);
  let epoch = 0, destroyed = false, choices = new Map();
  let current = { projectId, checkpoint, savedHead, checkpoints };
  const status = (message, error = false) => {
    const p = node("p", message); p.setAttribute("role", error ? "alert" : "status");
    result.replaceChildren(p);
    if (error) {
      const retry = node("button", "Try again"); retry.type = "button";
      retry.onclick = () => { picker.focus(); void select(current); };
      result.append(retry);
    }
  };
  async function select(next) {
    if (destroyed) return;
    current = next;
    const request = ++epoch;
    const selected = next.checkpoint;
    choices = new Map((next.checkpoints ?? []).map(c => [c.checkpointId, c]));
    choices.set(selected.checkpointId, selected);
    heading.textContent = "Compare with now · saved revision " + (next.savedHead ?? "unavailable");
    picker.replaceChildren(...[...choices.values()].map(c => {
      const option = node("option", c.name + " · revision " + c.sourceRevision + " · " + (c.approval ? "Approved" : "Not approved"));
      option.value = c.checkpointId; return option;
    }));
    picker.value = selected.checkpointId;
    approval.textContent = selected.approval ? "Approved by " + selected.approval.approvedBy : "Not approved";
    status("Loading saved comparison…");
    try {
      const comparison = await loadHistoryComparison({ ...next, getRevision, compareRevisions });
      if (destroyed || request !== epoch || section.parentNode !== root) return;
      const title = node("h4", selected.name + " (revision " + selected.sourceRevision + ") → saved revision " + next.savedHead);
      result.replaceChildren(title);
      if (!comparison.totalChanges) result.append(node("p", "No changes between these saved revisions."));
      else {
        result.append(node("p", comparison.changes.length + " of " + comparison.totalChanges + " changes shown." +
          (comparison.truncated ? " Comparison truncated." : "")));
        const list = node("ul");
        for (const change of comparison.changes) {
          const li = node("li"); li.append(node("h5", change.heading));
          if (change.fields.length) li.append(node("p", change.fields.join(" · ")));
          if (change.prose) {
            for (const [label, side] of [["Before", change.prose.before], ["After", change.prose.after]]) {
              const p = node("p"); p.append(node("strong", label + ": "), node("span", side.text === null ? "No prose" : side.text || "(empty)"));
              if (side.truncated) p.append(node("span", " (excerpt truncated)"));
              li.append(p);
            }
          }
          list.append(li);
        }
        result.append(list);
      }
    } catch {
      if (!destroyed && request === epoch && section.parentNode === root) status("Saved comparison unavailable. Try again.", true);
    }
  }
  picker.onchange = () => {
    const choice = choices.get(picker.value);
    if (choice) void select({ ...current, checkpoint: choice });
  };
  const ready = select(current);
  return { ready, select, destroy() { destroyed = true; epoch++; section.remove(); } };
}
