import { formatBuildElapsed, formatScriptLength, makeWall, readBest, saveBest, scoreHit, scoreMiss } from "./clip-breaker-model.js";
import { scriptSegments } from "./clip-breaker-segments.js";
import { advanceBall, directionForKey, newBall, paddlePosition, clamp } from "./clip-breaker-physics.js";
import { observeBuild } from "./clip-breaker-observer.js";
import { cutRows, runtimeParts, runtimeSeconds } from "./next/footer.js";

const MUTE_KEY = "vera.clipBreaker.muted";
const kinds = { vo: "Voiceover", quote: "Quote", gfx: "On-screen graphic", vera: "VERA" };
const stageName = (key) => key ? key.replaceAll("_", " ") : "progress unavailable";
const readyLabel = (build) => build.mode === "studio" ? "Timeline ready" : "Verified package ready";
const displayText = ({ build, display }) => display.ready
  ? (build.mode === "studio" ? "Your timeline is built" : "Your import package is verified")
  : `Building your timeline · ${display.ordinal ? `Stage ${display.ordinal} of ${display.total}: ` : ""}${stageName(display.stageKey)}`;

function renderProgress(root, observation) {
  const { display } = observation;
  const stage = root.querySelector("[data-cb-stage]");
  const label = displayText(observation);
  if (stage.textContent !== label) stage.textContent = label;
  const track = root.querySelector(".cb-track");
  const percent = root.querySelector("[data-cb-percent]");
  if (display.percent === null) track.removeAttribute("aria-valuenow");
  else track.setAttribute("aria-valuenow", String(display.percent));
  track.firstElementChild.style.width = display.percent === null ? "" : `${display.percent}%`;
  if (percent) percent.textContent = display.percent === null ? "In progress" : `${display.percent}%`;
}

