// S18 / #1178: presentation of the host's saved transition menu. No client
// timing calculation, target attestation, or inferred native availability.
export const crossDissolve = "resolve/native/simple/cross-dissolve";
export const edgeWipe = "resolve/native/simple/13";

export const menuIds = document => [...(document.scriptSettings?.transitionMenu ?? [crossDissolve])];
export const effectForMenuId = id => id === crossDissolve ? "Cross Dissolve" : id === edgeWipe ? "Edge Wipe" : null;

export function transitionChoice(projection, entry, placement = "adjacent") {
  if (!projection?.transitionMenuEditable || !entry) return null;
  entry = projection.transitionMenu?.inMenu?.find(item => item.id === entry.id);
  if (!entry || !effectForMenuId(entry.id)) return null;
  const choice = entry.choices?.find(item => item.placement === placement && item.availability?.available === true);
  if (choice) return { menuId: entry.id, settings: structuredClone(choice.settings) };
  // Only the host exposes the logical legacy default when the document has
  // no curated menu and the legacy timing resolver can actually support it.
  return entry.id === crossDissolve && projection.legacyTransitionDefault ? { legacy: true } : null;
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

export function menuCommand(document, menu, removalId, cutIds = []) {
  const expectedMenu = menuIds(document);
  if (!Array.isArray(menu) || new Set(menu).size !== menu.length) return null;
  const removed = expectedMenu.filter(id => !menu.includes(id));
  if (removed.length > 1 || removed.length !== (removalId === undefined ? 0 : 1) ||
      removed.some(id => id !== removalId)) return null;
  if (removalId !== undefined && (menu.length !== expectedMenu.length - 1 ||
      expectedMenu.filter(id => id !== removalId).some((id, index) => menu[index] !== id))) return null;
  const expectedUses = removalId === undefined ? [] : transitionUses(document, removalId);
  if (new Set(cutIds).size !== cutIds.length || cutIds.some(id => !expectedUses.some(use => use.intent.id === id))) return null;
  return { kind: "set_transition_menu", expectedMenu, menu: [...menu], removals: removalId === undefined ? [] : [{
    menuId: removalId, expectedUses, actions: cutIds.map(transitionId => ({ transitionId, kind: "cut" })),
  }] };
}

// The receipt must contain precisely the requested menu/occurrence delta;
// never replace the writer's current project with an unrelated host result.
export function transitionReceipt(prior, next, command, same) {
  if (!next || next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1) return false;
  const expected = structuredClone(prior);
  expected.rowEditRevision = next.rowEditRevision;
  if (command.kind === "set_transition_menu") {
    expected.scriptSettings = { ...expected.scriptSettings, transitionMenu: [...command.menu] };
    const cut = new Set(command.removals.flatMap(removal => removal.actions.map(action => action.transitionId)));
    if (command.removals.some(removal => removal.actions.some(action => action.kind !== "cut"))) return false;
    if (expected.rowTransitions?.length && cut.size) {
      expected.rowTransitions = expected.rowTransitions.filter(intent => !cut.has(intent.id));
      if (!expected.rowTransitions.length) delete expected.rowTransitions;
    }
  } else if (command.kind === "add_row_transition" && command.choice) {
    const effect = effectForMenuId(command.choice.menuId);
    if (!effect) return false;
    (expected.rowTransitions ??= []).push({ id: command.transitionId, fromRowId: command.fromRowId,
      toRowId: command.toRowId, effect, state: "active", settings: structuredClone(command.choice.settings) });
  } else if (command.kind === "edit_row_transition") {
    const selected = expected.rowTransitions?.find(intent => intent.id === command.transitionId &&
      intent.fromRowId === command.fromRowId && intent.toRowId === command.toRowId && intent.state === "active" && intent.effect === "Cross Dissolve");
    if (!selected) return false;
    selected.settings = structuredClone(command.settings);
  } else return false;
  return same(expected, next);
}
