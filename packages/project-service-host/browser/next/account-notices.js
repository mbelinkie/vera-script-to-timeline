// #1184: the notices about this person's account, as TL1104 shell r3 draws them
// (`other-demoted`, `signin-expired-saved`, `signin-expired-other-account`).
const roles = { viewer: "Viewer", researcher: "Researcher" };
const reads = "You can still read this script, its comments and its history";
const these = ({ items, counted }) => !counted ? "these edits" : items.length === 1 ? "this edit" : `these ${items.length} edits`;
const your = ({ items, counted }) => !counted ? "your edits" : items.length === 1 ? "your edit" : `your ${items.length} edits`;

/** `by` and `name` are missing when the host does not know them; nobody is named then. */
export function demotedNotice({ by, role, items, counted }) {
  const title = `${by ?? "A Producer"} changed your role to ${roles[role]}`;
  // Not every edit has words to copy, a deleted row for one. The loss is still said.
  if (!items.length) return { kind: "demoted", tone: "warning", title, buttons: ["ok"],
    lead: reads + (counted ? "." : ", but you can’t edit it now, so these edits weren’t saved or sent.") };
  const one = counted && items.length === 1;
  return { kind: "demoted", tone: "warning", title, items, buttons: ["copy", "discard"],
    lead: `${reads}, but you can’t edit it now, so ${these({ items, counted })} ${one ? "wasn’t" : "weren’t"} saved or sent. ` +
      (one ? "It’s kept in this browser. You can copy it before discarding it."
        : "These edits are kept in this browser. You can copy them before discarding them."),
    copied: `Copied ${items.length === 1 ? "1 edit. It stays" : items.length + " edits. They stay"} in this browser until you discard ${items.length === 1 ? "it" : "them"}.` };
}
export function savedNotice({ name, reconnected, locked, ...edits }) {
  const as = name ? " as " + name : "";
  const signedIn = reconnected ? `VERA is back. You’re still signed in${as}` : `You’re signed in${as}`;
  const canEdit = reconnected ? " and can edit this script" : " and can still edit this script";
  return { kind: "saved", tone: "good", title: "Your edits were saved", buttons: ["ok"],
    lead: locked ? `VERA saved ${your(edits)}.` : `${signedIn}${canEdit}, so VERA saved ${your(edits)}.` };
}
export function unappliedNotice(outcome) {
  if (outcome === "unconfirmed") return { kind: "unconfirmed", tone: "warning", title: "A kept edit couldn’t be confirmed", buttons: ["ok"],
    lead: "VERA couldn’t confirm whether a change kept in this browser was saved. There are no words to copy from it." };
  return { kind: "unapplied", tone: "warning", title: "A kept edit couldn’t be applied", buttons: ["ok"],
    lead: "VERA couldn’t save a change kept in this browser. There are no words to copy from it." };
}
export function otherAccountNotice({ name }) {
  return { kind: "otheracct", tone: "warning", title: "Edits from another account weren’t sent", buttons: ["ok"],
    lead: "This browser has unsaved edits from a different VERA account. " +
      (name ? `You’re signed in as ${name}` : "You’re signed in with another one") +
      ", so they weren’t sent and aren’t shown here. They stay in this browser for that account." };
}

const labels = { ok: "OK", copy: "Copy unsaved edits", discard: "Discard" };
const typingIn = node => !!node?.matches?.("input, textarea, select") || !!node?.isContentEditable;

/** Copy without the Clipboard API, which some browsers withhold. */
function copyBySelection(document, text) {
  const active = document.activeElement, field = document.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(field);
  field.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { field.remove(); active?.focus?.(); }
}

/**
 * One notice at a time, over the page and outside the frame, so that a redraw neither removes it
 * nor waits for it. `ready()` is false while the page has not been drawn; `drawing()` is true
 * while a redraw is moving focus.
 */
