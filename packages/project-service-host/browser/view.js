import { quoteBackgroundPicture, quotePassageFor } from "./next/quote-passage.js";
import { lowerThirdCard } from "./lower-third.js";
import { canAddWallOfText, canPromoteWordless } from "./visual-only-actions.js";
import { plainResearchCard } from "./plain-research-card.js";

export { canAddWallOfText };

const visualKinds = {
  undefined: { label: "Visual undefined", art: "placeholder" },
  clip: { label: "Footage", art: "clip" },
  image: { label: "Still image", art: "image" },
  capture: { label: "Web capture", art: "capture" },
  graphic: { label: "Graphic", art: "graphic" },
  wall_of_text: { label: "Wall of Text", art: "wall-of-text" },
  intentional_placeholder: { label: "Onscreen placeholder", art: "placeholder" },
  unresolved_visual: { label: "Need to find", art: "placeholder" },
};

function makeElement(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function localImageSource(document, payload) {
  const source = payload && payload.source;
  if (!source || source.kind !== "url" || typeof source.url !== "string") return null;

  try {
    const base = new URL(document.baseURI);
    const url = new URL(source.url, base);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== base.origin) return null;
    return url.href;
  } catch {
    return null;
  }
}

function visualKind(payload) {
  if (!payload || payload.kind !== "visual") return "undefined";
  return visualKinds[payload.pictureKind] ? payload.pictureKind : "unresolved_visual";
}

export function isWallOfText(payload) {
  return payload?.kind === "visual" && payload.pictureKind === "wall_of_text" &&
    payload.source?.kind === "wall_of_text";
}

function visualLabel(payload, researchClip) {
  if (isWallOfText(payload)) return visualKinds.wall_of_text.label;
  if (payload && payload.kind === "on_camera") {
    return "On Camera · " + (payload.framing === "tight" ? "Tight" : "Wide");
  }

  if (payload && payload.kind === "undefined") {
    return typeof payload.description === "string" && payload.description.trim()
      ? payload.description.trim()
      : "Visual undefined";
  }

  const source = payload && payload.source;
  if (source && typeof source.text === "string" && source.text.trim()) return source.text.trim();
  if (source && typeof source.description === "string" && source.description.trim()) return source.description.trim();
  if (researchClip && researchClip.video && typeof researchClip.video.title === "string") {
    return researchClip.video.title;
  }
  const plain = plainResearchCard(researchClip);
  if (plain) return plain.title;
  if (payload?.researchStill && typeof payload.researchStill.title === "string" &&
      payload.researchStill.title.trim()) {
    return payload.researchStill.title.trim();
  }
  if (payload && typeof payload.title === "string" && payload.title.trim()) return payload.title.trim();

  const kind = visualKinds[visualKind(payload)];
  return kind ? kind.label : "Visual";
}

function appendVisualImage(document, target, src, label, artKind) {
  if (!src) {
    target.append(makePlaceholderArt(document, label, artKind));
    return;
  }

  const image = document.createElement("img");
  image.src = src;
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("error", () => {
    image.replaceWith(makePlaceholderArt(document, label, artKind));
  }, { once: true });
  target.append(image);
}

function loadQuotePicture(media, payloadId, label, artKind, loader) {
  media.dataset.quotePictureMedia = "";
  let active = true;
  let objectUrl = null;
  const cleanup = () => {
    active = false;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };
  media.__veraQuotePictureCleanup = cleanup;
  void Promise.resolve().then(() => loader(payloadId)).then((asset) => {
    if (!active || !asset || !/^image\/(?:png|jpeg|webp)$/u.test(asset.mimeType)) return;
    const image = media.ownerDocument.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    objectUrl = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }));
    image.src = objectUrl;
    image.addEventListener("error", () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      if (active) {
        image.replaceWith(makePlaceholderArt(media.ownerDocument, label, artKind));
      }
    }, { once: true });
    if (active) media.replaceChildren(image);
    else URL.revokeObjectURL(objectUrl);
  }).catch(() => undefined);
}

function releaseQuotePictures(root) {
  for (const media of root.querySelectorAll("[data-quote-picture-media]")) {
    media.__veraQuotePictureCleanup?.();
  }
}

function makePlaceholderArt(document, label, artKind) {
  const art = makeElement(document, "div", "visual-art visual-art--" + artKind);
  art.setAttribute("aria-hidden", "true");
  art.append(makeElement(document, "span", "visual-art__caption", label));
  return art;
}

function onCameraControls(document, blockId, slotId, framing, visualCommand) {
  const group = makeElement(document, "div", "visual-card__framing");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "On Camera framing");
  for (const value of ["wide", "tight"]) {
    const button = makeElement(document, "button", "visual-card__framing-choice", value === "wide" ? "Wide" : "Tight");
    button.type = "button";
    button.dataset.visualFraming = value;
    button.setAttribute("aria-pressed", String(framing === value));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void visualCommand({ kind: "set_on_camera_framing", blockId, slotId, framing: value },
        `Set On Camera ${value === "wide" ? "Wide" : "Tight"}`);
    });
    group.append(button);
  }
  return group;
}

function fixedHoldControl(document, options, label) {
  const hold = makeElement(document, "label", "visual-card__hold", "Hold");
  const input = makeElement(document, "input", "visual-card__hold-input");
  input.type = "text";
  input.inputMode = "decimal";
  input.dataset.visualHold = options.payloadId;
  input.value = Number.isInteger(options.holdSeconds) ? options.holdSeconds.toFixed(1) : String(options.holdSeconds);
  input.dataset.savedSeconds = input.value;
  input.setAttribute("aria-label", `Hold in seconds for ${label}`);
  const unit = makeElement(document, "span", "visual-card__hold-unit", "s");
  hold.append(input, unit);
  return hold;
}

