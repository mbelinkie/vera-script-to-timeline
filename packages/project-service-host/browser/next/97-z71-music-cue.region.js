import { savedMusicBody } from "./z71-music-model.js";
import { createMusicBody } from "./z71-music-body.js";
import { modeAudioTimingEdit, pickedAudioModeEdit, pickedAudioWord, scriptAudioTimingEdit, sourceAudioTimingEdit } from "./z71-audio-placement.js";
import { fadeMs, quoteWord } from "./z71-trim-model.js";
import { createTrimPanel } from "./z71-trim-panel.js";
import { pickWord } from "./z71-word-pick.js";

// Every saved edit redraws the script and this panel. What the writer was looking
// at (zoom, playhead, focus) and the last verified geometry live here meanwhile.
const sessions = new WeakMap();
function sessionFor(edits, cue) {
  const kept = sessions.get(edits);
  if (kept?.cueId === cue.id) return kept;
  const fresh = { cueId: cue.id, contentHash: cue.source?.contentHash, view: null, playhead: null, touch: null, moved: null, loop: false };
  sessions.set(edits, fresh);
  return fresh;
}
// Until the saved edit's own timing is verified, show it with the last verified lengths. Read-only.
function carriedGeometry(geometry, saved) {
  const { sourceInFrame, sourceOutFrame, timelineIn, timelineOut } = saved.timing ?? {};
  const length = geometry.sourceRange.endFrame - geometry.sourceRange.startFrame;
  const startFrame = sourceInFrame ?? (sourceOutFrame === undefined ? geometry.sourceRange.startFrame : Math.max(0, sourceOutFrame - length));
  const word = (point, last) => point?.kind === "word" ? point : last;
  return { ...geometry, sourceRange: { startFrame, endFrame: sourceOutFrame ?? Math.min(geometry.sourceFrames, startFrame + length) },
    modeTimelineIn: word(timelineIn, geometry.modeTimelineIn), modeTimelineOut: word(timelineOut, geometry.modeTimelineOut) };
}
const completeGeometry = geometry => [geometry?.frameRate?.numerator, geometry?.frameRate?.denominator, geometry?.sourceFrames,
  geometry?.sourceDurationMs].every(value => Number.isSafeInteger(value) && value > 0) &&
  Number.isSafeInteger(geometry.maxFadeMs) && geometry.maxFadeMs >= 0 && geometry.scriptRange && geometry.sourceRange && geometry.recordRange;

// Prepare runs once, but composition reads the current mount's saved receipt.
// Z70 alone owns the floating root, resize and disposal.
export default {
  id: "z71-music-cue",
  styleOrder: 171,
  styles: ["z71-music-body.generated.css", "z71-trim-live.css"],
  prepare(ctx) {
    const disposals = new WeakMap();
    ctx.disposeZ71Music = root => { disposals.get(root)?.(); disposals.delete(root); };
    ctx.composeZ71Music = (root, cue) => {
      const model = savedMusicBody(ctx.savedProject?.head?.document, cue.id);
      if (!model) return root;
      const body = createMusicBody(ctx.document, ctx.viewport(), model);
      root.children[1].replaceWith(body);
      if (ctx.edits?.writable && !ctx.isolated && ctx.edits.audioCueId === cue.id) {
        const basis = ctx.savedProject.head.document;
        const saved = basis.rowAudioSpans.find(item => item.id === cue.id);
        disposals.set(root, composeLive(ctx, root, basis, saved, model));
      }
      return root;
    };
  },
  mount() {},
};

