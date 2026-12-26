import { savedMusicBody } from "./z71-music-model.js";
import { createMusicBody } from "./z71-music-body.js";
import { scriptAudioTimingEdit, sourceAudioTimingEdit } from "./z71-audio-placement.js";
import { readSelection } from "./z51-selection-toolbar.js";

// Prepare runs once, but composition reads the current mount's saved receipt.
// Z70 alone owns the floating root, resize and disposal.
export default {
  id: "z71-music-cue",
  styleOrder: 171,
  styles: ["z71-music-body.generated.css"],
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
        const controls = ["full", "low"].map(level => [level, body.querySelector('[data-f="lvl-' + level + '"]')]);
        const editable = [];
        const enable = control => {
          control.disabled = false;
          for (const attr of ["disabled", "aria-disabled", "tabindex"]) control.removeAttribute(attr);
          editable.push(control);
        };
        let pending = false, cancelPick = () => {}, stopPreview = () => {};
        disposals.set(root, () => { cancelPick(); stopPreview(); });
        const current = () => body.isConnected && ctx.edits.writable && ctx.edits.audioCueId === saved.id;
        const perform = async action => {
          if (!current() || pending) return;
          cancelPick();
          stopPreview();
          pending = true;
          for (const control of editable) control.disabled = true;
          try { await action(); }
          finally {
            pending = false;
            if (current()) for (const control of editable) control.disabled = false;
          }
        };
        for (const [level, button] of controls) {
          enable(button);
          button.addEventListener("click", () => {
            if (model.level !== level) void perform(() => ctx.edits.setAudioLevel(saved, level));
          });
        }
        const note = body.querySelector('[id="z71-fade-note"]');
        if (note) note.textContent = "Full/Low editable · Checking verified timing…";
        void ctx.edits.readAudioGeometry(saved).then(geometry => {
          if (!current() || pending) return;
          if (!geometry) {
            if (note) note.textContent = "Full/Low editable · Verified timing unavailable.";
            return;
          }
          const rate = geometry.frameRate;
          if (!Number.isSafeInteger(rate?.numerator) || rate.numerator <= 0 ||
              !Number.isSafeInteger(rate.denominator) || rate.denominator <= 0 ||
              !Number.isSafeInteger(geometry.maxFadeMs) || geometry.maxFadeMs < 0 ||
              !Number.isSafeInteger(geometry.sourceFrames) || geometry.sourceFrames <= 0 ||
              !Number.isSafeInteger(geometry.sourceDurationMs) || geometry.sourceDurationMs <= 0) return;
          const frameMs = rate.denominator * 1000 / rate.numerator;
          const values = { fadeInMs: model.fadeInMs ?? Math.round(geometry.fadeInFrames * frameMs),
            fadeOutMs: model.fadeOutMs ?? Math.round(geometry.fadeOutFrames * frameMs) };
          if (Object.values(values).some(value => !Number.isSafeInteger(value) || value < 0)) return;
          if (note) note.textContent = `Verified source: ${geometry.sourceDurationMs / 1000} s · Fade limit: ${geometry.maxFadeMs / 1000} s each.`;
          const source = root.querySelector('[data-f="tsrcid"]');
          if (source) source.textContent = `${saved.source.researchClipAudio ? "Logged clip audio" : "Audio file"} · ${geometry.sourceDurationMs / 1000} s verified`;
          for (const [i, duration] of [0, geometry.sourceDurationMs / 2, geometry.sourceDurationMs].entries()) {
            const tick = body.querySelector(`[data-df-node="0.1.3.1.0.${i}.0"]`);
            if (tick) tick.textContent = `${Math.round(duration) / 1000} s`;
          }
          const preview = root.querySelector('[data-f="prange"]');
          const loop = root.querySelector('[data-f="loop"]');
          const view = ctx.document.defaultView;
          if (preview && loop && view?.Audio && view.URL?.createObjectURL && typeof ctx.edits.previewAudioRange === "function") {
            let controller, player, url, looping = false;
            const label = preview.children[0];
            const playhead = root.querySelector('[data-f="phlabel"]');
            const updateHead = () => {
              if (playhead && player && current()) {
                const frame = Math.min(geometry.sourceRange.endFrame, geometry.sourceRange.startFrame + Math.floor(player.currentTime * 1000 / frameMs));
                playhead.textContent = `Frame ${frame}`;
                playhead.setAttribute("aria-label", `Source playhead frame ${frame}`);
              }
            };
            stopPreview = () => {
              const old = controller; controller = undefined;
              old?.abort();
              if (player) { player.pause(); player.removeAttribute("src"); player.load(); player = undefined; }
              if (url) { view.URL.revokeObjectURL(url); url = undefined; }
              label.textContent = "Play range";
              preview.setAttribute("aria-pressed", "false");
              if (playhead) { playhead.textContent = "—"; playhead.setAttribute("aria-label", "Playhead unavailable"); }
            };
            enable(preview); preview.removeAttribute("title");
            enable(loop); loop.removeAttribute("title");
            loop.addEventListener("click", () => {
              if (!current() || pending) return;
              looping = !looping; loop.setAttribute("aria-pressed", String(looping));
              if (player) player.loop = looping;
            });
            preview.addEventListener("click", async () => {
              if (!current() || pending) return;
              if (controller) { stopPreview(); return; }
              cancelPick();
              const token = new AbortController(); controller = token;
              label.textContent = "Cancel preview"; preview.setAttribute("aria-pressed", "true");
              try {
                const blob = await ctx.edits.previewAudioRange(saved, token.signal);
                if (controller !== token || !current()) return;
                if (!blob) throw Error("Verified audio preview unavailable");
                url = view.URL.createObjectURL(blob);
                player = new view.Audio(url); player.loop = looping;
                player.addEventListener("timeupdate", updateHead, { signal: token.signal });
                player.addEventListener("ended", stopPreview, { signal: token.signal });
                player.addEventListener("error", () => {
                  stopPreview(); if (current() && note) note.textContent = "Verified audio preview unavailable.";
                }, { signal: token.signal });
                await player.play();
                if (controller !== token || !current()) return;
                label.textContent = "Stop range"; updateHead();
              } catch {
                if (controller === token) {
                  stopPreview(); if (current() && note) note.textContent = "Verified audio preview unavailable.";
                }
              }
            });
          }
          const script = ctx.slots.get("z20Root");
          if (script && Object.keys(saved.timing ?? {}).length === 3) {
            for (const [edge, short, label] of [["timelineIn", "tIn", "In"], ["timelineOut", "tOut", "Out"]]) {
              const button = body.querySelector(`[data-f="pick-${short}"]`);
              if (!button) continue;
              enable(button);
              button.addEventListener("click", () => {
                if (!current() || pending) return;
                cancelPick();
                const previousNote = note?.textContent;
                const abort = new AbortController();
                cancelPick = () => {
                  abort.abort();
                  button.setAttribute("aria-pressed", "false");
                  if (note) note.textContent = previousNote;
                  cancelPick = () => {};
                };
                button.setAttribute("aria-pressed", "true");
                if (note) note.textContent = `Choose a spoken word for Script ${label}. Escape cancels.`;
                const choose = target => {
                  const edit = scriptAudioTimingEdit(basis, saved, edge, target);
                  if (!edit) {
                    if (note) note.textContent = "Choose a different current spoken word. Escape cancels.";
                    return;
                  }
                  void perform(() => ctx.edits.setAudioSettings(saved, edit));
                };
                script.addEventListener("pointerdown", event => {
                  if (!current() || event.button !== 0 || !event.target?.closest?.("[data-prose]")) return;
                  const range = ctx.document.caretRangeFromPoint?.(event.clientX, event.clientY);
                  if (!range) return;
                  event.preventDefault(); event.stopImmediatePropagation();
                  choose(readSelection(script, { rangeCount: 1, isCollapsed: true, getRangeAt: () => range }, { caret: true })?.target);
                }, { capture: true, signal: abort.signal });
                ctx.document.addEventListener("keydown", event => {
                  if (!current()) { cancelPick(); return; }
                  if (event.key === "Escape") {
                    event.preventDefault(); event.stopImmediatePropagation(); cancelPick(); button.focus();
                  } else if (event.key === "Enter" && script.contains(event.target) && !event.isComposing) {
                    event.preventDefault(); event.stopImmediatePropagation();
                    choose(readSelection(script, ctx.document.getSelection(), { caret: true })?.target);
                  }
                }, { capture: true, signal: abort.signal });
              });
            }
          }
          for (const [key, short, handleKey, delivered] of [["sourceInFrame", "sIn", "hIn", geometry.sourceRange?.startFrame],
            ["sourceOutFrame", "sOut", "hOut", geometry.sourceRange?.endFrame]]) {
            const pinned = Object.hasOwn(saved.timing ?? {}, key);
            const frame = pinned ? saved.timing[key] : delivered;
            if (!Number.isSafeInteger(frame) || frame < 0 || frame > geometry.sourceFrames) continue;
            const button = body.querySelector(`[data-f="sw-${short}"]`);
            const handle = body.querySelector(`[data-f="${handleKey}"]`);
            const point = body.querySelector(`[data-f="pt-${short}"]`);
            if (handle) handle.style.left = `${100 * frame / geometry.sourceFrames}%`;
            const label = `Frame ${frame}${pinned ? " · pinned" : " · calculated"}`;
            if (point && !pinned && model.derived === key) {
              point.children[1].textContent = `Frame ${frame}`;
              point.children[2].children[0].textContent = "Calculated · verified";
              point.setAttribute("aria-label", `Source ${short === "sIn" ? "In" : "Out"}: ${label}`);
            }
            const change = next => {
              const edit = sourceAudioTimingEdit(basis, saved, geometry, key, next);
              if (edit) void perform(() => ctx.edits.setAudioSettings(saved, edit));
            };
            if (!pinned && button && sourceAudioTimingEdit(basis, saved, geometry, key, frame)) {
              enable(button);
              button.addEventListener("click", () => change(frame));
            }
            if (handle && [frame - 1, frame + 1].some(next => sourceAudioTimingEdit(basis, saved, geometry, key, next))) {
              enable(handle);
              handle.setAttribute("aria-label", `Source ${short === "sIn" ? "In" : "Out"}: ${label}. Left or right arrow moves one frame.`);
              handle.addEventListener("keydown", event => {
                if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                change(frame + (event.key === "ArrowLeft" ? -1 : 1));
              });
              let drag;
              const reset = () => { drag = undefined; handle.style.left = `${100 * frame / geometry.sourceFrames}%`; };
              const frameAt = x => Math.max(key === "sourceInFrame" ? 0 : 1,
                Math.min(key === "sourceInFrame" ? geometry.sourceFrames - 1 : geometry.sourceFrames,
                  Math.round(frame + (x - drag.x) * geometry.sourceFrames / drag.width)));
              handle.addEventListener("pointerdown", event => {
                if (!current() || pending || event.button !== 0 || drag) return;
                const width = handle.parentElement.getBoundingClientRect().width;
                if (!(width > 0)) return;
                event.preventDefault(); event.stopPropagation(); cancelPick();
                handle.focus(); handle.setPointerCapture(event.pointerId);
                drag = { id: event.pointerId, x: event.clientX, width };
              });
              handle.addEventListener("pointermove", event => {
                if (drag?.id !== event.pointerId || !current() || pending) return;
                const next = frameAt(event.clientX);
                if (sourceAudioTimingEdit(basis, saved, geometry, key, next)) handle.style.left = `${100 * next / geometry.sourceFrames}%`;
              });
              handle.addEventListener("pointerup", event => {
                if (drag?.id !== event.pointerId) return;
                const next = frameAt(event.clientX);
                reset(); change(next);
              });
              handle.addEventListener("lostpointercapture", reset);
              handle.addEventListener("pointercancel", reset);
            }
          }
          const submit = async (key, value) => {
            if (!current() || pending || !Number.isSafeInteger(value) || value < 0 || value > geometry.maxFadeMs || value === values[key]) return;
            const edit = { kind: "fades", ...values, [key]: value };
            if (edit.fadeInMs > geometry.maxFadeMs || edit.fadeOutMs > geometry.maxFadeMs) return;
            await perform(() => ctx.edits.setAudioSettings(saved, edit));
          };
          for (const [key, field] of [["fadeInMs", "fadeIn"], ["fadeOutMs", "fade"]]) {
            const input = body.querySelector(`[data-f="fd-${field}"]`);
            if (!input) continue;
            input.value = String(values[key] / 1000) + " s";
            enable(input);
            input.addEventListener("change", () => {
              const match = /^\s*(\d+(?:\.\d{1,3})?)\s*s?\s*$/u.exec(input.value);
              const value = match ? Math.round(Number(match[1]) * 1000) : null;
              input.value = String(values[key] / 1000) + " s";
              if (value !== null) void submit(key, value);
            });
            for (const [suffix, direction] of [["dec", -1], ["inc", 1]]) {
              const button = body.querySelector(`[data-f="fd-${field}-${suffix}"]`);
              if (!button) continue;
              enable(button);
              button.addEventListener("click", () => void submit(key, Math.max(0, Math.min(geometry.maxFadeMs, Math.round(values[key] + direction * frameMs)))));
            }
          }
        }).catch(() => {
          if (current() && note) note.textContent = "Full/Low editable · Verified timing unavailable.";
        });
      }
      return root;
    };
  },
  mount() {},
};
