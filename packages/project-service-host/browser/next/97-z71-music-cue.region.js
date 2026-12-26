import { savedMusicBody } from "./z71-music-model.js";
import { createMusicBody } from "./z71-music-body.js";

// Prepare runs once, but composition reads the current mount's saved receipt.
// Z70 alone owns the floating root, resize and disposal.
export default {
  id: "z71-music-cue",
  styleOrder: 171,
  styles: ["z71-music-body.generated.css"],
  prepare(ctx) {
    ctx.composeZ71Music = (root, cue) => {
      const model = savedMusicBody(ctx.savedProject?.head?.document, cue.id);
      if (!model) return root;
      const body = createMusicBody(ctx.document, ctx.viewport(), model);
      root.children[1].replaceWith(body);
      if (ctx.edits?.writable && !ctx.isolated && ctx.edits.audioCueId === cue.id) {
        const saved = ctx.savedProject.head.document.rowAudioSpans.find(item => item.id === cue.id);
        const controls = ["full", "low"].map(level => [level, body.querySelector('[data-f="lvl-' + level + '"]')]);
        let pending = false;
        for (const [level, button] of controls) {
          button.disabled = false;
          for (const attr of ["disabled", "aria-disabled", "tabindex"]) button.removeAttribute(attr);
          button.addEventListener("click", async () => {
            if (pending || model.level === level) return;
            pending = true;
            for (const [, control] of controls) control.disabled = true;
            try { await ctx.edits.setAudioLevel(saved, level); }
            finally {
              pending = false;
              for (const [, control] of controls) control.disabled = false;
            }
          });
        }
        const note = body.querySelector('[id="z71-fade-note"]');
        if (note) note.textContent = "Full/Low editable · Checking verified timing…";
        const current = () => body.isConnected && ctx.edits.writable && ctx.edits.audioCueId === saved.id;
        void ctx.edits.readAudioGeometry(saved).then(geometry => {
          if (!current()) return;
          if (!geometry) {
            if (note) note.textContent = "Full/Low editable · Verified timing unavailable.";
            return;
          }
          const rate = geometry.frameRate;
          if (!rate?.numerator || !rate.denominator || !Number.isSafeInteger(geometry.maxFadeMs)) return;
          const frameMs = rate.denominator * 1000 / rate.numerator;
          const values = { fadeInMs: model.fadeInMs ?? Math.round(geometry.fadeInFrames * frameMs),
            fadeOutMs: model.fadeOutMs ?? Math.round(geometry.fadeOutFrames * frameMs) };
          if (Object.values(values).some(value => !Number.isSafeInteger(value) || value < 0)) return;
          if (note) note.textContent = `Verified source: ${geometry.sourceDurationMs / 1000} s · Fade limit: ${geometry.maxFadeMs / 1000} s each.`;
          const fadeControls = [];
          const enable = control => {
            control.disabled = false;
            for (const attr of ["disabled", "aria-disabled", "tabindex"]) control.removeAttribute(attr);
            fadeControls.push(control);
          };
          const submit = async (key, value) => {
            if (!current() || pending || !Number.isSafeInteger(value) || value < 0 || value > geometry.maxFadeMs || value === values[key]) return;
            const edit = { kind: "fades", ...values, [key]: value };
            if (edit.fadeInMs > geometry.maxFadeMs || edit.fadeOutMs > geometry.maxFadeMs) return;
            pending = true;
            for (const control of [...fadeControls, ...controls.map(([, button]) => button)]) control.disabled = true;
            try { await ctx.edits.setAudioSettings(saved, edit); }
            finally {
              pending = false;
              for (const control of [...fadeControls, ...controls.map(([, button]) => button)]) control.disabled = false;
            }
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
