import { instantiate } from "./z62-history.generated.js";
import { instantiate as checkpointLabel } from "./z62-checkpoint-label.generated.js";
import { instantiate as checkpointControls } from "./z62-checkpoint-controls.generated.js";
import { readHistory } from "./z62-history-data.js";

const unavailable = { status: "unavailable", revisions: [] };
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
  // No named checkpoint records arrive in this read. Show only the inert
  // affordances, not the two sample checkpoint cards or invented names.
  const checkpoint = checkpointShell();
  checkpoint.append(status("Named checkpoints not loaded in this draft."), part("0.4.3"));
  root.append(checkpoint, part("0.6"));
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
  for (const control of root.querySelectorAll("button, input")) {
    control.setAttribute("disabled", "");
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("tabindex", "-1");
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
    clear();
    if (!current() || !result) return;
    const root = renderHistory(ctx.document, ctx.viewport(), saved, result);
    // The locked dialog lives in a zero-height first child of its frame.
    // The composed frame itself is position: static.
    anchor = ctx.document.createElement("div");
    anchor.setAttribute("data-z62-anchor", "1");
    anchor.append(root);
    ctx.frame.prepend(anchor);
  };
  ctx.onResize(render);
  let proof = "";
  try { proof = ctx.document.defaultView?.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
  try {
    result = await read(saved, (path, options) => ctx.document.defaultView.fetch(path, options),
      proof, controller.signal, current);
  } catch { result = unavailable; }
  if (current()) {
    result ??= unavailable;
    render();
  }
}
