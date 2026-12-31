import type { CatalogInvitation, CatalogMember, CatalogRole } from "./catalog-members.js";
export const catalogUnavailable: string;
export function catalogProducer(role: unknown): role is "owner" | "administrator";
export const rightsBasisLabels: Readonly<Record<string, string>>;
export type CatalogProject = { id: string; version: number; name: string; currentUserRole: CatalogRole; [field: string]: unknown };
export type CatalogSettingsClient = {
  rightsBasis(signal?: AbortSignal): Promise<unknown>;
  confirmRightsBasis(command: unknown, signal?: AbortSignal): Promise<unknown>;
  settings(suffix: string, signal?: AbortSignal, method?: string, body?: unknown): Promise<unknown>;
  project(signal?: AbortSignal, archived?: boolean): Promise<CatalogProject>;
  keywordCatalog(signal?: AbortSignal): Promise<{ keywords: unknown[]; version: number; updating: boolean; pending: number; failed: number }>;
  changeKeyword(keyword: { id: string; version: number }, suffix: "" | "/details", body: Record<string, unknown>): Promise<unknown>;
  createKeyword(body: unknown): Promise<unknown>;
  members(signal?: AbortSignal): Promise<CatalogMember[]>;
  invitations(signal?: AbortSignal): Promise<CatalogInvitation[]>;
  inviteByEmail(email: string, role: string, idempotencyKey: string, signal?: AbortSignal): Promise<CatalogInvitation>;
  changeMemberRole(member: CatalogMember, role: string, signal?: AbortSignal): Promise<void>;
  transfer(targetUserId: string, expectedOwnerVersion: number, expectedTargetVersion: number, signal?: AbortSignal): Promise<void>;
  patch(suffix: string, project: CatalogProject, fields: Record<string, unknown>, signal?: AbortSignal, idempotencyKey?: string): Promise<CatalogProject>;
};
export function createCatalogSettingsClient(options: {
  projectId: string; actorId?: string; request?: typeof fetch;
}): CatalogSettingsClient;
