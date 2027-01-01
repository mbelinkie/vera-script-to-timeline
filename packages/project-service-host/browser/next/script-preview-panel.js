// The script preview's panel (#1921): a picture, a scrub bar and a few buttons around the player of #1920.
// It holds no timing logic. The region says which row the writer is in; this says which row is playing.
import { preparationPlan, preparedForPlay, gettingClipReady, clipNeedsFootage } from "./gap-clip-preparation.js";
import { createPreviewGraphics } from "./script-preview-graphics.js";
import { createPreviewMedia } from "./script-preview-media.js";
import { createPreviewPlayer } from "./script-preview-player.js";

const SETTLE_MS = 700;
const ASK_AGAIN_MS = 2000;
const MISMATCHES = 5;
/** How long Play waits for the last typed words to be saved and planned before it plays what it has. */
const FRESH_MS = 2500;

const messages = {
  empty: "Nothing to play yet. Write some narration or add a picture first.",
  loading: "Getting the script ready…",
  elsewhere: "Preview only works in VERA on your own computer.",
  failed: "Couldn’t get the preview ready. Press Play to try again.",
  access: "You no longer have access to this script’s preview.",
  blocked: "The browser stopped the sound. Press Play again.",
  soundFailed: "Couldn’t get the clip’s sound ready. Press Play to try again.",
  emptyRow: "This row has nothing to play yet.",
  noMedia: "Clips and photos aren’t set up for preview on this computer.",
};

