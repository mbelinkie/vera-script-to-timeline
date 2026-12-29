import { condition } from "./unavailable-control.js";
import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { button, cardTitle, note, unwired } from "./settings-dom.js";

const languages = new Map([
  ["mul", "Any language"], ["en", "English"], ["es", "Spanish"], ["fr", "French"], ["pt", "Portuguese"], ["de", "German"],
]);
const normalize = phrase => phrase.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
const pendingWrites = new WeakMap();
const refreshRefusals = new Set(["keyword_exists", "phrase_owned", "keyword_limit"]);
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

function keywordItem(h, keyword) {
  const aliases = keyword.aliases.filter(alias => alias.language !== "mul" || alias.normalizedPhrase !== normalize(keyword.label));
  const phrases = aliases.map(({ phrase, language, enabled }) => phrase +
    (language === "mul" ? "" : ` (${languages.get(language) ?? language})`) + (enabled ? "" : " · disabled"));
  return h("li", "ps-kw-item", null,
    h("span", "ps-label" + (keyword.enabled ? " ps-bright" : " ps-muted"), null, keyword.label,
      !keyword.enabled && h("span", "ps-later", null, "Disabled")),
    phrases.length > 0 && note(h, "Also matches: " + phrases.join(" · ")),
    keyword.description && note(h, keyword.description, " ps-light"));
}

function createDetails(h, initialLabel, submit, cancel, invalidateDraft) {
  const label = h("input", "ps-text", { type: "text", maxlength: "120" });
  label.value = initialLabel;
  const description = h("textarea", "ps-textarea", { rows: "2", maxlength: "1000" });
  const phraseRows = h("div", "ps-kw-phrases");
  const addPhrase = button(h, "+ Add phrase", " ps-start");
  const cancelButton = button(h, "Cancel");
  const error = h("span", "ps-kw-error", { role: "alert", hidden: true });
  const form = h("form", "ps-kw-form", { role: "group", "aria-label": "New keyword" },
    cardTitle(h, "New keyword"),
    h("label", "ps-field", null, h("span", "ps-label", null, "Keyword"), label),
    h("label", "ps-field", null, h("span", "ps-label", null, "Description · optional"), description),
    h("div", "ps-kw-phrases", { role: "group", "aria-label": "Also matches" },
      h("span", "ps-label", null, "Also matches · optional"),
      note(h, "The keyword itself always matches. Add other spellings, plurals or the same idea in another language."),
      phraseRows, addPhrase),
    error, h("div", "ps-actions ps-wrap", null, button(h, "Add keyword", " ps-btn-gold", { type: "submit" }), cancelButton));

  function namePhrases() {
    [...phraseRows.children].forEach((row, index) => {
      const [phrase, language, remove] = row.children;
      phrase.setAttribute("aria-label", `Phrase ${index + 1}`);
      language.setAttribute("aria-label", `Language for phrase ${index + 1}`);
      remove.setAttribute("aria-label", `Remove phrase ${phrase.value || index + 1}`);
    });
    addPhrase.disabled = phraseRows.children.length >= 20;
  }

  function changed() { invalidateDraft(); say(error, ""); }

  addPhrase.addEventListener("click", () => {
    const phrase = h("input", "ps-text ps-grow", { type: "text", maxlength: "160" });
    const language = h("select", "ps-select", null, [...languages].map(([value, name]) => h("option", "", { value }, name)));
    language.value = "en";
    const remove = button(h, "Remove");
    const row = h("div", "ps-keyword-add ps-kw-phrase", null, phrase, language, remove);
    remove.addEventListener("click", () => { row.remove(); changed(); namePhrases(); addPhrase.focus(); });
    phrase.addEventListener("input", namePhrases);
    phraseRows.append(row);
    changed(); namePhrases(); phrase.focus();
  });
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
    const aliases = [...phraseRows.children].map(({ children: [phrase, language] }) =>
      ({ phrase: phrase.value.trim(), language: language.value })).filter(alias => alias.phrase);
    const seen = new Set([normalize(name)]);
    for (const { phrase } of aliases) {
      const normalized = normalize(phrase);
      if (seen.has(normalized)) { say(error, `“${phrase}” is listed twice.`); return; }
      seen.add(normalized);
    }
    const desc = description.value.trim();
    void submit({ label: name, ...(desc && { description: desc }), aliases }, error);
  });
  return { form, label, cancelButton, namePhrases };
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
  row.append(list, empty);
  let keywords = [], editable = false, busy = false, editor;

  function controls() {
    for (const control of [input, add, details]) control.disabled = !editable || busy || !!editor;
    if (editor) {
      for (const control of editor.form.elements) control.disabled = !editable || busy;
      editor.cancelButton.disabled = busy;
      if (editable && !busy) editor.namePhrases();
    }
  }

  function drawList() {
    list.replaceChildren(...[...keywords].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.label.localeCompare(b.label))
      .map(keyword => keywordItem(h, keyword)));
    list.hidden = !keywords.length;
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

  async function refreshKeywords() {
    const current = await client.keywords(read.signal);
    if (!read.signal.aborted) { keywords = current; drawList(); }
  }

  function showKeyword(saved) {
    if (read.signal.aborted || keywords.some(keyword => keyword.id === saved.id)) return;
    keywords = [...keywords, saved];
    drawList();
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
    editor = createDetails(h, input.value.trim(), save, () => { closeDetails(); details.focus(); }, invalidateDraft);
    list.before(editor.form); controls(); editor.label.focus();
  });

  controls();
  async function open() {
    try {
      await pendingWrites.get(client)?.write.catch(() => {});
      if (read.signal.aborted) return;
      const [current, project] = await Promise.all([client.keywords(read.signal), canOffer && client.project(read.signal)]);
      if (read.signal.aborted) return;
      editable = catalogProducer(project?.currentUserRole);
      if (!editable) quick.remove();
      keywords = current;
      drawList(); controls();
    } catch {
      if (!read.signal.aborted) say(failure, catalogUnavailable);
    }
  }
  void open();
  return () => { invalidateDraft(); read.abort(); };
}
