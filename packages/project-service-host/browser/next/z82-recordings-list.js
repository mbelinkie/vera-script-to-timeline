const WORK = {
  waiting: "Waiting",
  checking: "Checking file",
  preparing: "Making previews",
  lining_up_sound: "Lining up separate sound",
  finding_takes: "Finding takes",
  publishing: "Adding takes to the project",
};

const STOPPED = {
  cant_read: ["Couldn’t read", "The file may be missing, damaged, still copying, or have no sound."],
  check_sync: ["Check sync", "VERA couldn’t confidently line up the separate sound with the camera sound."],
  not_matched: ["Not matched", "VERA listened to it but couldn’t match it to this script."],
  unused_sound: ["Unused sound", "No clip uses this sound. Pair it again from the clip, or use it as its own recording."],
  failed: ["Import stopped", "Something went wrong while bringing in this file."],
  cancelled: ["Cancelled", "Import was cancelled for this file."],
};

const REASONS = {
  engine_missing: "The engine for finding takes isn’t installed on this computer.",
  uneven_frame_rate: "This file has an uneven frame rate. Choose a version with a constant frame rate.",
  changed: "The original file changed. Choose it again if it’s a new recording.",
  not_allowed: "The person who added this file can no longer edit this project.",
  disk_unavailable: "VERA couldn’t write to the import folder.",
  nudge_out_of_range: "That adjustment would move speech outside the recording.",
  not_separate_sound: "Choose a separate sound file for this clip.",
};

const running = file => file.working;
export const stopped = file => Object.hasOwn(STOPPED, file.status);
export const fileCount = count => count + (count === 1 ? " recording" : " recordings");
export const rowCount = count => count + (count === 1 ? " row" : " rows");
export const attentionCount = count => count + (count === 1 ? " needs attention" : " need attention");
export const unavailable = "This computer can’t import recordings.";
export function timeLeft(ms) {
  return ms === 0 ? "Less than a minute left" : "About " + Math.ceil(ms / 60_000) + " min left";
}

export function importSummary(files, estimates) {
  const active = files.filter(running);
  const ready = files.filter(file => file.published && file.status === "done").length;
  const warnings = files.filter(stopped).length;
  // The service's aggregate is zero even when no file has an estimate yet.
  const eta = active.some(file => file.remainingMs != null) && Number.isFinite(estimates) ? timeLeft(estimates) : "";
  const result = [];
  if (active.length) result.push("Bringing in " + fileCount(active.length), eta);
  if (ready) result.push(fileCount(ready) + " ready");
  if (warnings) result.push(attentionCount(warnings));
  return { active, ready, warnings, eta, text: result.filter(Boolean).join(" · ") };
}

const shortName = name => name.length > 48 ? name.slice(0, 24) + "…" + name.slice(-23) : name;

