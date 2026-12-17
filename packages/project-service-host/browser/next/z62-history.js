import { instantiate } from "./z62-history.generated.js";
import { instantiate as checkpointLabel } from "./z62-checkpoint-label.generated.js";
import { instantiate as checkpointControls } from "./z62-checkpoint-controls.generated.js";
import { authorColor, displayAuthor, localShortTime } from "./author-presentation.js";
import { readHistory } from "./z62-history-data.js";
import { comparisonBasis, savedBasis, compareSaved, createCheckpointSession, createRestoreSession } from "./z62-history-actions.js";

const sessions = new WeakMap();

const unavailable = { status: "unavailable", revisions: [], checkpoints: [] };
const attribution = (row, current = false) => (current ? "revision " : "Revision ") + row.revision +
  " · " + displayAuthor(row.actorDisplayName, row.actorId) + " · " + localShortTime(row.createdAt);

export function renderHistory(document, viewport, saved, result, view = {}) {
  const available = result.status === "available";
  const head = available ? result.revisions[0] : undefined;
  const values = {
    "0:id": "r32-history", "0:aria-label": "History", "0:data-r32hist": "1",
    "0.0.0.0:text": "History", "0.0.1:data-r32hist-close": "1", "0.0.1.0:text": "Close",
    "0.1:data-r32head": "1",
    "0.1.0.0:text": "Current: " + (head ? attribution(head, true) : "revision " + saved.head.revision),
    "0.3.0:text": "Checkpoints", "0.4:data-r32cp": "",
    "0.4.3.0:data-r32cp-compare": "", "0.4.3.0.0:text": "Compare with now",
    "0.4.3.1:data-r32cp-restore": "", "0.4.3.1.0:text": "Restore…",
    "0.6.0:text": "Revisions", "0.7:aria-label": "Revisions, newest first", "0.7:data-r32revs": "1",
  };
  const part = (path, shallow = false, bindings = values) =>
    instantiate(document, viewport, bindings, { path, shallow });
  const status = message => {
    const node = document.createElement("span");
    node.setAttribute("role", "status");
    node.textContent = message;
    return node;
  };
  const root = part("0", true);
  root.setAttribute("data-z62-history", result.status);
  const currentLine = part("0.1");
  currentLine.setAttribute("title", values["0.1.0.0:text"]);
  root.append(part("0.0"), currentLine);
  // The generator refuses forms and their CSS. The locked checkpoint card
  // has the same authored group layout as the form; reuse its lifted shell
  // with separately captured label and control row, never a submitting form.
  const checkpointShell = () => {
    const shell = part("0.4", true);
    shell.removeAttribute("data-r32cp");
    return shell;
  };
  const form = checkpointShell();
  form.setAttribute("data-r32cp-form", "1");
  form.append(checkpointLabel(document, viewport, {
    "0:for": "r32-cp-name", "0.0:text": "Name a checkpoint of revision ",
    "0.1.0:text": String(view.pending?.basis.revision ?? saved.head.revision),
  }), checkpointControls(document, viewport, {
    "0.0:id": "r32-cp-name", "0.0:placeholder": "e.g. Cut for Dana", "0.0:value": view.name ?? "",
    "0.1:data-r32cp-save": "1", "0.1.0:text": view.busy ? "Saving…" : view.pending ? "Retry save" : "Save",
  }));
  root.append(form);
  if (view.error) root.append(status(view.error));
  root.append(part("0.3"));
  const checkpoints = available ? result.checkpoints ?? [] : [];
  if (available && !checkpoints.length) {
    const empty = status("No named checkpoints.");
    empty.setAttribute("data-z62-checkpoint-empty", "");
    root.append(empty);
  }
  for (const row of checkpoints) {
    const card = part("0.4", false, {
      ...values,
      "0.4:data-r32cp": row.checkpointId,
      "0.4.0.0.0:text": row.name,
      "0.4.1.0.0:text": "Revision " + row.sourceRevision + " · " + displayAuthor(row.createdByDisplayName, row.createdBy) + " · " + localShortTime(row.createdAt),
      "0.4.2.0.0:text": row.approval
        ? "Approved by " + displayAuthor(row.approvedByDisplayName, row.approval.approvedBy) : "Not approved",
      "0.4.3.0:data-r32cp-compare": row.checkpointId,
      "0.4.3.1:data-r32cp-restore": row.checkpointId,
    });
    card.setAttribute("data-z62-approved", String(!!row.approval));
    root.append(card);
  }
  if (view.comparison) {
    const panel = document.createElement("section");
    panel.setAttribute("data-z62-comparison", "1");
    panel.setAttribute("aria-label", "Saved comparison");
    const text = (tag, value) => {
      const node = document.createElement(tag);
      node.textContent = value;
      return node;
    };
    const comparison = view.comparison;
    panel.append(text("h3", "Compare saved revision " + comparison.fromRevision + " with saved revision " + comparison.toRevision));
    if (comparison.loading) panel.append(status("Loading saved comparison…"));
    else if (comparison.error) panel.append(status(comparison.error));
    else {
      panel.append(status(comparison.totalChanges === 0 ? "No changes between these saved revisions." :
        comparison.totalChanges + " changes" + (comparison.truncated ? " (showing first " + comparison.changes.length + ")" : "")));
      for (const change of comparison.changes) {
        panel.append(text("h4", change.heading), text("p", change.fields.join(" · ")));
        if (change.prose) for (const [label, excerpt] of [["Before", change.prose.before], ["After", change.prose.after]]) {
          panel.append(text("p", label + ": " + (excerpt.text ?? "—") + (excerpt.truncated ? " (excerpt)" : "")));
        }
      }
    }
    root.append(panel);
  }
  if (view.restoreError) root.append(status(view.restoreError));
  if (view.restoreSelection || view.restorePending) {
    const selected = view.restorePending?.checkpoint ?? view.restoreSelection;
    const panel = document.createElement("section");
    panel.setAttribute("data-z62-restore-confirmation", "1");
    panel.append(status("Restore “" + selected.name + "” (revision " + selected.sourceRevision +
      ") as a new saved revision? Later history is preserved; session Undo is reset."));
    const confirm = document.createElement("button");
    confirm.setAttribute("data-z62-restore-confirm", "1");
    confirm.textContent = view.restoreBusy ? "Restoring…" : view.restorePending ? "Retry restore" : "Confirm restore";
    panel.append(confirm);
    if (!view.restorePending) {
      const cancel = document.createElement("button");
      cancel.setAttribute("data-z62-restore-cancel", "1");
      cancel.textContent = "Cancel";
      panel.append(cancel);
    }
    root.append(panel);
  }
  if (available && result.nextBeforeCheckpointId) root.append(status("More checkpoints are available."));
  root.append(part("0.6"));
  const list = part("0.7", true);
  if (!available) root.append(status("History unavailable in this session."));
  else if (!result.revisions.length) root.append(status("No saved revisions."));
  for (const row of available ? result.revisions : []) {
    const item = part("0.7.0", false, {
      "0.7.0.0.0.0:text": attribution(row),
      "0.7.0.1.0.0:text": row.restoreOrigin
        ? "Restored from revision " + row.restoreOrigin.sourceRevision : row.changeSummary || "Saved revision",
    });
    item.setAttribute("data-z62-revision", String(row.revision));
    item.style.borderLeftColor = authorColor(row.actorId);
    item.querySelector('[data-df-node="0.7.0.0"]').setAttribute("title", attribution(row));
    list.append(item);
  }
  root.append(list);
  if (available && result.nextBeforeRevision != null) root.append(status("More revisions are available."));
  for (const control of root.querySelectorAll("button, input")) {
    if (control === root.querySelector("[data-r32hist-close]") && !view.restorePending) continue;
    const isName = control === root.querySelector("input");
    const isSave = control === root.querySelector("[data-r32cp-save]");
    const isCompare = Array.from(root.querySelectorAll("[data-r32cp-compare]")).includes(control);
    const isRestore = Array.from(root.querySelectorAll("[data-r32cp-restore]")).includes(control);
    const isConfirm = control === root.querySelector("[data-z62-restore-confirm]");
    const isCancel = control === root.querySelector("[data-z62-restore-cancel]");
    const enabled = isConfirm && view.restorePending ? !view.restoreBusy : available && (isConfirm ? !view.restoreBusy && view.canRestore :
      isCancel ? !view.restoreBusy : isRestore ? view.canRestore && !view.restorePending : isName ? view.canCreate && !view.busy && !view.pending :
      isSave ? view.canCreate && !view.busy : isCompare && view.canCompare);
    if (enabled) {
      for (const attr of ["disabled", "aria-disabled", "tabindex", "title"]) control.removeAttribute(attr);
    } else {
      control.setAttribute("disabled", "");
      control.setAttribute("aria-disabled", "true");
      control.setAttribute("tabindex", "-1");
      control.setAttribute("title", isName || isSave || isCompare || isRestore || isConfirm ? "An acknowledged saved revision is required" : "Not available yet");
    }
  }
  return root;
}

