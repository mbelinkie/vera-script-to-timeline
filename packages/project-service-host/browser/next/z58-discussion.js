import { condition, markUnavailable } from "./unavailable-control.js";
import * as panelOpen from "./z58-panel-open.generated.js";
import * as panelResolved from "./z58-panel-resolved.generated.js";
import * as person from "./z58-message-person.generated.js";
import * as system from "./z58-message-system.generated.js";
import * as composerOpen from "./z58-composer-open.generated.js";
import * as composerReply from "./z58-composer-reply.generated.js";
import * as composerResolved from "./z58-composer-resolved.generated.js";

import { typePill } from "./comment-types.js";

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

// A saved message or discussion event uses r36's author and time slots (`cmMsgs`).
function message(document, viewport, entry, own = {}) {
  const template = entry.system ? system : person;
  const root = template.instantiate(document, viewport, {}, {shallow: true});
  if (entry.deleted) {
    if (entry.message) root.setAttribute("data-cmt-msg", entry.message.id);
    root.append(element(document, "p", {"data-cmt-deleted": entry.message?.id ?? "", tabindex: "-1"}, "Comment deleted"));
    return root;
  }
  if (entry.authorLabel || entry.timeLabel) {
    const meta = template.instantiate(document, viewport, {}, {path: "0.0", shallow: true});
    if (entry.authorLabel) meta.append(template.instantiate(document, viewport,
      {"0.0.0.0.0:text": entry.authorLabel}, {path: "0.0.0"}));
    if (entry.timeLabel) meta.append(template.instantiate(document, viewport,
      {"0.0.1.0.0:text": entry.timeLabel}, {path: "0.0.1"}));
    root.append(meta);
    if (entry.message) messageLinks(document, meta, entry.message, own);
  }
  const editing = entry.message && own.editing?.messageId === entry.message.id ? own.editing : null;
  if (!editing) root.append(template.instantiate(document, viewport, {"0.1.0.0.0:text": entry.body}, {path: "0.1"}));
  if (!entry.message) return root;
  root.setAttribute("data-cmt-msg", entry.message.id);
  if (own.deleting?.messageId === entry.message.id) root.append(confirmDelete(document, entry.message, own.deleting, own.replying));
  if (editing) root.append(editBox(document, entry, editing));
  if (entry.message.versions && own.versions?.has(entry.message.id)) root.append(earlierVersions(document, entry.message));
  return root;
}

// r2: "· edited" for everyone, and Edit and Delete on your own messages only.
function messageLinks(document, meta, facts, own) {
  const {id, noun, time, versions} = facts;
  const link = (attribute, label, aria, extra) => element(document, "button", {type: "button", [attribute]: id, "aria-label": aria, ...extra}, label);
  meta.setAttribute("data-cmt-head", "");
  if (versions) {
    const open = !!own.versions?.has(id);
    meta.append(link("data-cmt-edited", "· edited", `Edited ${facts.edited}. ${open ? "Hide" : "Show"} ${versions.length} earlier version${versions.length === 1 ? "" : "s"}`,
      {"aria-expanded": String(open)}));
  }
  meta.append(element(document, "span", {"data-cmt-gap": ""}));
  if (facts.mine && own.canChange && own.editing?.messageId !== id && own.deleting?.messageId !== id) {
    meta.append(link("data-cmt-editbtn", "Edit", `Edit your ${noun} from ${time}`),
      link("data-cmt-delbtn", "Delete", `Delete your ${noun} from ${time}`));
  }
}

const LEAVES = {thread: "", replies: " The replies stay.", nothing: " The thread has no replies, so it goes too."};

// r2: asked in place, with Cancel first in line for the keyboard.
function confirmDelete(document, {id, leaves}, deleting, replying) {
  const root = element(document, "div", {role: "alertdialog", "data-cmt-delconfirm": id, "aria-label": "Delete this comment?", "aria-describedby": "cmt-delete-text"});
  root.append(element(document, "span", {}, "Delete this comment?"),
    element(document, "span", {id: "cmt-delete-text"}, "This can’t be undone. Earlier versions are deleted too." + LEAVES[leaves] +
      // A reply still being typed has nowhere to go once its thread is gone.
      (replying && leaves === "nothing" ? " Your unsent reply will be lost." : "")));
  if (deleting.status === "failed") root.append(element(document, "span", {role: "alert", "data-cmt-delerr": id},
    deleting.denied ? "Comment access changed. Reload before trying again." : "Couldn’t delete this comment. Try again."));
  const actions = element(document, "div", {"data-cmt-editactions": ""}), busy = String(deleting.status === "deleting");
  actions.append(element(document, "button", {type: "button", "data-cmt-delok": id, "aria-disabled": busy}, "Delete"),
    element(document, "button", {type: "button", "data-cmt-delcancel": id, "aria-disabled": busy}, "Cancel"));
  root.append(actions);
  return root;
}

