import type {
  ContributionPart, ContributionProjection, ProjectedContributionReference,
} from "../../../project-collaboration/src/contribution-projection.js";

type Kind = "script" | "stash" | "comment";
interface Context {
  projection: ContributionProjection;
  active?: boolean;
  sorting?: boolean;
}
/** Mount outside all contenteditable roots. The locator returns only the exact
 * changed rendered part (a Range for word intervals; an Element otherwise),
 * or null when unavailable. For comments the ID is the actual message ID
 * for create/reply and thread ID for thread operations. No fallback to a
 * narration anchor. Reveal must only open/scroll the existing surface. */
export function mountContributionAnnotations(options: Context & {
  root: HTMLElement;
  /** The page shows its own bar and notes (z63-contribution-trail.js): only tint the words. */
  embedded?: boolean;
  locateTarget(kind: Kind, id: string, part: ContributionPart): Element | Range | null;
  revealTarget(kind: Kind, id: string, part: ContributionPart): void;
}): {
  update(context: Partial<Context>): void;
  refresh(): void;
  focusReference(reference: Pick<ProjectedContributionReference, "referenceId">): void;
  destroy(): void;
};
