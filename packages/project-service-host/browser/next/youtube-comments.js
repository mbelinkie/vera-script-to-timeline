import { createYouTubeCommentsClient } from "./youtube-comments-client.js";
import { CLAIM_EVERY, FIRST_CLAIM_AFTER, validCard, commentIsFresh, canShowComment, moreCommentsLabel, watchHref } from "./youtube-comments-model.js";
import { focusNow } from "./z20-section-controls.js";

// Page-owned state. The backend owns admission; a claim is never a display receipt.
export function createYouTubeCommentsController({ makeClient, current, idle, now = Date.now, elapsed = () => performance.now(), reduced = () => false, show }) {
  let generation, enabled = true, disposed = false;
  function clear() {
    const old = generation;
    generation = undefined;
    old?.abort.abort();
    old?.shown?.remove(false);
  }
  function reset() {
    clear();
    if (disposed) return;
    const abort = new AbortController();
    const g = generation = { abort, next: now() + FIRST_CLAIM_AFTER, busy: false, pending: null, shown: null, guidanceAt: null };
    g.client = makeClient(abort.signal, () => live(g));
  }
  const live = g => !disposed && generation === g && !g.abort.signal.aborted && current();
  function dismiss(g, item, normal = true) {
    if (g.shown !== item) return;
    g.shown = null;
    item.remove(normal);
    if (normal && live(g) && item.guidance) g.guidanceAt = now() + 1000;
  }
  function display(g, card) {
    const item = { guidance: card?.showGuidance === true, remaining: card ? 12_000 : Infinity, last: elapsed(), paused: false, fading: false };
    const advance = () => {
      const t = elapsed();
      if (!item.paused) item.remaining -= Math.max(0, t - item.last);
      item.last = t;
    };
    item.advance = advance;
    const ui = show(card, {
      close: () => dismiss(g, item),
      pause: paused => {
        if (g.shown !== item) return;
        advance();
        item.paused = paused;
        if (paused && item.fading) { item.fading = false; item.remaining = Math.max(1, item.remaining); ui.fade(false); }
      },
    });
    Object.assign(item, ui);
    g.shown = item;
  }
  async function tick() {
    const g = generation;
    if (!g) return;
    if (!live(g)) { clear(); return; }
    if (g.shown) {
      const item = g.shown;
      item.advance();
      if (!item.paused && item.remaining <= 0) {
        if (reduced() || item.fading) dismiss(g, item);
        else { item.fading = true; item.remaining = 180; item.fade(true); }
      }
      return;
    }
    if (g.pending && !commentIsFresh(g.pending, now())) g.pending = null;
    if (g.busy || !idle()) return;
    g.busy = true;
    try {
      if (g.guidanceAt !== null) {
        if (now() < g.guidanceAt) return;
        g.guidanceAt = null;
        if (await g.client.guidance() && live(g) && idle()) display(g, null);
      } else if (g.pending) {
        const reservation = g.pending.reservationId;
        g.pending = null;
        const card = await g.client.present(reservation);
        if (live(g) && idle() && validCard(card) && card.reservationId === reservation && commentIsFresh(card, now())) display(g, card);
      } else if (now() >= g.next) {
        g.next = now() + CLAIM_EVERY;
        const card = await g.client.claim();
        if (live(g) && validCard(card) && commentIsFresh(card, now())) g.pending = card;
      }
    } catch { /* Optional notifications never interfere with Authoring. No uncertain POST retry. */ }
    finally { g.busy = false; }
  }
  reset();
  // Changing the switch drops what is on show or on its way. The server refuses cards while it is off,
  // so go on asking: it may be turned on again in another tab or in Research.
  return { tick, reset, setEnabled(value) { if (typeof value !== "boolean" || enabled === value) return; enabled = value; reset(); },
    suspend: clear, dispose() { disposed = true; clear(); } };
}