// Retain only editors from the same editable project/session and exact saved
// copy. Moving the existing DOM node preserves its unsaved value and pending
// Save handler across structural redraws, without resurrecting stale copy.
const wallEditorState = new WeakMap();
const wallRenderScope = new WeakMap();

function wallCopyEditor(document, payload, { rowId, wallCopyEdit, previousWallEditors }) {
  const key = `${rowId}:${payload.payloadId}`;
  const previous = wallCopyEdit && previousWallEditors?.get(key);
  if (previous && wallEditorState.get(previous)?.text === payload.source.text) return previous;
  const details = makeElement(document, "details", "visual-card__wall-editor");
  details.dataset.wallCopy = "";
  wallEditorState.set(details, { key, text: payload.source.text });
  details.append(makeElement(document, "summary", "", "Copy"));
  const label = makeElement(document, "label", "", "Wall of Text copy");
  const input = makeElement(document, "textarea", "visual-card__wall-input");
  input.rows = 5;
  input.dataset.wallCopyInput = "";
  const previousText = payload.source.text;
  input.value = previousText;
  const initialValue = input.value;
  label.append(input);
  details.append(label);
  if (!wallCopyEdit) {
    input.readOnly = true;
    return details;
  }
  const save = makeElement(document, "button", "", "Save");
  save.type = "button";
  save.dataset.wallCopySave = "";
  save.disabled = true;
  const status = makeElement(document, "span", "");
  status.setAttribute("role", "status");
  let pending = false;
  const update = () => { save.disabled = pending || input.value === initialValue; };
  input.addEventListener("input", update);
  save.addEventListener("click", async () => {
    if (!details.isConnected || pending || input.value === initialValue) return;
    status.textContent = "";
    pending = true;
    input.readOnly = true;
    update();
    const ok = await wallCopyEdit({ rowId, payloadId: payload.payloadId, previousText, text: input.value });
    if (ok) {
      // Even if a subsequent Undo restores the old baseline before redraw,
      // the completed editor must not be reused in its pending state.
      wallEditorState.delete(details);
    } else if (details.isConnected) {
      pending = false;
      input.readOnly = false;
      status.textContent = "Copy was not applied. Your unsaved text is still here.";
      update();
    }
  });
  details.append(save, status);
  return details;
}

function renderWallOfTextCard(document, payload, options) {
  const label = visualLabel(payload);
  const card = makeElement(document, "figure", "visual-card");
  card.dataset.kind = visualKinds.wall_of_text.art;
  card.dataset.payloadId = payload.payloadId;
  card.dataset.previewable = "false";
  card.setAttribute("aria-label", label);
  const meta = makeElement(document, "figcaption", "visual-card__meta");
  meta.append(makeElement(document, "span", "visual-card__type", label));
  meta.append(wallCopyEditor(document, payload, options));
  if (options.holdSeconds !== undefined) {
    meta.append(fixedHoldControl(document, options, label));
  }
  card.append(meta);
  return card;
}

