import { condition } from "./unavailable-control.js";
import { rightsBasisLabels } from "./catalog-settings-client.js";
import { savedTime } from "./setting-controller.js";
import { button, card, cardHead, note, show, unwired } from "./settings-dom.js";

const descriptions = {
  fair_use: "Short excerpts used to research, comment on or criticize.",
  licensed_or_public_domain: "The footage is licensed for this use, or is in the public domain.",
  permission_on_file: "The rights holder gave permission, and it’s kept on file.",
};
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const exportsLabel = count => count === 1 ? "export" : "exports";
const earlierExports = count => count + " earlier " + exportsLabel(count) + (count === 1 ? " keeps " : " keep ");
const saveRefused = "The catalog refused the save.";
const archivedRefusal = "This project is archived or deleted and cannot be changed.";
const saveUnknown = "VERA couldn’t confirm the save. Try again to check the result.";
const readFailed = "Couldn’t read the project’s rights basis.";

export function mountCatalogRightsBasis({ h, add, settings, readOnly, drafts }) {
  const client = settings.catalogSettings;
  const chip = h("span", "ps-rights-chip");
  const summary = h("div", "ps-option-text");
  const group = h("div", "ps-stack", { role: "radiogroup", "aria-label": "Rights basis" });
  const question = h("span", "ps-rights-question");
  const confirm = button(h, "Confirm for this project", " ps-btn-gold");
  const cancel = button(h, "Cancel");
  const actions = h("div", "ps-actions", null, client ? confirm : unwired(confirm, false, condition("settings.catalog.rights-basis.no-client")));
  const editor = h("div", "ps-stack", null, group, actions);
  const change = button(h, "Change basis…", " ps-start");
  const status = h("span", "ps-note", { role: "status" });
  const retry = button(h, "Try again", " ps-start");
  const retryActions = h("div", "ps-actions", null, retry);
  const body = h("div", "ps-stack");
  const row = add(card(h, "rights", cardHead(h, "Rights basis", client && chip),
    note(h, "The project’s one confirmation of the basis for using its footage. A Producer confirms it once, for the whole project.")));
  row.setAttribute("data-audit-catalog-client", String(!!client));
  confirm.setAttribute("data-catalog-control", "rights-basis");
  const fields = Object.entries(rightsBasisLabels).map(([basis, label]) => {
    const input = h("input", "", { type: "radio", name: "ps-rights", value: basis, "data-catalog-control": "rights-basis" });
    const title = h("span", "ps-option-name", null, label);
    group.append(h("label", "ps-option", null, client ? input : unwired(input, false, condition("settings.catalog.rights-basis.no-client")),
      h("span", "ps-option-text", null, title, note(h, descriptions[basis]))));
    return { input, title, basis, label };
  });
  if (!client) {
    group.append(actions);
    row.append(readOnly ? note(h, "Only a Producer can change it.") : group);
    return;
  }
  const content = h("div", "ps-rights-body", null, body, status);
  row.append(content);

  // Keep the submitted command and any refusal when General is left or reopened.
  const recovery = drafts.rightsBasis ??= {};
  const lifetime = new AbortController(), { signal } = lifetime;
  const writable = () => !readOnly && settings.writable && !settings.archived && !recovery.blocked;
  const canChoose = () => !!current && writable() && !recovery.pending;
  const ready = () => !signal.aborted && !busy && canChoose();
  const editing = () => canChoose() && (!current.basis || changing);
  const canRetrySave = () => writable() && !!recovery.pending;
  let current, choice, changing = false, busy = false;
  function showReceipt({ before, receipt }) {
    const savedAt = savedTime(new Date(receipt.confirmedAt));
    const previous = before.basis ?
      " The " + earlierExports(receipt.previousExportsCovered) + rightsBasisLabels[before.basis] + "." : "";
    if (current.version > receipt.version) {
      status.textContent = "Saved " + savedAt + " · " + rightsBasisLabels[current.basis] + " is now in effect." + previous;
    } else if (before.basis) {
      status.textContent = "Saved " + savedAt + " · new exports and paid online work run under " +
        rightsBasisLabels[receipt.basis] + "." + previous;
    } else {
      status.textContent = "Confirmed " + savedAt + " · paid online work and exports can run.";
    }
    recovery.pending = undefined;
  }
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
      current && !writable() && !recovery.blocked && note(h, basis ? "Only a Producer can change it." : "A Producer can confirm it."),
      editing() && editor,
      basis && canChoose() && !changing && change,
    ].filter(Boolean));
    show(retryActions, !busy && (!current || canRetrySave()), content);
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
      const fresh = await client.rightsBasis(signal);
      if (signal.aborted) return;
      current = fresh;
      changing = openChange && !!current.basis;
      if (recovery.pending?.receipt) showReceipt(recovery.pending);
      else status.textContent = recovery.blocked ?? (canRetrySave() ? saveUnknown : "");
    } catch {
      current = undefined;
      const outcome = recovery.blocked ?? (canRetrySave() && !recovery.pending.receipt ? saveUnknown : "");
      status.textContent = outcome ? outcome + " " + readFailed : readFailed;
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
  retry.addEventListener("click", () => {
    if (busy || signal.aborted) return;
    if (canRetrySave() && !recovery.pending.receipt) void save(recovery.pending, true);
    else void load().then(focusControl);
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
  async function save(pending, replay = false) {
    const { before, command } = pending;
    recovery.pending = pending;
    changing = false;
    choice = undefined;
    busy = true;
    status.textContent = "Saving the rights basis.";
    draw();
    try {
      const receipt = await client.confirmRightsBasis(command, signal);
      if (signal.aborted) return;
      pending.receipt = receipt;
      if (replay) await load();
      else {
        current = receipt;
        showReceipt(pending);
      }
    } catch (error) {
      if (signal.aborted) return;
      const refused = error?.status >= 400 && error.status < 500;
      if (refused) recovery.pending = undefined;
      if (error?.status === 409 && error.code === "project_archived") recovery.blocked = archivedRefusal;
      if (error?.status === 401 || error?.status === 403) recovery.blocked = saveRefused;
      const outcome = recovery.blocked ?? (refused ? saveRefused : saveUnknown);
      try {
        current = await client.rightsBasis(signal);
        const conflict = !recovery.blocked && error?.status === 409;
        if (conflict && current.version !== before.version) {
          status.textContent = (current.confirmedBy?.displayName ?? "Another Producer") + " changed this while you had settings open.";
        } else if (conflict && current.exportsCovered !== before.exportsCovered) {
          status.textContent = "The export count changed. Review it and confirm the change again.";
        } else {
          status.textContent = outcome;
        }
      } catch {
        current = undefined;
        status.textContent = outcome + " " + readFailed;
      }
    } finally {
      busy = false;
      draw();
      focusControl();
    }
  }
  confirm.addEventListener("click", () => {
    if (!ready() || !editing() || !choice || choice === current.basis) return;
    void save({ before: current, command: {
      basis: choice, expectedVersion: current.version, expectedExportsCovered: current.exportsCovered,
      idempotencyKey: crypto.randomUUID(),
    } });
  });
  void load();
  return () => lifetime.abort();
}
