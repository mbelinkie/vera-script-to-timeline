import { keepFocus, show, button } from "./settings-dom.js";
import { catalogProducer } from "./catalog-settings-client.js";

const paidServicesPath = "/paid-services";
const paidVersion = value => Number.isInteger(value) && value >= 0 && value <= 2147483647;
const validMicros = value => value === null || Number.isSafeInteger(value) && value >= 0;
const pendingSaves = new WeakMap();

async function waitForSaves(client) {
  const saves = pendingSaves.get(client);
  if (saves?.size) await Promise.allSettled(saves);
}

// The three cards share a response. A reopened panel reads it after any saves
// submitted by the previous mount have settled.
export function catalogPaidServicesReader(client) {
  let pending;
  return request => pending ??= (async () => {
    await waitForSaves(client);
    return request(paidServicesPath);
  })().finally(() => { pending = undefined; });
}

function mountCatalogControl({ h, settings, readOnly }, row, { read, write, valueKey, draw }) {
  const client = settings.catalogSettings;
  const lifetime = new AbortController(), { signal } = lifetime;
  // A submitted save belongs to the project. Closing the card only cancels reads.
  const request = (path, method, body) => client.settings(path, method ? undefined : signal, method, body);
  const status = h("span", "ps-note", { role: "status" });
  row.append(status);
  const focus = keepFocus(row);
  let current, busy = true, refused = false;
  const editable = () => !signal.aborted && !busy && !refused && !readOnly &&
    settings.writable && !settings.archived && current?.canEdit === true;

  function render() {
    if (signal.aborted) return;
    focus.before();
    draw(current, editable());
    focus.after(busy);
  }
  async function load(message) {
    try {
      current = await read(request, signal);
      status.textContent = message;
    } catch {
      current = undefined;
      status.textContent = "Could not read the shared setting. Reopen Project settings to retry.";
    }
  }
  async function save(value, confirmed = () => {}) {
    if (!editable()) return;
    if (current[valueKey] === value) { confirmed(); render(); return; }
    busy = true;
    status.textContent = "Saving…";
    render();
    let saves = pendingSaves.get(client);
    if (!saves) pendingSaves.set(client, saves = new Set());
    const submitted = write(request, current.version, value).finally(() => { saves.delete(submitted); });
    saves.add(submitted);
    try {
      const saved = await submitted;
      if (saved.version !== current.version + 1 || saved[valueKey] !== value) throw new Error("Unconfirmed setting");
      current = saved;
      confirmed();
      status.textContent = "Saved";
    } catch (error) {
      if (signal.aborted) return;
      refused = error.status === 403;
      await load(refused ? "The catalog refused the change." : error.status === 409 ?
        "This setting changed. Check the current value and choose again." :
        "Could not confirm the change. Check the current value before trying again.");
    } finally {
      busy = false;
      render();
    }
  }
  status.textContent = "Reading shared setting…";
  render();
  void load("").finally(() => { busy = false; render(); });
  return { save, editable, render, invalid(message) { status.textContent = message; }, release: () => lifetime.abort() };
}

function monthlyLimit(value) {
  if (value?.currency !== "USD" || !paidVersion(value.version) || !validMicros(value.limitMicros) ||
      typeof value.canEdit !== "boolean") throw new Error("Invalid monthly limit");
  return value;
}

function dollars(micros) {
  const digits = String(micros).padStart(7, "0");
  return digits.slice(0, -6) + "." + digits.slice(-6).replace(/0{1,4}$/u, "");
}

function parseDollars(text) {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/u.exec(text.trim());
  if (!match) return undefined;
  // Join the whole and fractional digits before conversion to keep exact USD micros.
  const micros = Number(match[1] + (match[2] ?? "").padEnd(6, "0"));
  return validMicros(micros) ? micros : undefined;
}