function composeLive(ctx, root, basis, saved, model) {
  const { edits, document } = ctx, view = document.defaultView;
  root.setAttribute("data-audit-audio-editable", "true");
  root.setAttribute("data-audit-audio-timing", "checking");
  const session = sessionFor(edits, saved), first = !session.opened;
  session.opened = true;
  const find = name => root.querySelector('[data-f="' + name + '"]');
  let body = root.children[1];
  const say = message => {
    const note = body.querySelector('[id="s17-fdn"]');
    if (note) (note.children[0]?.tagName ? note.children[0] : note).textContent = message;
  };
  const waves = new AbortController(), editable = [];
  let pending = false, panel = null, cancelPick = () => {}, stopPlayback = () => {};
  const current = () => body.isConnected && edits.writable && edits.audioCueId === saved.id;
  const idle = () => current() && !pending;
  const enable = control => {
    if (!control || editable.includes(control)) return control;
    control.disabled = false;
    for (const attr of ["disabled", "aria-disabled", "tabindex"]) control.removeAttribute(attr);
    control.removeAttribute("data-z70-unwired");
    editable.push(control);
    return control;
  };
  const perform = async (action, focus) => {
    if (!idle()) return;
    cancelPick(); stopPlayback();
    pending = true;
    session.focus = focus ?? document.activeElement?.getAttribute?.("data-f") ?? null;
    session.scroll = body.scrollTop;
    for (const control of editable) control.disabled = true;
    try { await action(); }
    finally {
      pending = false;
      // Still mounted means nothing was saved: give the controls back.
      if (current()) for (const control of editable) control.disabled = false;
    }
  };
  const save = (edit, focus) => {
    if (edit) return perform(() => edits.setAudioSettings(saved, edit), focus);
    say("Choose a different point: this one can’t be used here.");
  };

  // Level and Remove need no timing, so they work at once.
  const wireAlways = () => {
    for (const level of ["full", "low"]) {
      enable(find("lvl-" + level))?.addEventListener("click", () => {
        if (model.level !== level) void perform(() => edits.setAudioLevel(saved, level), "lvl-" + level);
      });
    }
    if (typeof edits.removeAudio === "function") {
      enable(find("tremove"))?.addEventListener("click", () => void perform(() => edits.removeAudio(saved)));
    }
  };
  // A repaint replaces the controls, so it waits for a click or drag that has begun.
  let pressed = null;
  root.addEventListener?.("pointerdown", () => {
    let release;
    pressed = new Promise(resolve => { release = resolve; });
    const up = () => { view.removeEventListener("pointerup", up, true); view.removeEventListener("pointercancel", up, true); view.setTimeout(() => { pressed = null; release(); }, 0); };
    view.addEventListener("pointerup", up, true); view.addEventListener("pointercancel", up, true);
  }, true);
  // The body is painted once per answer, never repainted over itself.
  const renew = () => {
    session.scroll = body.scrollTop ?? session.scroll;
    const focus = document.activeElement?.closest?.("[data-z71-music-body]") === body ? document.activeElement.getAttribute("data-f") : null;
    const next = createMusicBody(document, ctx.viewport(), model);
    body.replaceWith(next); body = next;
    session.focus ??= focus;
    wireAlways();
  };
  wireAlways();
  root.addEventListener?.("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !current()) return;
    event.preventDefault(); event.stopPropagation();
    void edits.closeAudio();
  });

  const hint = "Fades: type 12, 1.5 s or 1 s 6 f · ↑ ↓ one frame, Shift one second · 0 = Off.";
  let painted = false;
  const compose = geometry => {
    const act = {
      note: say,
      stop: () => stopPlayback(),
      play: scope => playback(scope),
      loop: () => { session.loop = !session.loop; find("loop")?.setAttribute("aria-pressed", String(session.loop)); },
      undo: () => ctx.frame.querySelector("[data-undo]")?.click(),
      source(side, frame) {
        const key = side === "In" ? "sourceInFrame" : "sourceOutFrame", was = panel.model;
        const window = side === "In" ? { startFrame: frame, endFrame: Math.max(frame + 1, was.source.out) }
          : { startFrame: Math.min(frame - 1, was.source.in), endFrame: frame };
        const edit = sourceAudioTimingEdit(basis, saved, geometry, key, frame) ??
          modeAudioTimingEdit(basis, saved, geometry, was.fixed ? was.anchor === "end" ? "fixed-end" : "fixed" : side === "In" ? "range-in" : "range-out", window);
        if (edit && !was.fixed) {
          session.touch = { ...session.touch, [side.toLowerCase()]: frame };
          if (!was.pinned["s" + side]) session.moved = "Pin moved to Source " + side + ".";
        }
        void save(edit, side === "In" ? "hIn" : "hOut");
      },
      pin(key) {
        const was = panel.model;
        if (key[0] === "s") {
          // Pinning one source point lets go of the other, where it already is.
          const side = was.pinned.sIn ? "out" : "in";
          session.touch = null;
          void save(modeAudioTimingEdit(basis, saved, geometry, "range-" + side, { startFrame: was.source.in, endFrame: was.source.out }), "sw-" + key);
        } else {
          const end = was.anchor === "start", edit = modeAudioTimingEdit(basis, saved, geometry, end ? "fixed-end" : "fixed");
          if (edit && (end ? edit.timing.timelineOut : edit.timing.timelineIn)) void save(edit, "sw-" + key);
          else pick(end ? "tOut" : "tIn", target => pickedAudioModeEdit(basis, saved, geometry, end ? "fixed-end" : "fixed", end ? "timelineOut" : "timelineIn", target));
        }
      },
      mode() {
        const was = panel.model, mode = was.fixed ? "range-in" : "fixed";
        session.touch = null;
        const edit = modeAudioTimingEdit(basis, saved, geometry, mode);
        if (edit) { void save(edit, "modelink"); return; }
        // A calculated edge can fall in a pause. The writer names the missing words; nothing snaps.
        const lost = ["timelineIn", "timelineOut"].filter(edge => !geometry[edge === "timelineIn" ? "modeTimelineIn" : "modeTimelineOut"]);
        const wanted = mode === "fixed" ? lost.slice(0, 1) : lost;
        const next = known => {
          const edge = wanted.shift();
          if (!edge) { void save(modeAudioTimingEdit(basis, saved, known, mode), "modelink"); return; }
          pick(edge === "timelineIn" ? "tIn" : "tOut", target => {
            const point = pickedAudioWord(basis, edge, target);
            if (!point) return null;
            const found = { ...known, [edge === "timelineIn" ? "modeTimelineIn" : "modeTimelineOut"]: point };
            if (!wanted.length) return modeAudioTimingEdit(basis, saved, found, mode);
            queueMicrotask(() => next(found));
            return undefined;
          });
        };
        next(geometry);
      },
      keep(choice) {
        const { touch } = session;
        const mode = choice === "fixed" ? "fixed" : "range-" + choice;
        const edit = modeAudioTimingEdit(basis, saved, geometry, mode, { startFrame: touch.in, endFrame: touch.out });
        session.touch = null;
        if (edit) void save(edit, "modelink");
        // Keeping the point that is already pinned changes nothing.
        else find("offer")?.remove();
      },
      pick: key => pick(key, target => {
        const edge = key === "tIn" ? "timelineIn" : "timelineOut", was = panel.model;
        const point = pickedAudioWord(basis, edge, target);
        if (!point) return null;
        const word = was.words.findIndex(({ rowId, token }) => rowId === point.anchor.blockId && token.id === point.anchor.tokenId);
        if (!was.fixed && key === "tIn" && was.outWord >= 0 && word > was.outWord) return "Script In has to come before Script Out, " + quoteWord(was.words, was.outWord) + ".";
        if (!was.fixed && key === "tOut" && was.inWord >= 0 && word < was.inWord) return "Script Out has to come after Script In, " + quoteWord(was.words, was.inWord) + ".";
        session.touch = null;
        return scriptAudioTimingEdit(basis, saved, edge, target) ?? pickedAudioModeEdit(basis, saved, geometry,
          was.fixed ? key === "tIn" ? "fixed" : "fixed-end" : was.anchor === "in" ? "range-in" : "range-out", edge, target);
      }),
      fade(key, frames) {
        // Both durations are saved together. The other one keeps its exact value unless it no longer fits.
        const { fades, rate, maxFade } = panel.model;
        const value = name => name === key ? fadeMs(frames, rate)
          : saved.settings[name] !== undefined && saved.settings[name] <= geometry.maxFadeMs ? saved.settings[name]
          : fadeMs(Math.min(fades[name], maxFade), rate);
        void save({ kind: "fades", fadeInMs: value("fadeInMs"), fadeOutMs: value("fadeOutMs") }, key === "fadeInMs" ? "fd-fadeIn" : "fd-fade");
      },
    };
    const pick = (key, choose) => {
      const script = ctx.slots.get("z20Root");
      if (!script || !idle()) return;
      cancelPick(); stopPlayback();
      const button = find("pick-" + key), label = button?.children[0]?.tagName ? button.children[0] : button, was = panel.model;
      button?.setAttribute("aria-pressed", "true");
      if (label) label.textContent = "Picking…";
      cancelPick = pickWord({ document, script, basis, beside: root, side: key === "tIn" ? "In" : "Out", start: key === "tIn" ? was.inWord : was.outWord,
        choose: target => {
          const edit = choose(target);
          if (!edit || typeof edit === "string") return edit;
          queueMicrotask(() => void save(edit, "pick-" + key));
          return undefined;
        },
        done: () => {
          cancelPick = () => {};
          button?.removeAttribute("aria-pressed");
          if (label) label.textContent = "Pick word";
          if (current()) button?.focus?.({ preventScroll: true });
        } });
    };
    if (painted) renew();
    say(hint);
    panel = createTrimPanel({ document, root, body, basis, cue: saved, geometry, ui: session, actions: act, enable, idle });
    root.setAttribute("data-audit-audio-timing", "ready");
    find("loop")?.setAttribute("aria-pressed", String(session.loop));
    if (session.peaks) panel.setPeaks(session.peaks);
    else if (typeof edits.readAudioWaveform === "function") {
      void edits.readAudioWaveform(saved, waves.signal).then(peaks => {
        if (!peaks) return;
        session.peaks = peaks;
        if (body.isConnected) panel.setPeaks(peaks);
      });
    }
    if (session.scroll) body.scrollTop = session.scroll;
    if (session.focus && (!document.activeElement || document.activeElement === document.body)) find(session.focus)?.focus?.({ preventScroll: true });
    session.focus = null;
  };

  // Playback uses the same verified source, level and fades as the build.
  let playing = null;
  const label = (name, value, on) => {
    const button = find(name);
    if (!button) return;
    (button.children[0]?.tagName ? button.children[0] : button).textContent = value;
    button.setAttribute("aria-pressed", String(on));
  };
  stopPlayback = () => {
    const old = playing; playing = null;
    delete root.dataset.youtubePlaying;
    if (!old) return;
    old.abort.abort();
    view.clearInterval(old.timer); view.clearTimeout(old.wait);
    if (old.player) { old.player.pause(); old.player.removeAttribute("src"); old.player.load(); }
    if (old.url) view.URL.revokeObjectURL(old.url);
    session.silent = undefined;
    label("play", "▶ Play", false); label("prange", "Play range", false);
    panel?.drawHead();
  };
  async function playback(scope) {
    const again = playing?.scope === scope;
    stopPlayback(); cancelPick();
    if (again || !view?.Audio) return;
    const { model: now } = panel, { play, sourceFrames, rate, gapStart, gapEnd } = now, range = scope === "range";
    const frames = seconds => Math.floor(seconds * rate.numerator / rate.denominator), seconds = count => count * rate.denominator / rate.numerator;
    if (range) session.playhead = play.in;
    else if (session.playhead >= sourceFrames - 2) session.playhead = 0;
    const run = playing = { scope, abort: new AbortController() }, live = () => playing === run && current();
    root.dataset.youtubePlaying = "true";
    label(range ? "prange" : "play", range ? "■ Stop" : "❚❚ Pause", true);
    session.silent = "Loading…"; panel.drawHead();
    try {
      const blob = await edits.previewAudioRange(saved, run.abort.signal, scope);
      if (!live()) return;
      if (!blob) throw Error("unavailable");
      run.url = view.URL.createObjectURL(blob);
      const player = run.player = new view.Audio(run.url);
      const silence = (text, count, then) => {
        if (!count) return void then();
        session.silent = text; panel.drawHead();
        run.wait = view.setTimeout(() => { if (live()) then(); }, seconds(count) * 1000);
      };
      const failed = () => { if (live()) { stopPlayback(); say("This sound can’t be played here."); } };
      const start = () => {
        session.silent = undefined;
        player.currentTime = range ? 0 : seconds(session.playhead);
        player.play().catch(failed);
      };
      player.addEventListener("error", failed);
      player.addEventListener("ended", () => {
        if (!live()) return;
        if (!range) { session.playhead = sourceFrames; stopPlayback(); return; }
        silence("Silent · uncovered end", gapEnd, () => {
          session.playhead = play.in;
          if (session.loop) silence("Silent · uncovered start", gapStart, start); else stopPlayback();
        });
      });
      run.timer = view.setInterval(() => {
        if (!live() || player.paused) return;
        session.playhead = Math.min(range ? play.out : sourceFrames, (range ? play.in : 0) + frames(player.currentTime));
        panel.drawHead();
      }, 40);
      silence("Silent · uncovered start", range ? gapStart : 0, start);
    } catch { if (live()) { stopPlayback(); say("This sound can’t be played here."); } }
  }

  // Draw the last verified timing at once, inert, then the timing of what is saved now.
  if (session.geometry) {
    const inert = Object.fromEntries(["note", "stop", "play", "loop", "undo", "source", "pin", "mode", "keep", "pick", "fade"].map(name => [name, () => {}]));
    painted = true;
    say(hint);
    const interim = createTrimPanel({ document, root, body, basis, cue: saved, geometry: carriedGeometry(session.geometry, saved),
      ui: { view: session.view, playhead: session.playhead }, actions: inert, enable: control => control, idle: () => false });
    interim.setPeaks(session.peaks ?? null);
    // The canvas has no size until the panel is in the page.
    const shown = body;
    view?.requestAnimationFrame?.(() => { if (body === shown && shown.isConnected) interim.drawView(); });
    // Controls drawn for this interim view are as inert as the lifted ones.
    for (const control of body.querySelectorAll("button, input")) if (!editable.includes(control)) control.disabled = true;
    if (session.scroll) body.scrollTop = session.scroll;
  } else say("Checking verified timing…");
  void edits.readAudioGeometry(saved).catch(() => null).then(async geometry => {
    if (pressed) await pressed;
    if (!current() || pending) return;
    if (completeGeometry(geometry)) { session.geometry = geometry; compose(geometry); return; }
    if (painted) { session.geometry = null; renew(); }
    root.setAttribute("data-audit-audio-timing", "unverified");
    say("Full, Low and Remove work now. Timing and fades need this project’s prepared narration.");
  });
  const title = find("ftitle");
  title?.setAttribute("tabindex", "-1");
  if (first) view?.setTimeout?.(() => { if (current()) title?.focus?.({ preventScroll: true }); }, 0);
  return () => {
    cancelPick(); stopPlayback(); waves.abort();
    // A redraw keeps the writer's place. Closing the panel lets it go.
    if (!edits.audioCueId) sessions.delete(edits);
  };
}
