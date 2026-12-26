import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { button, card, cardTitle, note, unwired } from "./settings-dom.js";

export function mountCatalogDescription({ h, add, settings, readOnly, drafts }) {
  const client = settings.catalogSettings;
  const field = h("textarea", "ps-textarea", { rows: "3", maxlength: "2000" });
  const row = add(card(h, "desc",
    h("label", "ps-field ps-field-title", null, cardTitle(h, "Description"), client ? field : unwired(field, readOnly)),
    note(h, "A few lines on what the video is for. Shown under the name on the home page.")));
  if (!client) {
    row.append(note(h, catalogUnavailable));
    return;
  }

  const lifetime = new AbortController(), { signal } = lifetime;
  const status = h("span", "ps-note", { role: "status", "aria-live": "polite" });
  const save = button(h, "Save description", " ps-btn-gold");
  const cancel = button(h, "Cancel");
  const actions = h("div", "ps-actions", null, save, cancel);
  row.append(actions, status);
  let project, busy = true, refused = false;
  const editable = () => !readOnly && settings.writable && !settings.archived &&
    catalogProducer(project?.currentUserRole);
  const draw = () => {
    if (signal.aborted) return;
    field.value = (editable() ? drafts.description : undefined) ?? project?.description ?? "";
    field.disabled = !editable() || busy || refused;
    actions.hidden = !editable() || drafts.description === undefined || field.value.trim() === project?.description;
    save.disabled = field.disabled;
    cancel.disabled = busy;
  };
  async function read() {
    const now = await client.project(signal, settings.archived);
    if (typeof now.description !== "string" || now.description.length > 2000) throw new Error("Invalid project description");
    return now;
  }
  field.addEventListener("input", () => {
    drafts.description = field.value;
    draw();
  });
  cancel.addEventListener("click", () => {
    delete drafts.description;
    if (!refused) status.textContent = "";
    draw();
    (field.disabled ? row : field).focus();
  });
  save.addEventListener("click", async () => {
    if (signal.aborted || save.disabled || !editable() || actions.hidden) return;
    const description = field.value.trim();
    busy = true;
    status.textContent = "Saving…";
    draw();
    try {
      const saved = await client.patch("/description", project, { description }, signal);
      if (signal.aborted) return;
      if (saved.description !== description || saved.version <= project.version) throw new Error("Unconfirmed description save");
      project = saved;
      delete drafts.description;
      status.textContent = "Saved";
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 409) {
        try {
          project = await read();
          status.textContent = "The project changed. Current description: " + (project.description || "(empty)") +
            ". Your draft is kept here.";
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
      status.textContent = "";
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