function visible(element) {
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return element.getClientRects().length > 0 && style.visibility === "visible" && style.display !== "none" && !element.closest('[hidden], [aria-hidden="true"]');
}
export function occupied(document) {
  return [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-pop], [data-menu-pop], [data-youtube-window="true"], [data-f="float"], [popover]:popover-open')].some(visible) ||
    !!document.querySelector('[data-youtube-playing="true"]') ||
    [...document.querySelectorAll("video, audio")].some(media => !media.paused && !media.ended);
}

/** Where the person is outside the card, in terms that still find it after the script is redrawn. */
const placeOf = (document, element) => element && element !== document.body
  ? { element, selector: focusNow(document, element)?.selector } : null;
function returnTo(document, place) {
  const found = place?.element.isConnected ? place.element : place?.selector && document.querySelector(place.selector);
  // With nowhere to go back to, the account button: Your settings, with this card's switch, is behind it.
  (found || document.querySelector("[data-acct-btn]"))?.focus({ preventScroll: true });
}

function renderCard(document, card, actions) {
  const view = document.defaultView;
  const el = (tag, name, text) => { const node = document.createElement(tag); node.className = name; if (text !== undefined) node.textContent = text; return node; };
  const root = el("aside", "yt-comment-card");
  let place = placeOf(document, document.activeElement);
  root.setAttribute("aria-label", card ? "New YouTube comment" : "YouTube comments settings");
  const close = el("button", card ? "yt-comment-close" : "", card ? "×" : "Close");
  close.type = "button"; close.setAttribute("aria-label", "Close YouTube notification");
  if (card) {
    const link = el("a", ""); link.href = watchHref(card.videoId); link.target = "_blank"; link.rel = "noopener noreferrer";
    const avatar = face => {
      const fallback = el("span", "yt-comment-avatar", Array.from(face.author.trim())[0] || "?");
      fallback.setAttribute("aria-hidden", "true");
      // Only the provider's image hosts are allowed by the page CSP; no arbitrary comment URLs.
      if (!face.avatar || !["yt3.ggpht.com", "yt3.googleusercontent.com"].includes(new URL(face.avatar).hostname)) return fallback;
      const img = el("img", "yt-comment-avatar"); img.alt = ""; img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => img.replaceWith(fallback), { once: true }); img.src = face.avatar; return img;
    };
    const title = el("strong", "yt-comment-title", card.title); title.dir = "auto";
    const label = el("div", "yt-comment-label", "New YouTube comment ↗");
    const logo = el("img", ""); logo.src = "/next/youtube-logo.svg"; logo.alt = "YouTube"; label.append(logo);
    const author = el("div", "yt-comment-author"); const name = el("b", "", card.comment.author); name.dir = "auto";
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(card.comment.publishedAt)) / 60_000));
    author.append(avatar(card.comment), name, el("small", "", minutes ? `${minutes} min ago` : "Just now"));
    const body = el("div", "yt-comment-text", card.comment.text); body.dir = "auto";
    const read = el("div", "yt-comment-read", "Read the rest on YouTube"); read.hidden = true;
    link.append(title, label, author, body, read);
    if (card.more) {
      const strip = el("div", "yt-comment-more"); strip.append(...card.faces.map(avatar), el("strong", "", moreCommentsLabel(card.more)), el("span", "", "in the past hour")); link.append(strip);
    }
    root.append(link, close);
    const measure = () => { read.hidden = body.scrollHeight <= body.clientHeight + 1; };
    const observer = new view.ResizeObserver(measure); observer.observe(body);
    root.cleanup = () => observer.disconnect();
  } else {
    root.classList.add("yt-comment-guidance");
    root.append(el("strong", "", "YouTube comments"), el("p", "", "You can turn these off in Your settings → YouTube comments."), close);
  }
  const position = () => {
    const footer = document.getElementById("next-footer"), top = footer?.getBoundingClientRect().top;
    root.style.bottom = `${top != null && top > 0 ? Math.max(12, view.innerHeight - top + 12) : 18}px`;
  };
  const resize = new view.ResizeObserver(position), mutations = new view.MutationObserver(() => {
    const footer = document.getElementById("next-footer");
    if (footer !== observed) { resize.disconnect(); observed = footer; if (footer) resize.observe(footer); }
    position();
  });
  let observed = document.getElementById("next-footer");
  if (observed) resize.observe(observed);
  mutations.observe(document.getElementById("next-frame"), { childList: true });
  view.addEventListener("resize", position);
  let pointer = false, focus = false;
  const pause = () => actions.pause(pointer || focus);
  root.addEventListener("pointerenter", () => { pointer = true; pause(); });
  root.addEventListener("pointerleave", () => { pointer = false; pause(); });
  // The card never takes the cursor: a press on it leaves focus where the person is working.
  root.addEventListener("mousedown", event => event.preventDefault());
  root.addEventListener("focusin", event => {
    if (event.relatedTarget && !root.contains(event.relatedTarget)) place = placeOf(document, event.relatedTarget);
    focus = true; pause();
  });
  const follow = event => { if (!root.contains(event.target)) place = placeOf(document, event.target); };
  document.addEventListener("focusin", follow);
  root.addEventListener("focusout", event => { focus = root.contains(event.relatedTarget); pause(); });
  root.addEventListener("transitionend", event => { if (event.target === root && event.propertyName === "opacity" && root.classList.contains("yt-comment-fading")) actions.close(); });
  close.addEventListener("click", actions.close);
  const escape = event => { if (event.key === "Escape" && (root.contains(document.activeElement) || !occupied(document))) actions.close(); };
  document.addEventListener("keydown", escape);
  document.body.append(root); position();
  return { fade(on) { root.classList.toggle("yt-comment-fading", on); }, remove(normal = true) {
    const restore = normal && root.contains(document.activeElement);
    root.cleanup?.(); resize.disconnect(); mutations.disconnect(); view.removeEventListener("resize", position); document.removeEventListener("keydown", escape); document.removeEventListener("focusin", follow); root.remove();
    if (restore && !occupied(document)) returnTo(document, place);
  } };
}

