import { catalogProducer, catalogUnavailable } from "./catalog-settings-client.js";
import { button, cardTitle, note, unwired } from "./settings-dom.js";

const languages = new Map([
  ["mul", "Any language"], ["en", "English"], ["es", "Spanish"], ["fr", "French"], ["pt", "Portuguese"], ["de", "German"],
]);
const normalize = phrase => phrase.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
const pendingWrites = new WeakMap();

function say(at, message) {
  at.textContent = message;
  at.hidden = !message;
}

function refusalMessage(error, detailed) {
  const { code, current } = error.refusal ?? {};
  if (code === "keyword_exists" && typeof current?.label === "string") return `“${current.label}” is already a keyword.`;
  if (code === "phrase_owned" && typeof current?.label === "string" && typeof current.phrase === "string") {
    const conflict = `“${current.phrase}” already matches under the keyword “${current.label}”.`;
    return detailed ? conflict + " A phrase can belong to only one keyword." : conflict;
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

function createDetails(h, initialLabel, submit, cancel) {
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

  addPhrase.addEventListener("click", () => {
    const phrase = h("input", "ps-text ps-grow", { type: "text", maxlength: "160" });
    const language = h("select", "ps-select", null, [...languages].map(([value, name]) => h("option", "", { value }, name)));
    language.value = "en";
    const remove = button(h, "Remove");
    const row = h("div", "ps-keyword-add ps-kw-phrase", null, phrase, language, remove);
    remove.addEventListener("click", () => { row.remove(); say(error, ""); namePhrases(); addPhrase.focus(); });
    phrase.addEventListener("input", namePhrases);
    phraseRows.append(row);
    say(error, ""); namePhrases(); phrase.focus();
  });
  cancelButton.addEventListener("click", cancel);
  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || cancelButton.disabled) return;
    event.preventDefault(); event.stopPropagation(); cancel();
  });
  form.addEventListener("input", () => say(error, ""));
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
  if (!client) {
    if (canOffer) row.append(h("div", "ps-keyword-add", null, [input, add, details].map(control => unwired(control))));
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
  let keywords = [], editable = false, busy = false, editor, retry;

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

  function closeDetails() { editor?.form.remove(); editor = undefined; controls(); }

  async function save(fields, errorLine) {
    if (!editable || busy || read.signal.aborted) return;
    const draft = JSON.stringify(fields);
    if (retry?.draft !== draft) retry = { draft, body: { ...fields, idempotencyKey: crypto.randomUUID() } };
    busy = true;
    const from = row.ownerDocument.activeElement;
    say(errorLine, ""); say(status, ""); controls();
    const write = client.createKeyword(retry.body);
    pendingWrites.set(client, write);
    try {
      const saved = await write;
      if (read.signal.aborted) return;
      retry = undefined;
      keywords = [...keywords.filter(keyword => keyword.id !== saved.id), saved];
      input.value = "";
      closeDetails(); drawList();
      const count = saved.aliases.filter(alias => alias.enabled).length;
      say(status, `Added “${saved.label}”${count > 1 ? ` with ${count} phrases` : ""}.`);
    } catch (error) {
      if (read.signal.aborted) return;
      if (error.status >= 400 && error.status < 500) retry = undefined;
      if ([401, 403].includes(error.status)) editable = false;
      say(errorLine, refusalMessage(error, !!editor));
    } finally {
      if (pendingWrites.get(client) === write) pendingWrites.delete(client);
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

  quick.addEventListener("input", () => say(quickError, ""));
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
    editor = createDetails(h, input.value.trim(), save, () => { closeDetails(); details.focus(); });
    list.before(editor.form); controls(); editor.label.focus();
  });

  controls();
  async function open() {
    try {
      await pendingWrites.get(client)?.catch(() => {});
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
  return () => read.abort();
}
