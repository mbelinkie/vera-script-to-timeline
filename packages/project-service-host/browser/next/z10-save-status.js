import * as retryTemplate from "./z10-sync-retry.generated.js";

// DF-61: project the writer's acknowledged state, not its last message or
// revision number. A receipt-only fallback is presentation, never authority.
export function savePresentation(state, fallback = "") {
  if (!state) return { label: fallback, tone: fallback ? "saved" : "none", retry: false };
  // #2046: the script is saved, but not this person's last words, which are offered to copy.
  if (state.save === "saved" && state.refused) return { label: "Sync failed", tone: "failed", retry: false };
  switch (state.save) {
    case "saved": return { label: "Saved", tone: "saved", retry: state.draftReadRetry === true };
    case "saving": return { label: "Saving…", tone: "saving", retry: state.draftReadRetry === true && !state.refused };
    case "failed": return { label: "Sync failed", tone: "failed", retry: state.writable === true };
    case "conflict":
    case "uncertain": return { label: "Sync failed", tone: "failed", retry: false };
    default: return { label: "", tone: "none", retry: false };
  }
}

// The status subtree is already lifted in the row. Only the retry control is
// an additional lift; attach it beside the status, never replace the header.
export function createSaveStatus(edits, fallback) {
  let attachment, disposed = false, retrying = false;
  const present = (state, draftReadsOnly) => {
    const current = savePresentation(state, fallback);
    return draftReadsOnly && state?.save === "failed" ? { ...current, retry: false } : current;
  };
  function removeRetry(keepFocus = false) {
    const retry = attachment?.retry;
    if (!retry) return;
    const { row, status } = attachment;
    const transfer = keepFocus && row.ownerDocument.activeElement === retry.button;
    retry.button.removeEventListener("click", retry.activate);
    retry.button.remove();
    attachment.retry = undefined;
    if (transfer) {
      attachment.restoreRetryFocus = true;
      status.setAttribute("tabindex", "-1");
      status.focus({ preventScroll: true });
    }
  }
  function detach() {
    removeRetry();
    attachment = undefined;
  }
  function update() {
    if (disposed || !attachment) return;
    const { row, viewport, status, label, group, wrap, draftReadsOnly } = attachment;
    const state = edits.state();
    const current = present(state, draftReadsOnly);
    // Edit the text node in place: replacing it is a tree change, which the frame's :has()
    // rules answer by restyling every row, on the first keystroke after each save (DF-80).
    if (!draftReadsOnly && label.textContent !== current.label) {
      if (label.firstChild) label.firstChild.nodeValue = current.label;
      else label.textContent = current.label;
    }
    if (!draftReadsOnly && wrap.getAttribute("data-save-tone") !== current.tone) wrap.setAttribute("data-save-tone", current.tone);
    if (!current.retry) {
      removeRetry(true);
      if (current.tone === "saved" && state?.restoreDraftReadState !== "loading") attachment.restoreRetryFocus = false;
      return;
    }
    if (attachment.retry) return;
    const button = retryTemplate.instantiate(row.ownerDocument, viewport, {
      "0:data-sync-retry": "1", "0.0:text": "Try again",
    });
    async function activate() {
      if (disposed || retrying || attachment?.retry?.button !== button ||
          !present(edits.state(), draftReadsOnly).retry) return;
      retrying = true;
      const state = edits.state();
      try { await edits.retrySave(state?.save === "failed" ? "write" : "draft-read"); }
      finally { retrying = false; }
    }
    button.addEventListener("click", activate);
    attachment.retry = { button, activate };
    // The approved button is a sibling immediately after the status wrapper.
    group.insertBefore(button, row.querySelector("[data-pres]") ?? row.querySelector("[data-chip-pad]"));
    if (attachment.restoreRetryFocus && row.ownerDocument.activeElement === status) {
      button.focus({ preventScroll: true });
    }
    attachment.restoreRetryFocus = false;
  }
  const unsubscribe = edits.subscribe(update);
  return {
    attach(row, viewport, { draftReadsOnly = false } = {}) {
      if (disposed) return;
      detach();
      const status = row.querySelector("[data-sync]");
      attachment = { row, viewport, draftReadsOnly, status, label: status.querySelector("span"),
        wrap: status.parentNode, group: row.querySelector("[data-topstatus]") };
      update();
    },
    detach,
    dispose() {
      if (disposed) return;
      disposed = true;
      detach();
      unsubscribe();
    },
  };
}
