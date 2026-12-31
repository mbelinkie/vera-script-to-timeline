import { condition } from "./unavailable-control.js";
import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { button, cardTitle, note, unwired } from "./settings-dom.js";

const languages = new Map([
  ["mul", "Any language"], ["en", "English"], ["es", "Spanish"], ["fr", "French"], ["pt", "Portuguese"], ["de", "German"],
]);
const normalize = phrase => phrase.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
const pendingWrites = new WeakMap();
const refreshRefusals = new Set(["keyword_exists", "phrase_owned", "keyword_limit", "stale_change"]);
const changedElsewhere = "Another Producer changed this keyword while you had it open. Save again to keep what you typed.";
// The keyword's own name is a phrase too. It is never listed, because it always matches.
const isName = (alias, keyword) => alias.language === "mul" && alias.normalizedPhrase === normalize(keyword.label);
// Only a keyword the server versions can be changed.
const changeable = keyword => Number.isSafeInteger(keyword.version) && keyword.version > 0;
const lostPermission = error => [401, 403].includes(error.status);

function say(at, message) {
  at.textContent = message;
  at.hidden = !message;
}

const duplicateLabel = label => `“${label}” is already a keyword.`;

function ownedPhrase(phrase, label, owner, detailed) {
  const conflict = `“${phrase}” already matches under the keyword “${label}”`;
  if (!detailed) return conflict + ".";
  return conflict + (owner?.enabled === false ? ", which is disabled. Restore that keyword or choose another phrase." :
    ". A phrase can belong to only one keyword.");
}

function refusalMessage(error, fields, detailed, keywords, refreshed) {
  const { code, current, message } = error.refusal ?? {};
  if (code === "stale_change") return changedElsewhere;
  if (code === "keyword_exists" && typeof current?.label === "string") return duplicateLabel(current.label);
  if (code === "phrase_owned" && typeof current?.label === "string" && typeof current.phrase === "string") {
    const owner = keywords.find(keyword => keyword.id === current.keywordId);
    return ownedPhrase(current.phrase, current.label, owner, detailed);
  }
  if (code === "keyword_limit") {
    if (refreshed) {
      const duplicate = keywords.find(keyword => normalize(keyword.label) === normalize(fields.label));
      if (duplicate) return duplicateLabel(duplicate.label);
      for (const { phrase } of [{ phrase: fields.label }, ...(fields.aliases ?? [])]) {
        const normalized = normalize(phrase);
        for (const owner of keywords) {
          const alias = owner.aliases.find(alias => alias.normalizedPhrase === normalized);
          if (alias) return ownedPhrase(alias.phrase, owner.label, owner, detailed);
        }
      }
    }
    if (typeof message === "string" && message) return message;
  }
  return error.status >= 400 && error.status < 500 ? error.message : catalogUnavailable;
}

function countText({ enabled, matchCount, sourceCount }, updating) {
  if (!Number.isSafeInteger(matchCount) || !Number.isSafeInteger(sourceCount)) return "";
  if (!enabled) return "Not marked while disabled";
  if (updating) return matchCount + " · updating";
  return matchCount ? matchCount + " in " + sourceCount + (sourceCount === 1 ? " source" : " sources") : "No matches";
}

function keywordItem(h, keyword, updating, action, form) {
  const aliases = keyword.aliases.filter(alias => !isName(alias, keyword));
  const phrases = aliases.map(({ phrase, language, enabled }) => phrase +
    (language === "mul" ? "" : ` (${languages.get(language) ?? language})`) + (enabled ? "" : " · disabled"));
  const count = countText(keyword, updating);
  return h("li", "ps-kw-item", { "data-kw-row": keyword.id }, h("div", "ps-kw-words", null,
    h("span", "ps-kw-name" + (keyword.enabled ? " ps-bright" : " ps-muted"), null, keyword.label,
      !keyword.enabled && h("span", "ps-kw-off", null, "Disabled")),
    phrases.length > 0 && note(h, "Also matches: " + phrases.join(" · ")),
    keyword.description && note(h, keyword.description, " ps-light")),
  (count || action) && h("div", "ps-actions ps-wrap ps-kw-side", null, count && h("span", "ps-kw-count", null, count), action), form);
}

