import { condition, identifyUnavailable, controlDescriptor } from "./unavailable-control.js";
import { instantiate } from "./z62-history.generated.js";
import { instantiate as checkpointLabel } from "./z62-checkpoint-label.generated.js";
import { instantiate as checkpointControls } from "./z62-checkpoint-controls.generated.js";
import { takeArrival } from "./sidebar-navigation.js";
import { authorColor, displayAuthor, localShortTime } from "./author-presentation.js";
import { acknowledgedHistoryBasis, currentProjectId, readHistory, readHistoryContinuation, refreshCheckpointRow, refreshVerifiedHistory } from "./z62-history-data.js";
import { isAuthoringReadOnly, isAuthoringRole } from "./authoring-role.js";
import { comparisonBasis, mayNameCheckpoint, restoreBasis, canApproveCheckpoint, compareVisualSaved, createApprovalSession, createCheckpointSession, createRestoreSession } from "./z62-history-actions.js";

import { mountHistoryVisualCompare } from "./history-visual-compare.js";

const sessions = new WeakMap();

// UI state is scoped more narrowly than the mutation retry sessions.
function sameRemountScope(previous, next) {
  return !!currentProjectId(previous) && !!currentProjectId(next) &&
    ["project", "headerContext", "requestHeaders", "actorId", "membershipVersion"]
      .every(key => Object.is(previous[key], next[key])) &&
    !!acknowledgedHistoryBasis(previous, { ...next.head, save: "saved" });
}

// A structural edit can remount with an optimistic document while its save
// is still pending. This predicate scopes private UI handoff only; sync and
// refresh still require a real acknowledged writer and fresh authorized read.
function remountWriterMatches(basis, writer) {
  const scope = writer?.save === "saving" ? { ...writer, save: "saved" } : writer;
  return !!acknowledgedHistoryBasis(basis, scope);
}

const unavailable = { status: "unavailable", revisions: [], checkpoints: [] };
const attribution = (row, current = false) => (current ? "revision " : "Revision ") + row.revision +
  " · " + displayAuthor(row.actorDisplayName, row.actorId) + " · " + localShortTime(row.createdAt);

export function checkpointAttribution(row, now = new Date()) {
  const date = new Date(row.createdAt);
  const day = date.toDateString() === now.toDateString() ? "Today, " : "";
  return "Revision " + row.sourceRevision + " · named by " + displayAuthor(row.createdByDisplayName, row.createdBy) +
    " · " + day + localShortTime(row.createdAt);
}