function renderVisualCard(document, payload, researchClip, options = {}) {
  if (isWallOfText(payload)) return renderWallOfTextCard(document, payload, options);
  const { blockId, slotId, framing, visualCommand, reselect } = options;
  const quoteBox = options.quoteBox;
  const isOnCamera = payload?.kind === "on_camera";
  const kind = visualKind(payload);
  const definition = visualKinds[kind];
  const kindLabel = quoteBox ? "Quote Box" : payload && payload.kind === "on_camera"
    ? "On Camera"
    : payload && payload.kind === "undefined"
      ? "Visual undefined"
      : definition.label;
  const label = visualLabel(payload, researchClip);
  const picture = quoteBackgroundPicture(options.quoteRow, payload);
  const passage = !options.waiting && quotePassageFor(options.quoteRow, payload);
  const imageSource = passage?.enabled ? null : localImageSource(document, payload);
  // Even source-free visuals have a sample tile at 0% thumbnail size.
  const previewable = true;

  const card = makeElement(document, "figure", "visual-card");
  card.dataset.kind = payload && payload.kind === "on_camera"
    ? "on-camera"
    : payload && payload.kind === "undefined"
      ? "undefined"
      : definition.art;
  card.dataset.previewable = String(previewable);
  card.dataset.slotId = options.slotId ?? "";
  if (options.payloadId) card.dataset.payloadId = options.payloadId;
  if (options.overlayId) card.dataset.overlayId = options.overlayId;
  if (researchClip && options.footagePlacementId) card.dataset.footagePlacement = options.footagePlacementId;
  if (options.draggable && payload?.kind === "visual") {
    card.draggable = true;
    card.dataset.visualDrag = "";
    card.title = options.payloadId ? "Reorder in this row" : "Drag visual to another row";
  }
  if (options.startTokenIndex !== undefined) card.dataset.cueStart = String(options.startTokenIndex);
  if (options.flash) card.classList.add("visual-card--moved");
  card.setAttribute("aria-label", kindLabel + ": " + (quoteBox?.displayText || label));
  if (previewable) card.tabIndex = 0;

  const media = makeElement(document, "div", "visual-card__image");
  media.setAttribute("aria-hidden", "true");
  appendVisualImage(document, media, imageSource, label, definition.art);
  if (!imageSource && picture && typeof options.quotePicture === "function") {
    loadQuotePicture(media, payload.payloadId, label, definition.art, options.quotePicture);
  }
  card.append(media);

  const meta = makeElement(document, "figcaption", "visual-card__meta");
  meta.append(makeElement(document, "span", "visual-card__type", kindLabel));
  if (!quoteBox && label !== kindLabel) meta.append(makeElement(document, "span", "visual-card__label", label));
  if (quoteBox) {
    const quote = makeElement(document, "blockquote", "visual-card__quote-text", quoteBox.displayText);
    meta.append(quote);
    const speaker = [quoteBox.speakerName, quoteBox.speakerTitle].filter((part) => typeof part === "string" && part.trim()).join(", ");
    if (speaker) meta.append(makeElement(document, "span", "visual-card__quote-speaker", speaker));
    const citation = makeElement(document, "cite", "visual-card__quote-citation");
    const source = quoteBox.citationText ?? "";
    const span = quoteBox.italicSpan;
    const characters = [...source];
    if (span && Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end) &&
        span.start >= 0 && span.end > span.start && span.end <= characters.length) {
      citation.append(document.createTextNode(characters.slice(0, span.start).join("")));
      citation.append(makeElement(document, "em", "", characters.slice(span.start, span.end).join("")));
      citation.append(document.createTextNode(characters.slice(span.end).join("")));
    } else citation.textContent = source;
    if (source) meta.append(citation);
    meta.append(makeElement(document, "span", "visual-card__quote-template",
      quoteBox.templateProjectRevisionId ? "Project quote template" : "EV24 Quote Box"));
    if (options.quoteRangeLabel) {
      meta.append(makeElement(document, "span", "visual-card__quote-range", options.quoteRangeLabel));
    }
    if (typeof options.quoteBoxEdit === "function" && options.rowId && options.overlayId) {
      const editor = makeElement(document, "details", "visual-card__quote-editor");
      editor.append(makeElement(document, "summary", "", "Edit quote box"));
      const displayLabel = makeElement(document, "label", "", "Display text");
      const displayInput = makeElement(document, "textarea", "visual-card__quote-input");
      displayInput.value = quoteBox.displayText;
      displayInput.rows = 3;
      displayLabel.append(displayInput);
      const displaySave = makeElement(document, "button", "", "Save display text");
      displaySave.type = "button";
      displaySave.disabled = true;
      displayInput.addEventListener("input", () => { displaySave.disabled = displayInput.value === quoteBox.displayText; });
      displaySave.addEventListener("click", () => {
        void options.quoteBoxEdit({ rowId: options.rowId, overlayId: options.overlayId,
          expectedRowVersion: options.rowVersion, expectedOverlayVersion: options.overlayVersion,
          edit: { displayText: displayInput.value } });
      });
      const citationLabel = makeElement(document, "label", "", "Citation");
      const citationInput = makeElement(document, "textarea", "visual-card__quote-input");
      citationInput.value = source;
      citationInput.rows = 2;
      citationLabel.append(citationInput);
      const citationSave = makeElement(document, "button", "", "Save citation");
      citationSave.type = "button";
      citationSave.disabled = true;
      citationInput.addEventListener("input", () => { citationSave.disabled = citationInput.value === source; });
      citationSave.addEventListener("click", () => {
        void options.quoteBoxEdit({ rowId: options.rowId, overlayId: options.overlayId,
          expectedRowVersion: options.rowVersion, expectedOverlayVersion: options.overlayVersion,
          edit: { citationText: citationInput.value } });
      });
      editor.append(displayLabel, displaySave, citationLabel, citationSave);
      if (typeof options.quoteBoxRangeEdit === "function") {
        const rangeHint = makeElement(document, "p", "visual-card__quote-range-hint",
          "Select spoken words in the narration, then set this box’s range.");
        const rangeButton = makeElement(document, "button", "visual-card__quote-range-edit", "Set range to selected words");
        rangeButton.type = "button";
        rangeButton.dataset.quoteBoxRangeEdit = "";
        rangeButton.addEventListener("click", () => {
          void options.quoteBoxRangeEdit({ rowId: options.rowId, overlayId: options.overlayId,
            expectedRowVersion: options.rowVersion, expectedOverlayVersion: options.overlayVersion });
        });
        editor.append(rangeHint, rangeButton);
      }
      meta.append(editor);
      const remove = makeElement(document, "button", "visual-card__quote-delete", "Delete quote box");
      remove.type = "button";
      remove.addEventListener("click", () => {
        void options.quoteBoxEdit({ rowId: options.rowId, overlayId: options.overlayId,
          expectedRowVersion: options.rowVersion, expectedOverlayVersion: options.overlayVersion,
          edit: { delete: true } });
      });
      meta.append(remove);
      if (options.quoteBoxStash) {
        const stash = makeElement(document, "button", "visual-card__quote-stash", "Stash quote box");
        stash.type = "button";
        stash.addEventListener("click", () => void options.quoteBoxStash({
          rowId: options.rowId, overlayId: options.overlayId,
          expectedRowVersion: options.rowVersion, expectedOverlayVersion: options.overlayVersion,
        }));
        meta.append(stash);
      }
    }
  }
  if (researchClip && options.footagePlacementId) {
    const plain = plainResearchCard(researchClip);
    const words = (plain?.words || researchClip.englishText || researchClip.loggedSelection?.text || "").trim().split(/\s+/u);
    if (words[0]) {
      const excerpt = words.slice(0, 24).join(" ") + (words.length > 24 ? "…" : "");
      meta.append(makeElement(document, "span", "visual-card__source-transcript", excerpt));
    }
    const binding = options.frameBinding ?? payload?.frameBinding;
    const range = options.selectedSourceRange ?? payload?.selectedSourceRange;
    const end = range?.startFrame + range?.durationFrames;
    if (binding && range && Number.isSafeInteger(end)) {
      meta.append(makeElement(document, "span", "visual-card__source-state",
        `Frames ${range.startFrame}–${end} (end exclusive)`));
    }
    if (plain) {
      meta.append(makeElement(document, "span", "visual-card__source-state", plain.range));
      if (plain.hasLocalPreview) {
        const preview = makeElement(document, "button", "visual-card__inspect-footage", "Preview source");
        preview.type = "button";
        preview.dataset.previewResearchSource = "";
        meta.append(preview);
      }
    } else {
      const inspect = makeElement(document, "button", "visual-card__inspect-footage",
        binding && range ? "Refine clip" : "Inspect footage");
      inspect.type = "button";
      inspect.dataset.inspectFootage = "";
      meta.append(inspect);
    }
  }
  if (researchClip && !researchClip.source?.localFile && !payload?.frameBinding && !options.frameBinding) {
    meta.append(makeElement(document, "span", "visual-card__source-state", "Research · Playback unavailable"));
  }
  if (passage && blockId && visualCommand) {
    const control = makeElement(document, "label", "visual-card__credit", "Highlight the passage");
    const checkbox = makeElement(document, "input");
    checkbox.type = "checkbox";
    checkbox.checked = passage.enabled;
    checkbox.addEventListener("change", () => {
      const enabled = checkbox.checked;
      checkbox.checked = passage.enabled;
      void visualCommand({ kind: "set_quote_passage_highlight", rowId: blockId, payloadId: payload.payloadId,
        overlayId: passage.overlayId, enabled }, enabled ? "Highlight the passage" : "Show top of article");
    });
    control.prepend(checkbox);
    meta.append(control);
  }
  const researchStill = payload?.researchStill;
  if (researchStill && typeof researchStill === "object") {
    const credit = typeof researchStill.credit === "string" ? researchStill.credit.trim() : "";
    const provenance = researchStill.provenance && typeof researchStill.provenance === "object"
      ? (typeof researchStill.provenance.kind === "string" ? researchStill.provenance.kind : "") :
      typeof researchStill.provenance === "string" ? researchStill.provenance.trim() : "";
    const details = [credit, provenance].filter(Boolean).join(" · ");
    meta.append(makeElement(document, "span", "visual-card__source-state",
      details ? `Saved Research · ${details}` : "Saved Research"));
    if (blockId && slotId && visualCommand) {
      const control = makeElement(document, "label", "visual-card__credit", "Show credit on screen");
      const checkbox = makeElement(document, "input");
      checkbox.type = "checkbox";
      checkbox.checked = payload.showResearchStillCredit === true;
      checkbox.disabled = !credit;
      checkbox.addEventListener("change", () => {
        void visualCommand({ kind: "set_research_still_credit", blockId, slotId,
          payloadId: payload.payloadId, show: checkbox.checked }, "Show still credit");
      });
      control.prepend(checkbox);
      meta.append(control);
    }
  }
  if (isOnCamera && slotId && visualCommand) {
    meta.append(onCameraControls(document, blockId, slotId, framing, visualCommand));
  }
  if (options.waiting) {
    const waiting = makeElement(document, "span", "visual-card__waiting", "Waiting for words");
    const attach = makeElement(document, "button", "visual-card__attach", "Attach to words");
    attach.type = "button";
    attach.dataset.attachVisual = "";
    attach.setAttribute("aria-pressed", String(options.attaching === true));
    meta.append(waiting);
    if (options.attach) {
      attach.addEventListener("click", (event) => {
        event.stopPropagation();
        options.attach(blockId, slotId);
      });
      meta.append(attach);
    }
  }
  if (options.audioMatch?.matchedCueId) {
    const hold = makeElement(document, "label", "visual-card__hold", "Hold");
    const input = makeElement(document, "input", "visual-card__hold-input");
    input.type = "text";
    input.readOnly = true;
    input.dataset.matchedHold = options.payloadId;
    input.value = options.audioMatch.matchedDurationFrames === null
      ? "Unavailable" : String(options.audioMatch.matchedDurationFrames);
    input.setAttribute("aria-label", `Matched hold in frames for ${label}`);
    hold.append(input, makeElement(document, "span", "visual-card__hold-unit", "frames"));
    meta.append(hold);
  } else if (options.holdSeconds !== undefined) {
    meta.append(fixedHoldControl(document, options, label));
  }
  if (options.audioMatch && options.matchAudio) {
    const { choices, matchedCueId, rowId, payloadId } = options.audioMatch;
    const change = (cueId, control) => {
      control.disabled = true;
      void options.matchAudio(rowId, payloadId, cueId, matchedCueId).then((ok) => {
        if (control.isConnected) {
          control.disabled = false;
          if (!ok) {
            if (control.type === "checkbox") control.checked = Boolean(matchedCueId);
            else control.value = matchedCueId ?? "";
          }
        }
      });
    };
    const hasChoice = choices.length > 1 ||
      Boolean(matchedCueId && choices.some((choice) => choice.cueId !== matchedCueId));
    if (hasChoice) {
      const control = makeElement(document, "label", "visual-card__audio-match", "Match audio duration");
      const select = makeElement(document, "select");
      select.setAttribute("aria-label", `Match audio duration for ${label}`);
      select.dataset.audioMatch = payloadId;
      const fixed = makeElement(document, "option", "", "Keep fixed hold");
      fixed.value = "";
      select.append(fixed);
      if (matchedCueId && !choices.some((choice) => choice.cueId === matchedCueId)) {
        const current = makeElement(document, "option", "", "Current cue (review)");
        current.value = matchedCueId;
        select.append(current);
      }
      for (const choice of choices) {
        const option = makeElement(document, "option", "", `Music cue ${choice.ordinal} · ${choice.durationFrames} frames`);
        option.value = choice.cueId;
        select.append(option);
      }
      select.value = matchedCueId ?? "";
      select.addEventListener("change", () => change(select.value || null, select));
      control.append(select);
      meta.append(control);
    } else if (matchedCueId || choices.length === 1) {
      const control = makeElement(document, "label", "visual-card__audio-match", "Match audio duration");
      const checkbox = makeElement(document, "input");
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(matchedCueId);
      checkbox.dataset.audioMatch = payloadId;
      checkbox.setAttribute("aria-label", `Match audio duration for ${label}`);
      checkbox.addEventListener("change", () => change(checkbox.checked ? choices[0]?.cueId ?? null : null, checkbox));
      control.prepend(checkbox);
      meta.append(control);
    }
  }
  if (reselect && blockId && slotId && payload?.kind === "visual") {
    // Keep the menu stationary: exposing the separate hover/focus action may
    // not move the dots under a pointer (S03 D171).
    card.tabIndex = 0;
    const action = makeElement(document, "button", "visual-card__reselect", "Reselect range");
    action.type = "button";
    action.dataset.reselectOpen = "button";
    action.addEventListener("click", (event) => {
      event.stopPropagation();
      reselect(blockId, slotId, "button");
    });
    meta.append(action);
    if (!options.editable) {
      const menuButton = makeElement(document, "button", "visual-card__menu-button", "⋯");
      menuButton.type = "button";
      menuButton.dataset.reselectOpen = "menu";
      menuButton.setAttribute("aria-label", "Visual options");
      menuButton.setAttribute("aria-haspopup", "menu");
      menuButton.setAttribute("aria-expanded", "false");
      const menu = makeElement(document, "div", "visual-card__menu");
      menu.id = `visual-options-${slotId}`;
      menu.setAttribute("role", "menu");
      menuButton.setAttribute("aria-controls", menu.id);
      menu.hidden = true;
      const menuAction = makeElement(document, "button", "visual-card__menu-action", "Reselect range");
      menuAction.type = "button";
      menuAction.setAttribute("role", "menuitem");
      menuAction.addEventListener("click", (event) => {
        event.stopPropagation();
        reselect(blockId, slotId, "menu");
      });
      menu.append(menuAction);
      menuButton.addEventListener("click", (event) => {
        event.stopPropagation();
        menu.hidden = !menu.hidden;
        menuButton.setAttribute("aria-expanded", String(!menu.hidden));
        if (!menu.hidden) menuAction.focus();
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          menu.hidden = true;
          menuButton.setAttribute("aria-expanded", "false");
          menuButton.focus();
        }
      });
      card.append(menuButton, menu);
    }
  }
  card.append(meta);

  if (options.editable) {
    const actions = makeElement(document, "div", "visual-card__actions");
    const trigger = makeElement(document, "button", "visual-card__trigger", "⋯");
    trigger.type = "button";
    trigger.dataset.visualActionTrigger = "";
    if (reselect && blockId && slotId && payload?.kind === "visual") {
      trigger.dataset.reselectOpen = "menu";
    }
    trigger.setAttribute("aria-label", `Visual actions for ${label}`);
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    const menu = makeElement(document, "div", "visual-card__menu");
    menu.dataset.visualActionMenu = "";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", `Visual actions for ${label}`);
    menu.hidden = true;
    const change = makeElement(document, "button", "", "Change type");
    change.type = "button";
    change.dataset.visualChangeType = "";
    change.setAttribute("role", "menuitem");
    change.setAttribute("aria-haspopup", "menu");
    const remove = makeElement(document, "button", "", "Delete");
    remove.type = "button";
    remove.dataset.visualDelete = "";
    remove.setAttribute("role", "menuitem");
    if (reselect && blockId && slotId && payload?.kind === "visual") {
      const reselectAction = makeElement(document, "button", "visual-card__menu-action", "Reselect range");
      reselectAction.type = "button";
      reselectAction.setAttribute("role", "menuitem");
      reselectAction.addEventListener("click", (event) => {
        event.stopPropagation();
        reselect(blockId, slotId, "menu");
      });
      menu.append(reselectAction);
    }
    menu.append(change);
    if (options.stashable) {
      const stash = makeElement(document, "button", "", "Stash visual");
      stash.type = "button";
      stash.dataset.visualStash = "";
      stash.setAttribute("role", "menuitem");
      menu.append(stash);
    }
    menu.append(remove);
    const types = makeElement(document, "div", "visual-card__types");
    types.dataset.visualTypes = "";
    types.setAttribute("role", "menu");
    types.setAttribute("aria-label", "Change visual type");
    types.hidden = true;
    const current = payload?.kind === "undefined" ? "visual_undefined" :
      payload?.pictureKind === "intentional_placeholder" ? "onscreen_placeholder" :
      payload?.pictureKind === "unresolved_visual" ? "need_to_find" : "";
    for (const [type, label] of [
      ["onscreen_placeholder", "Onscreen Placeholder"],
      ["need_to_find", "Need to Find"],
      ["visual_undefined", "Visual Undefined"],
    ]) {
      const button = makeElement(document, "button", "", label);
      button.type = "button";
      button.dataset.visualNewType = type;
      button.setAttribute("role", "menuitem");
      button.disabled = type === current;
      types.append(button);
    }
    actions.append(trigger, menu, types);
    card.append(actions);
  }

  if (previewable) {
    const preview = makeElement(document, "div", "visual-card__preview");
    preview.setAttribute("aria-hidden", "true");
    appendVisualImage(document, preview, imageSource, label, definition.art);
    card.append(preview);
  }

  return card;
}

