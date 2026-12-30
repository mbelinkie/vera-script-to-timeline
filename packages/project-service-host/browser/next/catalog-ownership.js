import { condition } from "./unavailable-control.js";
import { catalogConfirmation } from "./catalog-confirmation.js";
import { catalogUnavailable } from "./catalog-settings-client.js";
import { button, cardTitle, note, unwired } from "./settings-dom.js";

export function mountCatalogOwnership({ h, add, settings, actorId, readOnly, onTransfer }) {
  const client = settings.catalogSettings;
  const open = button(h, "Hand ownership on…", "", { "data-catalog-control": "ownership" });
  const rule = "The owner can’t be removed or demoted. Only the owner can delete it or hand ownership on.";
  const about = note(h, rule);
  const actions = h("div", "ps-actions ps-wrap", null, open);
  const row = add(h("div", "ps-card ps-own", { tabindex: "-1" }, cardTitle(h, "Ownership"), about, actions));
  row.setAttribute("data-audit-catalog-client", String(!!client));
  if (!client) {
    actions.hidden = readOnly;
    unwired(open, false, condition("settings.catalog.ownership.no-client"));
    row.append(note(h, catalogUnavailable));
    return;
  }
  const lifetime = new AbortController(), { signal } = lifetime;
  const status = h("span", "ps-note", { role: "status" });
  const select = h("select", "ps-select", { "aria-label": "Hand ownership on to" });
  actions.prepend(select);
  row.append(status);
  let now, recipients = [], question, saving = false;
  let readNumber = 0;
  const own = () => !readOnly && settings.writable && !settings.archived &&
    now?.project.currentUserRole === "owner" && now.owner.userId === actorId;
  function draw() {
    if (signal.aborted) return;
    actions.hidden = !own();
    select.disabled = open.disabled = saving || !!question || !recipients.length;
  }
  async function read() {
    const [project, members] = await Promise.all([client.project(signal, settings.archived), client.members(signal)]);
    const owners = members.filter(person => person.role === "owner");
    if (owners.length !== 1 || !members.some(person => person.userId === actorId)) throw new Error("Invalid catalog ownership");
    return { project, members, owner: owners[0] };
  }
  function show(current) {
    now = current;
    recipients = current.members.filter(person => person.role === "administrator" && person.userId !== actorId);
    const selected = select.value;
    select.replaceChildren(...(recipients.length ?
      recipients.map(person => h("option", "", { value: person.userId }, person.displayName)) :
      [h("option", "", { value: "" }, "No other Producers")]));
    if (recipients.some(person => person.userId === selected)) select.value = selected;
    about.textContent = own() ? "You own this project. Only you can delete it or hand ownership on, and only to another Producer." +
      (recipients.length ? "" : " Make someone a Producer first.") :
      current.owner.displayName + " owns this project. " + rule;
  }
  function dismiss() {
    question?.remove();
    question = undefined;
    draw();
  }
  async function save(target) {
    if (signal.aborted || !question || !own()) return;
    const previous = now.owner;
    saving = true;
    readNumber += 1;
    question.remove();
    question = undefined;
    now = undefined;
    about.textContent = rule;
    draw();
    status.textContent = "Saving…";
    let receipt = false, failure;
    try {
      await client.transfer(target.userId, previous.version, target.version, signal);
      receipt = true;
    } catch (error) { failure = error; }
    if (signal.aborted) return;
    try {
      const [current] = await Promise.all([read(), onTransfer?.()]);
      if (signal.aborted) return;
      show(current);
      const former = current.members.find(person => person.userId === previous.userId);
      status.textContent = receipt && current.owner.userId === target.userId && current.owner.version > target.version &&
        former?.role === "administrator" && former.version > previous.version ? "Ownership handed on." :
        failure?.status === 409 ? "Membership changed. Check the current members and choose again." :
          failure?.status === 403 ? "The catalog refused the transfer. Check the current owner." :
            "Could not confirm the transfer. Check the current owner.";
    } catch {
      if (signal.aborted) return;
      status.textContent = "Could not verify the current owner. Reopen Project settings to check.";
    } finally {
      saving = false;
      draw();
      if (!signal.aborted && row.ownerDocument.activeElement === row.ownerDocument.body) (actions.hidden || open.disabled ? row : open).focus();
    }
  }
  open.addEventListener("click", () => {
    const target = recipients.find(person => person.userId === select.value);
    if (signal.aborted || !own() || question || !target) return;
    status.textContent = "";
    question = catalogConfirmation(h, row, {
      text: "Make " + target.displayName + " the owner of " + now.project.name +
        "? You stay a Producer. Only the owner can delete the project, hand ownership on, or turn on Open to join.",
      label: "Hand ownership on",
      onCancel() { dismiss(); open.focus(); },
      onConfirm: () => void save(target),
    });
    draw();
  });
  async function load() {
    if (saving || signal.aborted) return;
    const readId = ++readNumber;
    dismiss();
    now = undefined;
    status.textContent = "Reading shared ownership…";
    draw();
    try {
      const current = await read();
      if (signal.aborted || readId !== readNumber) return;
      show(current);
      status.textContent = "";
    } catch {
      if (signal.aborted || readId !== readNumber) return;
      status.textContent = "Could not read shared ownership. Reopen Project settings to retry.";
    } finally { draw(); }
  }
  void load();
  return { release: () => lifetime.abort(), refresh: load };
}
