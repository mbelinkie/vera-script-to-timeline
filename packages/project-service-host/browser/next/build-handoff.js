import { drawBuildMessage, kinds, producerOf } from "./build-messages.js";

const phases = { sent: "Sent", building: "Building", polishing: "Polishing",
  exporting: "Exporting", ready_to_watch: "Ready to watch" };

function node(tag, text = "", attributes = {}) {
  const element = document.createElement(tag);
  element.textContent = text;
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function button(text, activate, { primary = false, disabled = false, submit = false } = {}) {
  const control = node("button", text, { type: submit ? "submit" : "button",
    class: "ps-btn ps-btn-tall" + (primary ? " ps-btn-gold" : "") });
  control.disabled = disabled;
  if (activate) control.addEventListener("click", activate);
  return control;
}

const row = (...children) => {
  const actions = node("div", "", { class: "ps-actions ps-wrap" });
  actions.append(...children);
  return actions;
};

function field(title, control) {
  // Keep the label independent of the selected option's text.
  const label = node("div", "", { class: "ps-field" });
  control.id ||= "handoff-" + title.toLowerCase().replaceAll(" ", "-");
  label.append(node("label", title, { for: control.id }), control);
  return label;
}

const editorOf = request => request.editorName ?? "the Editor";

/** One project surface, independent of the script/tab redraws. All actions go through the signed-in API. */
export function mountBuildHandoff(frame, { projectId, role, headers, shownHead, scriptDocument, onGuard }) {
  const lifetime = new AbortController(), { signal } = lifetime;
  const projectPath = "/authoring/projects/" + projectId;
  const requests = "/build-requests";
  const bar = node("section", "", { class: "handoff-bar", "aria-label": "Build handoff" });
  const banner = node("div", "", { class: "handoff-banner" });
  const alert = node("div", "", { role: "status", class: "handoff-notice" });
  const dialog = node("dialog", "", { class: "handoff-dialog", id: "r32-build", "aria-labelledby": "handoff-title" });
  const heading = node("h2", "", { id: "handoff-title", tabindex: "-1" });
  const body = node("fieldset", "", { class: "handoff-body" });
  const problem = node("p", "", { role: "alert", class: "handoff-problem" });
  const close = button("Close", () => dialog.close());
  dialog.append(row(heading, close), body, problem);
  const edit = button("Edit script", () => show("edit"));
  bar.append(banner, row(edit, alert));
  frame.prepend(bar);
  frame.after(dialog);
  let current, lastResult, confirmed, unavailable = false, busy = false, reading = false;
  let screen, shownBanner, source, submitKey, submittedId, focusReturn, historical;
  let linkedRequest = new URL(location.href).searchParams.get("buildRequest");
  let openRequest = new URLSearchParams(location.hash.slice(1)).get("build-request");
  let mutation = 0;
  const producer = () => role() === "producer";
  const available = () => ["editor", "producer"].includes(role());
  function guard() {
    const guarded = producer() && !!current && current.id !== confirmed;
    onGuard(guarded);
    edit.hidden = !guarded;
    drawBarVisibility();
  }

  async function api(path, method = "GET", payload) {
    const response = await fetch(projectPath + path, {
      method, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { ...headers(), ...(payload && { "Content-Type": "application/json" }) },
      ...(payload && { body: JSON.stringify(payload) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
    return value;
  }

  function show(mode, from = document.activeElement) {
    if (!dialog.open) {
      focusReturn = from;
      dialog.showModal();
    }
    screen = mode;
    problem.textContent = "";
    render();
    heading.focus();
  }

  dialog.addEventListener("close", () => {
    screen = null;
    historical = null;
    (focusReturn?.isConnected ? focusReturn : frame.querySelector("[data-r32build-btn]"))?.focus();
  });

  function setRequest(next) {
    current = next?.id && next.id === current?.id
      ? { producerName: current.producerName, editorName: current.editorName, ...next }
      : next;
    guard();
    drawBar();
  }

  function drawBarVisibility() {
    bar.hidden = !available() || unavailable || edit.hidden && banner.hidden && !alert.textContent;
  }

  function drawBar() {
    const incoming = current?.unread && current;
    const key = incoming && [producer(), incoming.id, incoming.producerName].join("|");
    if (key === shownBanner && banner.hidden === !incoming) { drawBarVisibility(); return; }
    shownBanner = key;
    banner.hidden = !incoming;
    drawBarVisibility();
    if (!incoming) { banner.replaceChildren(); return; }
    drawBuildMessage(banner, incoming, producer(), () => openMessage(incoming));
  }

  function openMessage(request) {
    show("status");
    if (request.unread) void act(async () => setRequest(await change(request, "seen")), { redraw: false });
  }

  function receive({ request, status }) {
    if (status) {
      unavailable = [401, 403, 404].includes(status);
      if (unavailable) {
        setRequest(null);
        dialog.close();
      } else alert.textContent = "Can’t check the build request right now.";
    } else {
      unavailable = false;
      const before = current;
      setRequest(request);
      const changed = ["id", "status", "jobStatus", "reasonCode", "videoUrl", "producerName", "editorName", "emailStatus"]
        .some(field => request?.[field] !== before?.[field]);
      alert.textContent = "";
      if (screen === "compose" && submittedId && request?.id === submittedId) {
        submittedId = null;
        lastResult = null;
        show("status");
      } else if (changed && screen === "status") renderStatus();
      if (openRequest) {
        const requestId = openRequest;
        openRequest = null;
        const address = new URL(location.href), fragment = new URLSearchParams(address.hash.slice(1));
        fragment.delete("build-request");
        address.hash = fragment.toString();
        history.replaceState(history.state, "", address);
        if (request?.id === requestId) openMessage(request);
      }
    }
    drawBarVisibility();
  }

  // A comments refresh can finish after a handoff action or a direct status read.
  function observe() {
    if (signal.aborted || busy || reading || !available()) return;
    const since = mutation, observedRole = role();
    return result => {
      if (result && !signal.aborted && !busy && since === mutation && observedRole === role()) receive(result);
    };
  }

  async function refresh() {
    if (signal.aborted) return;
    if (!available()) {
      setRequest(null);
      dialog.close();
      return;
    }
    if (busy || reading || document.hidden) return;
    const since = ++mutation, observedRole = role();
    const accept = observe();
    reading = true;
    try {
      accept(await api(requests));
      if (linkedRequest && !unavailable) {
        const result = await api(requests + "/" + encodeURIComponent(linkedRequest)).catch(() => null);
        if (!signal.aborted && !busy && since === mutation && observedRole === role()) {
          linkedRequest = null;
          if (result?.request && Object.hasOwn(phases, result.request.status)) {
            setRequest(result.request);
            show("status");
          } else {
            historical = result?.request;
            show("historical");
          }
        }
      }
    } catch (error) {
      accept({ status: error.status ?? 503 });
    } finally {
      reading = false;
    }
  }

  const change = (request, action, input) => api(requests + "/" + request.id + "/" + action, "POST", input);

  async function act(work, { redraw = true } = {}) {
    if (busy) return;
    busy = true;
    mutation++;
    problem.textContent = "";
    body.disabled = true;
    dialog.setAttribute("aria-busy", "true");
    try {
      await work();
      if (redraw && dialog.open) {
        render();
        heading.focus();
      }
    } catch (error) {
      if (!signal.aborted) problem.textContent = error.status === 403 ? "You no longer have permission for this action."
        : ["stale_snapshot", "saved_head_pending"].includes(error.message) ? "The script changed. Check the latest saved version and try again."
        : error.message === "invalid_transition" ? "The request has changed. Open Build to see its current status."
        : error.message === "invalid_build_request" ? "Check the request or video link and try again."
        : error.message === "settings_unavailable" ? "Save the project’s build settings first."
        : "VERA couldn’t complete that action. Try again.";
    } finally {
      busy = false;
      body.disabled = false;
      dialog.removeAttribute("aria-busy");
      void refresh();
    }
  }

  function headingText(text) { heading.textContent = text; }
  function describe(text) { body.append(node("p", text)); }
  /** Said before the press, because the build report is not shown here. #2553 delivers the effect for Tables. */
  function describeBackgrounds() {
    const count = (scriptDocument()?.activeDraft.blocks ?? []).flatMap(block => block.type === "narration" && block.state === "active" ? block.overlayEvents ?? [] : [])
      .filter(event => event.table && event.backgroundEffect?.enabled).length;
    if (count) describe("The blurred and darkened background behind " + (count === 1 ? "1 graphic" : count + " graphics") +
      " isn’t available in Resolve yet. The build leaves the background as it is.");
  }
  function note(request) {
    if (request.note) body.append(node("blockquote", request.note));
  }
  function actions(...controls) { body.append(row(...controls)); }
  function renderStatus() {
    const focus = body.contains(document.activeElement) ? document.activeElement.textContent : null;
    render();
    if (focus !== null) {
      ([...body.querySelectorAll("button, a")].find(control => control.textContent === focus) ?? heading).focus();
    }
  }

  function buildInput(head) {
    return { mode: "studio", expectedRevision: head.revision, expectedDigest: head.digest,
      idempotencyKey: crypto.randomUUID(), selectedSources: [], render: false, delivery: false };
  }

  function compose(previous) {
    source = previous;
    submitKey = crypto.randomUUID();
    submittedId = null;
    show("compose");
    void loadEditors();
  }

  async function loadEditors() {
    const select = dialog.querySelector("#handoff-editor");
    const send = dialog.querySelector("#handoff-send");
    try {
      const { members } = await api("/members");
      if (!select.isConnected) return;
      const editors = members.filter(member => member.role === "editor");
      for (const member of editors) {
        select.add(node("option", member.displayName ?? "Member " + member.actorId.slice(0, 8), { value: member.actorId }));
      }
      if (editors.some(member => member.actorId === source?.editorId)) select.value = source.editorId;
      if (!editors.length) problem.textContent = "Add an Editor to this project before sending a request.";
      send.disabled = select.disabled = !editors.length;
      select.dispatchEvent(new Event("change"));
    } catch {
      if (select.isConnected) problem.textContent = "Can’t load the project’s Editors. Reopen the form to try again.";
    }
  }

  function renderCompose() {
    headingText(source ? "What should change?" : "Ask someone to build");
    describe(source ? "Edit the script, or just write a note about the video." : "Sending this request approves the saved version of the script.");
    const form = node("form", "", { class: "handoff-body" });
    const kind = node("fieldset", "", { class: "ps-fieldset" });
    const rough = node("input", "", { type: "radio", name: "kind", value: "rough_cut" });
    const finished = node("input", "", { type: "radio", name: "kind", value: "finished_video" });
    const lock = node("input", "", { type: "checkbox" });
    const lockLabel = node("label", "", { class: "ps-row" });
    const lockWords = node("span", "Lock the script for Editors");
    lockLabel.append(lock, lockWords);
    finished.checked = source?.kind !== "rough_cut";
    rough.checked = !finished.checked;
    lock.checked = finished.checked;
    kind.addEventListener("change", () => { lock.checked = finished.checked; });
    const choice = (control, words) => {
      const label = node("label", "", { class: "ps-row" });
      label.append(control, words);
      return label;
    };
    kind.append(node("legend", "What do you want?"),
      choice(rough, "Rough cut"), choice(finished, "Finished video"));
    const editor = node("select", "", { class: "ps-select", id: "handoff-editor", required: "" });
    editor.disabled = true;
    editor.addEventListener("change", () => {
      lockWords.textContent = editor.value ? "Lock the script for Editors while " +
        editor.selectedOptions[0].textContent + " works" : "Lock the script for Editors";
    });
    const message = node("textarea", "", { class: "ps-textarea", rows: "3", maxlength: "8000" });
    const send = button("Send request", null, { primary: true, submit: true, disabled: true });
    send.id = "handoff-send";
    form.append(kind, field("Who", editor), field("Note", message), lockLabel,
      row(send, button("Cancel", () => show("status"))));
    form.addEventListener("input", () => { submitKey = crypto.randomUUID(); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const editorName = editor.selectedOptions[0].textContent;
      const input = { requestId: submitKey, editorId: editor.value,
        kind: finished.checked ? "finished_video" : "rough_cut", note: message.value, lockScript: lock.checked };
      void act(async () => {
        const head = await shownHead();
        if (!head) throw new Error("saved_head_pending");
        submittedId = input.requestId;
        const created = await api(requests, "POST", { ...input, sourceRevision: head.revision, sourceDigest: head.digest });
        submittedId = null;
        setRequest({ ...created, editorName });
        lastResult = null;
        screen = "status";
      });
    });
    body.append(form);
  }

  function review(request, outcome) {
    return act(async () => {
      await change(request, "review", { outcome });
      setRequest(null);
      lastResult = outcome;
      if (outcome === "needs_changes") compose(request);
    }, { redraw: outcome !== "needs_changes" });
  }

  function copy(control, text) {
    void navigator.clipboard.writeText(text).then(() => { control.textContent = "Copied"; },
      () => { problem.textContent = "Couldn’t copy the message."; });
  }

  function copyHandoff(request, text) {
    if (request.emailStatus === "copy_message") describe("VERA couldn’t confirm the email. Use Copy message to tell them.");
    const url = new URL(location.pathname === "/p/" + projectId + "/authoring" ? location.pathname : "/", location.origin);
    if (url.pathname === "/") url.searchParams.set("project", projectId);
    url.searchParams.set("buildRequest", request.id);
    const message = button("Copy message", () => copy(message, text + "\n" + url.href));
    return message;
  }

  function watchVideo(request) {
    const url = URL.parse(request.videoUrl ?? "");
    if (url && ["https:", "http:"].includes(url.protocol)) body.append(node("a", "Watch video",
      { href: url.href, target: "_blank", rel: "noopener noreferrer" }));
  }

  function renderHistorical(request) {
    if (!request) {
      describe("You can’t open this build request.");
      return;
    }
    headingText(kinds[request.kind] + " with " + editorOf(request));
    note(request);
    describe(request.status === "taken_back" ? "This request was taken back." : "This request is closed.");
    if (request.status !== "taken_back") watchVideo(request);
  }

  function renderProducer(request) {
    if (!request) {
      if (lastResult === "approved") describe("You approved the video. The request is closed and the script is unlocked.");
      else describe("Ask the person who has Resolve. They get the script exactly as it is when you send it.");
      describeBackgrounds();
      actions(button("Ask someone to build", () => compose(), { primary: true }),
        button("Build in Resolve", () => void act(async () => {
          const head = await shownHead();
          if (!head) throw new Error("saved_head_pending");
          await api("/builds", "POST", { buildClass: "preview", ...buildInput(head), expectedLiveSequence: head.liveSequence });
          lastResult = "self_build";
        })));
      if (lastResult === "self_build") describe("Build queued for Resolve.");
      return;
    }
    headingText(kinds[request.kind] + " with " + editorOf(request));
    note(request);
    const steps = node("ol", "", { class: "handoff-steps", "aria-label": "Request status" });
    for (const stage of ["sent", "building", request.kind === "rough_cut" ? "exporting" : "polishing", "ready_to_watch"]) {
      steps.append(node("li", phases[stage], stage === request.status ? { "aria-current": "step" } : {}));
    }
    body.append(steps);
    if (request.status === "sent" || request.emailStatus === "copy_message") {
      const message = copyHandoff(request, "I asked you for a " +
        kinds[request.kind].toLowerCase() + " in VERA." + (request.note ? "\n" + request.note : ""));
      actions(message, ...(request.status === "sent" ? [button("Take back the request", () => show("take-back"))] : []));
    }
    if (request.videoUrl) {
      watchVideo(request);
      actions(button("Looks good", () => void review(request, "approved"), { primary: true }),
        button("Needs changes", () => void review(request, "needs_changes")));
    }
  }

  function start(request, command = "start") {
    return act(async () => {
      if (request.reusesTimeline) setRequest(await change(request, "reuse"));
      else {
        const job = await change(request, command, { ...buildInput({ revision: request.sourceRevision, digest: request.sourceDigest }),
          buildClass: "release", checkpointId: request.checkpointId });
        setRequest({ ...request, status: "building", jobId: job.jobId, jobStatus: job.status, reasonCode: job.reasonCode });
      }
      screen = "status";
    });
  }

  function renderEditor(request) {
    if (!request) {
      headingText("Nothing to build");
      const reason = node("p", "A Producer needs to ask for a build first.", { id: "handoff-build-reason" });
      const build = button("Build in Resolve", null, { disabled: true });
      build.setAttribute("aria-describedby", reason.id);
      body.append(reason, row(build));
      return;
    }
    const finished = request.kind === "finished_video";
    headingText(producerOf(request) + " asked for a " + kinds[request.kind].toLowerCase());
    note(request);
    if (request.status === "sent") {
      describe(request.reusesTimeline ? "The script hasn’t changed. Keep working in the same timeline." :
        finished ? "Build it, polish it in Resolve, then export." : "Build and export. Don’t polish.");
      if (!request.reusesTimeline) describeBackgrounds();
      const caption = request.reusesTimeline ? "Continue in Resolve" : request.updateFromJobId ? "Build new timeline" : "Build in Resolve";
      actions(button(caption, () => request.updateFromJobId ? show("new-timeline") : void start(request), { primary: true }));
    } else if (request.status === "building") {
      if (request.jobStatus === "blocked" && ["source_unverified", "countdown_unavailable"].includes(request.reasonCode)) {
        describe("A required file is unavailable. Get a copy, then try the build again.");
        actions(button("Try build again", () => void act(() => api("/builds/" + request.jobId + "/resume", "POST")), { primary: true }));
      } else describe("Building");
    } else if (request.status === "ready_to_watch") {
      describe("Sent to " + producerOf(request));
      actions(copyHandoff(request, "Your video is ready to watch in VERA."));
    } else {
      describe(finished ? "Polish it in Resolve, then export the video." : "Export the rough cut.");
      const link = node("input", "", { type: "url", class: "ps-text", required: "", maxlength: "4096" });
      const form = node("form", "", { class: "handoff-body" });
      form.append(field("Video link", link), row(button("Send to " + producerOf(request), null, { primary: true, submit: true })));
      form.addEventListener("submit", event => {
        event.preventDefault();
        void act(async () => setRequest(await change(request, "deliver", { videoUrl: link.value.trim() })));
      });
      body.append(form);
    }
  }

  function requestQuestion(request, editing) {
    const sent = request.status === "sent";
    const editor = editorOf(request);
    headingText(editing ? sent ? "This script is with " + editor + " to build" : editor + " is working on this version" : "Take back the request?");
    describe(editing ? sent ? editor + " hasn’t started. Editing takes back your request and unlocks the script. Send it again when you’re ready."
      : "You can still edit. The script unlocks, and " + editor +
        " keeps working from the version you sent. Your changes go to " + editor + " with the next version."
      : "The script unlocks and " + editor + " will no longer see the request.");
    actions(button("Cancel", () => show("status")), button(editing ? sent ? "Take it back and edit" : "Edit anyway" : "Take back the request",
      () => void act(async () => {
        // Both buttons were shown for a particular stage. An intervening start must refresh the question.
        const next = await change(request, "edit", { stage: sent ? "sent" : "started" });
        if (editing) confirmed = request.id;
        setRequest(next.status === "taken_back" ? null : next);
        if (editing) dialog.close();
        else screen = "status";
      }), { primary: true }));
  }

  function render() {
    body.replaceChildren();
    const request = current;
    headingText("Build");
    if (current === undefined || unavailable) {
      describe(unavailable ? "You can’t open this build request." : "Checking for a build request…");
    } else if (screen === "historical") renderHistorical(historical);
    else if (screen === "compose") renderCompose();
    else if (request && ["edit", "take-back"].includes(screen)) requestQuestion(request, screen === "edit");
    else if (request && screen === "new-timeline") {
      headingText("A new timeline won’t have your work");
      describe("Cuts, volume, effects and color you did by hand stay in the old timeline. The old timeline isn’t deleted.");
      actions(button("Go back", () => show("status")), button("Build new timeline anyway", () => void start(request, "start-new"), { primary: true }));
    } else if (producer()) renderProducer(request);
    else renderEditor(request);
  }

  bar.hidden = banner.hidden = edit.hidden = true;
  void refresh();
  return {
    observe,
    refresh,
    open(from) {
      if (!available()) return;
      show("status", from);
      void refresh();
    },
    stop() {
      lifetime.abort();
      dialog.remove();
      bar.remove();
      onGuard(false);
    },
  };
}