function quoteBoxRangeLabel(row, event) {
  const spoken = (row.tokens ?? []).filter((token) => token?.spoken !== false);
  const startId = event.timing?.start?.anchor?.tokenId;
  const endId = event.timing?.end?.anchor?.tokenId;
  const start = spoken.findIndex((token) => token.id === startId);
  const end = spoken.findIndex((token) => token.id === endId);
  return start >= 0 && end >= start ? `Range · words ${start + 1}–${end + 1}` : "Range · words need review";
}

function renderVisuals(document, block, projectedRow, flashIds, visualCommand, reselect, attach, attaching, addWordless, projectVisualHoldMs, allowStash, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash, audioMatches, matchAudio, lowerThird, wallOptions) {
  const cell = makeElement(document, "section", "visuals-cell");
  cell.setAttribute("aria-label", "Visuals");
  const list = makeElement(document, "div", "visuals-list");
  if (block.type === "narration") {
    // Only the model's cue projection decides visible coverage and returns.
    // The stored slot array is structural and may contain wordless return slots.
    const slots = new Map((block.primaryVisualSequence?.slots ?? [])
      .filter((slot) => slot.kind === "content").map((slot) => [slot.id, slot.payload]));
    const waiting = new Map((block.unattachedVisuals ?? []).map((item) => [item.slotId, item.payload]));
    const overlays = new Map(block.overlayEvents.map((event) => [event.id, event]));
    const cues = (projectedRow?.cards ?? []).map((card, index) => ({
      card, index, start: card.startTokenIndex ?? Number.POSITIVE_INFINITY,
    }));
    const overlayCues = (projectedRow?.overlays ?? []).map((overlay, index) => ({
      overlay, index, start: overlay.startTokenIndex ?? Number.POSITIVE_INFINITY,
    }));
    const ordered = [...cues, ...overlayCues].sort((a, b) =>
      a.start - b.start || (a.card ? -1 : 1) - (b.card ? -1 : 1) || a.index - b.index);
    for (const entry of projectedRow?.renderable ? ordered : []) {
      if (entry.overlay) {
        const event = overlays.get(entry.overlay.overlayEventId);
        if (event?.lowerThird) list.append(lowerThirdCard(document, { ...lowerThird, row: block, event }));
        else if (event) list.append(renderVisualCard(document, event.payload, event.payload.researchClip, {
          slotId: entry.overlay.overlayEventId, startTokenIndex: entry.overlay.startTokenIndex,
          footagePlacementId: entry.overlay.overlayEventId, quoteBox: event.quoteBox,
          rowId: block.id, rowVersion: block.version, overlayId: event.id,
          overlayVersion: event.version, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash,
          quoteRangeLabel: event.quoteBox ? quoteBoxRangeLabel(block, event) : null,
        }));
        continue;
      }
      const card = entry.card;
      if (card.compact) {
        const returning = slots.get(card.slotId) ?? waiting.get(card.slotId);
        const label = card.kind === "on_camera" ? "OC" : visualLabel(returning);
        const chip = makeElement(document, "div", "visual-return", `↩ ${label} resumes`);
        chip.dataset.slotId = card.slotId;
        chip.dataset.kind = card.kind;
        chip.dataset.compact = "true";
        chip.setAttribute("aria-label", `${label} resumes`);
        if (card.kind === "on_camera" && visualCommand) {
          chip.append(onCameraControls(document, block.id, card.slotId, card.framing ?? "wide", visualCommand));
        }
        list.append(chip);
        continue;
      }
      const payload = card.kind === "on_camera" ? { kind: "on_camera", framing: card.framing } :
        slots.get(card.slotId) ?? waiting.get(card.slotId);
      if (!payload) continue;
      list.append(renderVisualCard(document, payload, payload.researchClip, {
        blockId: block.id,
        slotId: card.slotId,
        footagePlacementId: card.slotId,
        framing: card.framing ?? "wide",
        visualCommand,
        reselect: projectedRow.brackets?.some((bracket) => bracket.slotId === card.slotId) ? reselect : null,
        startTokenIndex: card.startTokenIndex,
        flash: flashIds?.has(card.slotId),
        draggable: Boolean(visualCommand) && (card.kind === "visual" || card.kind === "unattached_visual"),
        waiting: card.kind === "unattached_visual",
        attaching: attaching?.rowId === block.id && attaching.slotId === card.slotId,
        attach, quotePicture, quoteRow: block,
        editable: Boolean(visualCommand) && (card.kind === "visual" || card.kind === "undefined" || card.kind === "unattached_visual"),
        stashable: allowStash && payload.kind === "visual",
      }));
    }
    if (!projectedRow?.renderable) {
      // A failed read-only projection must not hide previously saved art.
      const byId = new Map((block.primaryVisualSequence?.slots ?? []).map((slot) => [slot.id, slot]));
      for (const slot of block.primaryVisualSequence?.slots ?? []) {
        if (slot.kind === "content") {
          list.append(renderVisualCard(document, slot.payload, slot.payload.researchClip, {
            slotId: slot.id, footagePlacementId: slot.id, quotePicture, quoteRow: block,
          }));
        } else if (slot.kind === "return") {
          const parent = byId.get(slot.parentSlotId);
          const payload = parent?.kind === "content" ? parent.payload : null;
          const label = payload?.kind === "on_camera" ? "OC" : visualLabel(payload);
          list.append(makeElement(document, "div", "visual-return", `↩ ${label} resumes`));
        }
      }
      for (const event of block.overlayEvents ?? []) {
        if (event.lowerThird) {
          list.append(lowerThirdCard(document, { ...lowerThird, row: block, event }));
          continue;
        }
        list.append(renderVisualCard(document, event.payload, event.payload.researchClip, {
          footagePlacementId: event.id, quoteBox: event.quoteBox,
          rowId: block.id, rowVersion: block.version, overlayId: event.id,
          overlayVersion: event.version, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash,
          quoteRangeLabel: event.quoteBox ? quoteBoxRangeLabel(block, event) : null,
        }));
      }
      for (const { slotId, payload } of block.unattachedVisuals ?? []) {
        list.append(renderVisualCard(document, payload, payload.researchClip, { slotId, footagePlacementId: slotId }));
      }
    }
  }
  if (block.type === "visual_only") {
    const implicitHoldMs = block.additionalVisuals?.length ? 4000 : projectVisualHoldMs;
    for (const visual of [block, ...(block.additionalVisuals ?? [])]) {
      const timing = visual.visualOnlyTiming;
      if (isWallOfText(visual.payload)) {
        list.append(renderVisualCard(document, visual.payload, null, {
          rowId: block.id, payloadId: visual.payload.payloadId, wallCopyEdit: wallOptions.wallCopyEdit,
          previousWallEditors: wallOptions.previousWallEditors,
          holdSeconds: visualCommand && timing ? (timing.durationOverrideMs ?? implicitHoldMs) / 1000 : undefined,
        }));
        continue;
      }
      const audioMatch = audioMatches?.find((item) => item.rowId === block.id && item.payloadId === visual.payload.payloadId);
      // Keep a saved match read-only even when a projection is temporarily unavailable.
      const savedMatch = timing?.matchAudioDuration?.cueId;
      list.append(renderVisualCard(document, visual.payload, visual.researchClip, {
        payloadId: visual.payload.payloadId, draggable: Boolean(visualCommand),
        footagePlacementId: visual === block ? block.id : visual.payload.payloadId,
        frameBinding: visual.frameBinding,
        selectedSourceRange: timing?.selectedSourceRange,
        audioMatch: audioMatch ?? (savedMatch ? { matchedCueId: savedMatch, matchedDurationFrames: null, choices: [],
          rowId: block.id, payloadId: visual.payload.payloadId } : undefined),
        matchAudio: audioMatch || savedMatch ? matchAudio : undefined,
        holdSeconds: visualCommand && timing && !timing.matchAudioDuration && !timing.selectedSourceRange &&
          visual.payload.pictureKind !== "clip" ? (timing.durationOverrideMs ?? implicitHoldMs) / 1000 : undefined,
      }));
    }
  }

  if (!list.childElementCount) {
    cell.append(makeElement(document, "div", "visuals-empty"));
  } else {
    cell.append(list);
  }
  // A blank narration row promotes to a real visual-only row on the first add.
  // Never offer a wordless action on a row with spoken narration.
  if (addWordless && (block.type === "visual_only" && !isWallOfText(block.payload) ||
      canPromoteWordless(block))) {
    const actions = makeElement(document, "div", "visuals-wordless-actions");
    const button = makeElement(document, "button", "visuals-wordless-add", "+ Visual");
    button.type = "button";
    button.dataset.wordlessAdd = "";
    button.setAttribute("aria-expanded", "false");
    const choices = makeElement(document, "div", "visuals-wordless-choices");
    choices.hidden = true;
    choices.setAttribute("role", "menu");
    choices.setAttribute("aria-label", "Add wordless visual");
    const types = [["onscreen_placeholder", "Onscreen Placeholder"], ["need_to_find", "Need to Find"]];
    if (canAddWallOfText(block, wallOptions.rowTransitions)) types.push(["wall_of_text", "Wall of Text"]);
    for (const [type, label] of types) {
      const choice = makeElement(document, "button", "", label);
      choice.type = "button";
      choice.setAttribute("role", "menuitem");
      choice.dataset.wordlessType = type;
      choice.addEventListener("click", () => addWordless(block.id, type));
      choices.append(choice);
    }
    button.addEventListener("click", () => {
      choices.hidden = !choices.hidden;
      button.setAttribute("aria-expanded", String(!choices.hidden));
      if (!choices.hidden) choices.querySelector("button")?.focus();
    });
    actions.append(button, choices);
    cell.append(actions);
  }
  return cell;
}

