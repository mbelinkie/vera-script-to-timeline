// Frame-only counterpart of the built-in EV24 Quote Box panel animation.
// The range is half-open, and all animation durations are Fusion/project frames.
export const DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE = Object.freeze({ blur: 0.015, darken: 0.4 });
/** @param {number} n */
const clamp = n => Math.max(0, Math.min(1, n));
/** @param {number} n */
const easeOut = n => 1 - (1 - clamp(n)) ** 3;

/** Frame-only part envelope. The last visible frame is endFrame - 1.
 * @param {number} t frames since first frame
 * @param {number} u frames until last frame
 * @param {number} start
 * @param {number} length
 * @param {number} outStart
 * @param {number} outLength
 */
export function graphicPartProgress(t, u, start, length, outStart, outLength) {
  return Math.min(easeOut((t - start) / length), easeOut((u - outStart) / outLength));
}

/** @param {number} t @param {number} u */
export function quotePanelProgress(t, u) { return graphicPartProgress(t, u, 2, 12, 0, 9); }

/** @typedef {import("./graphic-background-effect.d.ts").GraphicBackgroundRange} GraphicBackgroundRange */
/** @typedef {GraphicBackgroundRange & { backgroundEffect: import("./graphic-background-effect.d.ts").GraphicBackgroundEffect }} EnabledRange */

/**
 * Connected enabled ranges share one envelope: no fade at an internal seam.
 * At an overlap, take the stronger amount of each channel, never sum them.
 * @param {number} frame
 * @param {readonly GraphicBackgroundRange[]} graphics
 * @param {{ numerator: number, denominator: number }} rate
 */
export function graphicBackgroundAt(frame, graphics, rate) {
  const fps = rate.numerator / rate.denominator;
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frame)) return { blur: 0, darken: 0 };
  const ranges = graphics.filter(
    /** @returns {g is EnabledRange} */
    g => !!g.backgroundEffect?.enabled && g.endFrame > g.startFrame)
    .slice().sort((a, b) => a.startFrame - b.startFrame);
  let start = 0, end = 0;
  /** @type {EnabledRange[]} */
  let group = [];
  function sample() {
    if (frame < start || frame >= end) return null;
    const strength = quotePanelProgress(frame - start, end - 1 - frame);
    const active = group.filter(g => g.startFrame <= frame && frame < g.endFrame);
    return {
      blur: strength * Math.max(0, ...active.map(g => g.backgroundEffect.blur)),
      darken: strength * Math.max(0, ...active.map(g => g.backgroundEffect.darken)),
    };
  }
  for (const graphic of ranges) {
    if (group.length && graphic.startFrame > end) {
      const result = sample();
      if (result) return result;
      group = [];
    }
    if (!group.length) { start = graphic.startFrame; end = graphic.endFrame; }
    else end = Math.max(end, graphic.endFrame);
    group.push(graphic);
  }
  return sample() ?? { blur: 0, darken: 0 };
}
