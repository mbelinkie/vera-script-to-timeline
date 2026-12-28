export type AssignableCatalogRole = "administrator" | "editor" | "researcher" | "viewer";
export type CatalogRole = "owner" | AssignableCatalogRole;
export type CatalogMember = { projectId: string; userId: string; role: CatalogRole; version: number; displayName: string };
export type CatalogInvitation = {
  id: string; projectId: string; invitee: { id: string; handle: string; displayName?: string };
  invitedEmail?: string; role: AssignableCatalogRole; version: number;
  state: "pending" | "accepted" | "rejected" | "revoked" | "expired"; expiresAt: string;
};
export type CatalogInviteCommand = { email: string; role: AssignableCatalogRole; idempotencyKey: string; expiresInDays: number };
export type CatalogRoleCommand = { role: AssignableCatalogRole; expectedVersion: number };
export const assignableCatalogRoles: readonly AssignableCatalogRole[];
export function isAssignableCatalogRole(role: unknown): role is AssignableCatalogRole;
export function membershipRoleLabel(role: unknown): string;
export function toAuthoringMember(member: CatalogMember): {
  actorId: string; role: "producer" | "editor" | "researcher" | "viewer"; displayName: string; catalogMember: CatalogMember;
};
export function readCatalogInvitation(value: unknown, projectId: string): CatalogInvitation;
export function readCatalogInvitations(value: unknown, projectId: string): CatalogInvitation[];
export function invitationName(invitation: CatalogInvitation): string;
export function catalogInviteCommand(email: unknown, role: unknown, key: unknown): CatalogInviteCommand;
export function catalogRoleCommand(member: unknown, role: unknown, projectId: string): CatalogRoleCommand;
export function membershipFailure(error: unknown, action: "invite" | "role"): string;
export type CatalogMembersState = {
  snapshot: { members: CatalogMember[]; invitations: CatalogInvitation[] } | null;
  busy: boolean; message: string; draft: { email: string; role: string }; revision: number;
};
export type CatalogMembers = {
  refresh(): Promise<void> | undefined;
  invite(email: string, role: string): Promise<void> | undefined;
  changeRole(member: CatalogMember, role: string): Promise<void> | undefined;
  state(): CatalogMembersState;
  setDraft(email: string, role: string): void;
  subscribe(listener: (state: CatalogMembersState) => void): () => void;
  accessChanged(): void;
};
export function createCatalogMembers(options: {
  client: import("./catalog-settings-client.js").CatalogSettingsClient;
  projectId: string; actorId: string; allowed: () => boolean; signal: AbortSignal;
  recheckAccess: () => Promise<void>; newKey?: () => string;
}): CatalogMembers;