// The only external ports are a saved snapshot, passive GETs (build status and
// narration pace) and a verified result callback. No authoring/build mutation client is available here.
export function mountClipBreaker({ dialog, status, heading, readBuild, readPace = async () => null, openResult }) {
  const find = (selector) => dialog.querySelector(selector);
  const offer = status.querySelector(".clip-breaker-offer");
  const result = status.querySelector(".cb-result");
  const field = find(".cb-field"), wall = find(".cb-wall");
  const paddle = find(".cb-paddle"), ballNode = find(".cb-ball");
  const ready = find(".cb-ready"), muteButton = find(".cb-mute"), stepButton = find(".cb-step");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const canvas = document.createElement("canvas").getContext("2d");
  let storage;
  try { storage = localStorage; } catch { /* optional */ }
  let muted = true;
  try { muted = storage?.getItem(MUTE_KEY) !== "false"; } catch { /* optional */ }
  let lifetime, saved, observation, game, timer, request, frame, lastFrame, audio;
  let actionPending = false, generation = 0, fresh = false;
  const held = new Set();
  const text = (selector, value) => { find(selector).textContent = value; };
  const format = (n) => n.toLocaleString();
  const stopFrame = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = lastFrame = undefined;
    held.clear();
  };
  const sound = () => {
    if (muted || !audio || audio.state !== "running") return;
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.frequency.value = 440;
    gain.gain.setValueAtTime(.045, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .07);
    oscillator.connect(gain); gain.connect(audio.destination);
    oscillator.start(); oscillator.stop(audio.currentTime + .08);
  };
  function enableAudio() {
    if (muted) return;
    try {
      audio ??= new AudioContext();
      void audio.resume().catch(() => {});
    } catch { /* audio is optional */ }
  }
  function updateMute() {
    muteButton.textContent = muted ? "Muted" : "Sound on";
    muteButton.setAttribute("aria-pressed", String(muted));
    muteButton.setAttribute("aria-label", muted ? "Unmute Clip Breaker" : "Mute Clip Breaker");
  }
  function clearResult() { result.hidden = true; result.textContent = ""; }
  function closeGame(restore = true) {
    stopFrame();
    game = undefined;
    wall.replaceChildren();
    ready.hidden = true;
    find(".cb-wall").inert = false;
    text("[data-cb-ready-copy]", "");
    text("#cb-ready-heading", "");
    if (audio) { void audio.close().catch(() => {}); audio = undefined; }
    if (dialog.open) {
      dialog.close();
      if (restore && !document.hidden) (offer.hidden || status.hidden ? heading : offer).focus();
    }
  }
  function clearObservation(restore = true) {
    observation = undefined; fresh = false;
    status.hidden = offer.hidden = true;
    clearResult();
    closeGame(restore);
  }
  function stop() {
    generation++;
    clearTimeout(timer); timer = undefined;
    lifetime?.abort(); lifetime = saved = undefined;
    request = undefined; actionPending = false;
    clearObservation(false);
  }
  function setSaved(snapshot) {
    if (!lifetime || lifetime.signal.aborted) return;
    if (saved && snapshot && saved.projectId === snapshot.projectId && saved.revision === snapshot.revision && saved.digest === snapshot.digest) return;
    const next = snapshot && snapshot.document?.projectId === snapshot.projectId
      ? { projectId: snapshot.projectId, revision: snapshot.revision, digest: snapshot.digest,
          segments: scriptSegments(snapshot.document),
          script: { rows: cutRows(snapshot.document).length, ...runtimeParts(snapshot.document) } } : undefined;
    if (!saved && !next) return;
    saved = next;
    clearObservation();
    schedule(0);
  }
  function start(snapshot, signal) {
    stop();
    lifetime = new AbortController();
    const own = lifetime;
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", () => { if (lifetime === own) stop(); }, { once: true, signal: own.signal });
    setSaved(snapshot);
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (lifetime && saved && !document.hidden) timer = setTimeout(() => { void refresh(); }, delay);
  }
  function accept(build, snapshot) {
    const next = observeBuild(observation, build, snapshot, performance.now());
    if (!next) { clearObservation(); return; }
    if (observation?.identity !== next.identity) { closeGame(); clearResult(); }
    observation = next; fresh = true;
    status.hidden = false;
    offer.hidden = !next.offer.offered;
    renderProgress(status, next);
    if (!game || game.identity !== next.identity) return;
    renderProgress(dialog, next);
    if (next.display.ready && !game.finished) showReady(next);
    else startFrame();
  }
  async function refresh() {
    if (request) return request;
    if (!saved || !lifetime || document.hidden) return;
    clearTimeout(timer);
    const own = lifetime, snapshot = saved, stamp = generation;
    const current = () => lifetime === own && saved === snapshot && stamp === generation && !own.signal.aborted && !document.hidden;
    const task = (async () => {
      try {
        const response = await readBuild(snapshot.projectId, own.signal);
        if (current()) accept(response.build, snapshot);
      } catch (error) {
        if (current()) {
          if (error?.status === 401 || error?.status === 403) stop();
          else clearObservation();
        }
      }
    })();
    request = task;
    try { await task; }
    finally {
      if (request === task) {
        request = undefined;
        schedule(stamp !== generation || saved !== snapshot ? 0 : observation?.display.ready || !observation ? 4000 : 1000);
      }
    }
  }
  // Never open from an old offer or navigate from a cached ready card.
  async function freshAction(action) {
    if (actionPending || !observation || !lifetime) return;
    actionPending = true;
    const own = lifetime, identity = observation.identity, snapshot = saved, stamp = generation;
    try {
      if (request) await request;
      if (lifetime !== own || saved !== snapshot || stamp !== generation || document.hidden) return;
      await refresh();
      if (lifetime === own && saved === snapshot && stamp === generation && fresh && observation?.identity === identity && !document.hidden) action(observation);
    } finally { if (lifetime === own) actionPending = false; }
  }
  function scores() {
    text("[data-cb-score]", format(game.score));
    text("[data-cb-best]", format(game.best));
    text("[data-cb-streak]", `×${format(game.streak)}`);
  }
  function measureBricks() {
    const bounds = field.getBoundingClientRect();
    game.bricks = [...wall.querySelectorAll(".cb-brick")].map(node => {
      const rect = node.getBoundingClientRect();
      return { id: node.dataset.brick, left: rect.left - bounds.left, right: rect.right - bounds.left,
        top: rect.top - bounds.top, bottom: rect.bottom - bounds.top };
    });
  }
  function renderWall() {
    const width = wall.clientWidth;
    const family = getComputedStyle(dialog).fontFamily;
    const fits = (labels, types) => labels.reduce((sum, label, i) => {
      const kind = types[i];
      if (canvas) canvas.font = `${kind === "quote" ? "italic " : ""}${kind === "gfx" ? "650 " : kind === "vera" ? "800 " : "400 "}13px ${family}`;
      return sum + Math.ceil(canvas?.measureText(label).width ?? label.length * 13) + 23 + (kind === "vera" ? label.length : 0);
    }, Math.max(0, labels.length - 1) * 8) <= width;
    const model = makeWall(game.segments, game.level, fits);
    game.broken = new Set();
    game.wallWidth = width;
    wall.replaceChildren(...model.rows.map(row => {
      const line = document.createElement("div"); line.className = "cb-row";
      for (const brick of row) {
        const node = document.createElement("div");
        node.className = `cb-brick cb-${brick.kind}`;
        node.dataset.brick = brick.id;
        node.style.flex = `${brick.grow} 1 auto`;
        node.textContent = brick.text;
        node.setAttribute("aria-label", `${kinds[brick.kind]}: ${brick.text}`);
        node.setAttribute("role", "img");
        line.append(node);
      }
      return line;
    }));
    const label = model.kind === "empty" ? "Warm-up" : model.kind === "short" ? "Repeating script" :
      `Passage ${game.level % model.levels + 1} of ${model.levels}`;
    text("[data-cb-level]", `Level ${game.level + 1} · ${label}`);
    text("[data-cb-explanation]", model.kind === "empty" ? "Empty or near-empty script: the built-in VERA wall." :
      model.kind === "short" ? "Short script: words repeat to fill the wall." : "Long script: each level reveals the next passage.");
    game.paddle = field.clientWidth / 2;
    game.ball = newBall(field.clientWidth, field.clientHeight);
    measureBricks(); paint();
  }
  function paint() {
    ballNode.style.left = `${game.ball.x - 7}px`;
    ballNode.style.top = `${game.ball.y - 7}px`;
    paddle.style.left = `${game.paddle - Math.min(136, field.clientWidth) / 2}px`;
  }
  function playable() {
    return Boolean(game && fresh && dialog.open && ready.hidden && !document.hidden &&
      observation?.identity === game.identity);
  }
  function movePaddle(x) {
    if (!game) return;
    game.paddle = paddlePosition(x, field.clientWidth);
    paint();
  }
  function simulate(seconds) {
    if (!playable()) return;
    const direction = Number(held.has(1)) - Number(held.has(-1));
    if (direction) movePaddle(game.paddle + direction * 420 * seconds);
    const next = advanceBall(game.ball, seconds, { width: field.clientWidth, height: field.clientHeight,
      paddle: game.paddle }, game.bricks, game.broken);
    game.ball = next.ball;
    for (const id of next.hits) {
      game.broken.add(id);
      const node = [...wall.querySelectorAll(".cb-brick")].find(item => item.dataset.brick === id);
      node.classList.add("cb-gone");
      node.setAttribute("aria-hidden", "true");
      // Transparent text preserves the approved variable-width slot.
      Object.assign(game, scoreHit(game));
      game.best = saveBest(storage, game.score, game.best);
      sound();
    }
    if (next.missed) Object.assign(game, scoreMiss(game));
    if (next.hits.length || next.missed) scores();
    if (game.broken.size === game.bricks.length) { game.level++; renderWall(); }
    paint();
  }
  function startFrame() {
    if (!playable() || motion.matches || frame !== undefined) return;
    frame = requestAnimationFrame(function tick(now) {
      frame = undefined;
      if (!playable() || motion.matches) { lastFrame = undefined; return; }
      if (lastFrame !== undefined) simulate(clamp((now - lastFrame) / 1000, 0, .05));
      lastFrame = now;
      startFrame();
    });
  }
  function applyMotion() {
    stopFrame();
    stepButton.hidden = !motion.matches;
    text("#cb-controls", motion.matches ? "Move with mouse or ← / →; Space or Step ball advances play." : "Mouse or ← / → to move");
    startFrame();
  }
  function openGame(next) {
    if (dialog.open || !next.offer.offered || next.display.ready) return;
    const best = readBest(storage);
    game = { identity: next.identity, segments: saved.segments, script: saved.script, pace: null, score: 0, streak: 0, best, initialBest: best,
      level: 0, finished: false };
    ready.hidden = true;
    dialog.showModal();
    updateMute(); enableAudio(); renderWall(); scores(); renderProgress(dialog, next);
    field.focus(); applyMotion();
    const own = game;
    void readPace(saved.projectId, lifetime.signal).then(pace => {
      own.pace = pace;
      if (game === own && own.finished && observation) readyCopy(observation.build);
    }, () => { /* no estimate */ });
  }
  function readyCopy(build) {
    const elapsed = formatBuildElapsed(build.buildElapsedMs);
    const built = elapsed !== null ? `Ready in ${elapsed}.` :
      build.mode === "studio" ? "The build has been independently verified." : "The import package has been independently verified.";
    const script = formatScriptLength({ ...game.script, total: runtimeSeconds(game.script, game.pace) });
    text("[data-cb-ready-copy]", `${built} ${script}`);
  }
  function showReady(next) {
    stopFrame(); game.finished = true;
    text("#cb-ready-heading", readyLabel(next.build));
    readyCopy(next.build);
    text("[data-cb-final-score]", format(game.score));
    const newBest = game.best > game.initialBest;
    const best = find("[data-cb-final-best]");
    best.textContent = format(game.best) + (newBest ? " new" : "");
    best.toggleAttribute("data-cb-new", newBest);
    text("[data-cb-final-level]", `Level ${game.level + 1}`);
    const open = find("[data-cb-open-result]");
    open.textContent = next.build.mode === "studio" ? "Open timeline" : "View verified package";
    open.disabled = !next.build.targetId;
    text("[data-cb-explanation]", "The game pauses the moment the build finishes.");
    wall.inert = true; ready.hidden = false;
    (open.disabled ? find("[data-cb-keep]") : open).focus();
  }
  offer.addEventListener("click", () => { void freshAction(openGame); });
  find(".cb-close").addEventListener("click", () => closeGame());
  dialog.addEventListener("cancel", event => { event.preventDefault(); closeGame(); });
  dialog.addEventListener("close", () => { if (!dialog.open && game) closeGame(); });
  find("[data-cb-keep]").addEventListener("click", () => {
    if (!game?.finished || !observation?.display.ready) return;
    ready.hidden = true; wall.inert = false; field.focus(); startFrame();
  });
  find("[data-cb-open-result]").addEventListener("click", () => {
    const identity = game?.identity;
    void freshAction(next => {
      if (!game || identity !== next.identity || !next.display.ready || !next.build.targetId) return;
      closeGame(false);
      openResult(next.build, result);
    });
  });
  muteButton.addEventListener("click", () => {
    muted = !muted;
    try { storage?.setItem(MUTE_KEY, String(muted)); } catch { /* optional */ }
    updateMute(); if (!muted) enableAudio();
  });
  stepButton.addEventListener("click", () => { if (motion.matches) simulate(.25); });
  field.addEventListener("pointermove", event => {
    if (playable()) movePaddle(event.clientX - field.getBoundingClientRect().left);
  });
  field.addEventListener("pointerdown", event => {
    if (!playable() || event.target.closest("button")) return;
    field.focus(); movePaddle(event.clientX - field.getBoundingClientRect().left);
    if (motion.matches) simulate(.25);
    enableAudio();
  });
  field.addEventListener("keydown", event => {
    if (!playable() || event.target !== field) return;
    const dir = directionForKey(event.key);
    if (dir) {
      event.preventDefault();
      if (motion.matches) movePaddle(game.paddle + dir * 36);
      else held.add(dir);
    } else if (motion.matches && event.key === " ") { event.preventDefault(); simulate(.25); }
  });
  field.addEventListener("keyup", event => held.delete(directionForKey(event.key)));
  field.addEventListener("blur", () => held.clear());
  window.addEventListener("blur", () => held.clear());
  motion.addEventListener("change", applyMotion);
  window.addEventListener("resize", () => {
    if (!game || !dialog.open) return;
    if (wall.clientWidth !== game.wallWidth) renderWall();
    else measureBricks();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // Discard in-flight evidence and reset opt-in continuity. No animation
      // or result navigation is allowed while visibility/authority is stale.
      generation++; fresh = false; clearTimeout(timer); stopFrame();
      if (observation) observation = { ...observation, offer: undefined };
      offer.hidden = true;
    } else schedule(0);
  });
  window.addEventListener("pagehide", stop);
  return { start, stop, setSaved, invalidateUnless(head) {
    if (saved && (saved.projectId !== head.projectId || saved.revision !== head.revision || saved.digest !== head.digest)) setSaved(null);
  } };
}