export function mountCatalogMonthlyLimit(context, row, { capped, uncapped, amount, summary, readServices }) {
  const { drafts, h } = context;
  const save = button(h, "Save limit", " ps-btn-small");
  const cancel = button(h, "Cancel", " ps-btn-small");
  const actions = h("div", "ps-actions", null, save, cancel);
  const control = mountCatalogControl(context, row, {
    valueKey: "limitMicros",
    async read(request) {
      const settings = await readServices(request);
      return monthlyLimit(settings?.monthlyLimit);
    },
    async write(request, expectedVersion, limitMicros) {
      return monthlyLimit(await request("/paid-service-limit", "PUT", { limitMicros, expectedVersion }));
    },
    draw(current, editable) {
      const savedCap = current?.limitMicros != null;
      const draft = editable ? drafts.monthlyLimit?.text : undefined;
      const editingCap = draft !== undefined;
      capped.checked = savedCap || editingCap;
      uncapped.checked = !!current && !capped.checked;
      capped.disabled = uncapped.disabled = !editable;
      amount.disabled = !editable || !capped.checked;
      amount.value = draft ?? (savedCap ? dollars(current.limitMicros) : "");
      summary.textContent = !current ? "" : savedCap ?
        "The monthly limit is $" + dollars(current.limitMicros) + "." : "No monthly limit is set.";
      show(actions, editingCap, row);
    },
  });
  capped.addEventListener("change", () => {
    if (!control.editable()) return;
    drafts.monthlyLimit = { text: amount.value };
    control.invalid("");
    control.render();
    amount.focus();
  });
  uncapped.addEventListener("change", () => {
    if (!control.editable()) return;
    delete drafts.monthlyLimit;
    control.invalid("");
    void control.save(null);
  });
  amount.addEventListener("input", () => {
    if (!control.editable()) return;
    drafts.monthlyLimit = { text: amount.value };
    control.invalid("");
    show(actions, true, row);
  });
  function commit() {
    const draft = drafts.monthlyLimit;
    if (!control.editable() || !draft) return;
    const micros = parseDollars(draft.text);
    if (micros === undefined) {
      control.invalid("Enter a non-negative dollar amount with up to six decimal places.");
      return;
    }
    void control.save(micros, () => {
      if (drafts.monthlyLimit === draft) delete drafts.monthlyLimit;
    });
  }
  save.addEventListener("click", commit);
  cancel.addEventListener("click", () => {
    delete drafts.monthlyLimit;
    control.invalid("");
    control.render();
    (amount.disabled ? capped : amount).focus();
  });
  amount.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
  });
  return keep => {
    if (!keep) delete drafts.monthlyLimit;
    control.release();
  };
}

const servicePolicies = {
  off: ["Off", "This project does not allow this paid service."],
  approval_required: ["Approval required", "Job approvals are unavailable, so nobody can start this paid service under this policy."],
  producers: ["Producers", "Producers can start jobs after seeing the estimate."],
  producers_and_editors: ["Producers and Editors", "Producers and Editors can start jobs after seeing the estimate."],
  everyone_except_viewers: ["Everyone except Viewers", "Everyone except Viewers can start jobs after seeing the estimate."],
};

export function mountCatalogServicePolicy(context, row, { service, field, meaning, readServices }) {
  const { h } = context;
  field.replaceChildren(...Object.entries(servicePolicies).map(([value, [label]]) => h("option", "", { value }, label)));
  function check(entry, canEdit) {
    if (entry?.service !== service || !paidVersion(entry.version) || !Object.hasOwn(servicePolicies, entry.policy) ||
        typeof canEdit !== "boolean") throw new Error("Invalid paid service policy");
    return { policy: entry.policy, version: entry.version, canEdit };
  }
  const control = mountCatalogControl(context, row, {
    valueKey: "policy",
    async read(request) {
      const settings = await readServices(request);
      return check(settings?.services?.find(entry => entry?.service === service), settings?.canEdit);
    },
    async write(request, expectedVersion, policy) {
      const saved = await request(paidServicesPath + "/" + service, "PUT", { policy, expectedVersion });
      return check(saved, true);
    },
    draw(current, editable) {
      field.value = current?.policy ?? "";
      field.disabled = !editable;
      meaning.textContent = current ? servicePolicies[current.policy][1] : "";
    },
  });
  field.addEventListener("change", () => {
    if (Object.hasOwn(servicePolicies, field.value)) void control.save(field.value);
  });
  return control.release;
}

const sourceCaptionsPath = "/settings/source-captions";

function sourceCaptions(value) {
  if (typeof value?.preferred !== "boolean" || !Number.isSafeInteger(value.version) || value.version < 1) {
    throw new Error("Invalid source captions preference");
  }
  return { preferred: value.preferred, version: value.version };
}

export function mountCatalogSourceCaptions(context, row, field) {
  const { settings, readOnly } = context;
  const client = settings.catalogSettings;
  const control = mountCatalogControl(context, row, {
    valueKey: "preferred",
    async read(request, signal) {
      await waitForSaves(client);
      const [value, project] = await Promise.all([
        request(sourceCaptionsPath),
        readOnly ? null : client.project(signal, settings.archived),
      ]);
      return { ...sourceCaptions(value), canEdit: catalogProducer(project?.currentUserRole) };
    },
    async write(request, expectedVersion, preferred) {
      const receipt = sourceCaptions(await request(sourceCaptionsPath, "PATCH", {
        preferred, expectedVersion, idempotencyKey: crypto.randomUUID(),
      }));
      if (receipt.version !== expectedVersion + 1 || receipt.preferred !== preferred) {
        throw new Error("Unconfirmed source captions preference");
      }
      // Research can return a receipt for an earlier commit. Read today's value.
      const current = sourceCaptions(await request(sourceCaptionsPath));
      if (current.version > receipt.version) throw Object.assign(new Error("Newer captions preference"), { status: 409 });
      return { ...current, canEdit: true };
    },
    draw(current, editable) {
      field.checked = current?.preferred === true;
      field.disabled = !editable;
    },
  });
  field.addEventListener("change", () => { void control.save(field.checked); });
  return control.release;
}