const rowInPath = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const clock = seconds => {
  const whole = Math.max(0, Math.floor(seconds + 1e-6));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * `script()` is the script on screen: `{ document, revision, digest, saved }`. `settled()` resolves once typed words are
 * saved. `onRow(rowId, playing)` hears the current row. Nothing here changes the script.
 */
export function createPreviewPanel({ document, projectId, headers, script, settled, onRow, onEnlarge, onClose }) {
  const view = document.defaultView;
  const make = (tag, className, values = {}) => {
    const element = document.createElement(tag);
    element.className = className;
    for (const [name, value] of Object.entries(values)) element.setAttribute(name, value);
    return element;
  };
  const button = (className, text, label) => {
    const element = make("button", className, { type: "button", ...(label ? { "aria-label": label } : {}) });
    element.textContent = text;
    // A press leaves the caret in the script, so its row stays the writer's row and nothing there is redrawn.
    element.addEventListener("mousedown", event => event.preventDefault());
    return element;
  };
  const root = make("section", "preview", { id: "next-preview", "aria-label": "Script preview" });
  const box = make("div", "preview-box"), picture = make("div", "preview-picture");
  const note = make("p", "preview-note", { role: "status" });
  const scrub = make("input", "preview-scrub", { type: "range", min: "0", max: "0", step: "1", value: "0", "aria-label": "Preview position" });
  const controls = make("div", "preview-controls");
  const play = button("preview-play", ""), only = button("preview-row", "This row", "Play this row only");
  const symbol = make("span", "preview-symbol", { "aria-hidden": "true" }), verb = document.createTextNode("");
  play.append(symbol, verb);
  const time = make("span", "preview-time");
  const enlarge = button("preview-icon", "⤢", "Enlarge preview"), close = button("preview-icon", "✕", "Close preview");
  controls.append(play, only, time, enlarge, close);
  const lower = make("div", "preview-lower");
  lower.append(scrub, controls);
  box.append(picture, note, lower);
  root.append(box);

  let countdownAsset = null;
  let plan = null, planned = null, basis = null, chosen = null, waiting = null, problem = null, mediaProblem = null;
  // `resume`: the next Play carries on from here. Otherwise the last one ran to its end, and Play starts from the writer's row.
  let closed = false, large = false, starting = 0, presses = 0, resume = false, scrubbed = false, wasPlaying = false;
  let heldPlay = null, preparationKey = "";
  let timer = null, asking = null, mismatches = 0, clockTimer = null, audio = null, shownRow = null;

  const media = createPreviewMedia({ projectId, headers, head: () => basis,
    distance: item => (item.startFrame ?? 0) - player.state().frame,
    onProblem: code => { if (code === "preview_unconfigured") { mediaProblem = messages.noMedia; draw(); } } });
  const graphics = createPreviewGraphics({ picture, countdown: async (ordinal, signal) => {
    if (!countdownAsset) throw new Error("No countdown artwork");
    const response = await view.fetch(`/authoring/projects/${projectId}/countdown/assets/${countdownAsset}/frames/${ordinal}`, { headers: { ...headers() },
      credentials: "same-origin", redirect: "error", signal });
    if (!response.ok) throw new Error("Countdown artwork unavailable");
    return response.blob();
  } });
  const player = createPreviewPlayer({ host: picture, media, fetchSound: media.fetchSound, onChange: changed, onFrame: frame => { graphics.show(frame); articleNoticeAt(frame); },
    createContext: () => audio ??= new view.AudioContext({ sampleRate: 48000, latencyHint: "interactive" }) });

  // ---- what is on screen

  const preparation = () => script().gapPreparation ?? [];
  const pendingGap = () => preparation().some(item => item.status === "pending");
  const busy = () => starting > 0 || ["playing", "loading"].includes(player.state().status);
  const rate = () => plan.frameRate.numerator / plan.frameRate.denominator;
  const currentRow = () => waiting ?? player.state().rowId ?? chosen;
  function set(element, name, value) { if (element.getAttribute(name) !== value) element.setAttribute(name, value); }
  let shownArticleNotice = "";
  function articleNoticeAt(frame) {
    const shot = plan?.shots.find(item => item.startFrame <= frame && frame < item.endFrame);
    const notice = plan?.pictures.find(picture => picture.id === shot?.pictureId)?.articleNotice ?? "";
    if (shownArticleNotice !== notice) { shownArticleNotice = notice; draw(); }
  }
  function draw() {
    if (closed) return;
    const state = player.state(), empty = !plan?.durationFrames, active = busy();
    root.dataset.youtubePlaying = String(active);
    const label = active ? "Pause" : "Play";
    if (verb.data !== label) { verb.data = label; symbol.textContent = active ? "❚❚" : "▶"; }
    for (const element of [play, only]) element.disabled = empty && !pendingGap() && !heldPlay && problem !== messages.failed;
    scrub.disabled = empty;
    const silent = state.soundProblem && plan.sounds.some(sound => sound.kind === "clip" && media.silent(sound.pictureId) &&
      sound.startFrame <= state.frame && state.frame < sound.endFrame);
    const preparing = preparation(), relevant = preparing.find(item => item.rowId === currentRow());
    const text = problem ?? (pendingGap() || heldPlay || state.status === "loading" ? gettingClipReady :
      relevant?.status === "failed" ? clipNeedsFootage : null) ?? (!plan ? messages.loading : empty ? messages.empty : (silent ? null : state.soundProblem) ?? mediaProblem ?? "");
    const notice = [text, shownArticleNotice].filter(Boolean).join(" ");
    if (note.textContent !== notice) note.textContent = notice;
    drawTime(state);
    const row = empty ? null : currentRow(), mark = `${row}\n${state.status === "playing"}`;
    if (mark !== shownRow) { shownRow = mark; onRow(row, state.status === "playing"); }
    if (active && clockTimer === null) clockTimer = view.setInterval(() => drawTime(player.state()), 100);
    else if (!active && clockTimer !== null) { view.clearInterval(clockTimer); clockTimer = null; }
  }
  function drawTime(state) {
    const total = plan ? plan.durationFrames / rate() : 0;
    const text = `${clock(state.seconds)} / ${clock(total)}`;
    if (time.textContent !== text) time.textContent = text;
    set(scrub, "max", String(state.durationFrames));
    if (scrub.value !== String(state.frame)) scrub.value = String(state.frame);
    set(scrub, "aria-valuetext", `${clock(state.seconds)} of ${clock(total)}`);
    scrub.style.setProperty("--played", `${state.durationFrames ? state.frame / state.durationFrames * 100 : 0}%`);
  }
  function changed(state) {
    if (closed) return;
    if (wasPlaying && state.status !== "playing") warm();
    wasPlaying = state.status === "playing";
    if (state.status === "blocked") { problem = messages.blocked; resume = true; }
    else if (state.status === "playing") problem = null;
    draw();
  }

  // ---- the plan

  const same = (a, b) => !!a && !!b && a.revision === b.revision && a.digest === b.digest;
  const current = () => { const now = script(); return !!plan && now.saved && same(planned, now); };
  /** Plan the saved script soon. Called for every change, so it only sets a timer. */
  function changedScript() {
    if (closed) return;
    const key = JSON.stringify(preparation());
    if (preparationKey !== key) {
      preparationKey = key;
      if (plan) player.load(preparationPlan(plan, preparation()));
      draw();
    }
    if (heldPlay && preparation().some(item => item.status === "failed" &&
        heldPlay.rows.some(row => row.rowId === item.rowId && row.payloadId === item.payloadId))) {
      heldPlay = null; starting = 0; problem = clipNeedsFootage; draw();
    }
    if (same(planned, script())) { continueHeldPlay(); return; }
    mismatches = 0;
    ask(SETTLE_MS);
  }
  function ask(wait) {
    view.clearTimeout(timer);
    timer = view.setTimeout(() => { timer = null; void fetchPlan(); }, wait);
  }
  async function fetchPlan() {
    asking?.abort();
    const mine = asking = new AbortController();
    const at = script(), row = currentRow();
    try {
      const response = await view.fetch(`/authoring/projects/${projectId}/preview-plan${rowInPath.test(row ?? "") ? `/from/${row}` : ""}`, { headers: { ...headers() },
        credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([mine.signal, AbortSignal.timeout(20_000)]) });
      if (mine !== asking || closed) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          planned = null;
          problem = response.status === 404 ? messages.elsewhere : messages.access;
          pause();
        } else failed();
        return;
      }
      const answer = await response.json();
      if (mine !== asking || closed) return;
      const first = !plan, fresh = !same(planned, answer);
      planned = { revision: answer.revision, digest: answer.digest };
      // A newer save has its own row revision; pictures wait for the plan that matches the script on screen.
      basis = { ...planned, rowEditRevision: (same(at, answer) ? at : script()).document.rowEditRevision ?? 0 };
      plan = answer.plan;
      if (problem !== messages.blocked) problem = null;
      if (countdownAsset !== (answer.countdownAssetId ?? null)) { countdownAsset = answer.countdownAssetId ?? null; graphics.forgetCountdown(); }
      player.load(preparationPlan(plan, preparation()));
      graphics.load(plan);
      if (waiting && plan.rows.some(item => item.rowId === waiting)) { void player.seek({ rowId: waiting }); waiting = null; }
      draw();
      continueHeldPlay();
      if ((first || fresh) && !busy()) warm();
      if (!same(planned, script())) {
        if ((mismatches += 1) <= MISMATCHES) ask(ASK_AGAIN_MS);
        else if (heldPlay) { heldPlay = null; starting = 0; problem = messages.failed; draw(); }
      }
      else { mismatches = 0; if (answer.preparing > 0) ask(ASK_AGAIN_MS); }
    } catch {
      if (mine !== asking || closed) return;
      failed();
    }
  }
  /** Nothing is known to be up to date any more, so Play asks again. So does the panel, a few times. */
  function failed() {
    planned = null;
    problem = messages.failed;
    if ((mismatches += 1) <= MISMATCHES) ask(ASK_AGAIN_MS * 2);
    else if (heldPlay) { heldPlay = null; starting = 0; }
    draw();
  }
  function warm() {
    const { frame } = player.state(), usable = plan.pictures.filter(item => item.payloadId && ["clip", "image"].includes(item.kind) && ["available", "unchecked"].includes(item.status));
    void media.warm([...usable.filter(item => item.endFrame > frame), ...usable.filter(item => item.endFrame <= frame)]);
  }
  async function latest() {
    if (current()) return;
    await Promise.race([(async () => {
      await settled();
      view.clearTimeout(timer);
      timer = null;
      if (!current()) await fetchPlan();
    })(), new Promise(done => { view.setTimeout(done, FRESH_MS); })]);
  }

  // ---- what the writer does

  function pause() {
    starting = 0;
    heldPlay = null;
    resume = true;
    if (["playing", "loading"].includes(player.state().status)) player.pause();
    draw();
  }
  function continueHeldPlay() {
    if (!heldPlay || pendingGap() || !current() || closed) return;
    const { rowOnly, rows } = heldPlay;
    heldPlay = null;
    if (!preparedForPlay(plan, rows)) {
      starting = 0;
      problem = clipNeedsFootage;
      draw();
      return;
    }
    void start(rowOnly);
  }
  function holdForGap(rowOnly) {
    if (!pendingGap()) return false;
    heldPlay = { rowOnly, rows: preparation().filter(item => item.status === "pending") };
    draw();
    return true;
  }
  async function start(rowOnly) {
    // The sound has to be allowed inside the press itself; the plan may arrive after it.
    audio ??= new view.AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    if (audio.state !== "running") void audio.resume().catch(() => {});
    const mine = starting = ++presses, wanted = currentRow();
    void media.warm([]);
    problem = null;
    if (holdForGap(rowOnly)) return;
    draw();
    // Already planned: go straight on, still inside the press.
    if (!current()) await latest();
    if (closed || starting !== mine) return;
    if (holdForGap(rowOnly)) return;
    starting = 0;
    if (!plan?.durationFrames) { problem ??= plan ? null : messages.failed; draw(); return; }
    const has = rowId => plan.rows.some(item => item.rowId === rowId);
    const from = has(wanted) && rowOnly ? { rowId: wanted } : !resume && has(chosen) ? { rowId: chosen } : undefined;
    resume = false;
    const result = await player.play({ ...(from ? { from } : {}), rowOnly });
    if (closed) return;
    if (result === "nothing_to_play" && rowOnly) problem = messages.emptyRow;
    if (result === "media_unavailable" && mine === presses) { problem = messages.soundFailed; resume = true; }
    draw();
  }
  /** Move the start to this row; what is playing carries on from there. */
  function choose(rowId) {
    if (closed || !rowId) return;
    if (heldPlay) pause();
    chosen = rowId;
    resume = true;
    if (problem === messages.emptyRow) problem = null;
    if (plan?.rows.some(item => item.rowId === rowId)) { waiting = null; void player.seek({ rowId }); } else waiting = rowId;
    draw();
  }
  /** Where the next Play starts once this one has run to its end. */
  function startFrom(rowId) { chosen = rowId; }
  play.addEventListener("click", () => { if (busy()) pause(); else void start(false); });
  only.addEventListener("click", () => void start(true));
  close.addEventListener("click", () => onClose());
  enlarge.addEventListener("click", () => onEnlarge(!large));
  function scrubTo(frame) {
    if (!plan) return;
    if (busy()) { scrubbed = true; pause(); }
    resume = true;
    waiting = null;
    void player.seek(Math.max(0, Math.min(plan.durationFrames, frame)));
    draw();
  }
  function scrubEnd() {
    const more = scrubbed && player.state().frame < plan.durationFrames;
    scrubbed = false;
    // Dragged to the very end: there is no more to play, and the next Play starts from the writer's row.
    if (more) void start(false);
    else if (plan && player.state().frame >= plan.durationFrames) resume = false;
  }
  scrub.addEventListener("input", () => scrubTo(Number(scrub.value)));
  scrub.addEventListener("change", scrubEnd);
  scrub.addEventListener("keydown", event => {
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!way || !plan || event.altKey || event.ctrlKey || event.metaKey) return;
    // One second for each press; one frame at a time is no way through a script.
    event.preventDefault();
    scrubTo(player.state().frame + way * Math.round(rate()));
    scrubEnd();
  });
  draw();

  return {
    root, enlarge, choose, startFrom, pause, changedScript,
    /** Start over from the saved script and its settings, for example after the narration pace changed. */
    refresh() { planned = null; ask(0); },
    playing: busy,
    setLarge(on) {
      large = on;
      enlarge.textContent = on ? "⤡" : "⤢";
      enlarge.setAttribute("aria-label", on ? "Shrink preview" : "Enlarge preview");
    },
    dispose() {
      closed = true;
      delete root.dataset.youtubePlaying;
      view.clearTimeout(timer);
      if (clockTimer !== null) view.clearInterval(clockTimer);
      asking?.abort();
      player.destroy();
      graphics.close();
      if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      media.close();
      root.remove();
    },
  };
}
