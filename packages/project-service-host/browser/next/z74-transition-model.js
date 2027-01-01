// S18 / #1178: presentation of the host's saved transition menu. No client
// timing calculation, target attestation, or inferred native availability.
export const crossDissolve = "resolve/native/simple/cross-dissolve";
export const edgeWipe = "resolve/native/simple/13";
export const swish = "resolve/fusion/transition/pan-left-26f060971b70";

export const effectForMenuId = id => id === crossDissolve ? "Cross Dissolve" : id === edgeWipe ? "Edge Wipe" : id === swish ? "Swish" : null;
export const startingFrames = id => id === edgeWipe ? 24 : id === swish ? 16 : 12;

export function transitionChoice(projection, entry, placement = "adjacent") {
  if (!projection || !entry || projection.transitionFullSoundReason) return null;
  entry = projection.transitionMenu?.inMenu?.find(item => item.id === entry.id);
  if (!entry || !effectForMenuId(entry.id)) return null;
  const qualified = (entry.choices ?? []).filter(item => item.placement === placement && item.availability?.available === true);
  const prefill = projection.transitionPrefill;
  const starting = prefill?.id === entry.id ? prefill.startingDurationFrames :
    projection.projectTransitions?.entries.find(item => item.id === entry.id)?.startingDurationFrames;
  const choice = qualified.find(item => item.settings.durationFrames === starting) ?? qualified[0];
  if (choice) return { menuId: entry.id, settings: structuredClone(choice.settings) };
  // Only the host exposes the logical legacy default when the document has
  // no curated menu and the legacy timing resolver can actually support it.
  // A shared script has it too, though its list can't be edited here.
  return entry.id === crossDissolve && projection.legacyTransitionDefault ? { legacy: true } : null;
}

// Whether the saved values still fit the footage, in the host's own words when they do not.
export function transitionFit(projection) {
  const problem = projection?.transitionEditProblem;
  return { fits: !!projection?.transitionEditSettings && !problem, problem,
    short: !!problem?.startsWith("Insufficient source handles") };
}

export function transitionUses(document, menuId) {
  const effect = effectForMenuId(menuId);
  if (!effect) return [];
  const rows = [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(bundle => bundle.rows)];
  const version = id => rows.find(row => row.id === id)?.version ?? null;
  return (document.rowTransitions ?? []).filter(intent => intent.effect === effect).map(intent => ({
    intent: structuredClone(intent), fromVersion: version(intent.fromRowId), toVersion: version(intent.toRowId),
  }));
}

export const alignmentText = { left: "ends at cut", center: "centered", right: "starts at cut" };

/** S18 4a: each saved use of one effect, by the rows it joins and the values it keeps.
 * names: the active rows' opening words by row id. A row that isn't there is in the Stash. */
export function transitionUseLines(document, menuId, names) {
  const row = id => names.get(id) ?? "a row in the Stash";
  return transitionUses(document, menuId).map(({ intent: { fromRowId, toRowId, effect, state, settings } }) => {
    const { durationFrames, durationSeconds, angle } = settings ?? {};
    const length = durationFrames ? durationFrames + " frames" :
      durationSeconds ? Number((durationSeconds.numerator / durationSeconds.denominator).toFixed(2)) + " seconds" : null;
    // The host's own reading of a use saved before alignment was recorded.
    const alignment = alignmentText[settings?.alignment ?? (fromRowId ? "center" : "right")];
    return [(fromRowId ? row(fromRowId) + " → " : "Opening of ") + row(toRowId), effect, length, alignment,
      angle === undefined ? null : "angle " + angle + "°", state === "needs_review" ? "needs review" : null].filter(Boolean).join(" · ");
  });
}

// The receipt must contain precisely the requested occurrence delta;
// never replace the writer's current project with an unrelated host result.
export function transitionReceipt(prior, next, command, same) {
  if (!next || next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1) return false;
  const expected = structuredClone(prior);
  expected.rowEditRevision = next.rowEditRevision;
  if (command.kind === "add_row_transition" && command.choice) {
    const effect = effectForMenuId(command.choice.menuId);
    if (!effect) return false;
    (expected.rowTransitions ??= []).push({ id: command.transitionId, fromRowId: command.fromRowId,
      toRowId: command.toRowId, effect, state: "active", settings: structuredClone(command.choice.settings) });
  } else if (command.kind === "edit_row_transition") {
    const selected = expected.rowTransitions?.find(intent => intent.id === command.transitionId &&
      intent.fromRowId === command.fromRowId && intent.toRowId === command.toRowId && intent.state === "active" &&
      (intent.effect === "Cross Dissolve" || intent.effect === "Swish"));
    if (!selected) return false;
    selected.settings = structuredClone(command.settings);
  } else return false;
  return same(expected, next);
}