export function renderHistory(document, viewport, saved, result, view = {}) {
  const available = result.status === "available";
  const head = available ? result.revisions[0] : undefined;
  const values = {
    "0:id": "r32-history", "0:aria-label": "History", "0:data-r32hist": "1",
    "0.0.0.0:text": "History", "0.0.1:data-r32hist-close": "1", "0.0.1.0:text": "Close",
    "0.1:data-r32head": "1",
    "0.1.0.0:text": (view.updating && available ? "Last verified: " : "Current: ") + (head ? attribution(head, true) : "revision " + saved.head.revision),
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
  const more = (kind, label) => {
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("data-z62-more", kind);
    button.textContent = view.paging === kind ? "Loading " + label + "…" : "Load more " + label;
    return button;
  };
  const role = saved.headerContext?.role;
  // The design gives a verified read-only member no checkpoint controls at all.
  const readOnly = isAuthoringRole(role) && isAuthoringReadOnly(role);
  const root = part("0", true);
  root.setAttribute("data-z62-history", view.updating ? (available ? "stale" : "loading") : result.status);
  root.setAttribute("data-audit-restore-pending", String(!!view.restorePending));
  root.setAttribute("data-audit-restore-busy", String(!!view.restoreBusy));
  root.setAttribute("data-audit-can-page", String(!!view.canPage));
  root.setAttribute("data-audit-can-reload", String(!!view.canReload));
  const currentLine = part("0.1");
  currentLine.setAttribute("title", values["0.1.0.0:text"]);
  root.append(part("0.0"), currentLine);
  if (view.comparison) {
    root.setAttribute("data-z62-expanded", "");
    const panel = document.createElement("section");
    panel.setAttribute("data-z62-comparison", "1");
    panel.setAttribute("aria-label", "Saved comparison");
    const back = document.createElement("button");
    back.setAttribute("type", "button");
    back.setAttribute("data-z62-compare-back", "");
    back.textContent = "Back to History";
    const label = document.createElement("label");
    label.textContent = "Saved checkpoint";
    const picker = document.createElement("select");
    picker.setAttribute("aria-label", "Saved checkpoint");
    picker.setAttribute("data-z62-compare-picker", "");
    for (const row of result.checkpoints ?? []) {
      const option = document.createElement("option");
      option.setAttribute("value", row.checkpointId);
      option.textContent = row.name + " · Revision " + row.sourceRevision + (row.approval ? " · Approved" : " · Not approved");
      picker.append(option);
    }
    picker.value = view.comparison.id;
    if (view.paging) picker.setAttribute("disabled", "");
    label.append(picker);
    panel.append(back, label);
    if (result.nextBeforeCheckpointId != null) {
      const button = more("checkpoints", "checkpoints");
      if (!view.canPage || view.comparison.loading) button.setAttribute("disabled", "");
      panel.append(button);
    }
    if (view.comparison.loading) panel.append(status("Loading saved comparison…"));
    else if (view.comparison.error) {
      panel.append(status(view.comparison.error));
      const retry = document.createElement("button");
      retry.setAttribute("type", "button");
      retry.setAttribute("data-z62-compare-retry", "");
      retry.textContent = "Retry comparison";
      panel.append(retry);
    } else {
      const host = document.createElement("div");
      host.setAttribute("data-z62-visual-host", "");
      panel.append(host);
    }
    root.append(panel);
    return root;
  }
  if (view.updating) root.append(status(view.waiting
    ? "Waiting for an acknowledged script save." : "Loading saved History…"));
  if (view.notice) {
    const notice = status(view.notice);
    notice.setAttribute("data-r32hmsg", "1");
    root.append(notice);
  }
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
  if (!readOnly) root.append(form);
  if (view.error) root.append(status(view.error));
  root.append(part("0.3"));
  if (view.approveError) root.append(status(view.approveError));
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
      "0.4.1.0.0:text": checkpointAttribution(row),
      "0.4.2.0.0:text": row.approval
        ? "Approved by " + displayAuthor(row.approvedByDisplayName, row.approval.approvedBy) : "Not approved",
      "0.4.3.0:data-r32cp-compare": row.checkpointId,
      "0.4.3.1:data-r32cp-restore": row.checkpointId,
    });
    card.setAttribute("data-z62-approved", String(!!row.approval));
    const restoreControl = card.querySelector("[data-r32cp-restore]");
    if (role === "producer" && !row.approval) {
      // The design draws Approve before Restore, in the same button style.
      const approve = part("0.4.3.1", false, { ...values, "0.4.3.1.0:text": "Approve" });
      approve.removeAttribute("data-r32cp-restore");
      approve.setAttribute("data-r32cp-approve", row.checkpointId);
      restoreControl.before(approve);
    }
    if (readOnly) restoreControl.remove();
    root.append(card);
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
  if (available && result.nextBeforeCheckpointId != null) root.append(more("checkpoints", "checkpoints"));
  root.append(part("0.6"));
  const list = part("0.7", true);
  if (!available && !view.updating) root.append(status("History unavailable in this session."));
  else if (available && !result.revisions.length) root.append(status("No saved revisions."));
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
  if (available && result.nextBeforeRevision != null) root.append(more("revisions", "revisions"));
  if (view.pageFailed && !view.updating) {
    root.append(status("Older History could not be verified. Reload saved History to try again."));
    const retry = more("reload", "History");
    retry.textContent = "Reload saved History";
    root.append(retry);
  }
  const nameInput = root.querySelector("input");
  for (const control of root.querySelectorAll("button, input")) {
    if (control.hasAttribute("data-r32hist-close") && !view.restorePending) continue;
    const isName = control === nameInput;
    const isSave = control.hasAttribute("data-r32cp-save");
    const isCompare = control.hasAttribute("data-r32cp-compare");
    const isRestore = control.hasAttribute("data-r32cp-restore");
    const isApprove = control.hasAttribute("data-r32cp-approve");
    const isConfirm = control.hasAttribute("data-z62-restore-confirm");
    const isCancel = control.hasAttribute("data-z62-restore-cancel");
    const pagingControl = control.getAttribute("data-z62-more");
    const enabled = pagingControl ? (pagingControl === "reload" ? view.canReload : view.canPage) : isConfirm && view.restorePending ? !view.restoreBusy && view.canRetryRestore : available && (isConfirm ? !view.restoreBusy && view.canRestore :
      isCancel ? !view.restoreBusy : isApprove ? view.canApprove : isRestore ? view.canRestore && !view.restorePending : isName ? (view.canCreate || view.canName) && !view.busy && !view.pending :
      isSave ? view.canCreate && !view.busy : isCompare && view.canCompare);
    if (enabled) {
      for (const attr of ["disabled", "aria-disabled", "tabindex", "title"]) control.removeAttribute(attr);
    } else {
      control.setAttribute("disabled", "");
      control.setAttribute("aria-disabled", "true");
      control.setAttribute("tabindex", "-1");
      if (isName || isSave || isCompare || isApprove || isRestore || isConfirm) control.setAttribute("title", "An acknowledged saved revision is required");
      else {
        identifyUnavailable(control, controlDescriptor(control, {
          "data-r32hist-close": condition("history.close.restore-pending"),
          "data-z62-restore-cancel": condition("history.cancel.restore-busy"),
          "data-z62-more": condition("history.page.no-result")
        }));
        control.setAttribute("title", "Not available yet");
      }
    }
  }
  return root;
}

