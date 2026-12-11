// Report a problem (TL1104 r3, #1138): the bug button's tooltip and panel in
// header row 1. Every look is a generated lift of a tl1104.report-* state; this
// file only chooses the state, binds the design's own UI words and sends.
import * as empty from "./z10-report-empty.generated.js";
import * as typing from "./z10-report-typing.generated.js";
import * as sending from "./z10-report-sending.generated.js";
import * as sent from "./z10-report-sent.generated.js";
import * as failed from "./z10-report-failed.generated.js";
import * as offline from "./z10-report-offline.generated.js";
import * as tip from "./z10-report-tip.generated.js";

export const REPORT_PATH = "/api/problem-reports";
// No build version reaches the browser yet; the server requires a non-empty value.
export const APP_VERSION = "authoring-next";
const SENT_CLOSE_MS = 2600;
const panels = { empty, typing, sending, sent, failed, offline };
export const reportTemplates = Object.values(panels);

/** The lifted state for the panel's current data. Offline wins over a failure. */
export function reportState({ text, phase, online }) {
  if (phase === "sent" || phase === "sending") return phase;
  if (!online) return "offline";
  if (phase === "failed") return "failed";
  return text.trim() ? "typing" : "empty";
}

const words = {
  heading: "Report a problem",
  placeholder: "What went wrong? What were you trying to do?",
  note: "We’ll include the mode, page, app version and your role.",
  failed: "Couldn’t send. Your text is kept.",
  retry: "Try again",
  offline: "You’re offline. Try again when you’re back.",
  cancel: "Cancel",
  send: "Send",
  sending: "Sending…",
  thanks: "Thanks, it’s been sent.",
};

/** Explicit slot bindings for one panel state; the text box's own text is the typed text. */
export function reportValues(state, text) {
  const root = { "0:id": "tl-report", "0:aria-labelledby": "rp-h", "0:data-pop": "report",
    "0.0:id": "rp-h", "0.0.0:text": words.heading };
  if (state === "sent") {
    return { ...root, "0.1:data-report-sent": "1", "0.1.0.0:text": "✓", "0.1.1.0:text": words.thanks };
  }
  const extra = state === "failed" ? " rp-err" : state === "offline" ? " rp-off" : "";
  const values = { ...root, "0.1:data-report-text": "1", "0.1:aria-labelledby": "rp-h",
    "0.1:aria-describedby": "rp-note" + extra, "0.1:placeholder": words.placeholder,
    "0.2:id": "rp-note", "0.2.0:text": words.note };
  if (state !== "empty") values["0.1.0:text"] = text;
  const actions = state === "failed" || state === "offline" ? "0.4" : "0.3";
  values[actions + ".0:data-report-cancel"] = "1";
  values[actions + ".0.0:text"] = words.cancel;
  values[actions + ".1:data-report-send"] = "1";
  if (state === "sending") {
    values["0.3.1.0:data-spinner"] = "1";
    values["0.3.1.1.0.0:text"] = words.sending;
  } else values[actions + ".1.0.0.0:text"] = words.send;
  if (state === "failed") Object.assign(values, { "0.3:id": "rp-err", "0.3:data-report-failed": "1",
    "0.3.0.0:text": words.failed, "0.3.1:data-report-retry": "1", "0.3.1.0:text": words.retry });
  if (state === "offline") Object.assign(values, { "0.3:id": "rp-off", "0.3:data-report-offline": "1",
    "0.3.0:text": words.offline });
  return values;
}

export function renderReportPanel(document, viewport, state, text) {
  if (!Object.hasOwn(panels, state)) throw new Error("Unknown report state");
  const panel = panels[state].instantiate(document, viewport, reportValues(state, text));
  const box = panel.querySelector("[data-report-text]");
  if (box) {
    // The lift disables every input; this one is the panel's only control for text.
    box.removeAttribute("disabled");
    // The lift keeps no `rows`; r3's text box is five rows tall.
    box.setAttribute("rows", "5");
    box.value = text;
    box.readOnly = state === "sending";
  }
  // The lift's role="alert"/"status" are kept; the failure line is announced as in the design.
  if (state === "failed") panel.querySelector("[data-report-failed]").setAttribute("role", "alert");
  return panel;
}

export function renderReportTip(document, viewport) {
  const element = tip.instantiate(document, viewport, { "0:id": "report-tip", "0:data-report-tip": "1",
    "0.0:text": words.heading });
  // The lift drops ARIA roles it doesn't allow; r3's tooltip is role="tooltip".
  element.setAttribute("role", "tooltip");
  return element;
}

/**
 * One controller per mounted header. `context()` gives the current project id and
 * the request headers of the verified project read; nothing else is collected here.
 */
