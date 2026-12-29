import { condition } from "./unavailable-control.js";
import { catalogConfirmation } from "./catalog-confirmation.js";
import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { note, unwired } from "./settings-dom.js";

export function mountCatalogJoinPolicy({ h, add, settings, readOnly }) {
  const client = settings.catalogSettings;
  const field = h("input", "", { type: "checkbox", "data-catalog-control": "join-policy" });
  const scope = "When it’s on, anyone with a VERA account can join as a Researcher.";
  const about = note(h, scope);
  const row = add(h("div", "ps-card", { tabindex: "-1" },
    h("label", "ps-choice ps-title", null, client ? field : unwired(field, readOnly, condition("settings.catalog.join-policy.no-client")), "Open to join"), about));
  row.setAttribute("data-audit-catalog-client", String(!!client));
  if (!client) {
    row.append(note(h, catalogUnavailable));
    return;
  }

  const lifetime = new AbortController(), { signal } = lifetime;
  const status = h("span", "ps-note", { role: "status" });
  row.append(status);
  let project, busy = true, refreshing = false, refused = false, question, pending;
  const open = () => project?.visibility === "open_to_join";
  const editable = () => !readOnly && settings.writable && !settings.archived && project?.kind === "shared" &&
    (project.currentUserRole === "owner" || (open() && catalogProducer(project.currentUserRole)));
  function draw() {
    if (signal.aborted) return;
    field.checked = open();
    field.disabled = busy || refreshing || refused || !!question || !editable();
    about.textContent = project?.kind === "personal" ? "This personal project is private." :
      scope + (project && project.currentUserRole !== "owner" ? " Only the owner can enable this." : "");
  }
  function check(project) {
    if (!(project.kind === "personal" ? project.visibility === "private" :
      project.kind === "shared" && ["invitation_only", "open_to_join"].includes(project.visibility))) {
      throw new Error("Invalid catalog join policy");
    }
    return project;
  }
  async function read() { return check(await client.project(signal, settings.archived)); }
  function dismiss() { question?.remove(); question = undefined; }
  function focus() {
    if (!signal.aborted && row.ownerDocument.activeElement === row.ownerDocument.body) (field.disabled ? row : field).focus();
  }
  async function save(enable) {
    dismiss();
    if (signal.aborted || busy || refreshing || refused || !editable()) return;
    busy = true;
    status.textContent = "Saving…";
    draw();
    const visibility = enable ? "open_to_join" : "invitation_only";
    try {
      const saved = check(await client.patch("/governance", project, {
        action: { type: "set_visibility", visibility, ...(enable && { confirmOpenToJoin: true }) },
      }, signal));
      if (saved.visibility !== visibility || saved.version <= project.version) throw new Error("Unconfirmed join policy");
      project = saved;
      status.textContent = "Saved";
    } catch (error) {
      if (signal.aborted) return;
      refused = error.status === 403;
      status.textContent = refused ? "The catalog refused the change." : "Could not confirm the change. Check the current policy before trying again.";
      try {
        project = await read();
        if (error.status === 409) status.textContent = "The project changed. Check the current policy and choose again.";
      } catch {
        project = undefined;
        status.textContent = "Could not read the shared join policy. Reopen Project settings to retry.";
      }
    } finally {
      busy = false;
      draw();
      focus();
    }
  }
  field.addEventListener("change", () => {
    const enable = field.checked;
    field.checked = open();
    if (signal.aborted || field.disabled || !editable()) return;
    status.textContent = "";
    question = catalogConfirmation(h, row, {
      text: enable ? "Turn on Open to join? Anyone with a VERA account will be able to join " + project.name +
        " as a Researcher. Researchers can read the script, its History and comments, and comment on it. " +
        "Researchers can read and write Research items." : "Close this project to new members?",
      label: "Confirm",
      onCancel() { dismiss(); draw(); field.focus(); },
      onConfirm: () => { pending = save(enable); },
    });
    draw();
  });
  async function load() {
    status.textContent = "Reading shared join policy…";
    draw();
    try { project = await read(); status.textContent = ""; }
    catch {
      project = undefined;
      status.textContent = "Could not read the shared join policy. Reopen Project settings to retry.";
    }
    finally { busy = false; draw(); }
  }
  pending = load();
  return {
    release: () => lifetime.abort(),
    async refresh() {
      const restoreFocus = question?.contains(row.ownerDocument.activeElement);
      dismiss();
      refreshing = true;
      draw();
      // Finish any join-policy request already in flight before reading the new role.
      await pending;
      if (signal.aborted) return;
      await load();
      refreshing = false;
      draw();
      if (restoreFocus) focus();
    },
  };
}
