import type { IncomingMessage } from "node:http";
import { SharedAdmissionRefusal, type AdmissionLease } from "./shared-admission-fence.js";

/** Tracks the whole request, including a guarded agent response enqueue after
 * the handler returns. A closed TCP connection is not a completed DB write. */
export class HttpMaintenanceDrain {
  private accepting = true;
  private uncertainRelease = false;
  /** `admit` returns nothing only for a request that cannot touch shared data. */
  constructor(private readonly admit?: (incoming: IncomingMessage) => Promise<AdmissionLease | undefined>) {}
  async acquire(incoming: IncomingMessage): Promise<AdmissionLease | undefined> {
    if (!this.accepting) throw new SharedAdmissionRefusal();
    const lease = await this.admit?.(incoming);
    if (!this.accepting) {
      await this.release(lease);
      throw new SharedAdmissionRefusal();
    }
    return lease;
  }
  async release(lease: AdmissionLease | undefined): Promise<void> {
    try { await lease?.release(); }
    catch (error) {
      this.uncertainRelease = true;
      this.stopAccepting();
      throw error;
    }
  }
  /** Hold the lease until setup, transport and durable departure finish. A
   * connection that failed is still over, and must not stop everyone else. */
  async socket(admit: () => Promise<AdmissionLease>, work: () => Promise<void>): Promise<void> {
    if (!this.accepting) throw new SharedAdmissionRefusal();
    const lease = await admit();
    if (!this.accepting) {
      await this.release(lease);
      throw new SharedAdmissionRefusal();
    }
    try { await work(); }
    finally { await this.release(lease); }
  }
  private readonly pending = new Set<Promise<void>>();
  stopAccepting(): void { this.accepting = false; }
  get isAccepting(): boolean { return this.accepting; }
  track(work: Promise<void>): void {
    const tracked = work.finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
    void tracked.catch(() => undefined);
  }
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
    if (this.uncertainRelease) throw new SharedAdmissionRefusal();
  }
}
