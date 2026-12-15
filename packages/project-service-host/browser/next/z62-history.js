import { instantiate } from "./z62-history.generated.js";
import { instantiate as checkpointLabel } from "./z62-checkpoint-label.generated.js";
import { instantiate as checkpointControls } from "./z62-checkpoint-controls.generated.js";
import { readHistory } from "./z62-history-data.js";

const unavailable = { status: "unavailable", revisions: [], checkpoints: [] };
const attribution = row => "Revision " + row.revision + " · " + row.actorId + " · " + row.createdAt;

export function renderHistory(document, viewport, saved, result) {
  const available = result.status === "available";
  const head = available ? result.revisions[0] : undefined;
  const values = {
    "0:id": "r32-history", "0:aria-label": "History", "0:data-r32hist": "1",
    "0.0.0.0:text": "History", "0.0.1:data-r32hist-close": "1", "0.0.1.0:text": "Close",
    "0.1:data-r32head": "1",
    "0.1.0.0:text": "Current: " + (head ? attribution(head) : "revision " + saved.head.revision),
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
  root.append(part("0.0"), part("0.1"));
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
    "0.1.0:text": String(saved.head.revision),
  }), checkpointControls(document, viewport, {
    "0.0:id": "r32-cp-name", "0.0:placeholder": "e.g. Cut for Dana", "0.0:value": "",
    "0.1:data-r32cp-save": "1", "0.1.0:text": "Save",
  }));
  root.append(form, part("0.3"));
  const checkpoints = available ? result.checkpoints ?? [] : [];
  if (available && !checkpoints.length) root.append(status("No named checkpoints."));
  for (const row of checkpoints) {
    const card = part("0.4", false, {
      ...values,
      "0.4:data-r32cp": row.checkpointId,
      "0.4.0.0.0:text": row.name,
      "0.4.1.0.0:text": "Revision " + row.sourceRevision + " · " + row.createdBy + " · " + row.createdAt,
      "0.4.2.0.0:text": row.approval
        ? "Approved by " + row.approval.approvedBy + " · " + row.approval.approvedAt : "Not approved",
      "0.4.3.0:data-r32cp-compare": row.checkpointId,
      "0.4.3.1:data-r32cp-restore": row.checkpointId,
    });
    root.append(card);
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
        ? "Restored from revision " + row.restoreOrigin.sourceRevision : "Saved revision",
    });
    item.setAttribute("data-z62-revision", String(row.revision));
    list.append(item);
  }
  root.append(list);
  if (available && result.nextBeforeRevision != null) root.append(status("More revisions are available."));
  for (const control of root.querySelectorAll("button, input")) {
    if (control === root.querySelector("[data-r32hist-close]")) continue;
    control.setAttribute("disabled", "");
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("tabindex", "-1");
    control.setAttribute("title", "Not available yet");
  }
  return root;
}

// The region entry owns the lifetime from before the lazy import. Only this
// module owns the read and render; the returned promise holds the ready signal.
export async function mountHistory(ctx, saved, current, controller, read = readHistory) {
  let anchor, result;
  const clear = () => { anchor?.remove(); anchor = undefined; };
  ctx.defer(clear);
  const render = () => {
    const previousClose = anchor?.querySelector("[data-r32hist-close]");
    const restoreFocus = previousClose && ctx.document.activeElement === previousClose;
    clear();
    if (!current() || !result) return;
    const root = renderHistory(ctx.document, ctx.viewport(), saved, result);
    const close = () => {
      if (controller.signal.aborted || ctx.savedProject !== saved || ctx.params.get("float") !== "history") return;
      const view = ctx.document.defaultView;
      const url = new URL(view.location.href);
      url.searchParams.delete("float");
      view.history.replaceState(view.history.state, "", url);
      ctx.params.delete("float");
      controller.abort();
      clear();
    };
    root.querySelector("[data-r32hist-close]").addEventListener("click", close);
    root.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
    });
    // The locked dialog lives in a zero-height first child of its frame.
    // The composed frame itself is position: static.
    anchor = ctx.document.createElement("div");
    anchor.setAttribute("data-z62-anchor", "1");
    anchor.append(root);
    ctx.frame.prepend(anchor);
    if (restoreFocus) root.querySelector("[data-r32hist-close]").focus();
  };
  ctx.onResize(render);
  try {
    result = await read(saved, (path, options) => ctx.document.defaultView.fetch(path, options),
      saved.requestHeaders, controller.signal, current);
  } catch { result = unavailable; }
  if (current()) {
    result ??= unavailable;
    render();
  }
}
