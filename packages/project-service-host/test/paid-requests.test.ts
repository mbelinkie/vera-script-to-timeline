import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { about, createPaidRequests, directStart, lastMinute, length, month, paidRefusal, providerLine, readPaidEstimate, readPaidRequestList,
  readPaidJobLookup, readPaidRun, readPaidSpending, sentText, when, wholeMoney, type PaidRequest } from "../browser/next/paid-requests.js";

const projectId = randomUUID(), person = { userId: randomUUID(), displayName: "Wren Okafor" };
const request = (next: Partial<PaidRequest> = {}): PaidRequest => ({ id: randomUUID(), projectId, source: { id: randomUUID(), title: "Interview" },
  service: "transcription", provider: { id: "fixture", displayName: "Fixture" }, disclosureVersion: 1, targetLanguage: "en", fallback: "local",
  sent: { kind: "audio", seconds: 62 }, currency: "USD", estimateMicros: 620_000, maximumMicros: 700_000, requestedBy: person, message: null,
  state: "pending", decidedBy: null, decidedAt: null, decisionMessage: null, expiresAt: null, batchId: null, version: 1,
  createdAt: "2026-12-07T10:31:00.000Z", updatedAt: "2026-12-07T10:31:00.000Z", ...next });
const estimate = { provider: { id: "fixture", displayName: "Fixture" }, disclosureVersion: 1, sent: { kind: "audio", seconds: 62 }, currency: "USD",
  estimateMicros: 620_000, maximumMicros: 700_000, fits: true, freeRoute: "local" };