/** keyword: the saved one to edit, or undefined for a new one. */
function createDetails(h, { initialLabel, keyword, submit, cancel, disable, invalidateDraft }) {
  // The saved phrases this form was drawn from. Every one goes back with a save, at the version last read.
  let original = keyword;
  const label = h("input", "ps-text", { type: "text", maxlength: "120" });
  label.value = initialLabel ?? keyword.label;
  const description = h("textarea", "ps-textarea", { rows: "2", maxlength: "1000" });
  description.value = keyword?.description ?? "";
  const phraseRows = h("div", "ps-kw-phrases");
  const addPhrase = button(h, "+ Add phrase", " ps-start");
  const cancelButton = button(h, "Cancel");
  const disableButton = button(h, "Disable keyword");
  disableButton.addEventListener("click", () => disable(original));
  const saved = new WeakMap();
  const error = h("span", "ps-kw-error", { role: "alert", hidden: true });
  const form = h("form", "ps-kw-form", { role: "group", "aria-label": keyword ? "Edit “" + keyword.label + "”" : "New keyword" },
    cardTitle(h, keyword ? "Edit “" + keyword.label + "”" : "New keyword"),
    h("label", "ps-field", null, h("span", "ps-label", null, "Keyword"), label),
    h("label", "ps-field", null, h("span", "ps-label", null, "Description · optional"), description),
    h("div", "ps-kw-phrases", { role: "group", "aria-label": "Also matches" },
      h("span", "ps-label", null, "Also matches · optional"),
      note(h, "The keyword itself always matches. Add other spellings, plurals or the same idea in another language."),
      phraseRows, addPhrase),
    error, h("div", "ps-actions ps-wrap", null, button(h, keyword ? "Save keyword" : "Add keyword", " ps-btn-gold", { type: "submit" }), cancelButton,
      keyword && h("span", "ps-kw-space"), keyword && disableButton));

  function namePhrases() {
    [...phraseRows.children].forEach((row, index) => {
      const [phrase, language, remove] = row.children;
      phrase.setAttribute("aria-label", `Phrase ${index + 1}`);
      language.setAttribute("aria-label", `Language for phrase ${index + 1}`);
      const alias = saved.get(row);
      remove.textContent = !alias ? "Remove" : alias.enabled ? "Disable" : "Restore";
      remove.setAttribute("aria-label", `${remove.textContent} phrase ${phrase.value || index + 1}`);
      if (alias && !alias.enabled) phrase.disabled = language.disabled = true;
    });
    addPhrase.disabled = [...phraseRows.children].filter(row => !saved.has(row)).length >= 20;
  }

  function changed() { invalidateDraft(); say(error, ""); }

  function addRow(alias) {
    const phrase = h("input", "ps-text ps-grow", { type: "text", maxlength: "160" });
    const language = h("select", "ps-select", null, [...languages].map(([value, name]) => h("option", "", { value }, name)));
    if (alias && !languages.has(alias.language)) language.append(h("option", "", { value: alias.language }, alias.language));
    language.value = alias?.language ?? "en";
    phrase.value = alias?.phrase ?? "";
    const remove = button(h, "Remove");
    const row = h("div", "ps-keyword-add ps-kw-phrase", null, phrase, language, remove);
    if (alias) saved.set(row, { ...alias });
    remove.addEventListener("click", () => {
      const own = saved.get(row);
      if (own) { own.enabled = !own.enabled; phrase.disabled = language.disabled = !own.enabled; } else row.remove();
      changed(); namePhrases();
      if (!own) addPhrase.focus();
    });
    phrase.addEventListener("input", namePhrases);
    phraseRows.append(row);
    return phrase;
  }
  addPhrase.addEventListener("click", () => { const phrase = addRow(); changed(); namePhrases(); phrase.focus(); });
  const listed = () => original.aliases.filter(alias => !isName(alias, original));
  if (keyword) { for (const alias of listed()) addRow(alias); namePhrases(); }
  cancelButton.addEventListener("click", cancel);
  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || cancelButton.disabled) return;
    event.preventDefault(); event.stopPropagation(); cancel();
  });
  form.addEventListener("input", changed);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const name = label.value.trim();
    if (!name) { say(error, "Enter the keyword."); label.focus(); return; }
    const aliases = [...phraseRows.children].map(line => {
      const [phrase, language] = line.children, own = saved.get(line);
      return { phrase: phrase.value.trim(), language: language.value, ...(own && { id: own.id, enabled: own.enabled }) };
    }).filter(alias => alias.phrase || alias.id);
    if (aliases.some(alias => !alias.phrase)) { say(error, "A saved phrase can’t be empty. Disable it instead."); return; }
    const seen = new Set([normalize(name)]);
    for (const { phrase } of aliases) {
      const normalized = normalize(phrase);
      if (seen.has(normalized)) { say(error, `“${phrase}” is listed twice.`); return; }
      seen.add(normalized);
    }
    const desc = description.value.trim();
    if (!keyword) { void submit({ label: name, ...(desc && { description: desc }), aliases }, error); return; }
    const versions = new Map(original.aliases.map(alias => [alias.id, alias.version]));
    void submit({ label: name, description: desc || null, aliases: [
      ...original.aliases.filter(alias => isName(alias, original)).map(({ id, phrase, language, enabled, version }) => ({ id, phrase, language, enabled, expectedAliasVersion: version })),
      ...aliases.map(alias => alias.id ? { ...alias, expectedAliasVersion: versions.get(alias.id) } : { ...alias, enabled: true }),
    ] }, error, original);
  });
  return { form, label, cancelButton, namePhrases, error, keywordId: keyword?.id,
    /** Someone else saved first: keep what is typed, and take in the phrases and versions this form didn't know. */
    rebase(current) {
      // What this person didn't touch follows the other save.
      const follow = (field, before, now) => { if (field.value.trim() === before) field.value = now; };
      follow(label, original.label, current.label);
      follow(description, original.description ?? "", current.description ?? "");
      const shown = new Set();
      for (const line of phraseRows.children) {
        const own = saved.get(line), before = own && original.aliases.find(({ id }) => id === own.id), now = own && current.aliases.find(({ id }) => id === own.id);
        if (!now) continue;
        shown.add(own.id);
        const [phrase, language] = line.children;
        follow(phrase, before.phrase, now.phrase);
        follow(language, before.language, now.language);
        if (own.enabled === before.enabled) own.enabled = now.enabled;
      }
      original = current;
      for (const alias of listed()) if (!shown.has(alias.id)) addRow(alias);
      namePhrases();
    } };
}

