// S15: use real capture observations and exact saved identities, never a live webpage
// or a guessed thumbnail. The existing writer owns all durable changes.
const queued = new Set(["requested", "queued", "leased", "running"]);
const ready = new Set(["committed_ready", "committed_review_required"]);
const id = () => crypto.randomUUID();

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

export function mountPageCapture(root, payload, edits) {
  const doc = root.ownerDocument;
  const local = payload.source.kind === "capture_revision" ? payload.source.identity : null;
  const research = payload.source.kind === "research_page_revision";
  const panel = doc.createElement("section");
  panel.className = "z32-page-capture";
  const toggle = doc.createElement("button"), body = doc.createElement("div");
  toggle.type = "button";
  toggle.textContent = local ? "Capture · " + new Date(local.committedAt).toLocaleString() :
    research ? "Page capture · revision " + payload.source.revision : "Add a page";
  toggle.setAttribute("aria-expanded", "false");
  body.hidden = true;
  panel.append(toggle, body);
  root.append(panel);
  let disposed = false, timer, generation = 0, busy = false, current, job, candidate, input = "";
  const el = (tag, text) => { const node = doc.createElement(tag); if (text) node.textContent = text; return node; };
  const button = (text, fn, disabled = false) => {
    const b = el("button", text); b.type = "button"; b.disabled = disabled;
    b.addEventListener("click", event => { event.stopPropagation(); void fn(); });
    return b;
  };
  const status = text => { const node = el("p", text); node.setAttribute("role", "status"); body.append(node); };
  const picture = (label, value) => {
    if (!value?.rasterBase64) return;
    const img = el("img");
    img.alt = label;
    img.src = "data:image/png;base64," + value.rasterBase64;
    body.append(el("p", label), img);
  };
  const failure = result => {
    status(result?.message || "Page capture could not be confirmed.");
  };
  const request = async command => {
    try { return await edits.pageCapture(payload.payloadId, command, payload); }
    catch { return { ok: false, message: "Page capture could not be confirmed." }; }
  };
  function renderError(result) {
    render();
    failure(result);
  }
  function render() {
    if (disposed) return;
    body.replaceChildren();
    if (research) {
      status("Saved Page revision " + payload.source.revision + " · " + (payload.pageCues?.length ?? 0) + " cues");
      status("This placement keeps its saved revision.");
      return;
    }
    if (local) {
      status("Saved capture · " + local.revisionId);
      picture("Current page picture", current);
    }
    if (busy) { status(local ? "Refreshing page…" : "Capturing page…"); return; }
    if (candidate) {
      picture(local ? "New page picture" : "Page picture", candidate);
      status(local ? "Choose for this placement. The saved capture remains in use until you choose Use." : "Capture ready. Review the page picture before placing it.");
      const warning = candidate.identity?.status === "review_required";
      const check = el("input"); check.type = "checkbox";
      if (warning) {
        const label = el("label"); label.append(check, doc.createTextNode(" I accept the capture warnings: " +
          (candidate.identity.warningCodes ?? []).join(", "))); body.append(label);
      }
      const use = button(local ? "Use this capture" : "Place page", async () => {
        const command = capturePlacement(candidate, warning && check.checked, payload.pageFraming);
        if (!command || busy) return;
        busy = true; render();
        const result = await edits.pagePlace(payload.payloadId, command, null, payload);
        if (disposed) return;
        busy = false;
        if (!result.ok) renderError(result);
      }, warning);
      check.addEventListener("change", () => { use.disabled = !check.checked; });
      body.append(use, button(local ? "Keep current capture" : "Cancel", () => {
        candidate = null; job = null; render();
      }));
      return;
    }
    if (job && !queued.has(job.state) && !ready.has(job.state)) {
      status(local ? "Refresh failed. The saved capture has not changed." : "First capture refused or failed.");
      if (job.failureRecovery === "retry") body.append(button("Retry", () => start({ kind: "retry", jobId: job.jobId,
        expectedCaptureRowVersion: job.captureRowVersion })));
      body.append(button(local ? "Keep current capture" : "Try another link", () => { job = null; render(); }));
      return;
    }
    if (!edits?.writable) return;
    if (local) {
      body.append(button("Refresh capture", () => start({ kind: "refresh", commandId: id(),
        captureId: local.captureId, expectedCaptureRowVersion: current.captureRowVersion }), !current));
      return;
    }
    const label = el("label", "Paste the link");
    const url = el("input"); url.type = "url"; url.value = input; url.placeholder = "https://";
    label.append(url); body.append(label);
    const acquire = button("Capture page", () => {
      if (!url.value.trim()) return;
      input = url.value;
      return start({ kind: "acquire", commandId: id(), url: input, regionIntent: { kind: "full_viewport" } });
    }, !input.trim());
    url.addEventListener("input", () => { input = url.value; acquire.disabled = !input.trim(); });
    body.append(acquire);
  }
  async function poll(token, initial) {
    if (disposed || token !== generation) return;
    const result = initial ?? await request({ kind: "job", jobId: job.jobId });
    if (disposed || token !== generation) return;
    if (!result.ok) { busy = false; renderError(result); return; }
    job = result.value;
    if (queued.has(job.state)) {
      timer = setTimeout(() => void poll(token), 1000);
      return;
    }
    if (ready.has(job.state)) {
      const preview = await request({ kind: "preview", jobId: job.jobId });
      if (disposed || token !== generation) return;
      busy = false;
      if (!preview.ok) { renderError(preview); return; }
      candidate = preview.value;
    } else busy = false;
    render();
  }
  async function start(command) {
    if (busy || disposed) return;
    busy = true; candidate = null; job = null;
    const token = ++generation;
    render();
    await poll(token, await request(command));
  }
  toggle.addEventListener("click", async event => {
    event.stopPropagation();
    body.hidden = !body.hidden;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
    if (body.hidden) return;
    render();
    if (local && !current && edits?.writable && !busy) {
      const result = await request({ kind: "current" });
      if (disposed) return;
      if (result.ok) { current = result.value; render(); }
      else renderError(result);
    }
  });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape" && !body.hidden) {
      event.stopPropagation(); body.hidden = true; toggle.setAttribute("aria-expanded", "false"); toggle.focus();
    }
  });
  return () => { disposed = true; generation++; clearTimeout(timer); panel.remove(); };
}