/** r2's toast, over the script. Returns the function that takes it away. */
export function commentToast(document, scroller, text, holdMs = 3_200) {
  const root = element(document, "div", {role: "status", "aria-live": "polite", "data-cmt-toast": "1", "data-z58-toast": ""});
  const close = element(document, "button", {type: "button", "aria-label": "Dismiss"}, "✕");
  root.append(element(document, "span", {}, text), close);
  const timer = setTimeout(dismiss, holdMs);
  function dismiss() { clearTimeout(timer); root.remove(); }
  close.addEventListener("click", dismiss);
  scroller.append(root);
  return dismiss;
}

/** Save is there once the text differs from what is saved. */
export const canSaveEdit = (editing, body) => editing.status !== "saving" && !!editing.text.trim() && editing.text.trim() !== body;

function editBox(document, entry, editing) {
  const {id, noun, time} = entry.message, saving = editing.status === "saving", failed = editing.status === "failed";
  const root = element(document, "div", {"data-cmt-editbox": id});
  const field = element(document, "textarea", {"data-cmt-edit": id, rows: "3", "aria-label": `Edit your ${noun} from ${time}`,
    ...(failed && {"aria-describedby": "cmt-edit-error"})});
  field.value = editing.text;
  field.readOnly = saving;
  root.append(field);
  if (failed) root.append(element(document, "span", {id: "cmt-edit-error", role: "alert", "data-cmt-editerr": id},
    editing.denied ? "Comment access changed. Copy your text and reload." : "Couldn’t save your edit. Your text is still here. Try again."));
  const actions = element(document, "div", {"data-cmt-editactions": ""});
  actions.append(element(document, "button", {type: "button", "data-cmt-editsave": id, "aria-disabled": String(!canSaveEdit(editing, entry.body))},
    saving ? "Saving…" : failed ? "Try again" : "Save"),
  element(document, "button", {type: "button", "data-cmt-editcancel": id, "aria-disabled": String(saving)}, "Cancel"));
  root.append(actions, element(document, "span", {"data-cmt-edithint": ""}, "⌘↵ saves · Esc cancels · The earlier version is kept"));
  return root;
}

function earlierVersions(document, {id, noun, edited, versions}) {
  const root = element(document, "div", {"data-cmt-versions": id, role: "group", "aria-label": `Earlier versions of this ${noun}`});
  root.append(element(document, "span", {"data-cmt-current": ""}, "Current version, edited " + edited));
  for (const version of versions) {
    const item = element(document, "div", {"data-cmt-version": String(version.number)});
    item.append(element(document, "span", {}, version.label), element(document, "span", {}, version.body));
    root.append(item);
  }
  return root;
}

// r36's composer: Post is gold once there is a draft, which also shows Discard draft.
function composer(document, viewport, view, draft, actions) {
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
  const status = byAttribute(root, "data-cmt-resolve");
  if (view.creating) status.remove();
  else setStatus(status, actions);
  if (view.choice) root.prepend(typeChoice(document, view.choice, actions.lockDraft));
  if (actions.postBlocked) byAttribute(root, "data-cmt-post").setAttribute("aria-disabled", "true");
  if (actions.lockDraft) {
    textarea.readOnly = true;
    byAttribute(root, "data-cmt-discard")?.setAttribute("aria-disabled", "true");
  }
  return root;
}

// Resolve and Reopen are for Editors and Producers: a Viewer has no such button (r2).
function setStatus(status, actions) {
  status.setAttribute("data-audit-controller", String(!!actions.status));
  if (actions.hideStatus) status.remove();
  else if (actions.status) {
    status.removeAttribute("disabled");
    status.setAttribute("aria-disabled", String(!!actions.statusBlocked));
  } else {
    markUnavailable(status, "data-z58-unwired", condition("comments.status.no-controller"));
    status.setAttribute("aria-disabled", "true");
  }
}