// The region entry owns the lifetime from before the lazy import. Only this
// module owns the read and render; the returned promise holds the ready signal.
export async function mountHistory(ctx, mounted, current, controller, read = readHistory) {
  let anchor, result = unavailable, name = "", comparison, compareEpoch = 0, returnFocus, restoreSelection, notice = "", recheck;
  let entry = sessions.get(ctx.frame);
  const key = mounted.project.projectId + ":" + mounted.head.document?.id;
  if (entry?.key !== key) {
    entry = { key, session: createCheckpointSession(), restore: createRestoreSession(), approval: createApprovalSession() };
    sessions.set(ctx.frame, entry);
  }
  const { session, restore, approval } = entry;
  const state = () => ctx.edits?.state();
  // Use only the acknowledged revision for History reads and Restore. Other
  // actions still see the failed save and cannot checkpoint the live merge.
  const historyState = () => {
    const writer = state();
    return writer?.recoveryHead && ctx.edits.live && mounted.headerContext?.role === "producer"
      ? { ...writer, ...writer.recoveryHead, save: "saved" } : writer;
  };
  const request = (path, options) => ctx.document.defaultView.fetch(path, options);
  let basis = mounted, activeBasis = null, resultBasis = null, pendingRead = null, basisEpoch = 0;
  let arriving = takeArrival(ctx.document.defaultView, "history");
  let hadWriter = false, waiting = false, needsRefresh = true, pendingPage = null, pageFailed = false;
  let carriedResult, desiredScroll, drawn;
  let stage, stageState, compareController, compareTail, compareFocus, listScroll, drainingComparison = false;
  const cancelComparison = () => {
    compareEpoch++;
    compareController?.abort();
    drainingComparison = !!compareTail;
    compareController = undefined;
    comparison = undefined;
    stageState = undefined;
  };
  const handoff = entry.handoff;
  entry.handoff = undefined; // One use, even when the receipt fails validation.
  if (handoff && ctx.scriptRemountToken && handoff.token === ctx.scriptRemountToken &&
      current() && sameRemountScope(handoff.basis, mounted) &&
      (!handoff.hadWriter || !!state()) && remountWriterMatches(mounted, state())) {
    name = handoff.name;
    desiredScroll = handoff.scrollTop;
    carriedResult = handoff.result;
  }
  const clear = () => {
    stage?.close();
    stage = undefined;
    anchor?.remove();
    anchor = undefined;
  };
  const cancelRead = () => {
    if (pendingRead) { pendingRead.abort(); needsRefresh = true; }
    pendingRead = null;
    pendingPage?.controller.abort();
    pendingPage = null;
  };
  ctx.defer(() => {
    entry.handoff = undefined;
    // The region aborts its controller before cleanup. Check the bound receipt
    // and address rather than the now-false asynchronous owner predicate.
    const token = ctx.scriptRemountToken;
    const writer = state();
    if (token && ctx.savedProject === mounted && ctx.params.get("float") === "history" &&
        ctx.params.get("project") === mounted.project.projectId &&
        (!hadWriter || writer) && remountWriterMatches(basis, writer)) {
      entry.handoff = { token, basis, name, hadWriter,
        scrollTop: desiredScroll ?? anchor?.querySelector("[data-z62-history]")?.scrollTop,
        result: result.status === "available" ? result : carriedResult };
    }
    cancelRead();
    cancelComparison();
    clear();
  });
  const exact = (saved, epoch) => {
    const writer = historyState();
    return current() && activeBasis === saved && epoch === basisEpoch &&
      (!hadWriter || !!writer) && !!comparisonBasis(saved, writer);
  };
  async function refresh() {
    const saved = activeBasis, epoch = basisEpoch;
    if (!saved || !exact(saved, epoch)) return false;
    cancelRead();
    const retryingPage = pageFailed;
    const prior = retryingPage ? undefined : result.status === "available" ? result : carriedResult;
    pageFailed = false;
    const pending = new AbortController();
    pendingRead = pending;
    const signal = AbortSignal.any([controller.signal, pending.signal]);
    const selected = () => pendingRead === pending && !signal.aborted && exact(saved, epoch);
    render();
    let next;
    try {
      if (compareTail) await compareTail;
      if (!selected()) return false;
      next = await read(saved, request, saved.requestHeaders, signal, selected);
      if (selected() && prior?.status === "available")
        next = await refreshVerifiedHistory(saved, next, prior, request, saved.requestHeaders, signal, selected);
      if (selected() && recheck) next = await refreshCheckpointRow(saved, next, recheck, request, saved.requestHeaders, signal, selected);
    }
    catch { next = unavailable; }
    if (!current()) { cancelComparison(); clear(); return false; }
    if (!selected()) return false;
    pendingRead = null;
    result = next ?? unavailable;
    carriedResult = undefined;
    if (result.status !== "available") desiredScroll = undefined;
    pageFailed = (retryingPage || prior?.status === "available") && result.status !== "available";
    if (result.status === "available") recheck = undefined;
    resultBasis = saved;
    needsRefresh = false;
    render();
    return result.status === "available";
  }
  /** For a write that is already done. A newer save meanwhile reads the lists again itself. */
  async function refreshAfterWrite() {
    if (!activeBasis) { needsRefresh = true; return true; }
    const at = basisEpoch;
    return await refresh() || at !== basisEpoch;
  }
  /** Everything a live notification can change in this panel. */
  const drawable = () => {
    const writer = state();
    return [activeBasis, resultBasis, result, pendingRead, waiting, writer?.save, writer?.writable,
      writer?.revision, writer?.digest, writer?.recoveryHead?.liveSequence, ctx.edits?.live, basis.headerContext?.role];
  };
  function sync() {
    if (!current()) { cancelRead(); cancelComparison(); clear(); return; }
    const writer = historyState();
    hadWriter ||= !!writer;
    const next = hadWriter && !writer ? null : acknowledgedHistoryBasis(basis, writer);
    waiting = !!writer && writer.save !== "saved" &&
      writer.document?.projectId === mounted.project.projectId &&
      writer.document?.id === mounted.head.document?.id;
    if (next !== activeBasis) {
      activeBasis = next;
      basisEpoch++;
      cancelComparison();
      cancelRead();
    }
    if (next) {
      basis = next;
      if (!pendingRead && (needsRefresh || resultBasis !== next)) return refresh();
    } else if (!waiting) {
      // A different document, regressing/malformed head or missing writer is
      // not a stale saved view. Drop protected rows rather than reuse them.
      result = unavailable;
      carriedResult = undefined;
      desiredScroll = undefined;
      resultBasis = null;
      pageFailed = false;
    }
    // The shared script also reports what other people do, such as moving their
    // caret. Drawing puts focus back on its control, which tells them in turn, so
    // open panels would redraw each other without end. Draw only for a change here.
    if (anchor && anchor.isConnected !== false && drawn && drawable().every((value, i) => Object.is(value, drawn[i]))) return;
    render();
  }
  async function loadMore(kind, saved, epoch) {
    if (!exact(saved, epoch) || pendingRead || pendingPage || drainingComparison || comparison?.loading || resultBasis !== saved ||
        result.status !== "available" || restore.snapshot().pending || session.snapshot().busy || approval.snapshot().busy) return;
    const prior = result;
    const pending = { kind, controller: new AbortController() };
    pendingPage = pending;
    const signal = AbortSignal.any([controller.signal, pending.controller.signal]);
    const selected = () => pendingPage === pending && result === prior && !signal.aborted && exact(saved, epoch);
    render();
    if (compareTail) await compareTail;
    if (!selected()) return;
    const next = await readHistoryContinuation(saved, prior, kind, request, saved.requestHeaders, signal, selected);
    if (!current()) { cancelComparison(); clear(); return; }
    if (!selected()) return;
    pendingPage = null;
    result = next;
    pageFailed = next.status !== "available";
    render();
  }
  const close = () => {
    if (restore.snapshot().pending || controller.signal.aborted || !current()) return;
    const view = ctx.document.defaultView;
    const url = new URL(view.location.href);
    url.searchParams.delete("float");
    view.history.replaceState(view.history.state, "", url);
    ctx.params.delete("float");
    entry.handoff = undefined;
    carriedResult = undefined;
    controller.abort();
    cancelRead();
    cancelComparison();
    clear();
    // r36 r32HistClose: the History button takes focus back.
    ctx.frame.querySelector("[data-r32hist-btn]")?.focus({ preventScroll: true });
    void ctx.edits?.drainBlur?.();
  };
  // r36 r32CancelConfirm: focus returns to that checkpoint's Restore button.
  const cancelRestore = () => {
    const index = result.checkpoints?.indexOf(restoreSelection) ?? -1;
    restoreSelection = undefined;
    render();
    anchor?.querySelectorAll("[data-r32cp-restore]")[index]?.focus({ preventScroll: true });
  };
  function render() {
    const oldRoot = anchor?.querySelector("[data-z62-history]");
    const focused = ctx.document.activeElement;
    // Retain the exact control and selection across a responsive redraw.
    const controls = oldRoot ? Array.from(oldRoot.querySelectorAll("button, input, select")) : [];
    const focusIndex = controls.indexOf(focused);
    const focusKey = focusIndex >= 0 ? ["data-z62-compare-picker", "data-z62-compare-back", "data-z62-compare-retry", "data-history-visual-control", "data-r32hist-close", "data-r32cp-save", "data-r32cp-compare", "data-r32cp-approve", "data-r32cp-restore", "data-z62-restore-confirm", "data-z62-restore-cancel", "data-z62-more", "id"]
      .find(attr => focused.getAttribute?.(attr) != null) : null;
    const focusValue = focusKey && focused.getAttribute(focusKey);
    const selection = focusIndex >= 0 ? [focused.selectionStart, focused.selectionEnd] : [];
    const scrollTop = desiredScroll ?? oldRoot?.scrollTop;
    if (stage && comparison?.value) stageState = stage.state();
    clear();
    if (!current()) { cancelComparison(); return; }
    drawn = drawable();
    const saved = activeBasis ?? basis, epoch = basisEpoch;
    const actionCurrent = () => exact(saved, epoch);
    const available = () => actionCurrent() && !pendingRead && !pendingPage && !drainingComparison && resultBasis === saved && result.status === "available";
    const mutation = session.snapshot();
    const restoreState = restore.snapshot();
    const approvalState = approval.snapshot();
    const canCreate = available() && !restoreState.pending && !approvalState.busy && !!restoreBasis(saved, state(), ctx.edits?.live);
    const canApprove = available() && !state()?.recoveryHead && !restoreState.pending && !approvalState.busy && !mutation.busy;
    const canRestore = available() && !approvalState.busy && !restoreState.pending && !!restoreBasis(saved, historyState(), ctx.edits?.live) && !!ctx.edits?.beginRestore && !!ctx.edits?.completeRestore && !mutation.busy && !mutation.pending;
    // Someone else's save is still being read. Typing a name writes nothing, so it goes on.
    const refreshing = waiting || !!pendingRead;
    const canName = refreshing && !restoreState.pending && !approvalState.busy && mayNameCheckpoint(saved, state(), ctx.edits?.live);
    const withdrawn = !canRestore && !restoreState.pending ? restoreSelection : undefined;
    if (withdrawn) restoreSelection = undefined;
    const canCompare = available() && !restoreState.pending && !mutation.busy && !approvalState.busy && !!comparisonBasis(saved, state());
    const comparisonAvailable = actionCurrent() && !pendingRead && resultBasis === saved &&
      result.status === "available" && !restoreState.pending && !mutation.busy && !approvalState.busy;
    if (!comparisonAvailable && comparison) cancelComparison();
    const root = renderHistory(ctx.document, ctx.viewport(), resultBasis ?? basis, result, {
      updating: refreshing, waiting, canRetryRestore: actionCurrent(),
      paging: pendingPage?.kind, pageFailed, canPage: available() && !restoreState.pending && !mutation.busy && !approvalState.busy,
      canReload: actionCurrent() && !pendingRead && !pendingPage && !drainingComparison && !restoreState.pending && !mutation.busy && !approvalState.busy,
      ...mutation, name: mutation.pending?.body.name ?? name, canCreate, canName, canApprove, approveError: approvalState.error, notice, canCompare, comparison, canRestore, restoreSelection,
      restorePending: restoreState.pending, restoreBusy: restoreState.busy, restoreError: restoreState.error,
    });
    const attached = () => root === anchor?.querySelector("[data-z62-history]");
    const canAct = () => attached() && available();
    for (const control of root.querySelectorAll("[data-z62-more]")) {
      control.addEventListener("click", () => {
        if (!attached() || control.hasAttribute("disabled") || !actionCurrent()) return;
        const kind = control.getAttribute("data-z62-more");
        if (kind === "reload") { if (pageFailed) void refresh(); }
        else void loadMore(kind, saved, epoch);
      });
    }
    const input = root.querySelector("input");
    const save = root.querySelector("[data-r32cp-save]");
    const submit = async () => {
      if (!canAct() || restore.snapshot().pending || !restoreBasis(saved, state(), ctx.edits?.live)) return;
      notice = "";
      const live = ctx.edits?.live;
      const ok = await session.submit({ saved, state, live, settle: live ? () => ctx.edits.settledHead() : undefined, name, request, signal: controller.signal, current, refresh: refreshAfterWrite });
      if (ok && current()) {
        const intended = session.named();
        name = "";
        notice = "Named checkpoint “" + intended.name + "” (revision " + intended.sourceRevision + ").";
        render();
      }
      else if (actionCurrent() && !session.snapshot().pending && result.status === "available" &&
          session.snapshot().error.startsWith("Use a checkpoint name") &&
          ctx.document.activeElement === anchor?.querySelector("[data-r32cp-save]")) {
        anchor.querySelector("input")?.focus?.();
      }
    };
    if (input) input.value = mutation.pending?.body.name ?? name;
    input?.addEventListener("input", () => { name = input.value; });
    input?.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); void submit(); }
    });
    save?.addEventListener("click", () => { void submit(); });
    const selectCheckpoint = async id => {
      const checkpoint = result.checkpoints?.find(row => row.checkpointId === id);
      if (!checkpoint || !canAct() || !canCompare || restore.snapshot().pending || !comparisonBasis(saved, state())) return;
      if (!comparison) {
        restoreSelection = undefined;
        listScroll = scrollTop;
        compareFocus = "picker";
      }
      compareController?.abort();
      const pending = new AbortController();
      compareController = pending;
      const selectedEpoch = ++compareEpoch;
      const signal = AbortSignal.any([controller.signal, pending.signal]);
      const selected = () => actionCurrent() && selectedEpoch === compareEpoch && !signal.aborted;
      comparison = { id, loading: true };
      stage?.close();
      stage = undefined;
      stageState = undefined;
      render();
      const work = (compareTail ?? Promise.resolve()).then(async () => {
        if (!selected()) return;
        try {
          const value = await compareVisualSaved({ saved, state, checkpoint, request, signal, current: selected });
          if (selected()) comparison = { id, value };
        } catch {
          if (selected()) comparison = { id, error: "Saved comparison unavailable. Try again." };
        }
        if (!current()) { cancelComparison(); clear(); }
        else if (selected()) render();
      });
      const tail = work.catch(() => {});
      compareTail = tail;
      try { await work; }
      finally {
        if (compareTail === tail) {
          compareTail = undefined;
          if (drainingComparison) {
            drainingComparison = false;
            if (current()) render();
          }
        }
      }
    };
    const back = () => {
      if (!attached() || !comparison || restore.snapshot().pending) return;
      compareFocus = comparison.id;
      cancelComparison();
      desiredScroll = listScroll;
      render();
    };
    for (const control of root.querySelectorAll("[data-r32cp-compare]")) {
      control.addEventListener("click", () => selectCheckpoint(control.getAttribute("data-r32cp-compare")));
    }
    const picker = root.querySelector("[data-z62-compare-picker]");
    picker?.addEventListener("change", () => selectCheckpoint(picker.value));
    root.querySelector("[data-z62-compare-back]")?.addEventListener("click", back);
    root.querySelector("[data-z62-compare-retry]")?.addEventListener("click", () => {
      if (!canAct()) return;
      compareFocus = "picker";
      return selectCheckpoint(comparison?.id);
    });
    for (const control of root.querySelectorAll("[data-r32cp-approve]")) {
      const checkpoint = result.checkpoints.find(row => row.checkpointId === control.getAttribute("data-r32cp-approve"));
      control.addEventListener("click", async () => {
        if (!canAct() || !canApprove || !canApproveCheckpoint(saved, state(), checkpoint)) return;
        notice = "";
        restoreSelection = undefined;
        recheck = checkpoint.checkpointId;
        // The checkpoint cannot change, so somebody's newer save does not undo this approval.
        const ok = await approval.submit({ saved, state, checkpoint, request, signal: controller.signal, current, refresh: refreshAfterWrite });
        if (ok && current()) { notice = "Approved “" + checkpoint.name + "”."; render(); }
      });
    }
    for (const [i, control] of Array.from(root.querySelectorAll("[data-r32cp-restore]")).entries()) {
      const checkpoint = result.checkpoints[i];
      control.addEventListener("click", () => {
        if (!canAct() || !canRestore || !restoreBasis(saved, historyState(), ctx.edits?.live)) return;
        restoreSelection = checkpoint;
        notice = "";
        render();
        anchor?.querySelector("[data-z62-restore-confirm]")?.focus?.();
      });
    }
    root.querySelector("[data-z62-restore-cancel]")?.addEventListener("click", () => {
      if (attached()) cancelRestore();
    });
    root.querySelector("[data-z62-restore-confirm]")?.addEventListener("click", async () => {
      const selected = restore.snapshot().pending?.checkpoint ?? restoreSelection;
      if (!selected || !attached() || !actionCurrent() || (!restore.snapshot().pending && !available()) || session.snapshot().busy || session.snapshot().pending) return;
      await restore.submit({ saved, state: historyState, checkpoint: selected, request, signal: controller.signal, current: actionCurrent,
        edits: ctx.edits, reload: () => ctx.document.defaultView.location.reload() });
      if (!restore.snapshot().pending) { restoreSelection = undefined; if (current()) render(); }
    });
    root.querySelector("[data-r32hist-close]").addEventListener("click", close);
    root.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (comparison) back(); else if (restoreSelection && !restore.snapshot().pending) cancelRestore(); else close();
    });
    // The locked dialog lives in a zero-height first child of its frame.
    anchor = ctx.document.createElement("div");
    anchor.setAttribute("data-z62-anchor", "1");
    anchor.append(root);
    ctx.frame.prepend(anchor);
    if (comparison?.value) {
      const host = root.querySelector("[data-z62-visual-host]");
      const checkpoint = result.checkpoints.find(row => row.checkpointId === comparison.id);
      if (host && checkpoint) stage = mountHistoryVisualCompare({ document: ctx.document, host,
        comparison: comparison.value, checkpoint, initial: stageState });
    }
    // Only restore focus that belonged to this dialog. In particular, never
    // touch the live script caret or the writer's temporary typing target.
    if (focusIndex >= 0 || (oldRoot && focused === oldRoot)) {
      const next = Array.from(root.querySelectorAll("button, input, select"));
      const usable = node => !!node && !node.disabled && !node.hasAttribute?.("disabled");
      const busy = mutation.busy || approvalState.busy || restoreState.busy || !!pendingPage || !!comparison?.loading || drainingComparison;
      // Naming in a shared script can first wait for its words to be saved. A second
      // Enter must not land on Close then and drop the name (#2060).
      const ownBusy = busy && !(mutation.busy && ctx.edits?.live);
      const closeControl = root.querySelector("[data-r32hist-close]");
      // A control that is closed for a moment gets focus back when it opens again.
      // Until then this person's own action waits on Close, as before. Someone else's
      // save waits on the dialog itself, where Enter and Space do nothing.
      const parked = returnFocus && (focusIndex < 0 || returnFocus.own && focusKey === "data-r32hist-close");
      // A withdrawn Restore question goes back to the Restore button that asked it.
      const asked = withdrawn && ["data-z62-restore-confirm", "data-z62-restore-cancel"].includes(focusKey);
      const wanted = parked ? returnFocus : !focusKey ? null : asked
        ? { key: "data-r32cp-restore", value: withdrawn.checkpointId, selection: [], own: ownBusy }
        : { key: focusKey, value: focusValue, selection, own: ownBusy };
      const target = wanted ? next.find(control => control.getAttribute?.(wanted.key) === wanted.value)
        : focusIndex < 0 ? root : next[focusIndex];
      returnFocus = wanted && !usable(target) && (busy || refreshing) ? wanted : undefined;
      const focus = usable(target) ? target : wanted?.own && (busy || !refreshing) && usable(closeControl) ? closeControl : root;
      focus.focus?.({ preventScroll: true });
      const range = wanted?.selection ?? selection;
      if (focus === target && range.length === 2 && range.every(Number.isInteger)) focus.setSelectionRange?.(...range);
    } else returnFocus = undefined;
    if (compareFocus !== undefined) {
      const target = compareFocus === "picker" ? picker :
        Array.from(root.querySelectorAll("[data-r32cp-compare]")).find(node => node.getAttribute("data-r32cp-compare") === compareFocus);
      if (target && (target.disabled || target.hasAttribute("disabled"))) {
        returnFocus = { key: "data-r32cp-compare", value: compareFocus, selection: [], own: true };
        root.focus?.({ preventScroll: true });
      } else {
        (target ?? root).focus?.({ preventScroll: true });
        returnFocus = undefined;
      }
      compareFocus = undefined;
    }
    // r36 r32HistToggle: opening History moves focus into its dialog.
    // Never out of something the writer has already reached since pressing its button.
    if (arriving) {
      arriving = false;
      const active = ctx.document.activeElement;
      if (!active || active === ctx.document.body || active.hasAttribute?.("data-r32hist-btn")) root.focus?.({ preventScroll: true });
    }
    if (Number.isFinite(scrollTop)) root.scrollTop = comparison && !oldRoot?.hasAttribute("data-z62-expanded") ? 0 : scrollTop;
    if (result.status === "available" && !pendingRead && !waiting) desiredScroll = undefined;
  }
  ctx.defer(session.subscribe(render));
  ctx.defer(restore.subscribe(render));
  ctx.defer(approval.subscribe(render));
  const unsubscribe = ctx.edits?.subscribe?.(sync);
  if (unsubscribe) ctx.defer(unsubscribe);
  ctx.onResize(render);
  await sync();
}