// The region entry owns the lifetime from before the lazy import. Only this
// module owns the read and render; the returned promise holds the ready signal.
export async function mountHistory(ctx, saved, current, controller, read = readHistory) {
  let anchor, result, name = "", comparison, compareEpoch = 0, returnFocus, restoreSelection;
  let entry = sessions.get(ctx.frame);
  const key = saved.project.projectId + ":" + saved.head.document?.id;
  if (entry?.key !== key) {
    entry = { key, session: createCheckpointSession(), restore: createRestoreSession() };
    sessions.set(ctx.frame, entry);
  }
  const session = entry.session, restore = entry.restore;
  const state = () => ctx.edits?.state();
  const request = (path, options) => ctx.document.defaultView.fetch(path, options);
  const clear = () => { anchor?.remove(); anchor = undefined; };
  ctx.defer(clear);
  const refresh = async () => {
    const next = await read(saved, request, saved.requestHeaders, controller.signal, current);
    if (!current()) return false;
    result = next ?? unavailable;
    render();
    return result.status === "available";
  };
  const close = () => {
    if (restore.snapshot().pending || controller.signal.aborted || ctx.savedProject !== saved || ctx.params.get("float") !== "history") return;
    const view = ctx.document.defaultView;
    const url = new URL(view.location.href);
    url.searchParams.delete("float");
    view.history.replaceState(view.history.state, "", url);
    ctx.params.delete("float");
    controller.abort();
    clear();
  };
  function render() {
    const oldRoot = anchor?.querySelector("[data-z62-history]");
    const focused = ctx.document.activeElement;
    // Retain the exact control and selection across a responsive redraw.
    const controls = oldRoot ? Array.from(oldRoot.querySelectorAll("button, input")) : [];
    const focusIndex = controls.indexOf(focused);
    const focusKey = focusIndex >= 0 ? ["data-r32hist-close", "data-r32cp-save", "data-r32cp-compare", "data-r32cp-restore", "data-z62-restore-confirm", "data-z62-restore-cancel", "id"]
      .find(attr => focused.getAttribute?.(attr) != null) : null;
    const focusValue = focusKey && focused.getAttribute(focusKey);
    const selection = focusIndex >= 0 ? [focused.selectionStart, focused.selectionEnd] : [];
    clear();
    if (!current() || !result) return;
    const mutation = session.snapshot();
    const restoreState = restore.snapshot();
    const canCreate = !restoreState.pending && !!savedBasis(saved, state());
    const canRestore = canCreate && !!ctx.edits?.beginRestore && !!ctx.edits?.completeRestore && !mutation.busy && !mutation.pending;
    if (!canRestore && !restoreState.pending) restoreSelection = undefined;
    const canCompare = !restoreState.pending && !!comparisonBasis(saved, state());
    if (!canCompare) { compareEpoch++; comparison = undefined; }
    const root = renderHistory(ctx.document, ctx.viewport(), saved, result, {
      ...mutation, name: mutation.pending?.body.name ?? name, canCreate, canCompare, comparison, canRestore, restoreSelection,
      restorePending: restoreState.pending, restoreBusy: restoreState.busy, restoreError: restoreState.error,
    });
    const input = root.querySelector("input");
    const save = root.querySelector("[data-r32cp-save]");
    const submit = async () => {
      if (result.status !== "available") return;
      const ok = await session.submit({ saved, state, name, request, signal: controller.signal, current, refresh });
      if (ok && current()) { name = ""; render(); }
      else if (current() && !session.snapshot().pending && result.status === "available" &&
          session.snapshot().error.startsWith("Use a checkpoint name") &&
          ctx.document.activeElement === anchor?.querySelector("[data-r32cp-save]")) {
        anchor.querySelector("input")?.focus?.();
      }
    };
    input.value = mutation.pending?.body.name ?? name;
    input.addEventListener("input", () => { name = input.value; });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); void submit(); }
    });
    save.addEventListener("click", () => { void submit(); });
    for (const [i, control] of Array.from(root.querySelectorAll("[data-r32cp-compare]")).entries()) {
      const checkpoint = result.checkpoints[i];
      control.addEventListener("click", async () => {
        if (!current() || !comparisonBasis(saved, state())) return;
        const epoch = ++compareEpoch;
        const selected = () => current() && epoch === compareEpoch;
        comparison = { fromRevision: checkpoint.sourceRevision, toRevision: saved.head.revision, loading: true };
        render();
        try {
          const value = await compareSaved({ saved, state, checkpoint, request, signal: controller.signal, current: selected });
          if (selected()) comparison = value;
        } catch {
          if (selected()) comparison = { ...comparison, loading: false, error: "Saved comparison unavailable. Try again." };
        }
        if (selected()) render();
      });
    }
    for (const [i, control] of Array.from(root.querySelectorAll("[data-r32cp-restore]")).entries()) {
      control.addEventListener("click", () => {
        if (!current() || !canRestore || !savedBasis(saved, state())) return;
        restoreSelection = result.checkpoints[i];
        render();
        anchor?.querySelector("[data-z62-restore-confirm]")?.focus?.();
      });
    }
    root.querySelector("[data-z62-restore-cancel]")?.addEventListener("click", () => {
      restoreSelection = undefined; render();
    });
    root.querySelector("[data-z62-restore-confirm]")?.addEventListener("click", async () => {
      const selected = restore.snapshot().pending?.checkpoint ?? restoreSelection;
      if (!selected || session.snapshot().busy || session.snapshot().pending) return;
      await restore.submit({ saved, state, checkpoint: selected, request, signal: controller.signal, current,
        edits: ctx.edits, reload: () => ctx.document.defaultView.location.reload() });
      if (!restore.snapshot().pending) { restoreSelection = undefined; if (current()) render(); }
      else if (current() && restore.snapshot().error) anchor?.querySelector("[data-z62-restore-confirm]")?.focus?.();
    });
    root.querySelector("[data-r32hist-close]").addEventListener("click", close);
    root.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
    });
    // The locked dialog lives in a zero-height first child of its frame.
    anchor = ctx.document.createElement("div");
    anchor.setAttribute("data-z62-anchor", "1");
    anchor.append(root);
    ctx.frame.prepend(anchor);
    if (focusIndex >= 0) {
      const next = Array.from(root.querySelectorAll("button, input"));
      let target = (focusKey ? next.find(control => control.getAttribute?.(focusKey) === focusValue) : next[focusIndex]);
      if (mutation.busy && target?.hasAttribute?.("disabled") && (focusKey === "id" || focusKey === "data-r32cp-save")) {
        returnFocus = { key: focusKey, value: focusValue, selection };
      } else if (!mutation.busy && returnFocus) {
        if (focusKey === "data-r32hist-close") {
          const remembered = next.find(control => control.getAttribute?.(returnFocus.key) === returnFocus.value);
          target = remembered?.hasAttribute?.("disabled") ? root.querySelector("[data-r32cp-save]") : remembered;
        }
        returnFocus = undefined;
      }
      const focus = target && !target.hasAttribute?.("disabled") ? target : root.querySelector("[data-r32hist-close]");
      focus?.focus?.();
      if (focus === target && selection.every(Number.isInteger)) focus.setSelectionRange?.(...selection);
    }
  }
  ctx.defer(session.subscribe(render));
  ctx.defer(restore.subscribe(render));
  const unsubscribe = ctx.edits?.subscribe?.(render);
  if (unsubscribe) ctx.defer(unsubscribe);
  ctx.onResize(render);
  try { await refresh(); } catch {
    result = unavailable;
    if (current()) render();
  }
}