// r2's Comment | Citation | Production note choice, until the first post.
function typeChoice(document, choice, locked) {
  const root = element(document, "div", {"data-cmt-choice": ""});
  const group = element(document, "div", {role: "radiogroup", "aria-label": "Type", "data-cmt-types-pick": "1"});
  for (const option of choice.options) {
    const button = element(document, "button", {type: "button", role: "radio", "data-cmt-typeopt": option.type,
      "aria-checked": String(option.on), "aria-disabled": String(option.taken || !!locked), tabindex: option.on ? "0" : "-1",
      ...(option.taken && {"data-cmt-taken": ""})});
    button.append(element(document, "span", {"aria-hidden": "true", "data-cmt-typedot": option.type}),
      element(document, "span", {}, option.label));
    group.append(button);
  }
  root.append(group, element(document, "span", {"data-cmt-typehelp": "1"}, choice.help));
  return root;
}

// r2: a citation has no reply box, only its Resolve button.
function noReply(document, view, actions) {
  const root = element(document, "div", {"data-cmt-noreply": "1"});
  root.append(element(document, "span", {}, "Citations don’t take replies."));
  const status = element(document, "button", {type: "button", "data-cmt-resolve": "1"}, view.resolveLabel);
  root.append(status);
  setStatus(status, actions);
  return root;
}

function alsoPart(document, threads) {
  const root = element(document, "div", {"data-cmt-also": "1"});
  root.append(element(document, "span", {}, "Also on these words:"));
  for (const thread of threads) root.append(element(document, "button", {type: "button", "data-cmt-also-go": thread.id}, thread.label));
  return root;
}

// r36's supplementary discussion has conditional context and location parts
// that the original three lifted states never show. Keep the lifted shell and
// messages; compose those missing parts from the supplement's structure.
function element(document, tag, attrs, text) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.append(document.createTextNode(text));
  return node;
}

function contextPart(document, template, viewport, values, view) {
  if (!view.context) return null;
  if (!view.contextLines && !view.location) return template.instantiate(document, viewport, values, {path: "0.2"});
  const root = element(document, "div", {"data-cmt-echo": "1", "data-z58-context": view.cardAnchor ? "card" : ""});
  const lines = element(document, "div", {"data-z58-context-lines": ""});
  if (view.location) lines.append(element(document, "span", {"data-z58-context-line": "cap"}, "Saved context"));
  for (const line of view.contextLines ?? [{text: view.context, kind: "quote"}]) {
    lines.append(element(document, "span", {"data-z58-context-line": line.kind}, line.text));
  }
  root.append(lines);
  return root;
}

// Shared read-only location summary for authoring and Review.
export function renderCommentLocation(document, location) {
  const root = element(document, "div", {"data-cmt-loc": location.key});
  root.append(element(document, "span", {"data-z58-location-title": ""}, location.title),
    element(document, "span", {}, location.explanation),
    element(document, "span", {"data-cmt-locrow": "1"}, location.row));
  return root;
}

// Navigation uses the exact saved destination. Reattach is a separate action.
function locationPart(document, view, actions) {
  const {location} = view;
  const root = renderCommentLocation(document, location);
  const action = (key, label, extra = {}) => element(document, "button", {
    type: "button", "data-cmt-act": key, ...extra,
  }, label);
  if (location.destination && actions.navigation !== false &&
      (location.destination.kind !== "stash" || actions.stashNavigation !== false)) {
    const links = element(document, "div", {"data-z58-location-actions": ""});
    links.append(location.destination.kind === "stash" ? action("show-stash", "Show in Stash") : action("show-row", "Show original row"));
    root.append(links);
  }
  if (!view.resolved && actions.canReattach) {
    const intent = actions.reattach;
    root.append(action("reattach", intent ? "Reattach · choose a target" : "Reattach…",
      {"aria-expanded": String(!!intent), "aria-disabled": String(!!intent?.retry || !!actions.reattachBusy)}));
    if (intent) {
      const chooser = element(document, "div", {"data-cmt-reat": "1"});
      const options = element(document, "div", {"data-z58-location-actions": ""});
      for (const [kind, label] of [["text", "Choose words"], ["card", "Choose a card"]])
        options.append(action("choose-" + kind, label, {"aria-pressed": String(intent.mode === kind),
          "aria-disabled": String(!!intent.retry || !!actions.reattachBusy)}));
      chooser.append(options, element(document, "span", {"aria-live":"polite"}, intent.preview ? "Selected: " + intent.preview :
        intent.mode === "text" ? "Select words within one row, then attach. Escape cancels." : "Choose the visual this discussion is about."));
      if (intent.mode === "card" && !intent.retry) {
        for (const [index, card] of (actions.cards ?? []).entries()) {
          chooser.append(element(document, "button", {type:"button", "data-cmt-reat-opt":String(index),
            "aria-disabled":String(!!actions.reattachBusy)}, card.label));
        }
      }
      const buttons = element(document, "div", {"data-z58-location-actions": ""});
      buttons.append(action("attach", intent.mode === "text" ? "Attach to selected words" : "Attach to selected card",
        {"aria-disabled":String(!intent.capture || !!actions.reattachBusy)}),
        action("cancel", "Cancel", {"aria-disabled":String(!!intent.retry || !!actions.reattachBusy)}));
      chooser.append(buttons);
      root.append(chooser);
    }
  }
  return root;
}

