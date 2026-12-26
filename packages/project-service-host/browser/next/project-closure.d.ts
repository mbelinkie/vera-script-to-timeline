export type ClosureKind = "archive" | "delete";
export type ProjectNow = { name: string; version: number; state: "active" | "archived"; role: string };
export type ProjectClosure = {
  read(): Promise<ProjectNow | "gone">;
  change(kind: ClosureKind, expectedVersion: number, idempotencyKey: string): Promise<"done" | "changed" | "refused" | "gone" | "busy" | "unknown">;
  readonly pending: { kind: ClosureKind; answer: ReturnType<ProjectClosure["change"]> } | null;
};
export function mayClose(kind: ClosureKind, role: string): boolean;
export function createProjectClosure(options: { projectId: string; actorId: string | undefined; request?: typeof fetch }): ProjectClosure;
export function leavingText(kind: "archived" | "deleted" | "gone", name: string, staying?: boolean): string;
export function leaveForProjects(view: { sessionStorage: Pick<Storage, "setItem">; location: Pick<Location, "assign"> },
  left: { actorId: string | undefined; kind: "archived" | "deleted" | "gone"; name: string; interrupted?: boolean }): void;