function appendNarrationText(document, paragraph, block) {
  const text = typeof block.text === "string" ? block.text : "";
  const tokens = Array.isArray(block.tokens) ? block.tokens : [];
  let cursor = 0;

  for (const token of tokens) {
    const rawStart = Number(token && token.startOffset);
    const rawEnd = Number(token && token.endOffset);
    if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) continue;

    const start = Math.max(cursor, Math.max(0, Math.min(rawStart, text.length)));
    const end = Math.max(start, Math.max(0, Math.min(rawEnd, text.length)));
    if (end <= cursor) continue;

    if (start > cursor) paragraph.append(document.createTextNode(text.slice(cursor, start)));
    const tokenText = text.slice(start, end);
    if (token.spoken === false) {
      paragraph.append(makeElement(document, "span", "narration-token--direction", tokenText));
    } else {
      paragraph.append(document.createTextNode(tokenText));
    }
    cursor = end;
  }

  if (cursor < text.length) paragraph.append(document.createTextNode(text.slice(cursor)));
}

function shortContent(text, fallback) {
  const clean = typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "";
  if (!clean) return fallback;
  return clean.length > 96 ? clean.slice(0, 93) + "…" : clean;
}

function renderRow(document, block, projectedRow, flashIds, visualCommand, reselect, attach, attaching, addWordless, projectVisualHoldMs, allowStash, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash, audioMatches, matchAudio, lowerThird, wallOptions) {
  const row = makeElement(document, "article", "script-row");
  row.dataset.rowId = block.id || "";
  row.dataset.rowKind = block.type;
  if (block.state) row.dataset.state = block.state;

  const narration = makeElement(document, "div", "narration-cell");
  if (block.type === "narration" || (block.type === "visual_only" && block.clearedNarration)) {
    const paragraph = makeElement(document, "p", "narration-text");
    if (block.plainDirection) paragraph.classList.add("narration-text--plain-direction");
    appendNarrationText(document, paragraph, block);
    narration.append(paragraph);
    row.setAttribute("aria-label", "Narration: " + shortContent(block.text, "Empty narration"));
  } else if (block.type === "direction") {
    narration.append(makeElement(document, "p", "narration-text narration-text--direction", block.text || ""));
    row.setAttribute("aria-label", "Direction: " + shortContent(block.text, "Empty direction"));
  } else if (block.type === "note_draft") {
    narration.append(makeElement(document, "p", "narration-text narration-text--note", block.text || ""));
    row.setAttribute("aria-label", "Draft note: " + shortContent(block.text, "Empty draft note"));
  } else {
    narration.append(makeElement(document, "span", "screen-reader-only", "Visual-only row"));
    row.setAttribute("aria-label", "Visual-only row");
  }

  row.append(narration);
  row.append(renderVisuals(document, block, projectedRow, flashIds, visualCommand, reselect, attach, attaching, addWordless, projectVisualHoldMs, allowStash, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash, audioMatches, matchAudio, lowerThird, wallOptions));
  return row;
}

