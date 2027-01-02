import { createArticlePreviewClock, mountArticlePlayer, paintArticleFrame } from "./article-presentation-player.js";
import { mountYouTubePresentationEditor } from "./youtube-presentation-editor.js";
// S15 r3: add a page and follow its capture on the placement's own card. Every picture and
// identity comes from the host's exact saved capture, never from a live webpage. The script
// writer owns all durable changes; this file only asks for them.
const queued = new Set(["requested", "queued", "leased", "running"]);
const ready = new Set(["committed_ready", "committed_review_required"]);
const pollMs = 1000;
// A read can lose a race with someone's save, or with the network. It changes nothing, so it
// is asked again before the writer is told.
const readAttempts = 5;
const maxPictures = 24;

export function pagePayload(document, card) {
  if (card.placement === "waiting") return null;
  const row = document.activeDraft.blocks.find(item => item.id === card.rowId);
  const payload = row?.type === "narration" ? row.primaryVisualSequence?.slots
    .find(slot => slot.id === card.occurrenceId && slot.kind === "content")?.payload :
    row?.type === "visual_only" ? [row, ...(row.additionalVisuals ?? [])]
      .find(item => item.payload?.payloadId === card.payloadId)?.payload : null;
  if (payload?.payloadId !== card.payloadId) return null;
  const source = payload.source;
  if (payload.pictureKind === "unresolved_visual" && source?.kind === "unresolved_visual" && source.wantedPictureKind === "capture" ||
      payload.pictureKind === "capture" && (source?.kind === "capture_revision" && source.identity || source?.kind === "research_page_revision"))
    return payload;
  return null;
}

export function capturePlacement(candidate, acknowledgeWarnings, framing) {
  const { identity, jobId, expectedPreviousSelectionId } = candidate;
  if (!ready.has(candidate.state) || !identity || identity.revisionId !== candidate.revisionId ||
      identity.captureId !== candidate.captureId || typeof identity.rasterDigest !== "string" ||
      identity.status === "review_required" && !acknowledgeWarnings ||
      expectedPreviousSelectionId !== null && typeof expectedPreviousSelectionId !== "string") return null;
  return { kind: "insert_local", jobId, revisionId: identity.revisionId, rasterDigest: identity.rasterDigest,
    expectedPreviousSelectionId, acknowledgeWarnings,
    framing: framing ?? { startPercent: 0, endPercent: 100, target: { kind: "auto" } } };
}

/** S15 4a and 4b: say what happened, and offer Retry only where the host says it can help. */
export function captureFailure(job, again) {
  const kept = again ? " The saved capture is unchanged, and this placement keeps using it." : "";
  if (job.failureRecovery === "supplied_picture") return { head: "Capture refused by the site", retry: false,
    body: "Sites that refuse automated capture usually keep refusing, so there’s no Retry." + kept };
  const head = again ? "Refresh failed" : "Capture didn’t complete";
  return job.failureRecovery === "retry"
    ? { head, retry: true, body: "The page didn’t finish loading, so no " + (again ? "new " : "") + "capture was saved." + kept }
    : { head, retry: false, body: "VERA couldn’t save a picture of this page." + kept };
}

