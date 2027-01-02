export interface StillCreditBasis {
  readonly projectId: string;
  readonly documentId: string;
  readonly rowId: string;
  readonly slotId: string;
  readonly payloadId: string;
  readonly rowVersion: number;
  readonly sequenceId: string;
  readonly sequenceVersion: number;
  readonly slotVersion: number;
  readonly placement: "content" | "waiting";
  readonly credit: string;
  readonly show: boolean;
}

export function captureStillCredit(document: unknown, rowId: string, slotId: string, payloadId: string): StillCreditBasis | null;
export function stillCreditFor(document: unknown, basis: StillCreditBasis | null, show: boolean): {
  kind: "set_research_still_credit";
  blockId: string;
  slotId: string;
  payloadId: string;
  show: boolean;
} | null;