describe("what the page believes about paid requests (#1170)", () => {
  it("refuses another project's request, an unknown state and an impossible estimate", () => {
    expect(readPaidRequestList({ requests: [request()], pendingRequestCount: 1 }, projectId)).toMatchObject({ pending: 1 });
    expect(() => readPaidRequestList({ requests: [request({ projectId: randomUUID() })] }, projectId)).toThrow();
    expect(() => readPaidRequestList({ requests: [{ ...request(), state: "paid" }] }, projectId)).toThrow();
    const job = { service: "transcription" as const, providerId: "fixture" };
    expect(readPaidEstimate(estimate, job).estimateMicros).toBe(620_000);
    expect(readPaidEstimate({ ...estimate, estimateMicros: null, maximumMicros: null, sent: null }, job).estimateMicros).toBeNull();
    for (const wrong of [{ maximumMicros: 1 }, { estimateMicros: -1 }, { currency: "EUR" }, { provider: { id: "other", displayName: "Other" } },
      { sent: { kind: "transcript_text", estimatedCharacters: 5 } }]) expect(() => readPaidEstimate({ ...estimate, ...wrong }, job)).toThrow();
    expect(readPaidSpending({ spentMicros: 1, heldMicros: 0, limitMicros: null, remainingMicros: null })).toBeNull();
    expect(readPaidRun({ batch: { id: projectId }, items: [{ status: "ready", state: "blocked" }] }).phase).toBe("stopped");
    expect(() => readPaidRun({ batch: { id: projectId }, items: [] })).toThrow();
    const sourceId = randomUUID();
    const receipt = { id: randomUUID(), batchId: projectId, catalogVideoId: sourceId, status: "ready", state: "queued", createdAt: "2026-12-07T10:42:00.000Z" };
    expect(readPaidJobLookup({ blocksStart: true, job: receipt }, sourceId)).toMatchObject({ blocksStart: true, job: { batchId: projectId, phase: "running" } });
    expect(readPaidJobLookup({ blocksStart: false, job: null }, sourceId)).toEqual({ blocksStart: false, job: null });
    expect(readPaidJobLookup({ blocksStart: true, job: { ...receipt, state: "failed" } }, sourceId)).toMatchObject({ blocksStart: true, job: { phase: "stopped" } });
    for (const invalid of [{ blocksStart: true, job: null }, { blocksStart: false }, { blocksStart: false, job: { ...receipt, catalogVideoId: randomUUID() } },
      { blocksStart: false, job: { ...receipt, state: "unknown" } }, { blocksStart: false, job: { ...receipt, status: "duplicate" } }]) {
      expect(() => readPaidJobLookup(invalid, sourceId)).toThrow();
    }
  });

  it("says amounts, lengths and times plainly", () => {
    expect([about(916_800), about(3), about(0), wholeMoney(50_000_000), wholeMoney(12_340_000)]).toEqual(["about $0.92", "less than $0.01", "about $0.00", "$50", "$12.34"]);
    expect([length(2292), length(7450), length(5)]).toEqual(["38:12", "2:04:10", "0:05"]);
    expect(sentText({ kind: "transcript_text", estimatedCharacters: 41_000 })).toBe("The transcript text (about 41,000 characters). No audio or video.");
    const now = new Date(2026, 11, 7, 14, 5);
    expect(when(new Date(2026, 11, 7, 9, 58).toISOString(), now)).toBe("at 09:58");
    expect(when(new Date(2026, 11, 5, 21, 4).toISOString(), now)).toBe("on 5 Dec at 21:04");
    expect(lastMinute(new Date(2027, 0, 1).toISOString())).toBe("31 Dec at 23:59");
    expect(month(new Date("2026-02-28T23:59:00Z"))).toEqual({ days: "1–28 Feb", next: "1 Mar" });
    const pricing = { currency: "USD", unit: "characters", amountMicros: 15, quantity: 1, effectiveAt: "2026-07-01T00:00:00Z" };
    expect(providerLine({ displayName: "Fixture", pricing })).toBe("Fixture · about $15 per million characters · prices as of July 2026");
    expect(providerLine({ displayName: "Fixture", pricing: { ...pricing, unit: "compound" } })).toBe("Fixture");
  });

  it("only says nothing happened when the server said so", () => {
    expect(paidRefusal({ status: 409, code: "monthly_limit_reached" })).toContain("no longer fits");
    expect(paidRefusal({ status: 409, code: "paid_estimate_rose", refusal: { details: { estimateMicros: 1_280_000, maximumMicros: 1_000_000 } } })).toContain("now about $1.28, above the $1.00");
    for (const unknown of [new TypeError("fetch failed"), { status: 503 }, { status: 408 }]) expect(paidRefusal(unknown)).toContain("couldn’t confirm");
  });

  it("counts only for Producers, ignores an older read, and confirms a change by its version", async () => {
    const row = request(), settings = vi.fn();
    let role = "producer";
    const model = createPaidRequests({ client: { settings }, projectId, signal: new AbortController().signal, isProducer: () => role === "producer", canRead: () => role !== "" });
    let first!: (value: unknown) => void;
    settings.mockReturnValueOnce(new Promise(resolve => { first = resolve; })).mockResolvedValueOnce({ requests: [row], pendingRequestCount: 1 });
    const older = model.refresh();
    await model.refresh();
    first({ requests: [], pendingRequestCount: 0 });
    await older;
    expect(model.waiting).toBe(1);
    role = "editor";
    expect(model.waiting).toBe(0);

    settings.mockReset().mockResolvedValue({ requests: [] });
    settings.mockResolvedValueOnce(row);
    await expect(model.approve(row)).rejects.toThrow("Unconfirmed");
    expect(settings.mock.calls[0]).toEqual(["/paid-service-requests/" + row.id + "/decision", undefined, "POST", { expectedVersion: 1, action: "approve" }]);
    role = "";
    settings.mockClear();
    await model.refresh();
    expect(settings).not.toHaveBeenCalled();
  });

  it("sends one paid service at a time in a direct start, with the amount and terms that were shown", () => {
    const job = { source: { title: "x".repeat(300), canonicalUrl: "https://www.youtube.com/watch?v=Fixture0001" }, provider: { id: "fixture" },
      estimate: { estimateMicros: 620_000, disclosureVersion: 3 }, submissionId: randomUUID() };
    const heard = directStart({ service: "transcription", ...job }), translated = directStart({ service: "translation", ...job });
    expect(String(heard.name)).toHaveLength(160);
    expect(heard).toMatchObject({ acceptedEstimateMicros: 620_000, transcriptionConsent: { disclosureVersion: 3, consentAccepted: true } });
    expect(heard).not.toHaveProperty("translationConsent");
    expect(translated).toMatchObject({ acceptedEstimateMicros: 620_000, translationConsent: { provider: "fixture", disclosureVersion: 3, transcriptTextTransferAccepted: true } });
    expect(translated).not.toHaveProperty("transcriptionExecutionPolicy");
  });
});
