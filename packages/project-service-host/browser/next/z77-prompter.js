import { checkedPrompterPair, createdAt, defaultPrompterOptions, missingCameraWarnings, passageName, prompterRequest,
  prompterRows, samePrompterHead, savedPrompterHead } from "./z77-prompter-model.js";
import { entryRange } from "./z75-recording.js";

// The toolbar's Prompter button (#2010) opens the project's own address with
// float=prompter; this region owns the page itself.
const preferences = new WeakMap();
export function mountPrompter(ctx) {
  const { document, frame } = ctx, view = document.defaultView;
  let saved = ctx.savedProject;
  const projectId = saved.project.projectId;
  const remembered = preferences.get(frame);
  const options = remembered?.projectId === projectId ? remembered.options : defaultPrompterOptions();
  preferences.set(frame, { projectId, options });
  const el = (tag, cls, content) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const button = (label, action, cls) => {
    const node = el("button", cls, label);
    node.type = "button";
    if (action) node.addEventListener("click", action);
    return node;
  };
  const root = el("section", "z77-page");
  root.dataset.dfFamily = "z77-prompter";
  root.dataset.z77Prompter = "loading";
  root.setAttribute("aria-label", "Prompter script");
  const span = (cls, ...content) => { const node = el("span", cls); node.append(...content); return node; };
  const hidden = node => { node.setAttribute("aria-hidden", "true"); return node; };
  const bar = el("div", "z77-bar");
  bar.append(button("← Back to script", () => void close(), "z77-back"));
  const scroller = el("div", "z77-scroll"), column = el("div", "z77-column");
  const intro = el("div", "z77-intro"), heading = el("h1", "", "Prompter script");
  heading.tabIndex = -1;
  intro.append(heading, el("p", "", "Spoken wording in document order; anything not meant to be spoken appears in square brackets on export."));
  const group = el("div", "z77-options");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Prompter options");
  const warnings = el("div", "z77-warnings");
  warnings.hidden = true;
  const paper = el("div", "z77-paper"), paperHead = el("div", "z77-paper-head"), text = el("div", "z77-text");
  paperHead.append(span("z77-title", span("", saved.project.title)), span("z77-date", span("", "Based on the current script")));
  paper.append(paperHead, text);

  const footer = el("div", "z77-actions"), facts = el("div", "z77-facts"), row = el("div", "z77-action-row");
  facts.id = "z77-facts";
  const create = button("Create prompter script", () => {
    if (create.getAttribute("aria-disabled") !== "true") void prepare(true);
  }, "z77-create");
  create.setAttribute("aria-describedby", "s04-create-note");
  const noteText = span("", "Use this text in your teleprompter. VERA keeps the companion data for matching recorded takes later.");
  const note = span("z77-note-line", noteText);
  note.id = "s04-create-note";
  const createdText = span(""), created = span("z77-created", span("z77-created-when", hidden(span("", "✓")), " ", createdText),
    span("z77-created-scope", "Current script"));
  const spacer = span("z77-spacer");
  const download = button("Download prompter text", () => saveFile("text"), "z77-quiet");
  const copy = button("Copy prompter text", () => void copyText(), "z77-quiet");
  const caret = hidden(span("", "▸")), details = el("button", "z77-details");
  details.type = "button";
  details.setAttribute("aria-controls", facts.id);
  details.append(caret, "Technical details");
  details.addEventListener("click", () => showFacts(!facts.isConnected));
  const status = span("z77-status"), live = span("z77-sr");
  live.setAttribute("role", "status");
  row.append(create, note);
  footer.append(row);
  column.append(intro, group, warnings, paper);
  scroller.append(column);
  root.append(bar, scroller, footer, live);
  // The script under this page keeps the height it was read at, so it keeps its place too.
  const height = document.getElementById("next-body-row")?.offsetHeight;
  if (height) frame.style.setProperty("--z77-script-height", height + "px");
  frame.append(root);
  const ready = [created, spacer, download, copy, details];
  const setCreate = on => create.setAttribute("aria-disabled", String(!on));
  // As in S04, what only a created script has isn't on the page before then.
  function showFacts(open) {
    if (open) footer.prepend(facts); else facts.remove();
    details.setAttribute("aria-expanded", String(open));
    caret.textContent = open ? "▾" : "▸";
  }

  let waiting = 0, pending, generation = 0, disposed = false, prepared = null, basis = null;
  const head = () => savedPrompterHead(saved, ctx.edits);
  const currentPair = () => samePrompterHead(prepared, head()) ? prepared : null;
  const setStatus = (message, failed = false) => {
    live.textContent = status.textContent = message;
    status.toggleAttribute("data-failed", failed);
    if (message) row.append(status); else status.remove();
  };
  const clearReady = () => {
    prepared = null;
    for (const node of ready) node.remove();
    create.after(note);
    facts.replaceChildren();
    showFacts(false);
    setStatus("");
  };
  const clearText = () => {
    text.replaceChildren();
    warnings.replaceChildren();
    warnings.hidden = true;
  };

  // Only one explanation is open at a time, as in S04.
  let explained = null;
  function option(key, name, label, explanation, isOn, toggle) {
    const holder = el("div", "z77-option"), id = "s04-desc-" + name;
    const mark = el("span"), choice = button("", toggle, "z77-pill");
    choice.setAttribute("role", "checkbox");
    choice.setAttribute("aria-describedby", id);
    choice.append(hidden(span("", mark)), " ", span("", label));
    const draw = () => {
      choice.setAttribute("aria-checked", String(isOn()));
      mark.textContent = isOn() ? "✓" : "";
    };
    const info = button("", () => explain(explained === hide ? null : show), "z77-info");
    info.append(hidden(span("", "i")));
    const description = span("z77-sr", span("", explanation));
    description.id = id;
    const popup = el("div", "z77-popup", explanation);
    popup.setAttribute("role", "note");
    const named = open => {
      info.setAttribute("aria-expanded", String(open));
      info.setAttribute("aria-label", (open ? "Hide" : "Show") + " what “" + label + "” does");
    };
    const hide = () => { popup.remove(); named(false); };
    const show = () => { holder.append(popup); named(true); return hide; };
    named(false);
    draw();
    holder.append(choice, info, description);
    group.append(holder);
    return { choice, draw };
  }
  function explain(show) {
    explained?.();
    explained = show?.() ?? null;
  }
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !explained) return;
    event.stopPropagation();
    explain(null);
  });
  function setting(key, name, label, explanation) {
    const { draw } = option(key, name, label, explanation, () => options[key], () => {
      options[key] = !options[key];
      draw();
      void prepare(false);
    });
  }
  setting("includeNonSpokenAnnotations", "ann", "Non-spoken annotations",
    "Controls bracketed non-spoken items such as [PAUSE] and [SAY: …]. Spoken wording is identical either way.");
  setting("includeSectionNavigation", "sec", "Section labels",
    "Controls optional bracketed section labels such as [SECTION: Why the Signal Changes]. Spoken wording is identical either way.");
  // Nothing simplifies camera changes yet, so this is S04's own "off" and says so.
  option("", "simp", "Simplify brief camera changes",
    "Changes only the displayed and exported [OC] and [VO] markers. Narration is never rewritten or deleted and camera assignments in the script do not change. A brief change is an island of five spoken words or fewer that begins and ends inside one sentence and is surrounded by the same camera state; both markers are then omitted and the sentence reads under the surrounding state. Sentence and paragraph boundaries, one-way changes, longer islands, and unassigned states are never simplified.",
    () => false, undefined).choice.setAttribute("aria-disabled", "true");

  function showText(pair) {
    text.replaceChildren(...prompterRows(pair.text, missingCameraWarnings(pair)).map(parts => {
      const line = el("p", "z77-row");
      line.append(...parts.map(part => {
        if (part.kind === "spoken") return part.text;
        const cue = part.text.slice(1, -1), node = el("span", "z77-cue", cue);
        node.dataset.z77Cue = part.unresolved ? "unresolved" : part.kind;
        if (part.kind === "camera") node.setAttribute("aria-label", cue === "OC" ? "On camera" : "Voiceover");
        return node;
      }));
      return line;
    }));
  }

  function showWarnings(pair) {
    warnings.replaceChildren();
    const missing = missingCameraWarnings(pair);
    root.dataset.z77Prompter = missing.length ? "missing-camera" : "base";
    if (missing.length) {
      const warning = el("div", "z77-warning");
      warning.setAttribute("role", "alert");
      warning.append(el("strong", "", missing.length === 1 ? "1 passage has no OC or VO yet" : missing.length + " passages have no OC or VO yet"));
      for (const item of missing) {
        warning.append(el("p", "", (item.passage?.text ? "“" + passageName(item.passage.text) + "” " : "This passage ") +
          "will be labeled OC (on camera) for safety."));
        warning.append(button("Go to this passage in the script", () => void close(item), "z77-goto"));
      }
      warnings.append(warning);
    }
    for (const item of pair.warnings.filter(w => !missing.includes(w))) {
      const note = el("p", "z77-warning", item.message);
      note.setAttribute("role", "status");
      warnings.append(note);
    }
    warnings.hidden = !warnings.childElementCount;
  }

  // The page keeps the last text while it reads again, so nothing jumps, but a
  // prepared file is never offered for an older script or older options.
  function invalidate() {
    generation++;
    pending?.abort();
    pending = null;
    clearReady();
    root.dataset.z77Prompter = "loading";
    setCreate(false);
  }

  async function prepare(make) {
    view.clearTimeout(waiting);
    invalidate();
    const at = head();
    basis = at;
    if (!at || disposed) { clearText(); setStatus("Save your script before exporting."); awaitSaved(); return; }
    const own = ++generation, controller = new AbortController();
    pending = controller;
    if (make) live.textContent = "Creating prompter script…";
    const isCurrent = () => !disposed && own === generation && samePrompterHead(at, head());
    try {
      const response = await view.fetch("/authoring/projects/" + encodeURIComponent(projectId) + "/prompter-export", {
        method: "POST", headers: { ...saved.requestHeaders, "Content-Type": "application/json" },
        credentials: "same-origin", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        body: JSON.stringify(prompterRequest(at, options)),
      });
      if (!isCurrent()) return;
      if (!response.ok) throw Object.assign(Error("Prompter unavailable"), { status: response.status });
      const pair = checkedPrompterPair(await response.json(), at);
      if (!isCurrent()) return;
      showText(pair);
      showWarnings(pair);
      setCreate(true);
      setStatus("");
      if (make) {
        prepared = pair;
        note.replaceWith(...ready);
        createdText.textContent = "Created " + createdAt(new Date());
        const fact = (name, value) => span("z77-fact", span("", name), span("", value));
        facts.replaceChildren(fact("Source", "Current script · saved revision " + at.revision), fact("Script identity", at.digest),
          fact("Options", "annotations " + (options.includeNonSpokenAnnotations ? "on" : "off") +
            " · sections " + (options.includeSectionNavigation ? "on" : "off")),
          fact("Text identity", pair.textSha256), fact("Sidecar identity", pair.sidecarSha256),
          button("Download companion data", () => saveFile("sidecar"), "z77-quiet"));
        // The bar already shows it was created; this is for screen readers.
        live.textContent = "Prompter script ready.";
      }
    } catch (error) {
      if (!isCurrent()) return;
      root.dataset.z77Prompter = "unavailable";
      clearText();
      setCreate(true); // Retry the real saved read, not a cached or partial response.
      note.remove();
      setStatus(error.status === 409 ? "The saved script changed. Finish saving and try again." :
        "Could not read the saved script. Check your access and try again.", true);
    } finally {
      if (own === generation) {
        pending = null;
        // The script moved on while this was read, so read it again once it is saved.
        if (!disposed && root.dataset.z77Prompter === "loading") awaitSaved();
      }
    }
  }

  // A hand-off between rows can hold the script as unsaved for a moment and says nothing when it ends.
  function awaitSaved() {
    view.clearTimeout(waiting);
    waiting = disposed ? 0 : view.setTimeout(() => { if (head()) void prepare(false); else awaitSaved(); }, 500);
  }
  function refresh() {
    const at = head();
    if (samePrompterHead(at, basis)) return;
    if (!at && !basis) return;
    void prepare(false);
  }
  function saveFile(kind) {
    const pair = currentPair();
    if (!pair) return;
    const url = view.URL.createObjectURL(new view.Blob([kind === "text" ? pair.text : pair.sidecarJson], {
      type: kind === "text" ? "text/plain;charset=utf-8" : "application/json;charset=utf-8",
    }));
    const link = el("a");
    link.href = url;
    link.download = "vera-prompter-r" + pair.revision + (kind === "text" ? ".txt" : ".beats.json");
    link.click();
    view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
  }
  async function copyText() {
    const pair = currentPair();
    if (!pair) return;
    try { await view.navigator.clipboard.writeText(pair.text); if (!disposed) setStatus("Copied prompter text."); }
    catch { if (!disposed) setStatus("Could not copy. Download the prompter text instead."); }
  }
  async function close(item) {
    const url = new URL(view.location.href);
    url.searchParams.delete("float");
    // History, open over the script before, opens again. Going to a passage is going to the script.
    if (!item && view.history.state?.under) url.searchParams.set("float", view.history.state.under);
    const at = head();
    if (!saved.openView) { view.location.assign(url.href); return; }
    const shown = await saved.openView(url.href);
    if (!shown || !item || !samePrompterHead(at, head())) return;
    const entry = item.passage && entryRange(document, ctx.edits?.state?.()?.document ?? saved.head.document, {
      rowId: item.blockId, startTokenId: item.passage.startTokenId, endTokenId: item.passage.endTokenId,
    });
    const prose = entry?.prose ?? document.querySelector('[data-prose="' + CSS.escape(item.blockId) + '"]');
    prose?.focus({ preventScroll: true });
    if (entry) {
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(entry.range);
    }
    prose?.scrollIntoView({ block: "center" });
  }

  clearReady();
  ctx.onScriptRedraw?.(() => { saved = ctx.savedProject; refresh(); });
  ctx.defer(() => { disposed = true; view.clearTimeout(waiting); invalidate(); clearText(); root.remove(); });
  if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(refresh));
  const initial = prepare(false);
  ctx.readyAfter?.(initial);
  heading.focus({ preventScroll: true });
}
