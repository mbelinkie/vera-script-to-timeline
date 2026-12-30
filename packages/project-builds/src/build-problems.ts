const recoveryByReason = {
  package_changed: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: false },
  package_mismatch: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: false },
  unsupported_resolve: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: false },
  finished_with_differences: { canRetrySameRequest: false, requiresNewProjectName: true, inspectResolveFirst: true },
  stopped_before_resolve: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: false },
  stopped_partway: { canRetrySameRequest: false, requiresNewProjectName: true, inspectResolveFirst: true },
  build_interrupted: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: true },
  request_already_used: { canRetrySameRequest: false, requiresNewProjectName: false, inspectResolveFirst: false },
} as const;

export type BuildProblemCode = keyof typeof recoveryByReason;

export interface BuildRecovery {
  readonly canRetrySameRequest: boolean;
  readonly requiresNewProjectName: boolean;
  readonly inspectResolveFirst: boolean;
}

export interface BuildProblemDetails {
  readonly reasonCode: BuildProblemCode;
  readonly recovery: BuildRecovery;
  readonly partialProjectName?: string;
}

export function isBuildProblemCode(reason: string | null): reason is BuildProblemCode {
  return reason !== null && Object.hasOwn(recoveryByReason, reason);
}

export function producerBuildProblem(
  role: string, reasonCode: string | null, partialProjectName: string | null,
): BuildProblemDetails | undefined {
  if (role !== "producer" || !isBuildProblemCode(reasonCode)) return undefined;
  return { reasonCode, recovery: recoveryByReason[reasonCode],
    ...(partialProjectName !== null && { partialProjectName }),
  };
}

export function disclosedBuildReason(reason: string | null, role: string): string | null {
  return role === "producer" || !isBuildProblemCode(reason) ? reason : "local_stage_unverified";
}