export function createAccountNotices({ document, frame, ready = () => true, drawing = () => false }) {
  const view = document.defaultView, queue = [];
  const make = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const version = document.documentElement?.dataset?.nextStyleVersion;
  const style = make("link", { rel: "stylesheet", href: "/next/account-notices.css" + (version ? "?v=" + version : "") });
  document.head.append(style);
  // For a notice that arrives while someone is typing: read out, without taking their keys.
  const spoken = make("div", { "data-notice-spoken": "1", "aria-live": "polite" });
  document.body.append(spoken);
  let shown = null, timer, disposed = false;

  function place() {
    if (!shown) return;
    const box = frame.getBoundingClientRect();
    shown.root.style.left = box.left + view.scrollX + box.width / 2 + "px";
    shown.root.style.top = box.top + view.scrollY + 150 + "px";
    shown.root.style.maxWidth = box.width - 48 + "px";
  }
  function take(target) {
    shown.dialog.setAttribute("aria-modal", "true");
    target.focus({ preventScroll: true });
  }
  // Escape leaves the text (or closes a menu) and goes to the waiting notice. So does any other loss
  // of focus, except a redraw's own moment without it.
  function whenFree(escaped = false) {
    if (!shown || shown.dialog.hasAttribute("aria-modal")) return;
    view.clearTimeout(timer);
    timer = view.setTimeout(() => {
      const active = document.activeElement;
      if (!shown || shown.dialog.hasAttribute("aria-modal") || (escaped ? typingIn(active) : active !== document.body)) return;
      if (drawing()) whenFree(escaped); else take(shown.buttons[0]);
    }, 150);
  }
  const onFocusOut = () => { if (!leaving) whenFree(); };
  let leaving = false;
  const onKey = event => {
    if (event.key !== "Escape" || event.isComposing) return;
    leaving = true;
    whenFree(true);
    view.setTimeout(() => { leaving = false; }, 0);
  };
  function close(refocus = true) {
    if (!shown) return;
    const { root, dialog, before } = shown, had = dialog.contains(document.activeElement);
    shown = null;
    spoken.textContent = "";
    root.remove();
    if (had && refocus) {
      if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
      // The row they were in may be read-only now: the design goes to the current mode.
      if (document.activeElement === document.body)
        (document.querySelector('[data-mode][aria-current="page"]') ?? document.querySelector("[data-vera-home]"))?.focus({ preventScroll: true });
    }
    pump();
  }
  async function copy(own) {
    // The words alone, a row to a line, as the page's other offers to copy give them.
    const text = own.notice.items.map(item => item.text).join("\n");
    const done = await Promise.resolve(view.navigator.clipboard?.writeText(text)).then(() => !!view.navigator.clipboard, () => false) ||
      copyBySelection(document, text);
    if (shown === own) own.status.textContent = done ? own.notice.copied : "Couldn’t copy. Select the text above and copy it.";
  }
  function act(own, name) {
    if (shown !== own) return;
    if (name === "copy") return void copy(own);
    close();
    own.onClose?.();
  }
  function draw({ notice, onClose }, before, focused) {
    const { kind, tone, title, lead, items = [] } = notice;
    const own = { notice, onClose, before, status: make("span", { role: "status", "data-notice-status": "1" }) };
    own.buttons = notice.buttons.map(name => {
      const button = make("button", { type: "button", "data-notice-btn": name }, labels[name]);
      button.addEventListener("click", () => act(own, name));
      return button;
    });
    const heading = make("div", { "data-notice-head": "1" }, ...(tone === "good" ? [make("span", { "aria-hidden": "true", "data-notice-ok-icon": "1" }, "✓")] : []),
      make("h2", { id: "tl-nh" }, title));
    const body = make("div", { id: "tl-nb" }, make("span", {}, lead),
      ...(items.length ? [make("ul", {}, ...items.map(({ label, text }) => make("li", {}, `${label ? label + " · " : ""}“${text}”`)))] : []));
    own.dialog = make("div", { role: tone === "good" ? "dialog" : "alertdialog", tabindex: "-1", "data-pop": "notice", "data-notice": kind,
      "data-tone": tone, "aria-labelledby": "tl-nh", "aria-describedby": "tl-nb" }, heading, body,
    ...(items.length ? [own.status] : []), make("div", { "data-notice-buttons": "1" }, ...own.buttons));
    own.root = make("div", { "data-notice-pos": "1" }, own.dialog);
    own.dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Tab") {
        event.preventDefault();
        const at = own.buttons.indexOf(document.activeElement), count = own.buttons.length;
        own.buttons[event.shiftKey ? (at <= 0 ? count - 1 : at - 1) : (at + 1) % count].focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        // Unsaved words go only by the Discard button.
        if (!items.length) act(own, "ok");
      }
    });
    own.dialog.addEventListener("focusin", () => own.dialog.setAttribute("aria-modal", "true"));
    shown = own;
    document.body.append(own.root);
    place();
    if (focused) { take(focused === "dialog" ? own.dialog : own.buttons.find(button => button.dataset.noticeBtn === focused) ?? own.buttons[0]); return; }
    const active = document.activeElement;
    if (!active || active === document.body) take(own.buttons[0]);
    // Editing has just stopped under their hands: their next keys must not press a button.
    else if (kind === "demoted") take(typingIn(active) ? own.dialog : own.buttons[0]);
    else spoken.textContent = `${title}. ${lead}`;
  }
  function pump() {
    if (disposed || shown || !queue.length) return;
    if (!ready()) { view.clearTimeout(timer); timer = view.setTimeout(pump, 50); return; }
    const next = queue.shift();
    draw(next, document.activeElement);
  }
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("keydown", onKey, true);
  view.addEventListener("resize", place);
  return {
    /** `onClose` runs once the person has dismissed it (or chosen Discard). */
    show(notice, onClose) {
      const waiting = queue.findIndex(item => item.notice.kind === notice.kind);
      if (waiting >= 0) queue.splice(waiting, 1);
      if (shown?.notice.kind === notice.kind) {
        // The same notice with newer facts keeps its place and the button they are on.
        const { dialog, before, root } = shown, active = document.activeElement;
        const focused = active === dialog ? "dialog" : dialog.contains(active) ? active.dataset.noticeBtn : undefined;
        shown = null;
        root.remove();
        draw({ notice, onClose }, before, focused);
        return;
      }
      queue.push({ notice, onClose });
      pump();
    },
    /** It no longer applies. */
    withdraw(kind) {
      const at = queue.findIndex(item => item.notice.kind === kind);
      if (at >= 0) queue.splice(at, 1);
      if (shown?.notice.kind === kind) close();
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      view.clearTimeout(timer);
      close(false);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("keydown", onKey, true);
      view.removeEventListener("resize", place);
      spoken.remove();
      style.remove();
    },
  };
}
