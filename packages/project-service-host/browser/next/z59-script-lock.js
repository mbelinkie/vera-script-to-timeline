// #2046, from the approved design for issue 2048 (its rules, "Lock"). A Producer
// has the checkbox. An Editor always sees where they stand, so the page does not move when
// the lock goes on. A Researcher or Viewer can never edit, so they see only a lock that is on.
const failed = on => on ? "Couldn’t lock the script. Try again." : "Couldn’t unlock the script. Try again.";

/** What one person reads. `null` leaves the strip out. */
export function scriptLockView(lock) {
  if (!lock) return null;
  if (lock.role === "producer") return { checkbox: true, checked: lock.on };
  if (lock.on) return { strong: "Locked by " + (lock.by ?? "a Producer") + ".", text: " You can read and comment." };
  return lock.role === "editor" ? { text: "You can edit this script." } : null;
}

/** `place` puts the strip above the script: here, below both header rows. */
export function mountScriptLock(frame, edits, place = strip => frame.ownerDocument.getElementById("next-status").before(strip)) {
  const document = frame.ownerDocument;
  const strip = document.createElement("div");
  strip.id = "next-script-lock";
  const words = document.createElement("span");
  words.setAttribute("role", "status");
  const strong = document.createElement("strong"), text = document.createElement("span");
  words.append(strong, text);
  const label = document.createElement("label"), box = document.createElement("input");
  box.type = "checkbox";
  label.append(box, "Lock script for Editors");
  const problem = document.createElement("span");
  problem.setAttribute("role", "alert");
  let changing = false, disposed = false;

  function render() {
    if (disposed) return;
    const lock = edits.state()?.lock, view = scriptLockView(lock);
    frame.toggleAttribute("data-script-locked", !!lock?.on && lock.role === "editor");
    if (!view) { strip.remove(); return; }
    if (view.checkbox) {
      if (!changing) box.checked = view.checked;
      if (label.parentNode !== strip) strip.replaceChildren(label, problem);
    } else {
      if (strong.textContent !== (view.strong ?? "")) strong.textContent = view.strong ?? "";
      if (text.textContent !== view.text) text.textContent = view.text;
      if (words.parentNode !== strip) strip.replaceChildren(words);
    }
    // Below both header rows, which it leaves as they are, and above the script and side panel.
    if (!strip.isConnected) place(strip);
  }
  async function change() {
    // Not `disabled`: that would drop keyboard focus from the box for a moment.
    if (changing) { box.checked = !box.checked; return; }
    const on = box.checked;
    changing = true;
    problem.textContent = "";
    label.setAttribute("aria-busy", "true");
    const done = await edits.setScriptLock(on).catch(() => false);
    changing = false;
    label.removeAttribute("aria-busy");
    if (disposed) return;
    if (!done && !!edits.state()?.lock?.on !== on) problem.textContent = failed(on);
    render();
  }
  box.addEventListener("change", () => { void change(); });
  const unsubscribe = edits.subscribe(render);
  render();
  return () => { disposed = true; unsubscribe(); strip.remove(); frame.removeAttribute("data-script-locked"); };
}
