import { savedMusicBody } from "./z71-music-model.js";
import { createMusicBody } from "./z71-music-body.js";
import { modeAudioTimingEdit, pickedAudioModeEdit, pickedAudioWord, scriptAudioTimingEdit, sourceAudioTimingEdit } from "./z71-audio-placement.js";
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
          body.querySelector('[data-z71-mode-offer]')?.remove();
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
          const script = ctx.slots.get("z20Root");
          const pickWord = (button, label, chooseEdit) => {
            if (!script) return;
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
              const edit = chooseEdit(target);
              // An explicit two-word legacy conversion collects both pins before
              // it submits anything. Undefined means the next pick is open.
              if (edit === undefined) return;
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
          };
          const fixed = Object.keys(saved.timing ?? {}).length === 3 &&
            saved.timing.sourceInFrame !== undefined && saved.timing.sourceOutFrame !== undefined;
          const modeLink = body.querySelector('[data-f="modelink"]');
          const mode = fixed ? "range-in" : "fixed";
          if (modeLink) {
            modeLink.textContent = fixed ? "Back to range" : "Fixed length…";
            const missing = fixed
              ? (geometry.modeTimelineIn ? "timelineOut" : "timelineIn")
              : "timelineIn";
            const needsBoth = fixed && !geometry.modeTimelineIn && !geometry.modeTimelineOut;
            const canPick = script && (fixed
              ? !geometry.modeTimelineIn || !geometry.modeTimelineOut
              : !geometry.modeTimelineIn && !geometry.modeTimelineOut);
            if (modeAudioTimingEdit(basis, saved, geometry, mode) || canPick) {
              enable(modeLink);
              modeLink.addEventListener("click", () => {
                const edit = modeAudioTimingEdit(basis, saved, geometry, mode);
                if (edit) void perform(() => ctx.edits.setAudioSettings(saved, edit));
                else if (needsBoth && canPick) {
                  pickWord(modeLink, "In", target => {
                    const point = pickedAudioWord(basis, "timelineIn", target);
                    if (!point) return null;
                    pickWord(modeLink, "Out", next => pickedAudioModeEdit(basis, saved,
                      { ...geometry, modeTimelineIn: point }, mode, "timelineOut", next));
                    return undefined;
                  });
                } else if (canPick) pickWord(modeLink, missing === "timelineIn" ? "In" : "Out",
                  target => pickedAudioModeEdit(basis, saved, geometry, mode, missing, target));
              });
            }
          }
          const changeSource = (key, next) => {
            const pinned = Object.hasOwn(saved.timing ?? {}, key);
            const edit = sourceAudioTimingEdit(basis, saved, geometry, key, next);
            if (!edit) return;
            if (!fixed && !pinned && saved.timing?.timelineIn && saved.timing?.timelineOut) {
              const source = { startFrame: key === "sourceInFrame" ? next : saved.timing.sourceInFrame,
                endFrame: key === "sourceOutFrame" ? next : saved.timing.sourceOutFrame };
              if (!modeAudioTimingEdit(basis, saved, geometry, "fixed", source)) {
                void perform(() => ctx.edits.setAudioSettings(saved, edit)); return;
              }
              body.querySelector('[data-z71-mode-offer]')?.remove();
              const offer = ctx.document.createElement("div");
              offer.dataset.z71ModeOffer = ""; offer.setAttribute("role", "group");
              offer.setAttribute("aria-label", "Choose audio timing mode");
              for (const [choice, label] of [["fixed", "Make fixed length"], ["range-in", "Keep Source In"], ["range-out", "Keep Source Out"]]) {
                const candidate = modeAudioTimingEdit(basis, saved, geometry, choice, source);
                const option = ctx.document.createElement("button");
                const keepCurrent = choice === (key === "sourceInFrame" ? "range-out" : "range-in");
                option.type = "button";
                option.textContent = choice === "fixed" ? label : label + " · Frame " +
                  (choice === "range-in" ? source.startFrame : source.endFrame);
                option.disabled = !candidate && !keepCurrent;
                option.addEventListener("click", () => {
                  offer.remove();
                  if (candidate) void perform(() => ctx.edits.setAudioSettings(saved, candidate));
                });
                offer.append(option);
              }
              Object.assign(offer.style, { display: "flex", flexWrap: "wrap", gap: "6px", padding: "8px",
                border: "1px solid #695580", borderRadius: "6px", background: "#201a2a" });
              modeLink?.parentElement?.after(offer);
              offer.querySelector("button:not([disabled])")?.focus({ preventScroll: true });
              return;
            }
            void perform(() => ctx.edits.setAudioSettings(saved, edit));
          };
          const preview = root.querySelector('[data-f="prange"]');
          const loop = root.querySelector('[data-f="loop"]');
          const play = root.querySelector('[data-f="play"]');
          const view = ctx.document.defaultView;
          if (preview && loop && play && view?.Audio && view.URL?.createObjectURL && typeof ctx.edits.previewAudioRange === "function") {
            let controller, player, url, looping = false, scope;
            let frame = geometry.sourceRange.startFrame;
            const playhead = root.querySelector('[data-f="phlabel"]');
            const ruler = body.querySelector('[data-f="wf"]');
            const headLine = ctx.document.createElement("span");
            headLine.setAttribute("aria-hidden", "true");
            Object.assign(headLine.style, { position: "absolute", top: "0", bottom: "0", width: "1px",
              background: "currentColor", pointerEvents: "none", zIndex: "2" });
            ruler?.append(headLine);
            const showHead = next => {
              frame = Math.max(0, Math.min(geometry.sourceFrames, next));
              headLine.style.left = `${100 * frame / geometry.sourceFrames}%`;
              if (playhead) {
                playhead.textContent = `Frame ${frame}`;
                playhead.setAttribute("aria-label", `Source playhead frame ${frame}`);
              }
            };
            const updateHead = () => {
              if (player && current()) {
                const start = scope === "range" ? geometry.sourceRange.startFrame : 0;
                const end = scope === "range" ? geometry.sourceRange.endFrame : geometry.sourceFrames;
                showHead(Math.min(end, start + Math.floor(player.currentTime * 1000 / frameMs)));
              }
            };
            stopPreview = () => {
              const old = controller; controller = undefined;
              old?.abort();
              if (player) { player.pause(); player.removeAttribute("src"); player.load(); player = undefined; }
              if (url) { view.URL.revokeObjectURL(url); url = undefined; }
              preview.children[0].textContent = "Play range";
              play.children[0].textContent = "▶ Play";
              for (const button of [preview, play]) button.setAttribute("aria-pressed", "false");
              scope = undefined;
            };
            const wire = (button, action) => {
              if (!button) return;
              enable(button); button.removeAttribute("title");
              button.addEventListener("click", () => { if (current() && !pending) action(); });
            };
            const startPlayback = async nextScope => {
              if (controller && scope === nextScope) { stopPreview(); return; }
              stopPreview(); cancelPick();
              if (nextScope === "source" && frame === geometry.sourceFrames) return;
              scope = nextScope;
              const button = scope === "range" ? preview : play;
              const token = new AbortController(); controller = token;
              const seek = scope === "source" ? frame : 0;
              if (scope === "range") showHead(geometry.sourceRange.startFrame);
              button.children[0].textContent = "Cancel preview"; button.setAttribute("aria-pressed", "true");
              try {
                const blob = await ctx.edits.previewAudioRange(saved, token.signal, nextScope);
                if (controller !== token || !current()) return;
                if (!blob) throw Error("Verified audio preview unavailable");
                url = view.URL.createObjectURL(blob);
                player = new view.Audio(url); player.loop = nextScope === "range" && looping;
                if (seek) player.currentTime = seek * frameMs / 1000;
                player.addEventListener("timeupdate", updateHead, { signal: token.signal });
                player.addEventListener("ended", () => { updateHead(); stopPreview(); }, { signal: token.signal });
                player.addEventListener("error", () => {
                  stopPreview(); if (current() && note) note.textContent = "Verified audio preview unavailable.";
                }, { signal: token.signal });
                await player.play();
                if (controller !== token || !current()) return;
                button.children[0].textContent = nextScope === "range" ? "Stop range" : "■ Stop"; updateHead();
              } catch {
                if (controller === token) {
                  stopPreview(); if (current() && note) note.textContent = "Verified audio preview unavailable.";
                }
              }
            };
            wire(preview, () => void startPlayback("range"));
            wire(play, () => void startPlayback("source"));
            wire(loop, () => {
              looping = !looping; loop.setAttribute("aria-pressed", String(looping));
              if (player) player.loop = scope === "range" && looping;
            });
            const seekTo = next => { stopPreview(); showHead(next); };
            wire(root.querySelector('[data-f="step-back"]'), () => seekTo(frame - 1));
            wire(root.querySelector('[data-f="step-fwd"]'), () => seekTo(frame + 1));
            for (const [edge, short, at] of [["sourceInFrame", "sIn", geometry.sourceRange.startFrame],
              ["sourceOutFrame", "sOut", geometry.sourceRange.endFrame]]) {
              wire(body.querySelector(`[data-f="goto-${short}"]`), () => seekTo(saved.timing?.[edge] ?? at));
              wire(root.querySelector(`[data-f="set-${short === "sIn" ? "in" : "out"}"]`), () => {
                if (sourceAudioTimingEdit(basis, saved, geometry, edge, frame)) changeSource(edge, frame);
                else if (note) note.textContent = "Choose a different valid source frame, or convert legacy timing first.";
              });
            }
            ruler?.addEventListener("pointerdown", event => {
              if (!current() || pending || event.button !== 0 || event.target.closest("[data-handle]")) return;
              const bounds = ruler.getBoundingClientRect();
              if (bounds.width > 0) seekTo(Math.round((event.clientX - bounds.left) * geometry.sourceFrames / bounds.width));
            });
            root.addEventListener("keydown", event => {
              const offer = body.querySelector('[data-z71-mode-offer]');
              if (event.key === "Escape" && offer) {
                event.preventDefault(); event.stopPropagation(); offer.remove(); modeLink?.focus(); return;
              }
              if (!current() || pending || event.altKey || event.ctrlKey || event.metaKey ||
                  event.target.closest("input, textarea, select, [contenteditable], [data-handle]")) return;
              const field = { " ": "play", p: "prange", l: "loop", i: "set-in", o: "set-out",
                ArrowLeft: "step-back", ArrowRight: "step-fwd" }[event.key];
              if (!field || (event.key === " " && event.target.closest("button"))) return;
              const button = root.querySelector(`[data-f="${field}"]`);
              if (button && !button.disabled) { event.preventDefault(); event.stopPropagation(); button.click(); }
            });
            showHead(frame);
          }
          if (script && Object.keys(saved.timing ?? {}).length === 3) {
            for (const [edge, short, label] of [["timelineIn", "tIn", "In"], ["timelineOut", "tOut", "Out"]]) {
              const button = body.querySelector(`[data-f="pick-${short}"]`);
              if (!button) continue;
              enable(button);
              button.addEventListener("click", () => pickWord(button, label, target => scriptAudioTimingEdit(basis, saved, edge, target)));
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
            const change = next => changeSource(key, next);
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