export function mountYouTubeComments({ document, actorId, current }) {
  const view = document.defaultView, life = new AbortController();
  let lastKey = -Infinity, composing = false;
  const note = event => {
    // Closing the card, or going to it with Tab, is not typing. In text, Tab edits the script.
    if (event.type === "keydown" && (event.key === "Escape" || event.target.closest?.(".yt-comment-card") ||
      event.key === "Tab" && !event.target.isContentEditable)) return;
    lastKey = Date.now();
  };
  const listen = (name, action) => document.addEventListener(name, action, { capture: true, signal: life.signal });
  listen("keydown", note); listen("beforeinput", note);
  listen("compositionstart", event => { composing = true; note(event); });
  listen("compositionend", event => { composing = false; note(event); });
  const controller = createYouTubeCommentsController({ current,
    makeClient: (lifetime, active) => createYouTubeCommentsClient({ actorId, supported: true, current: active, lifetime }),
    idle: () => canShowComment({ now: Date.now(), lastKey, composing, playing: occupied(document), windowOpen: false, visible: document.visibilityState === "visible" }),
    reduced: () => view.matchMedia("(prefers-reduced-motion: reduce)").matches,
    show: (card, actions) => renderCard(document, card, actions),
  });
  const timer = view.setInterval(() => void controller.tick(), 1000);
  view.addEventListener("pagehide", event => { controller.suspend(); if (!event.persisted) { life.abort(); view.clearInterval(timer); controller.dispose(); } }, { signal: life.signal });
  view.addEventListener("pageshow", event => { if (event.persisted) controller.reset(); }, { signal: life.signal });
  return { setEnabled: controller.setEnabled, dispose() { life.abort(); view.clearInterval(timer); controller.dispose(); } };
}
