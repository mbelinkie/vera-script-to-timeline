import { rowLabel } from "../row-model.js";

function button(document, text) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = text;
  return control;
}

/** Choose a kept Research audio range for the existing row-start bed command. */
export function openRowAudioPicker({ root, row, focus, audioProjects, audioChoices, place, newId, canPlace = () => true }) {
  const doc = root.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = "row-music-picker";
  dialog.setAttribute("aria-label", `Add audio bed at the start of “${rowLabel(row)}”`);
  const heading = doc.createElement("h2");
  heading.textContent = "Add audio bed";
  const location = doc.createElement("p");
  location.textContent = `Starting at the beginning of “${rowLabel(row)}”`;
  const choices = doc.createElement("div");
  const status = doc.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading Research audio…";
  const projectSelect = doc.createElement("select");
  projectSelect.setAttribute("aria-label", "Research project");
  projectSelect.hidden = true;
  let loadGeneration = 0;
  const current = () => dialog.isConnected && dialog.open;
  const dispose = () => { dialog.close(); dialog.remove(); };
  const closePicker = () => {
    dispose();
    focus();
  };
  const load = async (projectId) => {
    const generation = ++loadGeneration;
    choices.replaceChildren();
    status.textContent = "Loading Research audio…";
    try {
      let offset = 0;
      do {
        const result = await audioChoices(projectId, offset);
        if (!current() || generation !== loadGeneration) return;
        for (const entry of result.audio) {
          const selection = entry.selection;
          const item = doc.createElement("div");
          const caption = `${selection.title} · ${selection.startMs / 1000}–${selection.endMs / 1000} s`;
          if (entry.status === "candidate" || entry.status === "unassigned") {
            const choose = button(doc, caption);
            choose.addEventListener("click", async () => {
              if (!current() || generation !== loadGeneration || !canPlace()) return;
              const { researchProjectId, itemId, itemVersion, sourceVersion } = selection;
              const intent = { kind: "create_row_audio_span", cueId: newId(),
                rowId: row.id, expectedRowVersion: row.version, selection: { researchProjectId, itemId, itemVersion, sourceVersion } };
              closePicker();
              await place(intent);
            });
            item.append(choose);
          } else {
            item.textContent = `${caption} · ${entry.status === "relink_required" ? "Only a short preview was kept. Add this file to Research again." : "Unavailable"}`;
          }
          choices.append(item);
        }
        offset = result.nextOffset;
      } while (offset !== null);
      status.textContent = choices.childElementCount ? "Choose saved audio." : "No saved audio in this Research project.";
    } catch {
      if (!current() || generation !== loadGeneration) return;
      choices.replaceChildren();
      status.textContent = "Research audio is unavailable in this project editor.";
    }
  };
  projectSelect.addEventListener("change", () => void load(projectSelect.value));
  const cancel = button(doc, "Cancel");
  cancel.addEventListener("click", closePicker);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePicker();
  });
  dialog.append(heading, location, projectSelect, status, choices, cancel);
  root.append(dialog);
  dialog.showModal();
  cancel.focus();
  void (async () => {
    try {
      const result = await audioProjects();
      if (!current()) return;
      for (const project of result.projects) {
        const option = doc.createElement("option");
        option.value = project.id;
        option.textContent = project.name;
        projectSelect.append(option);
      }
      projectSelect.hidden = !result.projects.length;
      if (result.projects.length) await load(projectSelect.value);
      else status.textContent = "Research audio is unavailable in this project editor.";
    } catch {
      if (current()) status.textContent = "Research audio is unavailable in this project editor.";
    }
  })();
  return { dialog, dispose };
}
