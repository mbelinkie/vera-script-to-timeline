// DF-64: active-time clock, independent pointer and keyboard hold reasons.
export function toastClock(kind, now) {
  return { remaining: kind === "refusal" ? null : 6000, started: now, held: false };
}
export function toastDelay(clock, now) {
  if (clock.held || clock.remaining === null) return null;
  return Math.max(0, clock.remaining - Math.max(0, now - clock.started));
}
export function holdToast(clock, now) {
  if (clock.held || clock.remaining === null) return clock;
  return { ...clock, remaining: toastDelay(clock, now), held: true };
}
export function resumeToast(clock, now) {
  if (!clock.held || clock.remaining === null) return clock;
  return { ...clock, remaining: Math.max(1000, clock.remaining), started: now, held: false };
}
export function toastCanUndo(toast, state) {
  return toast?.kind === "action" && Number.isSafeInteger(toast.undoToken) &&
    state?.writable === true && state.undo.length > 0 && toast.undoToken === state.undoEpoch;
}

// One mount owns one clock. Even a callback already dispatched when a timer
// was cancelled cannot close its replacement or expire a held toast.
export function createToastClock({ now = Date.now, schedule = setTimeout, cancel = clearTimeout, expire }) {
  let clock, handle, generation = 0;
  const holds = new Set();
  function stop() {
    generation += 1;
    if (handle !== undefined) cancel(handle);
    handle = undefined;
  }
  function arm() {
    stop();
    if (!clock) return;
    const delay = toastDelay(clock, now());
    if (delay === null) return;
    const own = generation;
    handle = schedule(() => {
      if (own !== generation) return;
      clear();
      expire();
    }, delay);
  }
  function clear() { stop(); clock = undefined; holds.clear(); }
  return {
    show(kind) { clear(); clock = toastClock(kind, now()); arm(); },
    hold(reason, on) {
      if (!clock) return;
      const wasHeld = holds.size > 0;
      if (on) holds.add(reason); else holds.delete(reason);
      if (wasHeld === (holds.size > 0)) return;
      clock = holds.size ? holdToast(clock, now()) : resumeToast(clock, now());
      arm();
    },
    clear,
  };
}
