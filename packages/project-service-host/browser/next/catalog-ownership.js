import { catalogConfirmation } from "./catalog-confirmation.js";
import { catalogUnavailable } from "./catalog-settings-client.js";
import { button, cardTitle, note, unwired } from "./settings-dom.js";

export function mountCatalogOwnership({ h, add, settings, actorId, readOnly }) {
  const client = settings.catalogSettings;
  const open = button(h, "Hand ownership on…");
  const rule = "The owner can’t be removed or demoted. Only the owner can delete it or hand ownership on.";
  const about = note(h, rule);
  const actions = h("div", "ps-actions", null, open);
  const row = add(h("div", "ps-card ps-own", { tabindex: "-1" }, cardTitle(h, "Ownership"), about, !readOnly && actions));
  if (!client) {
    unwired(open);
    row.append(note(h, catalogUnavailable));
    return;
  }
  if (readOnly) return;

  const lifetime = new AbortController(), { signal } = lifetime;
  const status = h("span", "ps-note", { role: "status" });
  const select = h("select", "ps-select", { "aria-label": "New owner" });
  row.append(select, status);
  let now, recipients = [], question, choosing = false;
  const own = () => settings.writable && !settings.archived && now?.project.currentUserRole === "owner" && now.owner.userId === actorId;
  function draw() {
    if (signal.aborted) return;
    actions.hidden = !own() || choosing || !recipients.length;
    select.hidden = !own() || !choosing || !!question;
    select.replaceChildren(h("option", "", { value: "" }, "Choose a Producer"),
      ...recipients.map(person => h("option", "", { value: person.userId }, person.displayName)));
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
    about.textContent = own() ? "You own this project. Only you can delete it or hand ownership on, and only to another Producer." +
      (recipients.length ? "" : " Make someone a Producer first.") :
      current.owner.displayName + " owns this project. Only the owner can delete it or hand ownership on.";
  }
  function dismiss() {
    question?.remove();
    question = undefined;
    choosing = false;
    draw();
  }
  async function save(target) {
    if (signal.aborted || !question || !own()) return;
    const previous = now.owner;
    question.remove();
    question = undefined;
    choosing = false;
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
      const current = await read();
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
      draw();
      if (!signal.aborted && row.ownerDocument.activeElement === row.ownerDocument.body) (actions.hidden ? row : open).focus();
    }
  }
  open.addEventListener("click", () => {
    if (signal.aborted || !own()) return;
    choosing = true;
    status.textContent = "";
    draw();
    select.focus();
  });
  select.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
    dismiss();
    open.focus();
  });
  select.addEventListener("change", () => {
    const target = recipients.find(person => person.userId === select.value);
    if (signal.aborted || !own() || !choosing || question || !target) return;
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
    status.textContent = "Reading shared ownership…";
    draw();
    try {
      const current = await read();
      if (signal.aborted) return;
      show(current);
      status.textContent = "";
    } catch {
      status.textContent = "Could not read shared ownership. Reopen Project settings to retry.";
    } finally { draw(); }
  }
  void load();
  return () => lifetime.abort();
}
