import * as panelOpen from "./z58-panel-open.generated.js";
import * as panelResolved from "./z58-panel-resolved.generated.js";
import * as person from "./z58-message-person.generated.js";
import * as system from "./z58-message-system.generated.js";
import * as composerOpen from "./z58-composer-open.generated.js";
import * as composerReply from "./z58-composer-reply.generated.js";
import * as composerResolved from "./z58-composer-resolved.generated.js";

// Every lifted part this region can show; their state styles load with the panel.
export const discussionTemplates = [panelOpen, panelResolved, person, system, composerOpen, composerReply, composerResolved];

// Element children only: the generated parts hold no other markup.
function byAttribute(element, name) {
  if (element.hasAttribute?.(name)) return element;
  for (const child of element.children ?? []) {
    const found = child.setAttribute ? byAttribute(child, name) : null;
    if (found) return found;
  }
  return null;
}

const HINT = "⌘↵ posts · Esc closes and keeps your draft";

// A message is r36's message with its body (`cmMsgs`). Saved messages carry no
// author name or time, so the line that shows them in r36 is left out.
function message(document, viewport, entry) {
  const template = entry.system ? system : person;
  const root = template.instantiate(document, viewport, {}, {shallow: true});
  root.append(template.instantiate(document, viewport, {"0.1.0.0.0:text": entry.body}, {path: "0.1"}));
  return root;
}

// r36's composer: Post is gold once there is a draft, which also shows Discard draft.
function composer(document, viewport, view, draft) {
  const values = {"0.0:data-cmt-composer": view.id, "0.0:placeholder": view.placeholder, "0.0:aria-label": view.placeholder,
    "0.1.0:data-cmt-post": "1", "0.1.0.0:text": "Post", "0.2.0:text": HINT};
  let root;
  if (draft.trim()) {
    root = composerReply.instantiate(document, viewport, {...values, "0.0.0:text": draft,
      "0.1.1:data-cmt-discard": "1", "0.1.1.0:text": "Discard draft",
      "0.1.3:data-cmt-resolve": "1", "0.1.3.0.0:text": view.resolveLabel});
  } else {
    const template = view.resolved ? composerResolved : composerOpen;
    root = template.instantiate(document, viewport, {...values,
      "0.1.2:data-cmt-resolve": "1", "0.1.2.0.0:text": view.resolveLabel});
  }
  const textarea = byAttribute(root, "data-cmt-composer");
  textarea.removeAttribute("disabled");
  textarea.value = draft;
  // Resolving and reopening need a write session, which /next/ does not hold yet.
  byAttribute(root, "data-cmt-resolve")?.setAttribute("data-z58-unwired", "");
  return root;
}

/** One discussion, as r36 draws it after "‹ All comments". */
export function renderDiscussion(document, viewport, view, draft = "") {
  const template = view.resolved ? panelResolved : panelOpen;
  const values = {"0:data-cmt-panel": view.id, "0:aria-label": view.aria,
    "0.0.0:data-cmt-close": "1", "0.0.0:aria-label": "Back to all comments. Your draft is kept.", "0.0.0.0:text": "‹ All comments",
    "0.1.0.0.0:text": view.kindLabel, "0.2:data-cmt-echo": "1", "0.2.0.0.0.0:text": view.context,
    "0.3:data-cmt-msgs": "1"};
  if (view.resolved) Object.assign(values, {"0.1.1:data-cmt-status": "res", "0.1.1.0.0:text": view.statusLabel});
  const root = template.instantiate(document, viewport, values, {shallow: true});
  for (const path of ["0.0", "0.1", "0.2"]) root.append(template.instantiate(document, viewport, values, {path}));
  const messages = template.instantiate(document, viewport, values, {path: "0.3", shallow: true});
  for (const entry of view.entries) messages.append(message(document, viewport, entry));
  root.append(messages, composer(document, viewport, view, draft));
  return root;
}