export function renderRows(root, document, { projection, flashIds = new Set(), visualCommand, reselect, attach, attaching, addWordless, projectVisualHoldMs = 3000, allowStash = false, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash, matchAudio, lowerThird, wallCopyEdit, wallCopyScope } = {}) {
  if (!root || !root.ownerDocument) return;
  const ownerDocument = root.ownerDocument;
  const blocks = document && document.activeDraft && Array.isArray(document.activeDraft.blocks)
    ? document.activeDraft.blocks
    : [];
  const projectedRows = new Map((projection?.rows ?? []).map((row) => [row.blockId, row]));

  const previousWallEditors = new Map();
  const scope = wallRenderScope.get(root);
  const focusedWall = ownerDocument.activeElement?.closest?.("[data-wall-copy]");
  const focusedWallInput = focusedWall && ownerDocument.activeElement;
  if (wallCopyEdit && scope?.projectId === document?.projectId && scope?.session === wallCopyScope) {
    for (const editor of root.querySelectorAll("[data-wall-copy]")) {
      const state = wallEditorState.get(editor);
      if (state) previousWallEditors.set(state.key, editor);
    }
  }
  wallRenderScope.set(root, wallCopyEdit ? { projectId: document?.projectId, session: wallCopyScope } : null);
  releaseQuotePictures(root);
  root.replaceChildren();
  let rowCount = 0;

  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "section") {
      const heading = makeElement(ownerDocument, "h2", "script-section-heading");
      heading.dataset.sectionId = block.id;
      heading.append(makeElement(ownerDocument, "span", "script-section-heading__title", block.title || "Untitled section"));
      root.append(heading);
      continue;
    }
    if (block.type === "narration" || block.type === "direction" || block.type === "note_draft" || block.type === "visual_only") {
      root.append(renderRow(ownerDocument, block, projectedRows.get(block.id), flashIds, visualCommand, reselect, attach, attaching, addWordless, projectVisualHoldMs, allowStash, quoteBoxEdit, quoteBoxRangeEdit, quotePicture, quoteBoxStash, projection?.visualAudioMatches, matchAudio, lowerThird,
        { wallCopyEdit, previousWallEditors, rowTransitions: document.rowTransitions ?? [] }));
      rowCount += 1;
    }
  }

  if (rowCount === 0) root.append(makeElement(ownerDocument, "p", "script-empty", "This script has no rows yet."));
  if (focusedWallInput && root.contains(focusedWallInput)) focusedWallInput.focus({ preventScroll: true });
}

