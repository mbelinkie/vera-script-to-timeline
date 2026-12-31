// The approved r7 Project settings dialog: heading, sidebar, focus and Escape.
import { mountSection, sections } from "./project-settings-sections.js";
import { createClosureQuestion } from "./project-closure.js";
import { builder } from "./settings-dom.js";

const focusable = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';
const roleNames = { producer: "Producer", editor: "Editor", researcher: "Researcher", viewer: "Viewer" };

// Keep the open dialog and its focus with the project's settings, not the header row that
// is replaced on resize. The WeakMap releases the view with them.
const views = new WeakMap();

/** Only mounted on a verified live receipt; measurement fixtures stay inert. */
export function attachSettingsGear(wrap, settings, project = {}) {
  let view = views.get(settings);
  if (!view) views.set(settings, view = createPanel(wrap.ownerDocument, settings));
  return view.attach(wrap, project);
}

function createPanel(doc, settings) {
  const h = builder(doc);
  const drafts = {};
  let wrap, gear, unsubscribe, held, project = {}, opener;
  const dot = h("span", "ps-gear-count", { "data-gear-dot": "1", "aria-hidden": "true" });
  const badge = h("span", "ps-count ps-nav-count", { "data-nav-badge": "1", role: "img" });
  // Only the shared catalog has requests to count.
  const paid = settings.paidRequests;
  let paidEntry, gearLabel = null, stopWaiting, watched = false;
  let scrim, dialog, body, nav, tip, title, about, role, last, moving, release, shown, drawn, tipFor, stopTitle, readOnly, archived, question;
  function drawTitle() {
    const text = "Project settings · " + (project.title ?? "");
    title.textContent = text; title.setAttribute("title", project.title ?? ""); dialog.setAttribute("aria-label", text);
    role.textContent = "You: " + (roleNames[settings.role] ?? "Read only");
  }
  function drawAccess() {
    readOnly = !settings.writable;
    archived = settings.archived;
    about.textContent = (readOnly ?
      "Decisions for this project. Only a Producer can change project settings." :
      "Decisions for this project. Only Producers change them and manage members.") +
      " Spell check here affects only you. Other personal preferences and this computer are in Your settings, under your name.";
  }
  function build() {
    title = h("span", "ps-dialog-title"); about = h("span", "ps-about"); role = h("span", "ps-role");
    const close = h("button", "ps-btn ps-close", { type: "button", "data-set-close": "1" }, "Close");
    close.addEventListener("click", () => settings.close());
    nav = h("nav", "ps-nav", { "aria-label": "Settings" }, sections.map(section => {
      const go = h("button", "ps-nav-section", { type: "button", "data-set-nav": section.id },
        h("span", "ps-nav-label", null, section.label), h("span", "ps-nav-access", null, section.access));
      if (section.id === "paid") paidEntry = go;
      go.addEventListener("click", () => settings.show(section.id));
      return h("div", "ps-nav-group", null, go, section.subs && h("div", "ps-nav-subs", null, section.subs.map(([id, label, later]) => {
        const sub = h("button", "ps-nav-sub", { type: "button", "data-set-sub": id }, h("span", "", null, label),
          later && h("span", "ps-nav-later", null, "Later"));
        sub.addEventListener("click", () => settings.show(section.id, id));
        return sub;
      })));
    }));
    body = h("div", "ps-body", { "data-set-body": "1" });
    tip = h("span", "ps-na-tip", { id: "ps-na-tip", role: "tooltip" }, "Not available yet");
    dialog = h("section", "ps-dialog", { id: "highlight-appearance-dialog", role: "dialog", "aria-modal": "true", tabindex: "-1" },
      h("div", "ps-dialog-head", null,
        h("div", "ps-dialog-heading", null, title, about),
        role, close),
      h("div", "ps-columns", null, nav, body));
    scrim = h("div", "ps-scrim", null, dialog);
    for (const type of ["click", "mousedown", "keydown", "beforeinput", "change"]) dialog.addEventListener(type, holdUnwired, true);
    dialog.addEventListener("mouseover", event => point(event.target));
    dialog.addEventListener("mouseleave", () => point(null));
    dialog.addEventListener("focusin", event => { last = event.target; point(event.target); });
    // Removing a field that is being typed in makes the browser report a change. It is not one.
    for (const type of ["change", "blur"]) dialog.addEventListener(type, event => { if (moving) event.stopImmediatePropagation(); }, true);
    dialog.addEventListener("focusout", () => point(null));
    dialog.addEventListener("scroll", () => { if (tipFor) placeTip(); }, true);
    stopTitle = settings.title?.subscribe(({ current }) => { if (current) project = { ...project, title: current.value }; drawTitle(); });
    drawTitle(); drawAccess(); drawWaiting();
  }
  function mount(section) {
    release = mountSection(section, { h, settings, drafts, parent: body, add: node => { body.append(node); return node; }, askClosure, ask,
      readOnly, actorId: project.actorId });
  }
  // "Archive this project?" and asking a Producer for a paid job hold the panel until they are answered.
  const askClosure = (kind, from) => ask((onCancel, finish) => createClosureQuestion(h, { kind, closure: settings.closure, onCancel,
    canSubmit: () => settings.writable && !settings.archived,
    onDone: left => { finish(); settings.close(); settings.onClosed(left); } }), from);
  function ask(create, from) {
    if (question || !dialog) return;
    const behind = [...dialog.children];
    const done = back => {
      if (!question) return;
      question.release(); question.scrim.remove(); question = undefined;
      for (const part of behind) part.inert = false;
      if (back) (from.isConnected ? from : dialog).focus();
    };
    question = create(() => done(true), () => done(false));
    question.done = done;
    for (const part of behind) part.inert = true;
    dialog.append(question.scrim);
    question.open();
  }
  // The role changed under an open panel. Redraw the section where the reader is, keeping what was typed.
  function redrawAccess() {
    // Our own closure can revoke access before its response arrives. Keep the
    // question alive to interpret that response; the controls behind it still
    // lose access immediately.
    if (!settings.closure?.pending) question?.done(false);
    const top = body.scrollTop;
    drawAccess(); drawTitle(); point(null);
    release?.(true);
    moving = true;
    try { body.replaceChildren(); } finally { moving = false; }
    mount(shown);
    body.scrollTop = top;
    if (!dialog.contains(doc.activeElement)) dialog.focus({ preventScroll: true });
  }
  // A control that is not available yet keeps focus and its note, and does nothing else.
  function holdUnwired(event) {
    const label = event.target.closest?.("label");
    const control = event.target.closest?.("[data-ps-na]") ?? (event.type === "click" ? label?.querySelector("[data-ps-na]") : null);
    if (!control || (event.type === "keydown" && ["Tab", "Escape", "Shift"].includes(event.key))) return;
    event.preventDefault(); event.stopPropagation();
    if (event.type === "mousedown") control.focus();
  }
  function point(target) {
    const control = target?.closest?.("[data-ps-na]") ?? target?.closest?.("label")?.querySelector("[data-ps-na]") ?? null;
    if (control === tipFor) return;
    tipFor?.removeAttribute("aria-describedby");
    tipFor = control;
    if (!control) { tip.remove(); return; }
    control.setAttribute("aria-describedby", tip.id);
    scrim.append(tip);
    placeTip();
  }
  function placeTip() {
    const at = tipFor.getBoundingClientRect(), size = tip.getBoundingClientRect(), edge = dialog.getBoundingClientRect();
    tip.style.left = Math.max(edge.left + 4, Math.min(at.left, edge.right - size.width - 4)) + "px";
    tip.style.top = (at.bottom + 4 + size.height > edge.bottom ? at.top - size.height - 4 : at.bottom + 4) + "px";
  }
  const accessMoved = () => readOnly !== !settings.writable || archived !== settings.archived;
  function drawSection(view) {
    // A replaced header row hands over the same view again: leave the reader where they are.
    if (view === drawn) return;
    drawn = view;
    const { section, sub } = view;
    if (section !== shown) {
      release?.(); point(null);
      body.replaceChildren(); body.scrollTop = 0;
      shown = section;
      mount(section);
      for (const button of nav.querySelectorAll("[data-set-nav]")) {
        button.setAttribute("aria-current", String(button.getAttribute("data-set-nav") === section));
      }
    } else if (!sub) body.scrollTop = 0;
    if (!sub) return;
    const row = body.querySelector('[data-sub="' + sub + '"]');
    if (!row) return;
    body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
    row.focus({ preventScroll: true });
  }
  function removeScrim() {
    moving = true;
    try { scrim?.remove(); } finally { moving = false; }
  }
  function draw(view) {
    gear.setAttribute("aria-expanded", String(view.open));
    if (!view.open) {
      if (!dialog) return;
      question?.done(false);
      release?.(); stopTitle?.(); removeScrim();
      release = stopTitle = dialog = shown = drawn = held = tipFor = last = undefined;
      const back = opener?.isConnected ? opener : gear;
      opener = undefined;
      back.focus();
      return;
    }
    const opening = !dialog;
    if (opening) {
      const from = doc.activeElement;
      if (from && from !== doc.body && from !== gear) opener = from;
      build();
    }
    if (scrim.parentNode !== wrap) wrap.append(scrim);
    if (opening) dialog.focus();
    if (!opening && accessMoved()) { drawn = view; redrawAccess(); return; }
    drawSection(view);
  }
  // How many people wait for a Producer's answer, on the gear and on Paid services.
  function drawWaiting() {
    if (!paid) return;
    const { waiting } = paid, asked = waiting + (waiting === 1 ? " request" : " requests");
    if (gear) {
      dot.textContent = String(waiting);
      if (waiting) gear.after(dot); else dot.remove();
      if (waiting) gear.setAttribute("aria-label", "Project settings, " + asked + " for paid services");
      else if (gearLabel === null) gear.removeAttribute("aria-label");
      else gear.setAttribute("aria-label", gearLabel);
    }
    if (!dialog) return;
    badge.textContent = String(waiting);
    badge.setAttribute("aria-label", asked + " waiting");
    paidEntry.classList.toggle("ps-nav-waiting", waiting > 0);
    if (waiting) paidEntry.append(badge); else badge.remove();
  }
  // Other people ask while this page is in the background.
  const seen = () => { if (!doc.hidden) void paid.refresh(); };
  const toggle = () => settings.view().open ? settings.close() : settings.show();
  function keydown(event) {
    if (!dialog) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (question) question.cancel(); else settings.close(); return; }
    if (event.key !== "Tab") return;
    const within = question?.root ?? dialog;
    const stops = [...within.querySelectorAll(focusable)].filter(node => !node.disabled && node.offsetParent !== null);
    // A radio group is one stop: its checked button, or its first.
    const ends = stops.filter(node => node.type !== "radio" || node.checked ||
      !stops.some(other => other.type === "radio" && other.name === node.name && (other.checked || stops.indexOf(other) < stops.indexOf(node))));
    // Focus may rest on a card, or have been lost with a removed control: go on from there.
    const active = doc.activeElement;
    const from = within.contains(active) ? active : within.contains(last) ? last : within;
    const follows = node => Boolean(from.compareDocumentPosition(node) & 4), precedes = node => Boolean(from.compareDocumentPosition(node) & 2);
    const next = event.shiftKey ? ends.findLast(precedes) : ends.find(follows);
    if (next && from === active && ends.includes(from)) return; // The browser's own step stays inside.
    event.preventDefault();
    (next ?? (event.shiftKey ? ends.at(-1) : ends[0]))?.focus();
  }
  // The panel stays in charge of the keyboard even when focus has fallen to the page.
  const strayKeydown = event => { if (!wrap?.contains(event.target)) keydown(event); };
  function detach() {
    if (!wrap) return;
    // A detached node loses browser focus. Remember the exact control so the
    // next live row can restore it, without stealing focus from another dialog.
    held = dialog && { node: dialog.contains(doc.activeElement) ? doc.activeElement : null, top: body.scrollTop };
    unsubscribe?.();
    if (paid) { stopWaiting(); doc.removeEventListener("visibilitychange", seen); dot.remove(); }
    gear.removeEventListener("click", toggle);
    wrap.removeEventListener("keydown", keydown);
    doc.removeEventListener("keydown", strayKeydown, true);
    removeScrim();
    wrap = gear = unsubscribe = undefined;
  }
  return {
    attach(nextWrap, nextProject) {
      detach();
      const was = held;
      held = undefined;
      project = nextProject;
      wrap = nextWrap;
      gear = wrap.querySelector("[data-gear]");
      gear.removeAttribute("aria-disabled");
      gear.setAttribute("aria-controls", "highlight-appearance-dialog");
      gear.addEventListener("click", toggle);
      wrap.addEventListener("keydown", keydown);
      doc.addEventListener("keydown", strayKeydown, true);
      if (dialog) drawTitle();
      if (paid) {
        gearLabel = gear.getAttribute("aria-label");
        stopWaiting = paid.subscribe(drawWaiting);
        doc.addEventListener("visibilitychange", seen);
        if (!watched) { watched = true; if (settings.role === "producer") void paid.refresh(); }
      }
      unsubscribe = settings.subscribe(draw);
      if (was && dialog) {
        body.scrollTop = was.top;
        if (was.node && dialog.contains(was.node) && (!doc.activeElement || [doc.body, doc.documentElement].includes(doc.activeElement))) was.node.focus();
      }
      if (dialog && accessMoved()) redrawAccess();
      return () => { if (wrap === nextWrap) detach(); };
    },
  };
}
