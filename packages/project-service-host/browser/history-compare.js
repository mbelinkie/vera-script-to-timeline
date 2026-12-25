import { loadHistoryComparison } from "./history-comparison-model.js";
export { loadHistoryComparison } from "./history-comparison-model.js";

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