const clock = value => {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleString("en-GB",
    { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
};
// The host blanks what follows the "?" because it can be private, so only the page is named.
const pageName = view => view?.sourceUrl?.split(/[?#]/u)[0].replace(/^https?:\/\/(?:www\.)?/u, "").replace(/\/$/u, "");
const captureName = view => view?.revisionNumber ? "Capture " + view.revisionNumber : "Capture";
const warningText = codes => (codes ?? []).map(code => String(code).replaceAll("_", " ")).join(", ");

// The script page is drawn again after every saved change. What the writer typed, and a capture
// that is still running, belong to the placement and outlive each drawing.
const sessions = new WeakMap();
function sessionFor(edits, payload) {
  const all = edits ? sessions.get(edits) ?? new Map() : new Map();
  if (edits) sessions.set(edits, all);
  const saved = payload.source.identity?.revisionId ?? payload.source.pageId ?? null;
  let state = all.get(payload.payloadId);
  if (!state || state.saved !== saved) {
    if (state) { state.ended = true; clearTimeout(state.timer); }
    // A choice made or undone here starts again from what is saved now.
    state = { saved, open: false, input: "", busy: false, job: null, candidate: null, error: null,
      kept: false, comparing: false, accepted: false, held: null, view: null, waiting: null, timer: undefined, ended: false };
    all.set(payload.payloadId, state);
  }
  return state;
}

// Saved captures never change, so one read is enough however often the card is drawn.
const pictures = new Map();
function keepPicture(view) {
  const key = view.identity.revisionId;
  const known = pictures.get(key);
  if (known) return known;
  const bytes = Uint8Array.from(atob(view.rasterBase64), char => char.charCodeAt(0));
  const { rasterBase64: _bytes, ...details } = view;
  const kept = { ...details, url: URL.createObjectURL(new Blob([bytes], { type: "image/png" })) };
  pictures.set(key, kept);
  if (pictures.size > maxPictures) {
    const [oldest, old] = pictures.entries().next().value;
    pictures.delete(oldest);
    URL.revokeObjectURL(old.url);
  }
  return kept;
}

// Other cards may open the exact mounted page editor, never a second editor or a
// synthetic click on a neighbouring card. Disposal revokes that capability.
const framingOpeners = new WeakMap();
export function openPageFraming(root, stillTarget, returnFocus) {
  return framingOpeners.get(root)?.(false, stillTarget, returnFocus) ?? Promise.resolve(false);
}

export function mountPageCapture(root, payload, edits, card = {}, frame) {
  const doc = root.ownerDocument;
  const local = payload.source.kind === "capture_revision" ? payload.source.identity : null;
  const research = payload.source.kind === "research_page_revision" ? payload.source : null;
  const state = sessionFor(edits, payload);
  const panel = doc.createElement("section");
  panel.className = "z32-page-capture";
  panel.setAttribute("aria-label", "Page capture");
  root.append(panel);
  let disposed = false, dialog = null, observer = null;
  const articleEligible = !!(frame && edits?.beginArticle && card.placement === "content" && card.rowWords && (local || research));
  let articleSession = null, articleError = "";
  function closeArticle(refresh = true) {
    const session = articleSession;
    if (!session) return;
    articleSession = null;
    session.abort.abort();
    session.unsubscribe?.();
    session.dispose?.();
    edits.endArticle(session.token, refresh && session.changed);
    if (!disposed && !session.changed) {
      if (session.returnFocus?.isConnected) session.returnFocus.focus();
      else focus("presentation");
    }
  }
  async function openArticle(play = false, stillTarget = () => true, returnFocus) {
    if (!articleEligible || disposed || articleSession || state.busy || state.comparing || !edits.writable || !stillTarget()) return false;
    const token = edits.beginArticle();
    if (!token) return false;
    const session = { token, abort: new AbortController(), changed: false, working: true, returnFocus };
    articleSession = session;
    articleError = "";
    const current = () => !disposed && articleSession === session && edits.article === token && edits.writable && stillTarget();
    let projection;
    try {
      projection = await edits.articlePresentation(card, session.abort.signal);
      if (!current()) { closeArticle(false); return false; }
      if (!projection) throw Error("The saved article or its narration is unavailable.");
      const transact = async (before, action) => {
        if (!current() || before !== projection || session.working) return { ok: false };
        session.working = true;
        try {
          const result = await action();
          if (!result.ok) return result;
          session.changed = true;
          const next = await edits.articlePresentation(card, session.abort.signal);
          if (!current() || !next) return { ok: false, message: "Presentation saved; reopen to refresh." };
          projection = next;
          return { ...result, projection: next };
        } finally { session.working = false; }
      };
      // The zoom offered on first open becomes the shot when the person is done with it.
      const finishEditor = async () => {
        if (projection.unsaved && current()) {
          const { frames, groups } = projection.saved;
          const result = await transact(projection, () => edits.setArticlePresentation(card, projection, frames, groups, "Add Page presentation", null));
          if (!result.ok && !session.changed && articleSession === session)
            articleError = result.message || "Page presentation could not be saved. Open it again.";
        }
        closeArticle();
        if (articleError) redraw();
      };
      if (play) session.dispose = mountArticlePlayer(frame, projection, () => closeArticle());
      else session.dispose = mountYouTubePresentationEditor({ frame, card: { ...card, title: card.detail ?? card.rowName ?? "Saved article" },
        projection, current, onDone: () => { void finishEditor(); },
        // Escape only looks: the offered zoom is saved by Done alone.
        onLeave: () => closeArticle(),
        articlePreview: { createClock: createArticlePreviewClock, paint: paintArticleFrame },
        commit: (before, frames, groups, label) => transact(before, () => edits.setArticlePresentation(card, before, frames, groups, label, null)),
        history: (before, direction) => transact(before, () => edits.articleHistory(card, before, direction)),
        historyAvailable: direction => edits.articleHistoryAvailable(card, direction) });
      session.working = false;
      session.unsubscribe = edits.subscribe(next => {
        if (!current() || (!session.working && next?.revision !== projection.identity.revision)) {
          articleError = "The script changed. Reopen Page presentation.";
          closeArticle(); redraw();
        }
      });
      return true;
    } catch (error) {
      if (articleSession === session) {
        articleError = error.message || "Page presentation unavailable.";
        closeArticle(); redraw();
      }
      return false;
    }
  }

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const button = (name, text, className, fn, disabled = false) => {
    const node = el("button", className, text);
    node.type = "button";
    node.disabled = disabled;
    node.setAttribute("data-z32-page", name);
    node.addEventListener("click", () => { void fn(); });
    return node;
  };
  const find = name => (dialog ?? panel).querySelector(`[data-z32-page="${name}"]:not(:disabled)`);
  const focus = name => find(name)?.focus();
  const heldHere = () => panel.contains(doc.activeElement) || dialog?.contains(doc.activeElement) ? doc.activeElement.getAttribute("data-z32-page") : null;
  const redraw = () => { if (state.view) state.view(); };

  async function ask(command) {
    try { return await edits.pageCapture(payload.payloadId, command, payload); }
    catch { return { ok: false, message: "Page capture could not be confirmed." }; }
  }
  async function read(command) {
    for (let attempt = 1; ; attempt++) {
      const result = await ask(command);
      const again = !result.status || result.status === 409;
      if (result.ok || state.ended || !again || attempt === readAttempts) return result;
      await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    }
  }
  function finish(result) {
    state.busy = false;
    if (!result.ok) state.error = { head: result.status === 503 ? "Page capture isn’t available" : result.status === 400
      ? "That link can’t be captured" : "Page capture stopped", body: result.message || "The page capture could not be confirmed." };
    redraw();
  }
  async function follow() {
    if (state.ended) return;
    if (queued.has(state.job.state)) {
      state.timer = setTimeout(() => {
        const next = async () => {
          const result = await read({ kind: "job", jobId: state.job.jobId });
          if (state.ended) return;
          if (!result.ok) { finish(result); return; }
          state.job = result.value;
          await follow();
        };
        // Between two drawings, or with the card gone, nothing is asked for.
        if (state.view) void next(); else state.waiting = next;
      }, pollMs);
      return;
    }
    if (!ready.has(state.job.state)) { finish({ ok: true }); return; }
    const preview = await read({ kind: "preview", jobId: state.job.jobId });
    if (state.ended) return;
    if (preview.ok) {
      const { rasterBase64: _bytes, ...candidate } = preview.value;
      state.candidate = { ...candidate, picture: keepPicture(preview.value) };
    }
    // Move on to the choice only if the writer is still here, not typing somewhere else.
    const here = !!state.view && state.focused?.();
    finish(preview);
    if (here) state.focus?.(local ? "compare" : "place");
  }
  async function start(command) {
    if (state.busy) return;
    clearTimeout(state.timer);
    Object.assign(state, { busy: true, error: null, job: null, candidate: null, kept: false, accepted: false });
    redraw();
    // The same command names the same job, so asking again never captures twice.
    let result = await (command.kind === "refresh" ? ask(command) : read(command));
    if (command.kind === "refresh" && !result.ok && (!result.status || result.status === 409)) {
      // Someone else may have refreshed it. Ask what is current, then try the same request again.
      const now = await read({ kind: "current" });
      if (now.ok) result = await read({ ...command, expectedCaptureRowVersion: now.value.captureRowVersion });
    }
    if (state.ended) return;
    if (!result.ok) { finish(result); return; }
    state.job = result.value;
    await follow();
  }
  async function place() {
    const command = capturePlacement(state.candidate, state.accepted, payload.pageFraming);
    if (!command || state.busy) return;
    state.busy = true;
    state.error = null;
    redraw();
    const result = await edits.pagePlace(payload.payloadId, command, null, payload);
    if (!state.ended) { state.comparing = false; finish(result); }
    if (result.ok) doc.querySelector(`[data-z32-payload="${payload.payloadId}"] [data-z32-page="toggle"]`)?.focus();
  }

  const box = (kind, head, ...children) => {
    const node = el("div", "z32-page-box z32-page-" + kind);
    node.setAttribute("role", kind === "failed" ? "alert" : "status");
    node.append(el("b", "", head), ...children);
    return node;
  };
  const working = text => {
    const bar = el("span", "z32-page-bar");
    bar.setAttribute("aria-hidden", "true");
    bar.append(el("i"));
    return box("working", text, bar);
  };
  const failed = () => {
    if (state.error) return box("failed", state.error.head, el("span", "", state.error.body));
    if (!state.job || queued.has(state.job.state) || ready.has(state.job.state)) return null;
    const said = captureFailure(state.job, !!local);
    const node = box("failed", said.head + (state.job.finishedAt ? " · " + clock(state.job.finishedAt) : ""), el("span", "", said.body));
    if (said.retry && edits) node.append(button("retry", local ? "Retry refresh" : "Retry capture", "", () =>
      start({ kind: "retry", jobId: state.job.jobId, expectedCaptureRowVersion: state.job.captureRowVersion })));
    return node;
  };
  const picture = (label, view, className) => {
    const img = el("img", className);
    img.alt = label;
    img.src = view.url;
    return img;
  };
  function acceptWarnings() {
    if (state.candidate.identity.status !== "review_required") return null;
    const label = el("label", "z32-page-accept"), check = el("input");
    check.type = "checkbox";
    check.checked = state.accepted;
    check.setAttribute("data-z32-page", "accept");
    check.addEventListener("change", () => { state.accepted = check.checked; redraw(); focus("accept"); });
    label.append(check, el("span", "", "Use it with these capture warnings: " + warningText(state.candidate.identity.warningCodes)));
    return label;
  }
  const blockedByWarnings = () => state.candidate.identity.status === "review_required" && !state.accepted;

  function toggle(label, sub, view) {
    const node = button("toggle", "", "z32-page-toggle", () => {
      state.open = !state.open;
      redraw();
      focus("toggle");
    });
    node.setAttribute("aria-expanded", String(state.open));
    if (sub !== null) {
      const thumb = el("span", "z32-page-thumb");
      thumb.setAttribute("aria-hidden", "true");
      if (view) thumb.append(picture("", view));
      node.append(thumb);
    }
    const words = el("span", "z32-page-words");
    words.append(el("b", "", label));
    if (sub) words.append(el("small", "", sub));
    const chevron = el("span", "z32-page-chevron", state.open ? "▴" : "▾");
    chevron.setAttribute("aria-hidden", "true");
    node.append(words, chevron);
    if (sub !== null) node.setAttribute("aria-label", "Capture used by this placement: " + label + ". " + (state.open ? "Hide" : "Show") + " details");
    return node;
  }
  function details(rows, note) {
    const node = el("div", "z32-page-info"), list = el("dl");
    for (const [name, value] of rows) if (value) list.append(el("dt", "", name), el("dd", "", value));
    node.append(list, el("p", "", note));
    return node;
  }

  function drawAdd() {
    const nodes = [toggle("Add a page", null)];
    if (!state.open) return state.busy ? [...nodes, working("Capturing page…")] : nodes;
    const body = el("div", "z32-page-info");
    const problem = failed();
    if (state.busy) body.append(working(state.candidate ? "Placing page…" : "Capturing page…"));
    else if (state.candidate) {
      const { candidate } = state;
      body.append(el("b", "", "Page picture · " + clock(candidate.identity.committedAt)),
        picture("Page picture", candidate.picture, "z32-page-picture"));
      if (problem) body.append(problem);
      const accept = acceptWarnings();
      if (accept) body.append(accept);
      const actions = el("div", "z32-page-actions");
      actions.append(button("place", "Place page", "z32-page-primary", place, blockedByWarnings()),
        button("cancel", "Cancel", "", () => {
          Object.assign(state, { candidate: null, job: null, error: null });
          redraw();
          focus("url");
        }));
      body.append(actions);
    } else {
      const label = el("label", "", "Link"), url = el("input");
      url.type = "url";
      url.value = state.input;
      url.placeholder = "https://";
      url.setAttribute("data-z32-page", "url");
      label.append(url);
      const capture = () => {
        if (!state.input.trim()) return undefined;
        return start({ kind: "acquire", commandId: crypto.randomUUID(), url: state.input.trim(), regionIntent: { kind: "full_viewport" } });
      };
      const go = button("capture", "Capture page", "z32-page-primary", capture, !state.input.trim());
      url.addEventListener("input", () => { state.input = url.value; go.disabled = !state.input.trim(); });
      url.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); void capture(); } });
      const actions = el("div", "z32-page-actions");
      actions.append(go, button("close", "Cancel", "", close));
      if (problem) body.append(problem);
      body.append(label, el("span", "", "Web page · VERA saves a picture of the page."), actions);
    }
    return [...nodes, body];
  }

  function drawLocal() {
    const view = pictures.get(local.revisionId);
    const nodes = [toggle(captureName(view) + " · " + clock(local.committedAt), pageName(view) ?? "Web page picture", view)];
    const { candidate } = state;
    if (state.open) {
      const info = details([["Captured", clock(local.committedAt)], ["How", "Public page, VERA’s capture browser"], ["Source", pageName(view)],
        ["Other captures", candidate ? captureName(candidate) + " · " + clock(candidate.identity.committedAt) : ""]],
      "This placement uses this exact capture until you change it here. Builds keep the capture they were made with." +
        (edits ? " VERA checks for changes only when someone uses Refresh capture." : ""));
      if (edits) info.append(button("refresh", state.busy ? "Refreshing…" : "Refresh capture", "", () => start({ kind: "refresh",
        commandId: crypto.randomUUID(), captureId: local.captureId, expectedCaptureRowVersion: view.captureRowVersion }), state.busy || !view));
      nodes.push(info);
    }
    if (state.busy) nodes.push(working(state.candidate ? "Changing capture…" : "Refreshing capture…"));
    const problem = failed();
    if (problem) nodes.push(problem);
    if (candidate && !state.busy) {
      const compare = button("compare", "Compare captures", "", () => { state.comparing = true; redraw(); });
      compare.setAttribute("aria-haspopup", "dialog");
      if (state.kept) {
        const quiet = el("div", "z32-page-quiet");
        quiet.append(el("span", "", captureName(candidate) + " available · not used here"), compare);
        nodes.push(quiet);
      } else nodes.push(box("newer", "Newer capture available · " + clock(candidate.identity.committedAt), el("span", "",
        (candidate.identity.rasterDigest === local.rasterDigest ? "The page looks the same." : "The page changed.") +
        " This placement keeps " + (view?.revisionNumber ? "capture " + view.revisionNumber : "its capture") + " unless you choose otherwise."), compare));
    }
    return nodes;
  }

  function drawResearch() {
    const cues = payload.pageCues?.length ?? 0;
    const nodes = [toggle("Page revision " + research.revision, cues ? cues + (cues === 1 ? " cue set up" : " cues set up") : "No highlights")];
    if (state.open) nodes.push(details([["Page", "Revision " + research.revision], ["From", "Research"]],
      "This placement uses this exact capture until you change it here. Builds keep the capture they were made with."));
    return nodes;
  }

  function drawDialog() {
    const { candidate } = state, view = pictures.get(local.revisionId);
    const now = captureName(view), next = captureName(candidate);
    // Two captures with no number would otherwise read the same.
    const [oldName, newName] = now === next ? ["Current capture", "New capture"] : [now, next];
    const node = el("dialog", "z32-page-compare");
    node.setAttribute("aria-label", "Compare captures");
    const title = el("h3", "", "Compare captures" + (card.rowName ? " · “" + card.rowName + "”" : ""));
    title.tabIndex = -1;
    title.setAttribute("data-z32-page", "title");
    const shut = button("shut", "✕", "z32-page-shut", closeDialog);
    shut.setAttribute("aria-label", "Close without changing the capture");
    const head = el("header");
    head.append(title, shut);
    const pair = el("div", "z32-page-pair");
    const side = (name, sub, shown) => {
      const column = el("div");
      column.append(el("b", "", name), el("small", "", sub));
      if (shown) column.append(picture(name, shown));
      pair.append(column);
    };
    side(oldName + " · in use here", clock(local.committedAt), view);
    side(newName + " · newer", clock(candidate.identity.committedAt), candidate.picture);
    const scope = el("div", "z32-page-scope");
    scope.append(el("b", "", "This choice changes only this placement."),
      el("span", "", "Other placements and every earlier build keep the capture they use."));
    const actions = el("div", "z32-page-actions");
    const lower = name => name[0].toLowerCase() + name.slice(1);
    actions.append(button("use", "Use " + lower(newName) + " here", "z32-page-primary", place, blockedByWarnings() || state.busy),
      button("keep", "Keep " + lower(oldName), "", () => {
        Object.assign(state, { comparing: false, kept: true });
        redraw();
        focus("toggle");
      }), el("small", "", "Esc closes without changing anything."));
    node.append(head, pair, el("span", "", candidate.identity.rasterDigest === local.rasterDigest
      ? "The whole page, side by side. The two pictures are the same." : "The whole page, side by side."));
    const accept = acceptWarnings();
    if (accept) node.append(accept);
    node.append(scope, actions);
    node.addEventListener("cancel", event => { event.preventDefault(); closeDialog(); });
    return node;
  }
  function closeDialog() {
    state.comparing = false;
    redraw();
    focus("compare");
  }
  function close() {
    state.open = false;
    redraw();
    focus("toggle");
  }

  function draw(held = heldHere()) {
    if (disposed) return;
    dialog?.parentNode?.remove();
    dialog = null;
    panel.replaceChildren(...(local ? drawLocal() : research ? drawResearch() : drawAdd()));
    if (articleEligible) {
      panel.append(button("presentation", "Cues and framing", "z32-page-primary", () => openArticle(), state.busy));
      if (articleError) panel.append(box("failed", articleError));
    }
    if (state.comparing && state.candidate && local) {
      dialog = drawDialog();
      // Outside the card, which other parts of the page move and draw again: a moved
      // window stops being modal.
      const layer = el("div", "z32-page-capture z32-page-layer");
      contain(layer);
      layer.append(dialog);
      doc.body.append(layer);
      dialog.showModal();
      if (!held || !find(held)) focus("title");
    }
    // The controls were made again: keep the writer's place, or stay on the card.
    if (held && !(dialog && !find(held))) (find(held) ?? find("toggle"))?.focus();
  }
  async function loadPicture() {
    if (!edits || pictures.has(local.revisionId)) return;
    const result = await read({ kind: "current" });
    if (result.ok && result.value.identity?.revisionId === local.revisionId) keepPicture(result.value);
    else if (state.open && !state.error) state.error = { head: "The saved picture can’t be shown", body: result.message };
    if (!state.ended) redraw();
  }

  // The card's own keys and drag must not act on what is typed or pressed in here.
  function contain(node) {
    for (const type of ["click", "dblclick", "mousedown", "pointerdown", "keyup", "input", "beforeinput", "paste", "cut", "copy", "dragstart"])
      node.addEventListener(type, event => { event.stopPropagation(); });
    node.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key !== "Escape" || !dialog && !state.open) return;
      event.preventDefault();
      if (dialog) closeDialog(); else close();
    });
  }
  contain(panel);
  const activateShot = event => {
    if (!articleEligible || event.defaultPrevented || event.target.closest("button,input,a,[data-vmore],[data-cmt-marker]")) return;
    if (event.type === "keydown" && (event.target !== root || !["Enter", " "].includes(event.key))) return;
    event.preventDefault(); event.stopPropagation();
    void openArticle(true);
  };
  if (articleEligible) {
    framingOpeners.set(root, openArticle);
    root.addEventListener("click", activateShot);
    root.addEventListener("keydown", activateShot);
  }

  state.view = () => { draw(); };
  state.focused = () => heldHere() !== null;
  state.focus = focus;
  const view = state.view, held = state.held;
  state.held = null;
  // A new drawing of the page takes the place of the one the writer was working in.
  draw(doc.activeElement && doc.activeElement !== doc.body ? null : held);
  if (state.waiting) { const next = state.waiting; state.waiting = null; void next(); }
  if (local && edits && !pictures.has(local.revisionId)) {
    const Observer = doc.defaultView?.IntersectionObserver;
    if (Observer) {
      observer = new Observer(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        void loadPicture();
      });
      observer.observe(panel);
    }
  }
  return () => {
    observer?.disconnect();
    if (state.view === view) { state.view = null; state.held = heldHere(); }
    disposed = true;
    framingOpeners.delete(root);
    closeArticle(false);
    root.removeEventListener("click", activateShot); root.removeEventListener("keydown", activateShot);
    dialog?.parentNode?.remove();
    panel.remove();
  };
}
