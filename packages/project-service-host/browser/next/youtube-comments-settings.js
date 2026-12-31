import { createYouTubeCommentsClient } from "./youtube-comments-client.js";

// Personal settings belong to the verified page account, not the project or
// any particular header row. Reopening reads the shared server preference.
export function createYouTubeCommentsSettings({ document, actorId, current, onConfirmed, onDispose = () => {}, request = fetch }) {
  const lifetime = new AbortController();
  let active = null;
  const available = () => !lifetime.signal.aborted && current();
  function close(restore = true) {
    const entry = active;
    if (!entry) return;
    active = null;
    entry.abort.abort();
    entry.dialog.close();
    entry.dialog.remove();
    if (restore && available()) entry.trigger()?.focus({ preventScroll: true });
  }
  function open(trigger) {
    if (!available() || active) return;
    const dialog = document.createElement("dialog");
    dialog.className = "yt-personal-settings";
    dialog.setAttribute("aria-label", "Your settings");
    const heading = document.createElement("h2");
    heading.textContent = "Your settings";
    const subtitle = document.createElement("p");
    subtitle.textContent = "Yours on every project.";
    const label = document.createElement("label");
    label.textContent = "YouTube comments";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.setAttribute("role", "switch");
    toggle.disabled = true;
    label.append(toggle);
    const feedback = document.createElement("p");
    feedback.setAttribute("role", "status");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.hidden = true;
    const done = document.createElement("button");
    done.type = "button";
    done.textContent = "Close";
    done.autofocus = true;
    dialog.append(heading, subtitle, label, feedback, retry, done);
    const abort = new AbortController();
    const entry = active = { dialog, abort, trigger };
    const live = () => active === entry && available() && !abort.signal.aborted;
    const client = createYouTubeCommentsClient({ actorId, supported: true, current: live, request,
      lifetime: AbortSignal.any([lifetime.signal, abort.signal]) });
    let confirmed, busy = false;
    async function update(next) {
      if (!live() || busy) return;
      busy = true;
      const heldFocus = document.activeElement === toggle;
      toggle.disabled = true;
      retry.hidden = true;
      feedback.textContent = next === undefined ? "Loading…" : "Saving…";
      try {
        const value = next === undefined ? await client.read() : await client.set(next);
        if (!live()) return;
        confirmed = value;
        onConfirmed(value);
        feedback.textContent = "";
      } catch {
        if (!live()) return;
        // An uncertain write may have reached the server. Require a new read
        // before another change; do not pretend that either value was saved.
        confirmed = undefined;
        feedback.textContent = "Couldn’t confirm your setting. Try again.";
        retry.hidden = false;
      } finally {
        if (live()) {
          busy = false;
          toggle.checked = confirmed ?? false;
          toggle.disabled = confirmed === undefined;
          if (heldFocus && confirmed !== undefined && (document.activeElement === document.body || document.activeElement === dialog)) toggle.focus({ preventScroll: true });
        }
      }
    }
    toggle.addEventListener("change", () => {
      const next = toggle.checked;
      toggle.checked = confirmed ?? false;
      if (confirmed !== undefined) void update(next);
    });
    retry.addEventListener("click", () => void update());
    done.addEventListener("click", () => close());
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    document.body.append(dialog);
    dialog.showModal();
    void update();
  }
  return { available, open, close, dispose() { if (lifetime.signal.aborted) return; lifetime.abort(); close(false); onDispose(); } };
}
