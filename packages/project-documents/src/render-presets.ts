import type { ProjectRenderPresetV2, ProjectRenderPresetsV2 } from "@vera/contracts/v2";
import type { SqlClient } from "@vera/project-authorization";

import { ProjectDocumentError, type ProjectSettings } from "./model.js";

type PresetReason = { code: string; message: string };
type Candidate = Omit<ProjectRenderPresetV2, "fingerprint"> & {
  fingerprint: string | null;
  reason: PresetReason | null;
};
export type RenderPresetInventory = {
  computerId: string | null;
  candidates: readonly Candidate[];
  /** A complete list proves absence. Otherwise this explains why presence is unknown. */
  absentReason: PresetReason;
};
export type ReadRenderPresetInventory = (db: SqlClient, projectId: string) => Promise<RenderPresetInventory>;
type PresetState =
  | { state: "usable"; reason: null }
  | { state: "missing" | "changed" | "needs_testing"; reason: PresetReason };

export type ProjectRenderPresetsView = {
  computerId: string | null;
  candidates: readonly Candidate[];
  entries: (ProjectRenderPresetV2 & PresetState)[];
  defaultId: string | null;
  defaultState: "none" | "usable" | "choose_another";
  unavailableReason: PresetReason | null;
};

const noInventory: RenderPresetInventory = {
  computerId: null, candidates: [],
  absentReason: { code: "inventory_unavailable", message: "Check Resolve for render presets on the paired computer." },
};
const noPresets = { code: "no_project_presets", message: "No render presets have been added to this project." };
const changed = { code: "preset_changed", message: "This preset has changed in Resolve. Add it again after testing it." };

function savedPresets(settings: ProjectSettings | null | undefined): ProjectRenderPresetsV2 | undefined {
  return settings?.schemaVersion === "authoring-project-settings/v2" ? settings.renderPresets : undefined;
}

function presetState(
  saved: ProjectRenderPresetV2, candidate: Candidate | undefined, absentReason: PresetReason,
): PresetState {
  const why = candidate ? candidate.reason : absentReason;
  if (why?.code === "missing") return { state: "missing", reason: why };
  if (candidate && (candidate.name !== saved.name ||
      candidate.fingerprint !== null && candidate.fingerprint !== saved.fingerprint)) {
    return { state: "changed", reason: changed };
  }
  return why ? { state: "needs_testing", reason: why } : { state: "usable", reason: null };
}

export function viewRenderPresets(settings: ProjectSettings | null, inventory: RenderPresetInventory): ProjectRenderPresetsView {
  const saved = savedPresets(settings);
  const candidates = new Map(inventory.candidates.map(entry => [entry.id, entry]));
  const entries = (saved?.entries ?? []).map(entry => ({
    ...entry, ...presetState(entry, candidates.get(entry.id), inventory.absentReason),
  }));
  const defaultId = saved?.defaultId ?? null;
  const selected = entries.find(entry => entry.id === defaultId);
  return {
    computerId: inventory.computerId, candidates: inventory.candidates, entries, defaultId,
    defaultState: selected ? (selected.state === "usable" ? "usable" : "choose_another") : "none",
    unavailableReason: entries.some(entry => entry.state === "usable")
      ? null : selected?.reason ?? entries[0]?.reason ?? noPresets,
  };
}

/** Qualify new identities and a newly chosen default against the same inventory snapshot. */
export async function assertRenderPresetChanges(
  db: SqlClient, projectId: string, readInventory: ReadRenderPresetInventory | undefined,
  next: ProjectSettings | undefined, previous?: ProjectSettings | null,
): Promise<void> {
  const after = savedPresets(next);
  if (!after?.entries.length) return;
  const before = savedPresets(previous);
  const byId = new Map(before?.entries.map(entry => [entry.id, entry]));
  const requireEvidence = after.entries.filter(entry => {
    const prior = byId.get(entry.id);
    return prior?.name !== entry.name || prior.fingerprint !== entry.fingerprint ||
      entry.id === after.defaultId && entry.id !== before?.defaultId;
  });
  if (!requireEvidence.length) return;
  const inventory = readInventory ? await readInventory(db, projectId) : noInventory;
  const candidates = new Map(inventory.candidates.map(entry => [entry.id, entry]));
  for (const entry of requireEvidence) {
    const candidate = candidates.get(entry.id);
    const why = candidate?.reason ?? presetState(entry, candidate, inventory.absentReason).reason;
    if (why) throw new ProjectDocumentError("version_conflict", 409, {
      operationCode: "RENDER_PRESET_UNAVAILABLE", presetId: entry.id, reason: why.code, message: why.message,
    });
  }
}
