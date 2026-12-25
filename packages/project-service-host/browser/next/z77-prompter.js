import { checkedPrompterPair, defaultPrompterOptions, missingCameraWarnings, prompterRequest,
  samePrompterHead, savedPrompterHead } from "./z77-prompter-model.js";
import { entryRange } from "./z75-recording.js";

// #2010 owns the toolbar opener. Its destination is the normal rebuilt project
// address with float=prompter; this region owns the full script page itself.
const preferences = new WeakMap();
export function mountPrompter(ctx) {
  const { document, frame, savedProject: saved } = ctx, view = document.defaultView;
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
  const scroller = el("div", "z77-scroll"), column = el("div", "z77-column");
  const back = button("← Back to script", () => void close());
  const heading = el("h1", "", "Prompter script");
  heading.tabIndex = -1;
  const intro = el("p", "z77-muted", "Spoken wording in document order; anything not meant to be spoken appears in square brackets on export.");
  const group = el("div", "z77-options");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Prompter options");
  const warnings = el("div", "z77-warnings");
  const paper = el("article", "z77-paper");
  const title = el("h2", "", saved.project.title);
  const text = el("pre", "z77-text");
  paper.append(title, text);
  const footer = el("div", "z77-actions");
  const create = button("Create prompter script", () => void prepare(true), "z77-primary");
  const status = el("span", "z77-muted");
  status.setAttribute("role", "status");
  const ready = el("div", "z77-ready");
  const download = button("Download prompter text", () => saveFile("text"));
  const copy = button("Copy prompter text", () => void copyText());
  const details = el("details", "z77-details");
  const summary = el("summary", "", "Technical details");
  const facts = el("pre", "z77-facts");
  const sidecar = button("Download companion data", () => saveFile("sidecar"));
  details.append(summary, facts, sidecar);
  ready.append(download, copy, details);
  footer.append(create, status, ready);
  column.append(back, heading, intro, group, warnings, paper);
  scroller.append(column);
  root.append(scroller, footer);
  frame.append(root);

  let pending, generation = 0, disposed = false, prepared = null, basis = null;
  const head = () => savedPrompterHead(saved, ctx.edits);
  const currentPair = () => samePrompterHead(prepared, head()) ? prepared : null;
  const clearReady = () => { prepared = null; ready.hidden = true; details.open = false; facts.textContent = ""; };
  const setStatus = message => { status.textContent = message; };

  function option(key, label, explanation) {
    const holder = el("span", "z77-option");
    const choice = button(label, () => {
      options[key] = !options[key];
      draw();
      void prepare(false);
    });
    choice.setAttribute("role", "checkbox");
    const draw = () => {
      choice.setAttribute("aria-checked", String(options[key]));
      choice.textContent = (options[key] ? "✓ " : "□ ") + label;
    };
    const info = el("details", "z77-info");
    const disclosure = el("summary", "", "i");
    disclosure.setAttribute("aria-label", "About " + label);
    info.append(disclosure, el("span", "z77-note", explanation));
    draw();
    holder.append(choice, info);
    group.append(holder);
  }
  option("includeNonSpokenAnnotations", "Non-spoken annotations", "Controls bracketed directions and notes. Spoken wording is identical either way.");
  option("includeSectionNavigation", "Section labels", "Controls optional bracketed section labels. Spoken wording is identical either way.");
  const simplify = button("□ Simplify brief camera changes");
  simplify.setAttribute("role", "checkbox");
  simplify.setAttribute("aria-checked", "false");
  simplify.setAttribute("aria-disabled", "true");
  simplify.title = "Not available yet";
  group.append(simplify);

  function showWarnings(pair) {
    warnings.replaceChildren();
    const missing = missingCameraWarnings(pair);
    root.dataset.z77Prompter = missing.length ? "missing-camera" : "base";
    if (missing.length) {
      const warning = el("div", "z77-warning");
      warning.setAttribute("role", "alert");
      warning.append(el("strong", "", missing.length === 1 ? "1 passage has no OC or VO yet" : missing.length + " passages have no OC or VO yet"));
      for (const item of missing) {
        warning.append(el("p", "", (item.passage?.text ? "“" + item.passage.text + "” " : "This passage ") +
          "will be labeled OC (on camera) for safety."));
        warning.append(button("Go to this passage in the script", () => void close(item)));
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

  function invalidate() {
    generation++;
    pending?.abort();
    pending = null;
    clearReady();
    text.textContent = "";
    warnings.replaceChildren();
    warnings.hidden = true;
    root.dataset.z77Prompter = "loading";
    create.disabled = true;
  }

  async function prepare(make) {
    invalidate();
    const at = head();
    basis = at;
    if (!at || disposed) { setStatus("Save your script before exporting."); return; }
    const own = ++generation, controller = new AbortController();
    pending = controller;
    setStatus(make ? "Creating prompter script…" : "Reading saved script…");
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
      text.textContent = pair.text;
      showWarnings(pair);
      create.disabled = false;
      if (make) {
        prepared = pair;
        ready.hidden = false;
        facts.textContent = "Saved revision " + at.revision + "\n" + at.digest +
          "\nText: " + pair.textSha256 + "\nCompanion data: " + pair.sidecarSha256;
      }
      setStatus(make ? "Prompter script ready." : "Use this text in your teleprompter. VERA keeps the companion data for matching recorded takes later.");
    } catch (error) {
      if (!isCurrent()) return;
      root.dataset.z77Prompter = "unavailable";
      create.disabled = false; // Retry the real saved read, not a cached or partial response.
      setStatus(error.status === 409 ? "The saved script changed. Finish saving and try again." :
        "Could not read the saved script. Check your access and try again.");
    } finally {
      if (own === generation) pending = null;
    }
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
  ctx.defer(() => { disposed = true; invalidate(); root.remove(); });
  if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(refresh));
  const initial = prepare(false);
  ctx.readyAfter?.(initial);
  heading.focus({ preventScroll: true });
}