/** One discussion, as r36 draws it after "‹ All comments". */
export function renderDiscussion(document, viewport, view, draft = "", actions = {}) {
  const template = view.resolved ? panelResolved : panelOpen;
  const values = {"0:data-cmt-panel": view.id, "0:aria-label": view.aria,
    "0.0.0:data-cmt-close": "1", "0.0.0:aria-label": "Back to all comments. Your draft is kept.", "0.0.0.0:text": "‹ All comments",
    "0.1.0.0.0:text": view.kindLabel, "0.2:data-cmt-echo": "1", "0.2.0.0.0.0:text": view.context,
    "0.3:data-cmt-msgs": "1"};
  if (view.resolved) Object.assign(values, {"0.1.1:data-cmt-status": "res",
    "0.1.1.0.0:text": [view.statusLabel, view.statusTimeLabel].filter(Boolean).join(" · ")});
  const root = template.instantiate(document, viewport, values, {shallow: true});
  root.append(template.instantiate(document, viewport, values, {path: "0.0"}));
  const header = template.instantiate(document, viewport, values, {path: "0.1"});
  if (!view.resolved && view.statusLabel) {
    header.append(element(document, "span", {"data-cmt-status": "orph", "data-z58-status": ""}, view.statusLabel));
  }
  if (view.type) {
    // r2 puts the pill and the status side by side under the kind line.
    const tags = element(document, "div", {"data-cmt-tags": ""});
    const status = byAttribute(header, "data-cmt-status");
    tags.append(typePill(document, view.type));
    if (status) tags.append(status);
    header.append(tags);
  }
  root.append(header);
  const context = contextPart(document, template, viewport, values, view);
  if (context) root.append(context);
  if (view.also) root.append(alsoPart(document, view.also));
  if (view.location) root.append(locationPart(document, view, actions));
  const messages = template.instantiate(document, viewport, values, {path: "0.3", shallow: true});
  for (const entry of view.entries) messages.append(message(document, viewport, entry, actions.own && {...actions.own, replying: !!draft.trim()}));
  if (view.creating) messages.append(element(document, "span", {"data-cmt-empty": ""}, "No comments yet."));
  // Archived (Research #286): the discussion is there to read.
  if (actions.readOnly) {
    const note = element(document, "div", {"data-cmt-noreply": "1"});
    note.append(element(document, "span", {}, "This project is archived, so nobody can comment."));
    root.append(messages, note);
    return root;
  }
  root.append(messages, view.noReply ? noReply(document, view, actions) : composer(document, viewport, view, draft, actions));
  return root;
}

/** Only the authorized cardPictures resolver supplies a thumbnail. */
export function paintDiscussionPicture(document, root, url) {
  const context = byAttribute(root, "data-z58-context");
  if (context?.getAttribute("data-z58-context") !== "card" || typeof url !== "string" || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(url)) return false;
  if (byAttribute(context, "data-z58-thumb")) return false;
  const thumb = element(document, "span", {"data-z58-thumb": "", "aria-hidden": "true"});
  thumb.style.backgroundImage = "url(\"" + url + "\")";
  context.prepend(thumb);
  return true;
}
