import { expect, it, vi } from "vitest";
import { createYouTubeCommentsController } from "../browser/next/youtube-comments.js";
import type { YouTubeCommentCard } from "../browser/next/youtube-comments-model.js";
const epoch = Date.parse("2026-12-29T12:00:00Z");
const card: YouTubeCommentCard = { reservationId: "12345678-1234-4234-8234-123456789012", videoId: "abcdefghijk", title: "Claim", comment: { id: "id", author: "Viewer", text: "hello", publishedAt: new Date(epoch).toISOString() }, more: 0, faces: [], showGuidance: true };
function fixture() {
  let clock = epoch, quiet = true, active = true, reduced = false;
  const claim = vi.fn<() => Promise<YouTubeCommentCard | null>>().mockResolvedValue(card);
  const present = vi.fn<(id: string) => Promise<YouTubeCommentCard | null>>().mockResolvedValue({ ...card, title: "Presented" });
  const guidance = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  const signals: AbortSignal[] = [];
  const remove = vi.fn(), fade = vi.fn();
  const show = vi.fn<(card: YouTubeCommentCard | null, actions: { close(): void; pause(paused: boolean): void }) => { remove: typeof remove; fade: typeof fade }>().mockReturnValue({ remove, fade });
  const c = createYouTubeCommentsController({ makeClient: signal => { signals.push(signal); return {claim, present, guidance}; }, current: () => active, idle: () => quiet, now: () => clock, elapsed: () => clock - epoch, reduced: () => reduced, show });
  return { c, claim, present, guidance, show, remove, fade, signals,
    advance: async (ms: number) => { clock += ms; await c.tick(); }, quiet: (value: boolean) => { quiet = value; }, active: (value: boolean) => { active = value; }, reduced: () => { reduced = true; }, actions: () => show.mock.calls.at(-1)![1] };
}
it("delays the first claim, waits for idle, and renders only the admitted present receipt", async () => {
  const f = fixture(); await f.advance(9999); expect(f.claim).not.toHaveBeenCalled();
  f.quiet(false); await f.advance(1); expect(f.claim).not.toHaveBeenCalled();
  f.quiet(true); await f.c.tick(); expect(f.claim).toHaveBeenCalledTimes(1); expect(f.show).not.toHaveBeenCalled();
  f.quiet(false); await f.c.tick(); expect(f.present).not.toHaveBeenCalled();
  f.quiet(true); await f.c.tick(); expect(f.present).toHaveBeenCalledWith(card.reservationId); expect(f.show.mock.calls[0]?.[0]?.title).toBe("Presented");
});
it("drops expired pending cards, refuses mismatched, null and future presentation receipts", async () => {
  const f = fixture(); await f.advance(10000); await f.advance(3600000); expect(f.present).not.toHaveBeenCalled(); expect(f.show).not.toHaveBeenCalled();
  for (const receipt of [null, {...card, reservationId: "87654321-1234-4234-8234-123456789012"}, {...card, comment: {...card.comment, publishedAt: new Date(epoch + 60000).toISOString()}}]) {
    const g = fixture(); g.present.mockResolvedValue(receipt); await g.advance(10000); await g.c.tick(); expect(g.show).not.toHaveBeenCalled();
  }
});
it("serializes in-flight claims, throttles retries and never presents a busy response", async () => {
  const f = fixture(); let resolve!: (value: YouTubeCommentCard) => void;
  f.claim.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const request = f.advance(10000); await f.c.tick(); expect(f.claim).toHaveBeenCalledTimes(1); resolve(card); await request;
  let present!: (value: YouTubeCommentCard) => void;
  f.present.mockImplementationOnce(() => new Promise(r => { present = r; }));
  const pending = f.c.tick(); f.quiet(false); present(card); await pending; expect(f.show).not.toHaveBeenCalled();
  f.quiet(true); await f.advance(299999); expect(f.claim).toHaveBeenCalledTimes(1); await f.advance(1); expect(f.claim).toHaveBeenCalledTimes(2);
});
it("invalidates off/on, disposal and stale account during asynchronous admission", async () => {
  for (const end of ["off", "dispose", "account", "suspend"] as const) {
    const f = fixture(); await f.advance(10000); let resolve!: (value: YouTubeCommentCard) => void;
    f.present.mockImplementationOnce(() => new Promise(r => { resolve = r; })); const pending = f.c.tick();
    if (end === "off") { f.c.setEnabled(false); f.c.setEnabled(true); } else if (end === "dispose") f.c.dispose(); else if (end === "account") f.active(false); else f.c.suspend();
    resolve(card); await pending; expect(f.show).not.toHaveBeenCalled(); await f.c.tick(); expect(f.signals[0]?.aborted).toBe(true);
  }
});
it("pauses remaining display time, fades then asks guidance once only while idle", async () => {
  const f = fixture(); await f.advance(10000); await f.c.tick(); await f.advance(5000); f.actions().pause(true); await f.advance(20000); expect(f.fade).not.toHaveBeenCalled();
  f.actions().pause(false); await f.advance(6999); expect(f.fade).not.toHaveBeenCalled(); await f.advance(1); expect(f.fade).toHaveBeenCalledWith(true);
  await f.advance(180); expect(f.remove).toHaveBeenCalledTimes(1); f.quiet(false); await f.advance(1000); expect(f.guidance).not.toHaveBeenCalled();
  f.quiet(true); await f.c.tick(); expect(f.guidance).toHaveBeenCalledTimes(1); expect(f.show.mock.calls.at(-1)?.[0]).toBeNull();
  await f.advance(20000); expect(f.remove).toHaveBeenCalledTimes(1); f.actions().close(); await f.advance(1000); expect(f.guidance).toHaveBeenCalledTimes(1);
});
it("reduced motion removes directly; off clears display without guidance", async () => {
  const f = fixture(); f.reduced(); await f.advance(10000); await f.c.tick(); await f.advance(12000); expect(f.fade).not.toHaveBeenCalled(); expect(f.remove).toHaveBeenCalledTimes(1);
  const g = fixture(); await g.advance(10000); await g.c.tick(); g.c.setEnabled(false); await g.advance(20000); expect(g.remove).toHaveBeenCalledWith(false); expect(g.guidance).not.toHaveBeenCalled();
});
it("goes on asking after the switch is turned off here, so turning it on in another tab brings cards back", async () => {
  const f = fixture(); f.claim.mockResolvedValue(null); f.c.setEnabled(false);
  await f.advance(10000); expect(f.claim).toHaveBeenCalledTimes(1); expect(f.show).not.toHaveBeenCalled();
  f.claim.mockResolvedValue({ ...card, comment: { ...card.comment, publishedAt: new Date(epoch + 300000).toISOString() } });
  f.present.mockResolvedValue({ ...card, comment: { ...card.comment, publishedAt: new Date(epoch + 300000).toISOString() } });
  await f.advance(300000); await f.c.tick(); expect(f.show).toHaveBeenCalledTimes(1);
});