export function createReportController({ document, context, request = fetch, navigator = globalThis.navigator,
  timers = globalThis, location = globalThis.location }) {
  let data = { open: false, tip: false, text: "", phase: "idle", online: navigator?.onLine !== false };
  let wrap = null;
  let viewport = "1280x800";
  let token = 0;
  let shownState = null;

  const button = () => wrap?.querySelector("[data-report]");
  const panel = () => wrap?.querySelector('[data-pop="report"]');
  const set = (patch, focus) => { data = { ...data, ...patch }; draw(focus); };

  function draw(focus) {
    if (!wrap) return;
    const bug = button();
    bug.setAttribute("aria-expanded", data.open ? "true" : "false");
    const tipNow = data.tip && !data.open;
    const shownTip = wrap.querySelector("[data-report-tip]");
    if (tipNow && !shownTip) {
      wrap.append(renderReportTip(document, viewport));
      bug.setAttribute("aria-describedby", "report-tip");
    } else if (!tipNow && shownTip) {
      shownTip.remove();
      bug.removeAttribute("aria-describedby");
    }
    const state = data.open ? reportState(data) : null;
    const current = panel();
    if (!state) { current?.remove(); shownState = null; }
    else if (state !== shownState || !current) {
      const active = document.activeElement;
      const hadBox = current?.contains(active) && active.matches("[data-report-text]");
      const selection = hadBox ? [active.selectionStart, active.selectionEnd] : null;
      const next = renderReportPanel(document, viewport, state, data.text);
      if (current) current.replaceWith(next); else wrap.append(next);
      shownState = state;
      const box = next.querySelector("[data-report-text]");
      if (hadBox && box) { box.focus(); box.setSelectionRange(...selection); }
    }
    if (focus === "panel") (panel()?.querySelector("textarea, button:not([disabled])") ?? panel())?.focus();
    else if (focus === "busy") panel()?.focus();
    else if (focus === "box") {
      const box = panel()?.querySelector("[data-report-text]");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    }
    else if (focus === "button") button()?.focus();
  }

  function close(focusButton) {
    token += 1;
    const patch = { open: false, tip: false };
    // Cancel discards the text; a sent report starts afresh next time.
    if (focusButton === "cancel" || data.phase === "sent") Object.assign(patch, { text: "", phase: "idle" });
    set(patch, focusButton ? "button" : undefined);
  }

  async function send() {
    if (!data.online || !data.text.trim() || data.phase === "sending") return;
    const mine = ++token;
    set({ phase: "sending" }, "busy");
    let ok = false;
    try {
      const { projectId, headers } = context();
      const response = await request(REPORT_PATH, {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, description: data.text,
          context: { mode: "authoring", page: location.pathname + location.search, appVersion: APP_VERSION } }),
      });
      ok = response.status === 201;
    } catch { ok = false; }
    if (mine !== token || data.phase !== "sending") return;
    if (!ok) { set({ phase: "failed" }, "box"); return; }
    set({ phase: "sent" });
    timers.setTimeout(() => {
      if (mine !== token || data.phase !== "sent") return;
      const wasOpen = data.open;
      data = { ...data, text: "", phase: "idle", open: false };
      draw(wasOpen ? "button" : undefined);
    }, SENT_CLOSE_MS);
  }

  const handlers = {
    click(event) {
      const target = event.target;
      if (target.closest("[data-report]")) {
        if (data.open) close(); else set({ open: true, tip: false, ...(data.phase === "sent" ? { phase: "idle", text: "" } : {}) }, "panel");
      } else if (target.closest("[data-report-cancel]")) close("cancel");
      else if (target.closest("[data-report-send], [data-report-retry]")) send();
    },
    input(event) {
      if (!event.target.matches("[data-report-text]") || data.phase === "sending") return;
      set({ text: event.target.value, phase: data.phase === "failed" ? "idle" : data.phase });
    },
    keydown(event) {
      if (event.key === "Escape") {
        if (data.open) { event.preventDefault(); event.stopPropagation(); close("escape"); }
        else if (data.tip) { event.stopPropagation(); set({ tip: false }); }
        return;
      }
      const root = panel();
      if (event.key !== "Tab" || !root) return;
      const items = [...root.querySelectorAll("textarea, button:not([disabled])")];
      if (!items.length) return;
      const [first, last] = [items[0], items.at(-1)];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !root.contains(active))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (active === last || !root.contains(active))) { event.preventDefault(); first.focus(); }
    },
    over(event) { if (event.target.closest("[data-report]") && !data.tip) set({ tip: true }); },
    out(event) {
      if (event.target.closest("[data-report]") && !event.relatedTarget?.closest?.("[data-report]")) set({ tip: false });
    },
    focusin(event) { if (event.target.matches("[data-report]") && !data.tip) set({ tip: true }); },
    focusout(event) { if (event.target.matches("[data-report]") && data.tip) set({ tip: false }); },
  };
  const outside = (event) => { if (data.open && wrap && !wrap.contains(event.target)) close(); };
  const network = () => set({ online: navigator?.onLine !== false });

  return {
    /** Attach to a freshly rendered row's report wrapper; the panel survives re-renders. */
    attach(element, size) {
      wrap = element;
      viewport = size;
      shownState = null;
      element.addEventListener("click", handlers.click);
      element.addEventListener("input", handlers.input);
      element.addEventListener("keydown", handlers.keydown);
      element.addEventListener("mouseover", handlers.over);
      element.addEventListener("mouseout", handlers.out);
      element.addEventListener("focusin", handlers.focusin);
      element.addEventListener("focusout", handlers.focusout);
      draw();
    },
    start() {
      document.addEventListener("pointerdown", outside, true);
      globalThis.addEventListener?.("online", network);
      globalThis.addEventListener?.("offline", network);
    },
    dispose() {
      token += 1;
      document.removeEventListener("pointerdown", outside, true);
      globalThis.removeEventListener?.("online", network);
      globalThis.removeEventListener?.("offline", network);
      wrap = null;
    },
    state: () => ({ ...data, shown: shownState }),
    /** Measurement only: put the panel in a named state with the given text. */
    show(patch) { token += 1; set({ ...patch }); },
  };
}
