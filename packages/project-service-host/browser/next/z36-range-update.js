import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { footageOccurrences } from "./z31-footage-model.js";
import { dismissOverlay } from "./z64-overlays.js";
import { cardForUse, mediaFailed, mediaUnbuildable, messages, playedRange, playedText, rangeFailure, rangePair, rangeText,
  savedRangeUse, shortfallText } from "./z36-range-model.js";

const recheckMs = 5000;
// A timed version whose footage is not ready is asked for again this much later; one that only had to wait, sooner.
const timedRetryMs = 10 * 60_000, timedWaitMs = 15_000;
const flagLabel = "Update available for this clip. Research has a changed range.";
const confirmationText = "I confirm I am authorized to process this exact YouTube source for export.";
const names = { saved: "Saved in this script", changed: "Changed in Research" };

function element(document, tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/**
 * Flags, choices and messages for changed Research ranges. Only versions and
 * states are kept between redraws; both ranges exist only while Compare is open.
 */
export function createRangeUpdate({ document, frame, request = (...args) => fetch(...args), now = () => Date.now(),
  objectUrl = blob => URL.createObjectURL(blob), revokeUrl = url => URL.revokeObjectURL(url) }) {
  const window = document.defaultView;
  const el = (tag, attributes, ...children) => element(document, tag, attributes, ...children);
  const live = el("div", { "data-z36-live": "", role: "status", "aria-live": "polite" });
  // Both are tied to one saved clip version, so an Undo or Redo hides or restores them.
  const notes = new Map(), media = new Map();
  // Uses an Undo moved off the version last prepared for them.
  const undone = new Set();
  // Timed versions being taken up (#2465): when each may be tried next, or "review" once it needs a person.
  const timed = new Map();
  let takingUp = false, timedTimer = 0;
  let mounted = null, listed = null, reading = null, readAt = -Infinity, askedFor = "", dialog = null, opening = null, disposed = false;

  const path = suffix => "/authoring/projects/" + mounted.saved.project.projectId + "/research-choices" + suffix;
  // #1979: in a signed-in session a POST needs this person's write session, which the shared script holds.
  const send = (suffix, { body, signal, timeout = 40_000 } = {}) => (body && mounted.edits?.request || request)(path(suffix), {
    method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { ...mounted.saved.requestHeaders, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });
  // The script being drawn; a choice elsewhere can only follow a redraw.
  const script = () => mounted.saved.head.document;
  const canChoose = () => canEditAuthoring(scriptPageRole(mounted?.saved)) && !!mounted.edits?.writable;
  // The design's button face: a hidden icon, then its word, each in its own span.
  const face = (icon, word) => [el("span", { "aria-hidden": "true" }, el("span", {}, icon)), el("span", {}, word)];
  const announce = text => { live.textContent = ""; window.setTimeout(() => { live.textContent = text; }, 80); };

  const signature = () => footageOccurrences(script()).filter(card => card.clipId)
    .map(card => card.payloadId + "@" + card.clipVersion).join();

  const timedKey = item => item.occurrenceId + "@" + item.pinnedVersion + "@" + item.latestVersion;
  const needsConfirmation = item => timed.get(timedKey(item)) === "confirmation";
  const follows = item => !!item.timed && !needsConfirmation(item) && timed.get(timedKey(item)) !== "review";

  /** Only the words were timed: prepare that version's footage, then move the use to it. Nobody is asked. */
  async function takeUpTimed() {
    if (takingUp || !mounted || !canEditAuthoring(scriptPageRole(mounted.saved)) || !listed?.some(follows)) return;
    window.clearTimeout(timedTimer);
    timedTimer = window.setTimeout(() => void takeUpTimed(), timedWaitMs);
    if (!mounted.edits?.canTakeUpTimed() || !canChoose()) return;
    takingUp = true;
    const project = mounted.saved.project.projectId;
    const here = () => !disposed && mounted?.saved.project.projectId === project;
    try {
      for (const item of [...listed ?? []]) {
        if (!here()) return;
        const key = timedKey(item);
        if (!follows(item) || dialog || now() < (timed.get(key) ?? -Infinity)) continue;
        timed.set(key, now() + timedRetryMs);
        try {
          // A clip placed without footage has none to replace; Prep Media fetches it for the version it is on.
          const use = savedRangeUse(script(), item.occurrenceId);
          if (!use || use.binding) {
            const ready = await send("/" + item.occurrenceId + "/prepare", { body: { clipVersion: item.latestVersion }, timeout: 150_000 });
            if (!here()) return;
            if (!ready.ok) {
              if (ready.status === 409 && (await ready.json())?.error === "fresh_confirmation_required") timed.set(key, "confirmation");
              continue;
            }
          }
          const result = await mounted.edits.takeUpTimed({ id: item.occurrenceId, savedVersion: item.pinnedVersion,
            latestVersion: item.latestVersion });
          if (result.ok) listed = listed?.map(other => other.occurrenceId === item.occurrenceId
            ? { occurrenceId: other.occurrenceId, location: other.location, pinnedVersion: item.latestVersion, state: "current" } : other) ?? null;
          else timed.set(key, result.failure === "review" ? "review" : now() + timedWaitMs);
        } catch { /* tried again later; the saved footage still plays */ }
      }
    } finally { takingUp = false; paint(); }
  }

  /** Every listed use that has a card, with the saved version it was listed for. */
  function uses() {
    if (!mounted || !listed) return [];
    const cards = footageOccurrences(script());
    return listed.flatMap(occurrence => {
      const card = cardForUse(cards, occurrence, script());
      const use = card && savedRangeUse(script(), occurrence.occurrenceId);
      return use ? [{ id: occurrence.occurrenceId, card, use, current: use.pin.clipVersion === occurrence.pinnedVersion,
        changed: occurrence.state === "update_available" && !follows(occurrence) && (!needsConfirmation(occurrence) || canChoose()) }] : [];
    });
  }
  const nodeFor = card => [...mounted.root.querySelectorAll("[data-z31-footage]")]
    .find(node => node.getAttribute("data-z31-footage") === card.key);
  const cardSelector = card => `[data-z31-placement=${JSON.stringify(card.placementId)}][data-z31-payload=${JSON.stringify(card.payloadId)}]`;

  function paint() {
    if (!mounted) return;
    const focused = document.activeElement?.closest?.("[data-z36-card]");
    const held = focused && { id: focused.getAttribute("data-z36-card"), control: document.activeElement.getAttribute("data-z36-control") };
    for (const node of mounted.root.querySelectorAll("[data-z36-card]")) node.remove();
    for (const { id, card, use, current, changed } of uses()) {
      const version = use.pin.clipVersion;
      const flagged = current && changed;
      const note = notes.get(id)?.version === version ? notes.get(id) : null;
      const prepared = media.get(id)?.version === version ? media.get(id) : null;
      const node = nodeFor(card);
      if (!node || !flagged && !note && !prepared?.message) continue;
      const played = playedText(use);
      const block = el("div", { "data-z36-card": id },
        el("span", { "data-z36-plays": "" }, played.plays), el("span", { "data-z36-note": "" }, played.note));
      if (flagged) {
        const flag = el("button", { type: "button", "data-z36-control": "flag", "aria-haspopup": "dialog", "aria-label": flagLabel },
          el("span", { "aria-hidden": "true" }, "↻"), "Update available");
        flag.addEventListener("click", () => void open(id, card));
        block.append(flag);
      }
      if (note?.kind === "ok") block.append(el("span", { "data-z36-message": "ok" },
        el("span", { "aria-hidden": "true" }, "✓"), el("span", {}, note.text)));
      if (prepared?.message) {
        const failure = el("div", { "data-z36-media": prepared.retry ? "failed" : "unbuildable" },
          el("span", {}, el("span", { "aria-hidden": "true" }, "⚠"), el("span", {}, prepared.message)));
        if (prepared.retry && canChoose()) {
          const retry = el("button", { type: "button", "data-z36-control": "retry" }, "Try again");
          retry.addEventListener("click", () => { notes.delete(id); void prepare(id); focusCard(id); });
          failure.append(retry);
        }
        block.append(failure);
      }
      if (note?.kind === "deny") block.append(el("span", { "data-z36-message": "deny" },
        el("span", { "aria-hidden": "true" }, "⚠"), el("span", {}, note.text)));
      // The card itself opens, drags and takes keys; none of that starts here.
      for (const type of ["click", "dblclick", "pointerdown", "mousedown", "keydown"]) {
        block.addEventListener(type, event => event.stopPropagation());
      }
      node.append(block);
      if (held?.id === id && held.control) (block.querySelector(`[data-z36-control="${held.control}"]`) ?? node).focus({ preventScroll: true });
    }
  }
  function focusCard(id) {
    const found = uses().find(item => item.id === id);
    const node = found && nodeFor(found.card);
    // The message is the last thing on the card, so bring that end into view first.
    node?.querySelector("[data-z36-card]")?.scrollIntoView({ block: "nearest" });
    (node?.querySelector('[data-z36-control="flag"]') ?? node)?.focus({ preventScroll: true });
  }

  /** Ask for every use at once; a refusal clears what an earlier read said. */
  function read() {
    if (reading) return reading;
    readAt = now();
    askedFor = signature();
    const project = mounted.saved.project.projectId;
    const mine = reading = (async () => {
      let next = listed;
      try {
        const response = await send("");
        const reply = response.ok ? await response.json() : null;
        if (reply?.available && Array.isArray(reply.occurrences)) next = reply.occurrences;
        else if (response.status === 403) next = null;
        // Anything else is unknown: keep the last known flags, claim nothing new.
      } catch { /* unknown */ }
      if (reading === mine) reading = null;
      if (disposed || mounted?.saved.project.projectId !== project) return;
      listed = next;
      paint();
      void takeUpTimed();
    })();
    return mine;
  }
  const refresh = () => {
    if (mounted && document.visibilityState !== "hidden" && !dialog && now() - readAt >= recheckMs &&
        signature()) void read();
  };

  function note(id, kind, text, version = savedRangeUse(script(), id)?.pin.clipVersion) {
    if (version !== undefined) notes.set(id, { kind, text, version });
    announce(text);
  }
  function finish(id, kind, text, version) {
    close(false);
    note(id, kind, text, version);
    paint();
    focusCard(id);
  }
  /** Access is gone: nothing fetched stays on the page, including other flags. */
  function lose(id, text) {
    listed = listed?.filter(item => item.occurrenceId === id).map(item => ({ ...item, state: "unknown" })) ?? null;
    finish(id, "deny", text);
  }

  async function open(id, card) {
    if (dialog || opening) return;
    dismissOverlay(document);
    notes.delete(id);
    const mine = opening = new AbortController();
    const flag = nodeFor(card)?.querySelector('[data-z36-control="flag"]');
    flag?.setAttribute("aria-busy", "true");
    let failure = "unconfirmed", view = null;
    try {
      await mounted.edits?.settled?.();
      const response = await send("/" + id, { signal: mine.signal });
      const body = await response.json();
      if (!response.ok) failure = rangeFailure(response.status, body);
      else if (body.kind === "update_available") view = body;
      else failure = "current";
    } catch { /* unconfirmed */ }
    if (opening !== mine) return;
    opening = null;
    if (disposed || !mounted) return;
    const use = savedRangeUse(script(), id);
    if (failure === "denied") { lose(id, messages.compareDenied); return; }
    if (failure === "current" && !view) { await read(); focusCard(id); return; }
    if (!view || use?.pin.clipVersion !== view.saved.clipVersion) {
      finish(id, "deny", view || failure === "stale" ? messages.stale : messages.unconfirmed);
      return;
    }
    const item = listed?.find(item => item.occurrenceId === id);
    const confirmation = item && needsConfirmation(item);
    if (confirmation && (item.latestVersion !== view.changed.clipVersion ||
        view.footageConfirmation?.code !== "fresh_confirmation_required")) {
      timed.delete(timedKey(item));
      await read();
      focusCard(id);
      return;
    }
    paint();
    dialog = createDialog(id, card, use, view, confirmation);
    dialog.show();
  }
  function close(restore = true) {
    const old = dialog;
    if (!old) return;
    dialog = null;
    old.dispose();
    old.node.remove();
    if (restore) focusCard(old.id);
  }

  async function choose(choice, id, card, view, confirmation) {
    const owner = dialog;
    if (!owner || owner.busy || !canChoose() || confirmation && !confirmation.checked) return;
    owner.setBusy(true);
    const result = confirmation
      ? await mounted.edits.takeUpTimed({ id, savedVersion: view.saved.clipVersion, latestVersion: view.changed.clipVersion,
        confirmation: { researchProjectId: view.researchProjectId, clipId: view.clipId } })
      : await mounted.edits.rangeChoice(choice, view, { selector: cardSelector(card) });
    if (disposed || !mounted || dialog !== owner) {
      if (mounted && result.ok && choice === "update" && !confirmation) void prepare(id);
      return;
    }
    if (result.ok && choice === "keep") return finish(id, "ok", messages.kept);
    if (result.ok) {
      // This use now has the reviewed version; a fresh read confirms the rest.
      listed = listed?.map(item => item.occurrenceId === id
        ? { ...item, pinnedVersion: view.changed.clipVersion, state: "current" } : item) ?? null;
      if (confirmation) {
        for (const item of listed ?? []) {
          if (!needsConfirmation(item) || item.latestVersion !== view.changed.clipVersion) continue;
          const pin = savedRangeUse(script(), item.occurrenceId)?.pin;
          if (pin?.clipId === view.clipId && pin.researchProjectId === view.researchProjectId) timed.delete(timedKey(item));
        }
      }
      // In a shared script, the save may have arrived before the card redraws.
      finish(id, "ok", messages.updated, confirmation ? view.changed.clipVersion : undefined);
      if (confirmation) void takeUpTimed();
      else return prepare(id);
      return;
    }
    if (result.failure === "denied" && choice === "update") return lose(id, messages.denied);
    finish(id, "deny", result.message ?? messages[result.failure === "denied" ? "unconfirmed" : result.failure] ?? messages.unconfirmed);
    if (result.failure === "stale") void read();
  }

  /** Ordinary preparation, in the background. It never writes the script. */
  async function prepare(id) {
    const use = savedRangeUse(script(), id);
    if (!use) return;
    const version = use.pin.clipVersion, played = playedRange(use), range = rangeText(played);
    const mine = { version };
    media.set(id, mine);
    undone.delete(id);
    paint();
    let next = { version, message: mediaFailed(range), retry: true };
    try {
      const response = await send("/" + id + "/prepare", { body: { clipVersion: version }, timeout: 150_000 });
      const body = await response.json();
      if (response.ok) next = body.buildable === false ? { version, message: mediaUnbuildable(range), retry: false } : { version };
    } catch { /* failed */ }
    if (disposed || media.get(id) !== mine) return;
    media.set(id, next);
    paint();
    if (next.message && savedRangeUse(mounted ? script() : null, id)?.pin.clipVersion === version) announce(next.message);
  }

  /** Redo is Use again, so it prepares again. A choice in the dialog prepares for itself. */
  function prepareRedone() {
    for (const [id, { version }] of media) {
      if (savedRangeUse(script(), id)?.pin.clipVersion !== version) undone.add(id);
      else if (undone.has(id) && !dialog && canChoose()) void prepare(id);
    }
  }

  function createDialog(id, card, use, view, needsConfirmation) {
    const played = playedRange(use), text = rangePair(played, view.changed);
    const ranges = { saved: played, changed: view.changed };
    const choices = canChoose();
    const panels = {}, buttons = {};
    let player = null, url = null, loading = null, tick = 0, busy = false, side = null, drawn = "";
    const title = el("h2", { id: "cmp-title", tabindex: "-1" }, "Which range should this clip use?");
    const shut = el("button", { type: "button", "data-z36-close": "", "aria-label": "Close without changes" }, "✕");
    shut.addEventListener("click", () => close());
    const body = el("div", { "data-z36-body": "" });
    for (const key of ["saved", "changed"]) {
      const heading = key === "saved" ? "cmp-saved-k" : "cmp-research-k";
      const preview = el("button", { type: "button", "data-z36-preview": key, "aria-pressed": "false",
        "aria-label": "Preview " + names[key].toLowerCase() + " range, " + text[key] }, ...face("▶", "Preview"));
      preview.addEventListener("click", () => void start(key));
      const row = el("div", {}, preview);
      const confirmation = choices && key === "changed" && needsConfirmation ? el("input", { type: "checkbox" }) : null;
      if (choices) {
        const choice = key === "saved" ? "keep" : "update";
        const button = el("button", { type: "button", "data-z36-choice": choice }, key === "saved" ? "Keep this range" : "Use this range");
        if (confirmation) {
          button.disabled = true;
          confirmation.addEventListener("change", () => { button.disabled = !confirmation.checked; });
        }
        button.addEventListener("click", () => void choose(choice, id, card, view, confirmation));
        row.append(button);
      }
      const short = key === "changed" ? shortfallText(card, view.changed) : "";
      buttons[key] = preview;
      panels[key] = el("div", { "data-z36-panel": key, role: "group", "aria-labelledby": heading },
        el("span", { id: heading }, names[key]), el("span", { "data-z36-range": "" }, text[key]),
        ...(short ? [el("span", { "data-z36-short": "" }, short)] : []),
        ...(confirmation ? [el("label", { "data-z36-confirmation": "" }, confirmation, confirmationText)] : []), row);
      body.append(panels[key]);
    }
    const node = el("div", { "data-z36-overlay": "" },
      el("div", { "data-z36-dialog": "", tabindex: "-1", role: "dialog", "aria-modal": "true", "aria-labelledby": "cmp-title", "aria-describedby": "cmp-clip" },
        el("div", { "data-z36-head": "" }, el("div", {}, title, el("span", { id: "cmp-clip" }, view.saved.title + " · Research")), shut), body));

    const labelText = el("span"), timeText = el("span");
    const label = el("span", { "data-z36-label": "", role: "status" }, labelText), time = el("span", { "data-z36-clock": "" }, timeText);
    const video = el("video", { playsinline: "", preload: "auto" });
    const toggle = el("button", { type: "button", "data-z36-toggle": "" });
    const bar = el("span");
    toggle.addEventListener("click", () => {
      if (!video.src) { if (!loading) void start(side); return; }
      if (video.paused) play(); else video.pause();
    });
    for (const type of ["play", "pause", "ended", "timeupdate"]) video.addEventListener(type, () => draw());
    // What the player says: nothing yet, loading, playing, paused, finished or unavailable.
    const state = () => loading ? "Loading" : !video.src ? "Preview unavailable" : video.ended ? "Finished" : video.paused ? "Paused" : "Playing";
    function draw() {
      if (!side || !player) return;
      const status = state(), range = ranges[side], length = range.endMs - range.startMs;
      const at = status === "Finished" ? length : Math.min(length, Math.max(0, (video.currentTime || 0) * 1000));
      timeText.textContent = rangeText({ startMs: range.startMs + at, endMs: 0 }, text[side].includes(".")).split("–")[0] + " of " + text[side];
      bar.style.width = (length ? at / length * 100 : 0) + "%";
      // The rest is said once per change: this runs on every frame of a playing
      // preview, and the label is what a screen reader hears.
      if (drawn === side + status) return;
      drawn = side + status;
      labelText.textContent = status + ": " + names[side] + " · " + text[side];
      const active = status === "Playing" || status === "Loading";
      toggle.replaceChildren(...face(status === "Playing" ? "❚❚" : "▶",
        status === "Playing" ? "Pause" : status === "Finished" ? "Play again" : status === "Preview unavailable" ? "Try again" : "Play"));
      // Not natively disabled: that would drop the keyboard focus this button may hold.
      if (status === "Loading") toggle.setAttribute("aria-disabled", "true");
      else toggle.removeAttribute("aria-disabled");
      for (const key of ["saved", "changed"]) {
        const on = key === side;
        panels[key].toggleAttribute("data-z36-on", on);
        buttons[key].setAttribute("aria-pressed", String(on));
        buttons[key].replaceChildren(...face(on && active ? "■" : "▶",
          !on || status === "Preview unavailable" ? "Preview" : active ? "Playing" : "Previewed"));
      }
    }
    const follow = () => { draw(); tick = video.paused || video.ended ? 0 : window.requestAnimationFrame(follow); };
    function play() {
      video.play().catch(() => draw());
      window.cancelAnimationFrame(tick);
      tick = window.requestAnimationFrame(follow);
    }
    function stop() {
      loading?.abort();
      loading = null;
      window.cancelAnimationFrame(tick);
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (url) revokeUrl(url);
      url = null;
    }
    async function start(key) {
      stop();
      side = key;
      if (!player) {
        player = el("div", { "data-z36-player": "", role: "group", "aria-label": "Range preview" },
          el("div", {}, label, el("span", { "data-z36-player-spacer": "" }), time),
          video, el("div", {}, toggle, el("span", { "aria-hidden": "true" }, bar)));
        body.append(player);
      }
      video.setAttribute("aria-label", "Preview video, " + names[key] + ", " + text[key]);
      const mine = loading = new AbortController();
      draw();
      let blob = null, denied = false;
      const preview = at => send("/" + id + "/preview", { signal: mine.signal, timeout: 150_000, body: { side: key,
        revision: at.revision, digest: at.digest, savedVersion: view.saved.clipVersion, changedVersion: view.changed.clipVersion } });
      try {
        let response = await preview(view);
        // Someone else's words move the shared script on under this dialog. The host
        // still refuses if either reviewed version is no longer the one shown.
        for (let again = 0; response.status === 409 && mounted?.edits?.live && again < 3; again++) {
          const now = await send("/" + id, { signal: mine.signal });
          if (!now.ok) { response = now; break; }
          response = await preview(await now.json());
        }
        if (response.ok && response.headers.get("content-type")?.startsWith("video/mp4")) blob = await response.blob();
        else denied = response.status === 403 && (await response.json())?.error === "action_not_allowed";
      } catch { /* unavailable */ }
      if (loading !== mine) return;
      loading = null;
      if (denied) { lose(id, messages.unconfirmed); return; }
      if (blob) { url = objectUrl(blob); video.src = url; play(); }
      draw();
    }
    // As in Stash's placement dialog, the page behind takes no focus, pointer or
    // screen reader, including anything a redraw adds while this is open.
    const behind = new Map();
    const hold = () => {
      for (const child of frame.children) {
        if (child === node || behind.has(child)) continue;
        behind.set(child, child.inert);
        child.inert = true;
      }
    };
    const added = new window.MutationObserver(hold);
    // On the window, so the keys still work after a click on plain text drops focus,
    // and the page's own Undo (document capture) never sees them.
    const keys = event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
      if ((event.metaKey || event.ctrlKey) && /^[zy]$/iu.test(event.key)) { event.preventDefault(); event.stopPropagation(); return; }
      if (event.key !== "Tab") return;
      const stops = [...node.querySelectorAll("button:not([disabled]), input:not([disabled])")];
      const active = document.activeElement, edge = event.shiftKey ? stops[0] : stops.at(-1);
      if (active === edge || !stops.includes(active)) {
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0]).focus();
      }
    };
    // Other script shortcuts belong to the page behind this dialog.
    node.addEventListener("keydown", event => event.stopPropagation());
    const show = () => {
      frame.append(node);
      hold();
      added.observe(frame, { childList: true });
      window.addEventListener("keydown", keys, true);
      title.focus({ preventScroll: true });
    };
    const dispose = () => {
      window.removeEventListener("keydown", keys, true);
      added.disconnect();
      for (const [child, was] of behind) child.inert = was;
      stop();
    };
    return { id, node, show, dispose, get busy() { return busy; },
      setBusy(value) {
        busy = value;
        for (const button of node.querySelectorAll("[data-z36-choice]")) button.setAttribute("aria-disabled", String(value));
      } };
  }

  return {
    /** Returns the first read, so the page is not called ready with it in flight. */
    mount(next) {
      const first = !mounted && !listed;
      mounted = next;
      if (!live.isConnected) {
        frame.append(live);
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", refresh);
      }
      paint();
      prepareRedone();
      // The first read can finish before the script can be changed.
      void takeUpTimed();
      // Ask again only when a Research clip was added, removed or moved to another version.
      const asked = signature();
      if (first ? asked : asked && asked !== askedFor) return reading ? reading.then(() => { if (mounted) return read(); }) : read();
    },
    unmount(redrawing) {
      if (!mounted) return;
      if (!redrawing) {
        window.clearTimeout(timedTimer);
        opening?.abort();
        opening = null;
        close(false);
        mounted = null;
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
        live.remove();
      }
    },
    dispose() { this.unmount(false); disposed = true; listed = null; notes.clear(); media.clear(); undone.clear(); timed.clear(); },
  };
}