/** The card DOM is ephemeral; one delegated menu handler survives rerenders. */
export function mountVisualCardMenus(root, command, stashVisual) {
  const close = () => {
    for (const actions of root.querySelectorAll(".visual-card__actions")) {
      actions.querySelector("[data-visual-action-menu]").hidden = true;
      actions.querySelector("[data-visual-types]").hidden = true;
      actions.querySelector("[data-visual-action-trigger]").setAttribute("aria-expanded", "false");
    }
  };
  const onClick = (event) => {
    const button = event.target.closest("button");
    const actions = button?.closest(".visual-card__actions");
    if (!actions) return;
    const trigger = actions.querySelector("[data-visual-action-trigger]");
    const menu = actions.querySelector("[data-visual-action-menu]");
    const types = actions.querySelector("[data-visual-types]");
    const card = actions.closest(".visual-card");
    const rowId = card?.closest("[data-row-id]")?.dataset.rowId;
    const slotId = card?.dataset.slotId;
    if (!rowId || !slotId || button.disabled) return;
    if (button === trigger) {
      const opening = menu.hidden && types.hidden;
      close();
      menu.hidden = !opening;
      trigger.setAttribute("aria-expanded", String(opening));
      if (opening) menu.querySelector("[role='menuitem']")?.focus();
    } else if (button.matches("[data-visual-change-type]")) {
      menu.hidden = true;
      types.hidden = false;
      types.querySelector("[role='menuitem']:not(:disabled)")?.focus();
    } else if (button.matches("[data-visual-stash]")) {
      close();
      void stashVisual?.(rowId, slotId);
    } else if (button.matches("[data-visual-delete], [data-visual-new-type]")) {
      const type = button.dataset.visualNewType;
      close();
      // The model owns coverage, identities and atomic refusal. Never edit JSON here.
      void command(type ? { kind: "change_visual_type", blockId: rowId, slotId, to: { type } } :
        { kind: "delete_visual", blockId: rowId, slotId }, type ? "Change visual type" : "Delete visual", { rowId, slotId });
    }
  };
  const onKeydown = (event) => {
    if (event.key !== "Escape") return;
    const actions = event.target.closest(".visual-card__actions");
    if (!actions || actions.querySelector("[data-visual-action-menu]").hidden &&
      actions.querySelector("[data-visual-types]").hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    actions.querySelector("[data-visual-action-trigger]").focus();
  };
  const onPointer = (event) => {
    if (!event.target.closest(".visual-card__actions")) close();
  };
  const onFocusout = (event) => {
    const actions = event.target.closest(".visual-card__actions");
    if (actions && !actions.contains(event.relatedTarget)) close();
  };
  root.addEventListener("click", onClick);
  root.addEventListener("keydown", onKeydown);
  root.addEventListener("focusout", onFocusout);
  root.ownerDocument.addEventListener("pointerdown", onPointer);
  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("keydown", onKeydown);
    root.removeEventListener("focusout", onFocusout);
    root.ownerDocument.removeEventListener("pointerdown", onPointer);
  };
}
