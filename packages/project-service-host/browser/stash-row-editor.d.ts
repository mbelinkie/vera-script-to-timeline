import type { RowEditCommandV2, PrimarySequenceProjectionV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";

export type StashRowEditorMember = NonNullable<ScriptDocumentV2["stash"]>[number]["rows"][number];

export interface StashRowEditorSaveMetadata {
  groupId: string | null;
  expectedRevision: number;
  expectedRowIds: string[];
  stashSnapshot?: string;
}

export interface StashRowEditorOpenOptions {
  row?: StashRowEditorMember;
  members?: StashRowEditorMember[];
  groupId?: string | null;
  expectedRevision?: number;
  expectedRowIds?: string[];
  onSave?: (members: StashRowEditorMember[], metadata: StashRowEditorSaveMetadata) => StashRowEditorSaveResult | Promise<StashRowEditorSaveResult>;
  onStatus?: (message: string) => void;
}

export type StashRowEditorSaveResult = boolean | { ok: boolean; committed?: boolean };

export function confirmedStaleSaveRefusal(result: StashRowEditorSaveResult, current: ScriptDocumentV2 | null | undefined,
  scope: { projectId: string; documentId: string; stashSnapshot: string }): boolean;

export interface StashRowEditorApplyResult {
  ok: boolean;
  document: ScriptDocumentV2;
  splitProof?: string;
}

export interface StashRowEditorOptions {
  host: HTMLElement;
  getDocument: () => ScriptDocumentV2;
  applyCommand: (document: ScriptDocumentV2, command: RowEditCommandV2,
    splitProof?: string, expectedSequenceVersion?: number) => Promise<StashRowEditorApplyResult>;
  fetchProjection?: (document: ScriptDocumentV2) => Promise<PrimarySequenceProjectionV2>;
  getProjectVisualHoldMs?: () => number | undefined;
  onRefusedText?: (text: string) => boolean | void;
  onSave?: (members: StashRowEditorMember[], metadata: StashRowEditorSaveMetadata) => StashRowEditorSaveResult | Promise<StashRowEditorSaveResult>;
}

export interface StashRowEditor {
  open(options: StashRowEditorOpenOptions): boolean | void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

export function createStashRowEditorDocument(document: ScriptDocumentV2,
  members: StashRowEditorMember[], groupId?: string | null): ScriptDocumentV2;

export function refusedMemberTexts(baselineMembers: StashRowEditorMember[], attemptedMembers: StashRowEditorMember[],
  refusedInputs?: ReadonlyMap<string, string>): { rowId: string; text: string }[];

export function retainRefusedMembers(baselineMembers: StashRowEditorMember[], attemptedMembers: StashRowEditorMember[],
  seen: Map<string, Set<string>>, retain: (text: string) => boolean | void,
  refusedInputs?: ReadonlyMap<string, string>): boolean;

export function mountStashRowEditor(options: StashRowEditorOptions): StashRowEditor;
