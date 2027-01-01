// Archiving and deleting the project from Authoring, and leaving when someone else did (Research #286).
// The VERA catalog owns both, at Research's address on this origin, as it does the project's name.
// Research's apps/web/src/project-closure.ts is the other half and must agree on the note's shape.
import { uuid } from "./setting-controller.js";

const noteKey = "vera:project-left";
const producers = ["owner", "administrator"];

/** Who may do what. The server decides again. */
export const mayClose = (kind, role) => role === "owner" || (kind === "archive" && role === "administrator");

/**
 * actorId: the person verified on this page. Research has its own session and anti-forgery token,
 * so every request first makes sure it is signed in as the same person.
 */
export function createProjectClosure({ projectId, actorId, request = fetch }) {
  async function ask(path, body) {
    const shared = { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) };
    const session = await request("/api/session", { ...shared, method: "GET" });
    const identity = session.ok ? await session.json() : null;
    // Nothing was sent, so nothing can have changed.
    if (!uuid(actorId) || identity?.user?.id !== actorId || typeof identity.csrfToken !== "string") return { status: 401, value: null };
    const response = await request("/api/projects/" + projectId + path, { ...shared, method: body ? "POST" : "GET",
      headers: { "X-VERA-CSRF": identity.csrfToken, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, value: await response.json().catch(() => null) };
  }
  /** The project and this person's place in it now, or "gone" once the catalog says it is closed to them. */
  async function read() {
    const { status, value } = await ask("/my-membership");
    if (status === 403 && value?.error?.code === "project_access_denied") return "gone";
    const { membership, project } = value ?? {};
    if (status !== 200 || project?.id !== projectId || membership?.projectId !== projectId || membership.userId !== actorId ||
        typeof project.name !== "string" || !project.name || !Number.isSafeInteger(project.version) ||
        !["active", "archived"].includes(project.state) || typeof membership.role !== "string") throw new Error("Unavailable");
    return { name: project.name, version: project.version, state: project.state, role: membership.role };
  }
  /**
   * "done", "changed" (the project is not as the page showed it), "refused", "gone" (closed to this
   * person now), "busy" (it gave way, but the same request sent before may still be running) or
   * "unknown". A repeated request gets the first answer again, so an archive counts only once the
   * project shows it.
   */
  async function decide(kind, expectedVersion, idempotencyKey) {
    try {
      const { status, value } = await ask("/state/" + kind, { expectedVersion, idempotencyKey });
      if (status === 409) return value?.error?.code === "project_busy" ? "busy" : "changed";
      if (status === 403) {
        // Research refuses a stranger and a member with too small a role alike.
        const now = await read();
        return now === "gone" ? "gone" : mayClose(kind, now.role) ? "unknown" : "refused";
      }
      if (status !== 200 || value?.id !== projectId) return "unknown";
      if (kind === "delete") return value.state === "closed" ? "done" : "unknown";
      const now = await read();
      return now !== "gone" && now.state === "archived" ? "done" : "changed";
    } catch { return "unknown"; }
  }
  let pending = null;
  function change(kind, expectedVersion, idempotencyKey) {
    const own = pending = { kind, answer: decide(kind, expectedVersion, idempotencyKey) };
    void own.answer.then(() => { if (pending === own) pending = null; });
    return own.answer;
  }
  /** pending: what this page asked for and has no answer to yet. The live connection can hear of it first. */
  return { read, change, get pending() { return pending; } };
}

/** What a page that has to close says, here and then on the project list. staying: the person kept it to copy words. */
export const leavingText = (kind, name, staying = false) => (kind === "archived" ? "“" + name + "” is archived." :
  kind === "deleted" ? "“" + name + "” was deleted." :
    "You can’t open “" + name + "” any more. It was deleted, or you were removed from it.") +
  (staying ? "" : " Opening your projects…");

/**
 * Leave for the project list, which shows the reason once, to this person only. Typed words that were
 * never saved make the browser ask first, as they do for any other way out of the page.
 */
export function leaveForProjects(view, { actorId, kind, name, interrupted = false }) {
  try {
    view.sessionStorage.setItem(noteKey, JSON.stringify({ userId: actorId, kind, name, ...(interrupted && { interrupted }) }));
  } catch { /* Without storage the list opens without the reason. */ }
  view.location.assign("/");
}

const closed = "You no longer have access to this project.";
const words = {
  archive: { title: "Archive this project?", body: "It leaves everyone’s project list. You can restore it at any time.",
    confirm: "Archive", busy: "Archiving…", not: "It wasn’t archived.", refused: "Only Producers can archive a project." },
  delete: { title: "Delete this project?", body: "Everyone loses access, including you. This can’t be undone.",
    confirm: "Delete project", busy: "Deleting…", not: "It wasn’t deleted.", refused: "Only the owner can delete a project." },
};

/**
 * The question over Project settings, worded by the Producer on December 23, 2026. The panel owns the
 * keyboard: it keeps Tab inside `root` and calls cancel() for Escape.
 */
export function createClosureQuestion(h, { kind, closure, onCancel, onDone, canSubmit = () => true, id = () => crypto.randomUUID() }) {
  const text = words[kind], remove = kind === "delete";
  let now = null, busy = false, over = false, sent = null, unclear = false;
  const name = h("strong", "ps-closure-name");
  const field = h("input", "ps-text", { type: "text", "data-closure-name": "1", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  const problemText = h("span"), problem = h("div", "ps-failed", { role: "alert" }, problemText);
  const cancelButton = h("button", "ps-btn ps-btn-tall", { type: "button", "data-closure-cancel": "1" }, "Cancel");
  const confirm = h("button", "ps-btn ps-btn-tall " + (remove ? "ps-btn-danger" : "ps-btn-gold"),
    { type: "button", "data-closure-confirm": "1", disabled: true }, text.confirm);
  const actions = h("div", "ps-actions ps-closure-actions", null, cancelButton, confirm);
  const root = h("div", "ps-dialog ps-closure", { "data-closure": kind, role: "dialog", "aria-modal": "true",
    "aria-labelledby": "ps-closure-title", "aria-describedby": "ps-closure-body", tabindex: "-1" },
  h("h2", "ps-closure-title", { id: "ps-closure-title" }, text.title), h("p", "ps-closure-body", { id: "ps-closure-body" }, text.body),
  remove && h("label", "ps-field", null, h("span", "ps-label", null, "Type the project’s name to delete it: ", name), field), actions);
  const ready = () => canSubmit() && !!now && mayClose(kind, now.role) && (remove ? field.value === now.name : now.state === "active");
  const draw = () => {
    name.textContent = now?.name ?? "";
    field.readOnly = busy;
    confirm.disabled = busy || !ready();
    confirm.textContent = busy ? text.busy : text.confirm;
    if (busy) cancelButton.setAttribute("aria-disabled", "true"); else cancelButton.removeAttribute("aria-disabled");
  };
  const say = message => {
    problemText.textContent = message;
    if (message) root.insertBefore(problem, actions); else problem.remove();
  };
  async function read(failure) {
    let next = null, message = "";
    try {
      next = await closure.read();
      if (next === "gone") { next = null; message = closed; }
      else if (!mayClose(kind, next.role)) message = text.refused;
      else if (!remove && next.state === "archived") message = "This project is already archived.";
    } catch { message = failure; }
    if (over) return;
    now = next;
    if (message) say(message);
    draw();
  }
  async function send() {
    if (busy || over || !ready()) return;
    busy = true;
    // One key per decision: an unclear answer is asked for again with it, which can never do it twice.
    sent ??= { version: now.version, key: id() };
    const title = now.name;
    say(""); draw();
    const outcome = await closure.change(kind, sent.version, sent.key);
    busy = false;
    if (over) return;
    if (outcome === "done") { onDone({ kind: remove ? "deleted" : "archived", name: title }); return; }
    draw();
    cancelButton.focus();
    if (outcome === "busy" && !unclear) { say(text.not + " The project is in use. Try again."); return; }
    if (outcome === "unknown" || outcome === "busy") {
      unclear = true;
      say("VERA didn’t confirm this. The project may or may not be " + kind + "d. Try again to find out.");
      return;
    }
    sent = null;
    unclear = false;
    if (outcome === "gone") { now = null; draw(); say(closed); return; }
    if (outcome === "refused") { say(text.not + " " + text.refused); return; }
    say(text.not + " The project was in use or had just changed. Check it and try again.");
    await read(text.not + " The project couldn’t be read again.");
  }
  const cancel = () => { if (!busy) onCancel(); };
  field.addEventListener("input", draw);
  confirm.addEventListener("click", () => void send());
  cancelButton.addEventListener("click", cancel);
  return { root, scrim: h("div", "ps-scrim", null, root), cancel,
    open() { (remove ? field : cancelButton).focus(); void read("This project couldn’t be read. Cancel and try again."); },
    release() { over = true; } };
}

/** The Archive and Delete cards' buttons: each person sees only what they may use. */
export function mountClosureButton(h, row, { kind, closure, writable, archived = false, ask }) {
  const say = text => h("span", "ps-note", { "data-closure-note": kind }, text);
  const offer = () => {
    const open = h("button", "ps-btn ps-start" + (kind === "delete" ? " ps-btn-danger" : ""),
      { type: "button", "data-closure-open": kind, "aria-haspopup": "dialog" }, kind === "delete" ? "Delete project…" : "Archive project…");
    open.addEventListener("click", () => ask(kind, open));
    row.append(open);
  };
  // Everyone only looks here, the owner too, so the role says nothing about who they are.
  if (archived) {
    row.append(say(kind === "archive" ? "This project is archived. Any Producer can restore it from the project list." :
      "Restore this project before you delete it. Only the owner can delete a project."));
    return;
  }
  if (!writable) { row.append(say(words[kind].refused)); return; }
  if (kind === "archive") { offer(); return; }
  // Authoring knows Producers, not which one is the owner. Ask the catalog before offering this.
  void closure.read().then(now => {
    if (now !== "gone" && producers.includes(now.role) && mayClose(kind, now.role)) offer(); else row.append(say(words[kind].refused));
  }, () => row.append(say("Only the owner can delete a project. VERA couldn’t check whether that’s you, so close settings and open them again.")));
}
