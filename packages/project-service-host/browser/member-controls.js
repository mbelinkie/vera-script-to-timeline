const node = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text, ...props });
const roles = ["producer", "editor", "viewer"];
export const roleName = (role) => role[0].toUpperCase() + role.slice(1);

export const memberCodeNote = "Add an existing member code. A script link grants no access. Research permissions are separate.";
const outcomeFeedback = new Map([
  ["unconfirmed", "Couldn’t confirm the access change. Reopen Members to check."],
  ["different", "The current roster doesn’t show this access change."],
]);

export function createMemberControls({ feedback, changeMember, refresh, classes = {}, runAdd,
  reportAdd = message => { feedback.textContent = message; } }) {
  const form = node("form", "");
  const label = node("label", "Member code");
  const code = node("input", "", { required: true, autocomplete: "off" });
  code.id = "account-member-code"; label.htmlFor = code.id;
  code.pattern = "[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
  const choose = () => {
    const select = node("select", "");
    for (const value of roles) select.append(node("option", roleName(value), { value }));
    return select;
  };
  const selected = choose(); selected.value = "viewer"; selected.setAttribute("aria-label", "New member role");
  const add = node("button", "Add member", { type: "submit" });
  if (classes.form) form.className = classes.form;
  if (classes.input) code.className = classes.input;
  if (classes.select) selected.className = classes.select;
  if (classes.button) add.className = classes.button;
  form.append(label, code, selected, add);

  function roleControls(entry, currentLabel) {
    const select = choose();
    if (currentLabel && !roles.includes(entry.role)) {
      select.append(node("option", currentLabel, { value: entry.role }));
    }
    select.value = entry.role;
    select.setAttribute("aria-label", `Role for ${entry.actorId}`);
    const save = node("button", "Change role", { type: "button" });
    const remove = node("button", "Remove", { type: "button" });
    if (classes.select) select.className = classes.select;
    if (classes.button) save.className = remove.className = classes.button;
    const change = async (nextRole) => {
      save.disabled = remove.disabled = true;
      try {
        const message = outcomeFeedback.get(await changeMember(entry.actorId, nextRole));
        if (message) {
          feedback.textContent = message;
          return;
        }
        feedback.textContent = "Access updated.";
        await refresh?.("change");
      } catch { feedback.textContent = "Access could not be changed. Keep at least one Producer; use a known member code."; }
      finally { save.disabled = remove.disabled = false; }
    };
    save.onclick = () => { void change(select.value); };
    remove.onclick = () => {
      if (window.confirm("Remove this member’s access immediately?")) void change(null);
    };
    return [select, save, remove];
  }

  const setAddPending = pending => { add.disabled = pending; };
  async function submitAdd() {
    try {
      const message = outcomeFeedback.get(await changeMember(code.value.trim(), selected.value));
      if (message) {
        reportAdd(message);
        return;
      }
      code.value = ""; reportAdd("Member added."); await refresh?.("add");
    } catch { reportAdd("Couldn’t add this member. Ask them for their signed-in member code."); }
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (add.disabled) return;
    if (runAdd) return runAdd(submitAdd);
    setAddPending(true);
    try { await submitAdd(); }
    finally { setAddPending(false); }
  };
  return { form, code, roleControls, setAddPending };
}
