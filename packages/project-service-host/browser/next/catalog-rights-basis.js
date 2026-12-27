import { rightsBasisLabels } from "./catalog-settings-client.js";
import { button, card, cardHead, note, show, unwired } from "./settings-dom.js";

const descriptions = {
  fair_use: "Short excerpts used to research, comment on or criticize.",
  licensed_or_public_domain: "The footage is licensed for this use, or is in the public domain.",
  permission_on_file: "The rights holder gave permission, and it’s kept on file.",
};
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const exportsLabel = count => count === 1 ? "export" : "exports";
const earlierExports = count => count + " earlier " + exportsLabel(count) + (count === 1 ? " keeps " : " keep ");
const saveRefused = "The catalog refused the save.";

export function mountCatalogRightsBasis({ h, add, settings, readOnly }) {
  const client = settings.catalogSettings;
  const chip = h("span", "ps-rights-chip");
  const summary = h("div", "ps-option-text");
  const group = h("div", "ps-stack", { role: "radiogroup", "aria-label": "Rights basis" });
  const question = h("span", "ps-rights-question");
  const confirm = button(h, "Confirm for this project", " ps-btn-gold");
  const cancel = button(h, "Cancel");
  const actions = h("div", "ps-actions", null, client ? confirm : unwired(confirm));
  const editor = h("div", "ps-stack", null, group, actions);
  const change = button(h, "Change basis…", " ps-start");
  const status = h("span", "ps-note", { role: "status" });
  const retry = button(h, "Try again", " ps-start");
  const body = h("div", "ps-stack");
  const row = add(card(h, "rights", cardHead(h, "Rights basis", client && chip),
    note(h, "The project’s one confirmation of the basis for using its footage. A Producer confirms it once, for the whole project.")));
  const fields = Object.entries(rightsBasisLabels).map(([basis, label]) => {
    const input = h("input", "", { type: "radio", name: "ps-rights", value: basis });
    const title = h("span", "ps-option-name", null, label);
    group.append(h("label", "ps-option", null, client ? input : unwired(input),
      h("span", "ps-option-text", null, title, note(h, descriptions[basis]))));
    return { input, title, basis, label };
  });
  if (!client) {
    group.append(actions);
    row.append(readOnly ? note(h, "Only a Producer can change it.") : group);
    return;
  }
  row.append(h("div", "ps-rights-body", null, body, status));

  const lifetime = new AbortController(), { signal } = lifetime;
  const writable = () => !readOnly && settings.writable && !settings.archived;
  let current, choice, changing = false, busy = false, refused = false;
  const ready = () => !signal.aborted && !busy && !refused && writable() && !!current;
  const editing = () => !!current && writable() && !refused && (!current.basis || changing);
  function drawChoice() {
    const basis = current?.basis, label = rightsBasisLabels[basis];
    for (const field of fields) {
      field.input.checked = choice === field.basis;
      field.input.disabled = !ready() || field.basis === basis;
      field.title.textContent = field.label + (field.basis === basis ? " · current" : "");
    }
    confirm.disabled = !ready() || !choice || !editing();
    confirm.textContent = basis ? "Change basis" : "Confirm for this project";
    cancel.disabled = busy;
    show(cancel, changing, actions);
    if (changing) {
      question.textContent = choice ?
        "Change from " + label + " to " + rightsBasisLabels[choice] +
          "? New exports and paid online work run under the new basis. The " + earlierExports(current.exportsCovered) + label + "." :
        "Choose the new basis. The " + earlierExports(current.exportsCovered) + "the basis they ran under.";
      if (!question.parentNode) editor.insertBefore(question, actions);
    } else question.remove();
  }
  function draw() {
    if (signal.aborted) return;
    const basis = current?.basis;
    chip.textContent = current ? (basis ? "Confirmed" : "Not confirmed") : "";
    chip.dataset.state = current?.state ?? "";
    summary.className = basis ? "ps-rights-current" : "ps-rights-unconfirmed";
    summary.replaceChildren(...(basis ? [
      h("strong", "ps-option-name", null, rightsBasisLabels[basis]),
      note(h, "Confirmed by " + current.confirmedBy.displayName + " on " + date.format(new Date(current.confirmedAt)) +
        " · covers " + current.exportsCovered + " " + exportsLabel(current.exportsCovered) + " so far"),
    ] : ["Not confirmed yet."]));
    drawChoice();
    change.disabled = !ready();
    body.replaceChildren(...[
      current && summary,
      current && !writable() && note(h, basis ? "Only a Producer can change it." : "A Producer can confirm it."),
      editing() && editor,
      basis && writable() && !refused && !changing && change,
      !current && !busy && retry,
    ].filter(Boolean));
  }
  function focusControl() {
    if (!signal.aborted && [row, row.ownerDocument.body].includes(row.ownerDocument.activeElement)) {
      const target = change.isConnected && !change.disabled ? change : retry.isConnected ? retry : row;
      target.focus();
    }
  }
  async function load(openChange = false) {
    busy = true;
    status.textContent = "Reading the rights basis…";
    draw();
    try {
      current = await client.rightsBasis(signal);
      changing = openChange && !!current.basis;
      status.textContent = refused ? saveRefused : "";
    } catch {
      current = undefined;
      status.textContent = (refused ? saveRefused + " " : "") + "Couldn’t read the project’s rights basis.";
    } finally {
      busy = false;
      draw();
      if (!signal.aborted && openChange && [row, row.ownerDocument.body].includes(row.ownerDocument.activeElement)) {
        if (editing()) fields.find(({ input }) => !input.disabled)?.input.focus();
        else focusControl();
      }
    }
  }
  for (const { input, basis } of fields) input.addEventListener("change", () => {
    if (!ready() || !editing() || !input.checked || basis === current.basis) return;
    choice = basis;
    drawChoice();
  });
  change.addEventListener("click", () => { if (ready()) void load(true); });
  retry.addEventListener("click", async () => {
    await load();
    focusControl();
  });
  function cancelChange() {
    changing = false;
    choice = undefined;
    draw();
    change.focus();
  }
  cancel.addEventListener("click", cancelChange);
  editor.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !changing || busy) return;
    event.preventDefault();
    event.stopPropagation();
    cancelChange();
  });
  confirm.addEventListener("click", async () => {
    if (!ready() || !editing() || !choice || choice === current.basis) return;
    const before = current;
    busy = true;
    status.textContent = "Saving the rights basis.";
    draw();
    try {
      current = await client.confirmRightsBasis(choice, before, signal);
      status.textContent = "";
    } catch (error) {
      if (signal.aborted) return;
      refused = error?.status === 401 || error?.status === 403;
      try {
        current = await client.rightsBasis(signal);
        status.textContent = refused ? saveRefused :
          error?.status === 409 && current.version !== before.version ?
            (current.confirmedBy?.displayName ?? "Another Producer") + " changed this while you had settings open." :
            error?.status === 409 && current.exportsCovered !== before.exportsCovered ?
              "The export count changed. Review it and confirm the change again." :
              "VERA couldn’t confirm the save.";
      } catch {
        current = undefined;
        status.textContent = (refused ? saveRefused + " " : "") + "Couldn’t read the project’s rights basis.";
      }
    } finally {
      choice = undefined;
      changing = false;
      busy = false;
      draw();
      focusControl();
    }
  });
  void load();
  return () => lifetime.abort();
}