export function mountCatalogKeywords(row, { h, settings, readOnly }) {
  const client = settings.catalogSettings;
  const canOffer = !readOnly && !settings.archived;
  const input = h("input", "ps-text ps-grow", { type: "text", "aria-label": "New keyword",
    placeholder: "Add a keyword, like rip current", maxlength: client ? "120" : undefined });
  const add = button(h, "Add", " ps-btn-gold ps-btn-tall", { type: client ? "submit" : "button" });
  const details = button(h, "Add with details…", " ps-btn-tall");
  row.setAttribute("data-audit-catalog-client", String(!!client));
  for (const control of [input, add, details]) control.setAttribute("data-catalog-control", "keywords");
  if (!client) {
    if (canOffer) row.append(h("div", "ps-keyword-add", null, [input, add, details].map(control => unwired(control, false, condition("settings.catalog.keywords.no-client")))));
    return;
  }

  const read = new AbortController();
  const status = h("div", "ps-kw-status", { role: "status", hidden: true });
  const failure = h("span", "ps-kw-error", { role: "alert", hidden: true });
  const quickError = h("span", "ps-kw-error", { role: "alert", hidden: true });
  const quick = h("form", "ps-tight", null, h("div", "ps-keyword-add", null, input, add, details), quickError);
  const list = h("ul", "ps-kw-list", { "aria-label": "Keywords", hidden: true });
  const empty = h("div", "ps-kw-empty ps-tight", { hidden: true });
  row.append(status, failure);
  if (canOffer) row.append(quick);
  const summary = h("span", "ps-mono"), counting = h("span", "", { role: "status", hidden: true });
  const find = h("input", "ps-kw-find", { type: "search", "aria-label": "Find keywords", placeholder: "Find a keyword or phrase" });
  const shown = h("select", "ps-select", { "aria-label": "Show keywords" });
  const sort = h("select", "ps-select", { "aria-label": "Sort keywords" },
    h("option", "", { value: "name" }, "Name A–Z"), h("option", "", { value: "most" }, "Most matches"), h("option", "", { value: "fewest" }, "Fewest matches"));
  const tools = h("div", "ps-keyword-add ps-kw-tools", { hidden: true }, find, shown, sort);
  const matching = h("span", "ps-note", { role: "status", hidden: true });
  row.querySelector(".ps-head").append(summary);
  counting.className = "ps-note";
  row.append(counting, tools, matching, list, empty);
  let keywords = [], counts = { updating: false, pending: 0, failed: 0 }, setVersion = 0, editable = false, busy = false, editor, timer;

  function controls() {
    for (const control of [input, add, details]) control.disabled = !editable || busy || !!editor;
    if (editor) {
      for (const control of editor.form.elements) control.disabled = !editable || busy;
      for (const control of list.querySelectorAll("[data-kw-act]")) control.disabled = true;
      editor.cancelButton.disabled = busy;
      if (editable && !busy) editor.namePhrases();
    } else for (const control of list.querySelectorAll("[data-kw-act]")) control.disabled = !editable || busy;
  }

  function drawList() {
    const held = list.contains(row.ownerDocument.activeElement) ? row.ownerDocument.activeElement : null;
    const wanted = find.value.trim().toLocaleLowerCase("en-US"), order = { most: -1, fewest: 1 }[sort.value] ?? 0, on = keywords.filter(({ enabled }) => enabled).length;
    const visible = keywords.filter(keyword => keyword.id === editor?.keywordId || (shown.value === "all" || !shown.value || keyword.enabled === (shown.value === "on")) &&
      [keyword.label, keyword.description ?? "", ...keyword.aliases.map(({ phrase }) => phrase)].join(" ").toLocaleLowerCase("en-US").includes(wanted))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || order * ((a.matchCount ?? 0) - (b.matchCount ?? 0)) || a.label.localeCompare(b.label));
    list.replaceChildren(...visible.map(keyword => {
      const action = editable && canOffer && changeable(keyword) && button(h, keyword.enabled ? "Edit" : "Restore", "", {
        "data-kw-act": keyword.id, "aria-label": (keyword.enabled ? "Edit " : "Restore ") + keyword.label });
      if (action) action.addEventListener("click", () => { if (keyword.enabled) edit(keyword.id); else void toggle(keyword, true); });
      return keywordItem(h, keyword, counts.updating, action, editor?.keywordId === keyword.id && editor.form);
    }));
    if (held && !held.isConnected) list.querySelector(`[data-kw-act="${held.getAttribute("data-kw-act")}"]`)?.focus({ preventScroll: true });
    else held?.focus({ preventScroll: true });
    const picked = shown.value || "all";
    shown.replaceChildren(...[["all", "All", keywords.length], ["on", "Enabled", on], ["off", "Disabled", keywords.length - on]]
      .map(([value, name, count]) => h("option", "", { value }, `${name} (${count})`)));
    shown.value = picked;
    summary.textContent = keywords.length + (keywords.length === 1 ? " keyword" : " keywords") + (on < keywords.length ? " · " + (keywords.length - on) + " disabled" : "");
    tools.hidden = !keywords.length;
    say(matching, !keywords.length ? "" : !visible.length ? "No keywords match" + (wanted ? " “" + find.value.trim() + "”" : " this filter") + "." :
      wanted || picked !== "all" ? `Showing ${visible.length} of ${keywords.length}` + (wanted ? " · matching “" + find.value.trim() + "”" : "") : "");
    const sources = count => count + (count === 1 ? " source" : " sources");
    say(counting, counts.updating ? `Updating match counts${counts.pending ? " across " + sources(counts.pending) : ""}. Until it finishes, counts show the last scan.` :
      counts.failed ? `VERA couldn’t count ${sources(counts.failed)}.` : "");
    clearTimeout(timer);
    if (counts.updating && !read.signal.aborted) timer = setTimeout(() => { if (busy) drawList(); else void refreshKeywords().catch(() => { /* The last counts stay. */ }); }, 5000);
    list.hidden = !visible.length;
    empty.hidden = !!keywords.length;
    empty.replaceChildren(cardTitle(h, "No keywords yet"), note(h, editable ?
      "Add the words and phrases the team should watch for, like a place, a person or an idea. A plain list is enough; descriptions and other phrases are optional." :
      "A Producer can add the words and phrases the team should watch for."));
  }

  function invalidateDraft() {
    const pending = pendingWrites.get(client);
    if (pending) pending.draft = undefined;
  }

  function closeDetails() { invalidateDraft(); editor?.form.remove(); editor = undefined; controls(); }

  function take(current) {
    ({ keywords, version: setVersion } = current);
    counts = current;
    drawList(); controls();
  }
  async function refreshKeywords() {
    const current = await client.keywordCatalog(read.signal);
    if (!read.signal.aborted) take(current);
  }

  function showKeyword(saved) {
    if (read.signal.aborted) return;
    keywords = [...keywords.filter(keyword => keyword.id !== saved.id), saved];
    if (changeable(saved)) counts = { ...counts, updating: true };
    drawList(); controls();
  }

  function edit(id) {
    const keyword = keywords.find(entry => entry.id === id);
    if (!editable || busy || editor || !keyword) return;
    say(status, ""); say(quickError, "");
    editor = createDetails(h, { keyword, submit: saveDetails, invalidateDraft: () => {}, disable: original => void toggle(original, false),
      cancel: () => { closeDetails(); drawList(); controls(); focusAction(id); } });
    drawList(); controls(); editor.label.focus();
  }
  const focusAction = id => (list.querySelector(`[data-kw-act="${id}"]`) ?? row).focus({ preventScroll: true });

  // A save whose answer was lost is sent again with its own key, which can't save twice.
  let sent;
  async function saveDetails(fields, errorLine, original) {
    const draft = JSON.stringify([original.id, original.version, fields]);
    if (sent?.draft !== draft) sent = { draft, key: crypto.randomUUID() };
    await change(async () => {
      const saved = await client.changeKeyword(original, "/details", { ...fields, idempotencyKey: sent.key });
      const phrases = 1 + saved.aliases.filter(alias => alias.enabled && !isName(alias, saved)).length;
      return { saved, text: `Saved “${saved.label}”${phrases > 1 ? ` with ${phrases} phrases` : ""}.`, counting: true };
    }, original.id, errorLine, fields);
  }
  async function toggle(keyword, enabled) {
    await change(async () => {
      const saved = await client.changeKeyword(keyword, "", { enabled, expectedKeywordSetVersion: setVersion, idempotencyKey: crypto.randomUUID() });
      if (saved.enabled !== enabled) throw new Error("Unconfirmed keyword");
      return { saved, text: enabled ? `Restored “${saved.label}”. Research marks it again${counts.updating ? " once counts update" : ""}.` :
        `Disabled “${saved.label}”. It stays in the list, and Research stops marking it.` };
    }, keyword.id, editor?.error ?? failure, { label: keyword.label }, current => current.enabled === enabled);
  }
  /** isDone: whether a fresh read shows a change whose own answer was lost. */
  async function change(write, id, errorLine, fields, isDone = () => false) {
    if (!editable || busy || read.signal.aborted) return;
    busy = true;
    say(errorLine, ""); say(failure, ""); say(status, ""); controls();
    let done;
    try { done = await write(); } catch (error) {
      if (read.signal.aborted) return;
      if (lostPermission(error)) editable = false;
      let refreshed = false;
      try { await refreshKeywords(); refreshed = true; } catch { /* Keep the original refusal visible. */ }
      if (read.signal.aborted) return;
      const current = keywords.find(entry => entry.id === id);
      if (editor?.keywordId === id && current && changeable(current) && error.refusal?.code === "stale_change") editor.rebase(current);
      if (refreshed && current && !(error.status >= 400 && error.status < 500) && isDone(current)) done = { saved: current, text: "VERA checked, and that was saved." };
      else say(errorLine, refusalMessage(error, fields, !!editor, keywords, refreshed));
    }
    busy = false;
    if (read.signal.aborted) return;
    if (done) {
      sent = undefined;
      if (editor) closeDetails();
      showKeyword(done.saved);
      focusAction(id);
      try { await refreshKeywords(); } catch { /* The saved words are already shown. */ }
      if (read.signal.aborted) return;
      say(status, done.text + (done.counting && counts.updating ? " Match counts are updating." : ""));
    } else {
      drawList(); controls();
      if (editor && editable) editor.label.focus(); else focusAction(id);
    }
  }

  async function post(command) {
    const write = client.createKeyword(command.body);
    pendingWrites.set(client, { ...command, write });
    try {
      const saved = await write;
      pendingWrites.delete(client);
      return saved;
    } catch (error) {
      // A missing receipt leaves the command in doubt, even across panel mounts.
      if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) &&
          !(command.write && lostPermission(error))) pendingWrites.delete(client);
      throw error;
    }
  }

  async function save(fields, errorLine) {
    if (!editable || busy || read.signal.aborted) return;
    const draft = JSON.stringify(fields);
    const previous = pendingWrites.get(client);
    busy = true;
    const from = row.ownerDocument.activeElement;
    say(errorLine, ""); say(status, ""); controls();
    try {
      if (previous && previous.draft !== draft) {
        // The old request may have committed. Read its result without sending it again.
        invalidateDraft();
        await refreshKeywords();
        if (read.signal.aborted) return;
      }
      const saved = await post(previous?.draft === draft ? previous :
        { draft, body: { ...fields, idempotencyKey: crypto.randomUUID() } });
      if (read.signal.aborted) return;
      input.value = "";
      closeDetails(); showKeyword(saved);
      const count = saved.aliases.filter(alias => alias.enabled).length;
      say(status, `Added “${saved.label}”${count > 1 ? ` with ${count} phrases` : ""}.`);
    } catch (error) {
      if (read.signal.aborted) return;
      if (lostPermission(error)) editable = false;
      let refreshed = false;
      if (refreshRefusals.has(error.refusal?.code)) {
        try { await refreshKeywords(); refreshed = true; } catch { /* Keep the original refusal visible. */ }
      }
      if (!read.signal.aborted) say(errorLine, refusalMessage(error, fields, !!editor, keywords, refreshed));
    } finally {
      busy = false;
      if (!read.signal.aborted) {
        controls();
        const doc = row.ownerDocument;
        if (doc.activeElement === doc.body || doc.activeElement === from) {
          const target = editable ? (editor ? from : input) : row;
          target.focus({ preventScroll: true });
        }
      }
    }
  }

  quick.addEventListener("input", () => { invalidateDraft(); say(quickError, ""); });
  quick.addEventListener("submit", event => {
    event.preventDefault();
    if (!editable || busy || editor) return;
    const label = input.value.trim();
    if (!label) { say(quickError, "Type a keyword first."); input.focus(); return; }
    void save({ label }, quickError);
  });
  details.addEventListener("click", () => {
    if (!editable || busy || editor) return;
    say(quickError, "");
    editor = createDetails(h, { initialLabel: input.value.trim(), submit: save, cancel: () => { closeDetails(); details.focus(); }, invalidateDraft });
    tools.before(editor.form); controls(); editor.label.focus();
  });

  for (const [field, event] of [[find, "input"], [shown, "change"], [sort, "change"]]) field.addEventListener(event, () => { drawList(); controls(); });
  controls();
  async function open() {
    try {
      await pendingWrites.get(client)?.write.catch(() => {});
      if (read.signal.aborted) return;
      const [current, project] = await Promise.all([client.keywordCatalog(read.signal), canOffer && client.project(read.signal)]);
      if (read.signal.aborted) return;
      editable = catalogProducer(project?.currentUserRole);
      if (!editable) quick.remove();
      take(current);
    } catch {
      if (!read.signal.aborted) say(failure, catalogUnavailable);
    }
  }
  void open();
  return () => { invalidateDraft(); clearTimeout(timer); read.abort(); };
}