export function renderRecordingsList(screen, { add, action, showSync, drafts, snapshot, message, statusError, choosing, pending, back, review, hasTakes }) {
  const files = snapshot?.files.filter(file => file.status !== "done" || file.role !== "separate_sound") ?? [];
  const { active, ready, text } = importSummary(files, snapshot?.remainingMs);
  const card = add("section", "z82-import-card");
  card.setAttribute("aria-labelledby", "z82-import-heading");
  const heading = add("h2", "", active.length ? "Bringing in presenter footage" : files.length ? "Presenter footage" : "Add recordings");
  heading.id = "z82-import-heading";
  heading.tabIndex = -1;
  card.append(heading);
  if (files.length) card.append(add("p", "z82-muted", fileCount(files.length)));
  if (text) {
    const summary = add("p", "z82-import-summary", text);
    summary.setAttribute("role", "status");
    card.append(summary);
  }
  const choose = (label, key = "choose", clip) => button(label, key, () => action("choose", clip), choosing || !snapshot?.canChooseFiles);
  if (snapshot?.canChooseFiles && !files.length) {
    card.append(add("p", "", "Choose presenter recordings and any separate sound together. The originals stay where they are."));
  }
  if (!snapshot?.canChooseFiles && !statusError) card.append(add("p", "", snapshot ? unavailable : "Reading recordings…"));
  for (const text of [statusError, choosing && "Waiting for the file chooser on this Mac…", message].filter(Boolean)) {
    const notice = add("p", "z82-import-message", text);
    notice.setAttribute("role", "status");
    card.append(notice);
  }

  if (files.length) {
    const list = add("ul", "z82-import-files");
    list.setAttribute("aria-label", "Recordings");
    for (const file of files) list.append(fileRow(file));
    card.append(list);
  }

  if (active.length) {
    const stages = add("ol", "z82-import-stages");
    stages.setAttribute("aria-label", "What VERA is doing");
    for (const key of ["checking", "preparing", "lining_up_sound", "finding_takes", "publishing"]) {
      const count = active.filter(file => file.status === key).length;
      const stage = add("li", "", WORK[key] + (count ? " · " + count : ""));
      if (count) stage.setAttribute("aria-current", "step");
      stages.append(stage);
    }
    card.append(stages);
  }

  if (active.length || ready || hasTakes) {
    const callout = add("div", "z82-import-callout");
    const note = active.length ? "You don’t have to wait here. The import keeps going while you work on the script."
      : "Takes from the ready recordings are available to review.";
    callout.append(add("p", "", note));
    if (active.length) callout.append(button("← Back to script", "back", back, false, true));
    if (ready || hasTakes) callout.append(button("Review available takes", "review", review, false, true));
    card.append(callout);
  }

  const footer = add("div", "z82-import-actions");
  if (snapshot?.canChooseFiles) footer.append(choose(files.length ? "Add more recordings…" : "Choose files"));
  if (active.some(file => file.status !== "publishing")) footer.append(button("Cancel import", "cancel", () => action("cancel")));
  card.append(footer);
  screen.replaceChildren(card);

  function button(label, key, onClick, disabled = false, primary = false) {
    const node = add("button", primary ? "z82-primary" : "", label);
    node.type = "button";
    node.dataset.z82Action = key;
    node.disabled = disabled || Boolean(pending);
    node.addEventListener("click", onClick);
    return node;
  }

  function fileRow(file) {
    const row = add("li", "z82-import-file");
    const name = add("div", "z82-file-name", shortName(file.name));
    name.title = file.name;
    if (file.sync?.soundName && !file.sync.useCameraSound) {
      const sound = add("span", "z82-muted", " + " + shortName(file.sync.soundName));
      sound.title = file.sync.soundName;
      name.append(sound);
    }
    row.append(name);
    const warning = stopped(file);
    const label = warning ? "⚠ " + STOPPED[file.status][0] : WORK[file.status] ?? (file.status === "kept" ? "Kept without takes" :
      file.sync?.soundFileId && !file.sync.useCameraSound ? "✓ In sync" : "✓ Ready");
    const status = add("div", "z82-file-status");
    const chip = add("span", "z82-file-chip", label);
    if (warning) chip.dataset.warning = "";
    else if (file.status === "done") chip.dataset.ready = "";
    status.append(chip);
    const reason = Object.hasOwn(REASONS, file.reason) ? REASONS[file.reason] : STOPPED[file.status]?.[1];
    if (warning && reason) status.append(add("span", "z82-muted", reason));
    if (file.status === "waiting" && !file.working) status.append(add("span", "z82-muted", "Waiting for its clip to be paired."));
    if (file.status === "done" && file.published) {
      const count = file.published.takes;
      status.append(add("span", "z82-muted", count + (count === 1 ? " take found." : " takes found.")));
    }
    if (file.previewProblem) status.append(add("span", "z82-muted", "Preview unavailable for this file."));
    if (running(file) && file.remainingMs != null) status.append(add("span", "z82-muted", timeLeft(file.remainingMs)));
    row.append(status);
    if (running(file) && file.status !== "waiting") {
      const progress = add("progress", "z82-file-progress");
      progress.setAttribute("aria-label", file.name + " · " + label);
      if (file.progress?.steps > 0) {
        progress.max = file.progress.steps;
        progress.value = file.progress.step;
      }
      row.append(progress);
    }

    const actions = add("div", "z82-import-actions");
    const perform = (label, op, data) => button(label, file.fileId + "/" + (data?.sound ?? op), () => action(op, file, data));
    const canSync = file.status === "check_sync" || (file.status === "done" && file.kind === "clip" && file.sync);
    if (drafts.has(file.fileId) && canSync) {
      row.append(syncControls(file, perform));
    } else if (canSync) {
      actions.append(button(file.status === "done" ? "Check sync again" : "Set the sync", file.fileId + "/open", () => showSync(file)));
    }
    if (file.status === "waiting" || running(file) && file.status !== "publishing") actions.append(perform("Cancel", "cancel"));
    if (["cant_read", "not_matched", "failed", "cancelled"].includes(file.status)) actions.append(perform("Try again", "retry"));
    if (file.status === "cant_read" && snapshot.canChooseFiles) actions.append(choose("Choose another file…", file.fileId + "/choose"));
    if (["cant_read", "not_matched", "kept"].includes(file.status)) actions.append(perform("Remove", "remove"));
    if (file.status === "not_matched") actions.append(perform("Keep recording without takes", "keep"));
    if (file.status === "unused_sound") actions.append(perform("Use as a recording", "use-as-recording"));
    if (actions.childElementCount) row.append(actions);
    return row;
  }

  function syncControls(file, perform) {
    const box = add("div", "z82-sync");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Sync for " + file.name);
    const sound = file.sync?.soundName;
    const canNudge = sound && file.sync.offsetMs != null;
    const sources = add("div", "z82-sync-sources");
    sources.append(add("span", "", "Camera sound"), add("span", "", sound ?? "No separate sound matched"));
    box.append(sources);
    const actions = add("div", "z82-import-actions");
    if (canNudge) {
      const nudge = { nudgeFrames: drafts.get(file.fileId), sound: "separate", syncVersion: file.sync.version };
      const adjustment = add("div", "z82-nudge");
      adjustment.setAttribute("role", "group");
      adjustment.setAttribute("aria-label", "Move the sound");
      const offset = add("output", "", frameShift(nudge.nudgeFrames));
      const move = (delta, label) => {
        const step = button(delta < 0 ? "‹" : "›", file.fileId + "/nudge" + delta, () => {
          nudge.nudgeFrames += delta;
          drafts.set(file.fileId, nudge.nudgeFrames);
          offset.textContent = frameShift(nudge.nudgeFrames);
        });
        step.setAttribute("aria-label", label);
        return step;
      };
      adjustment.append(move(-1, "Move the sound one frame earlier"), offset, move(1, "Move the sound one frame later"));
      actions.append(adjustment, perform("Looks in sync", "sync", nudge));
    }
    if (snapshot.canChooseFiles) actions.append(choose("Different sound file…", file.fileId + "/choose", file));
    actions.append(perform("Pair again", "pair"));
    if (!file.sync?.useCameraSound) actions.append(perform("Use camera sound", "sync",
      { sound: "camera", nudgeFrames: 0, syncVersion: file.sync.version }));
    box.append(actions);
    return box;
  }
}

function frameShift(amount) {
  if (!amount) return "0 frames";
  const count = Math.abs(amount);
  return count + (count === 1 ? " frame " : " frames ") + (amount > 0 ? "later" : "earlier");
}
