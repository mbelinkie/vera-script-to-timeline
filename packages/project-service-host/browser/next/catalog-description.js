import { condition } from "./unavailable-control.js";
import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { button, card, cardTitle, note, unwired } from "./settings-dom.js";

export function mountCatalogDescription({ h, add, settings, readOnly, drafts }) {
  const client = settings.catalogSettings;
  const field = h("textarea", "ps-textarea", { rows: "3", maxlength: "2000", "data-catalog-control": "description" });
  const row = add(card(h, "desc",
    h("label", "ps-field ps-field-title", null, cardTitle(h, "Description"), client ? field : unwired(field, readOnly, condition("settings.catalog.description.no-client"))),
    note(h, "A few lines on what the video is for. Shown under the name on the home page.")));
  row.setAttribute("data-audit-catalog-client", String(!!client));
  if (!client) {
    row.append(note(h, catalogUnavailable));
    return;
  }

  const lifetime = new AbortController(), { signal } = lifetime;
  const status = h("span", "ps-note", { role: "status", "aria-live": "polite" });
  const save = button(h, "Save description", " ps-btn-gold");
  const reapply = button(h, "Reapply draft");
  const cancel = button(h, "Cancel");
  const actions = h("div", "ps-actions", null, save, reapply, cancel);
  row.append(actions, status);
  let project, busy = true, refused = false;
  const editable = () => !readOnly && settings.writable && !settings.archived &&
    catalogProducer(project?.currentUserRole);
  const stale = () => drafts.description && project && drafts.description.version !== project.version;
  function showConflict() {
    status.textContent = "The project changed. Current description: " + (project.description || "(empty)") +
      ". Your draft is kept here. Reapply it to make changes to the current version.";
  }
  const draw = () => {
    if (signal.aborted) return;
    field.value = (editable() ? drafts.description?.text : undefined) ?? project?.description ?? "";
    field.disabled = !editable() || busy || refused || !!stale();
    actions.hidden = !editable() || drafts.description === undefined || field.value.trim() === project?.description;
    save.hidden = !!stale();
    save.disabled = field.disabled;
    reapply.hidden = !stale();
    reapply.disabled = busy || refused;
    cancel.disabled = busy;
  };
  async function read() {
    const now = await client.project(signal, settings.archived);
    if (typeof now.description !== "string" || now.description.length > 2000) throw new Error("Invalid project description");
    return now;
  }
  field.addEventListener("input", () => {
    drafts.description ??= { version: project.version };
    drafts.description.text = field.value;
    draw();
  });
  reapply.addEventListener("click", () => {
    if (signal.aborted || reapply.disabled || !editable() || !stale()) return;
    drafts.description = { text: drafts.description.text, version: project.version };
    status.textContent = "";
    draw();
    field.focus();
  });
  cancel.addEventListener("click", () => {
    delete drafts.description;
    if (!refused) status.textContent = "";
    draw();
    (field.disabled ? row : field).focus();
  });
  save.addEventListener("click", async () => {
    if (signal.aborted || save.disabled || !editable() || actions.hidden) return;
    const draft = drafts.description;
    const description = draft.text.trim();
    if (draft.command?.description !== description) {
      draft.command = { description, key: crypto.randomUUID() };
    }
    busy = true;
    status.textContent = "Saving…";
    draw();
    try {
      const saved = await client.patch("/description", draft, { description }, signal, draft.command.key);
      if (signal.aborted) return;
      if (saved.description !== description || saved.version <= draft.version) throw new Error("Unconfirmed description save");
      project = saved;
      delete drafts.description;
      status.textContent = "Saved";
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 409) {
        try {
          project = await read();
          showConflict();
        } catch {
          refused = true;
          status.textContent = "Could not read the current description. Reopen Project settings to retry.";
        }
      } else if (error.status === 403) {
        refused = true;
        status.textContent = "The catalog refused the save. Your draft is kept here.";
      } else {
        status.textContent = "Could not confirm the save. Your draft is kept here.";
      }
    } finally {
      busy = false;
      draw();
      if (!signal.aborted && row.ownerDocument.activeElement === row.ownerDocument.body) (field.disabled ? row : field).focus();
    }
  });
  async function open() {
    status.textContent = "Reading shared description…";
    draw();
    try {
      project = await read();
      if (signal.aborted) return;
      status.textContent = "";
      const draft = drafts.description;
      if (draft?.command?.description === project.description && draft.text.trim() === project.description) {
        delete drafts.description;
        status.textContent = "Saved";
      } else if (editable() && stale()) {
        showConflict();
      }
    } catch {
      status.textContent = "Could not read the shared description. Reopen Project settings to retry.";
    } finally {
      busy = false;
      draw();
    }
  }
  void open();
  return () => lifetime.abort();
}
