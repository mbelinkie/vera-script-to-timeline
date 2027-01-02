// #2046 / #2613: the Producer has the checkbox; other roles see a lock only while locked.
// On the rebuilt screen, the control lives in the existing second header row.
const failed = on => on ? "Couldn’t lock the script. Try again." : "Couldn’t unlock the script. Try again.";

/** What one person reads. `null` leaves the strip out. */
export function scriptLockView(lock) {
  if (!lock) return null;
  if (lock.role === "producer") return { checkbox: true, checked: lock.on };
  if (lock.on) return { strong: "Locked by " + (lock.by ?? "a Producer") + ".", text: " You can read and comment." };
  return null;
}

// The header's templates can be rebuilt independently of the persistent live lock subscription.
const headerLocks = new WeakMap();
export function scriptLockHeaderWillRedraw(host) { headerLocks.get(host)?.before(); }
export function scriptLockHeaderDidRedraw(host) { headerLocks.get(host)?.after(); }

/** A custom placement is still used by the classic editor. */
export function mountScriptLock(frame, edits, place) {
  const document = frame.ownerDocument;
  const compact = !place;
  const header = compact ? frame.querySelector("#next-z11-row2") : null;
  const put = place ?? (node => {
    const row = header?.querySelector("[data-topline2]");
    if (!row) return;
    const tabs = row.querySelector("[data-r33side]");
    row.insertBefore(node, tabs?.parentNode === row ? tabs : null);
  });
  const strip = document.createElement("div");
  strip.id = "next-script-lock";
  const words = document.createElement("span");
  words.setAttribute("role", "status");
  const strong = document.createElement("strong"), text = document.createElement("span");
  words.append(strong, text);
  if (compact) {
    strip.setAttribute("data-compact-lock", "");
    words.tabIndex = 0;
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "🔒";
    words.prepend(icon);
  }
  const label = document.createElement("label"), box = document.createElement("input");
  box.type = "checkbox";
  label.append(box);
  if (compact) {
    box.setAttribute("aria-label", "Lock script for Editors");
    box.title = label.title = "Lock script for Editors";
  } else label.append("Lock script for Editors");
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
      if (compact) words.title = (view.strong ?? "") + view.text;
      if (words.parentNode !== strip) strip.replaceChildren(words);
    }
    if (!strip.isConnected) put(strip);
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
  let restoreFocus = null;
  if (header) headerLocks.set(header, {
    before() {
      if (strip.isConnected) restoreFocus = strip.contains(document.activeElement) ? document.activeElement : null;
    },
    after() {
      render();
      if (restoreFocus?.isConnected && document.activeElement === document.body) restoreFocus.focus({ preventScroll: true });
      restoreFocus = null;
    },
  });
  const unsubscribe = edits.subscribe(render);
  render();
  return () => { disposed = true; unsubscribe(); if (header) headerLocks.delete(header); strip.remove(); frame.removeAttribute("data-script-locked"); };
}
