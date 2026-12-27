import { describe, expect, it } from "vitest";
import { advanceBall, directionForKey, newBall, paddlePosition } from "../browser/clip-breaker-physics.js";
import { observeBuild } from "../browser/clip-breaker-observer.js";

describe("Clip Breaker simulation", () => {
  const board = { width: 940, height: 502, paddle: 470 };
  const brick = { id: "0:0:0", left: 10, right: 200, top: 16, bottom: 56 };
  it("bounces off side and top, and detects a brick once without mutating inputs", () => {
    const ball = Object.freeze({ x: 80, y: 90, vx: 0, vy: -220 });
    const broken = new Set<string>();
    const next = advanceBall(ball, .25, board, [brick], broken);
    expect(next.hits).toEqual([brick.id]);
    expect(next.ball.vy).toBeGreaterThan(0);
    expect(ball.y).toBe(90);
    expect(broken.size).toBe(0);
    expect(advanceBall(ball, .25, board, [brick], new Set([brick.id])).hits).toEqual([]);
    expect(advanceBall({ x: 8, y: 100, vx: -220, vy: 0 }, .05, board, [], broken).ball.vx).toBeGreaterThan(0);
    expect(advanceBall({ x: 400, y: 8, vx: 0, vy: -220 }, .05, board, [], broken).ball.vy).toBeGreaterThan(0);
  });
  it("bounces from the paddle with steering and relaunches a missed ball", () => {
    const hit = advanceBall({ x: 500, y: 450, vx: 0, vy: 220 }, .25, board, [], new Set());
    expect(hit.missed).toBe(false);
    expect(hit.ball.vy).toBeLessThan(0);
    expect(hit.ball.vx).toBeGreaterThan(0);
    const miss = advanceBall({ x: 20, y: 490, vx: 0, vy: 220 }, .25, board, [], new Set());
    expect(miss.missed).toBe(true);
    expect(miss.ball).toEqual(newBall(board.width, board.height));
  });
  it("bounds paddle and frame time and recognizes only game movement keys", () => {
    expect(paddlePosition(-100, 940)).toBe(68);
    expect(paddlePosition(1500, 940)).toBe(872);
    expect(paddlePosition(1500, 100)).toBe(50);
    expect(directionForKey("ArrowLeft")).toBe(-1);
    expect(directionForKey("D")).toBe(1);
    expect(directionForKey("Escape")).toBe(0);
    const ball = newBall(940, 502);
    expect(advanceBall(ball, 50, board, [], new Set())).toEqual(advanceBall(ball, .25, board, [], new Set()));
  });
});

describe("Clip Breaker observation lifetime", () => {
  const head = { projectId: "a", revision: 4, digest: "digest" };
  const running = { projectId: "a", jobId: "job", leaseEpoch: 2, revision: 4, documentDigest: "digest",
    mode: "studio", status: "running", stageKey: "compiling" };
  it("requires exact saved identity and resets offers after a gap, new job or epoch", () => {
    const first = observeBuild(null, running, head, 0);
    const offered = observeBuild(first, running, head, 3000);
    expect(offered?.offer?.offered).toBe(true);
    expect(observeBuild(offered, { ...running, leaseEpoch: 3 }, head, 4000)?.offer?.offered).toBe(false);
    expect(observeBuild(offered, { ...running, jobId: "next" }, head, 4000)?.offer?.offered).toBe(false);
    expect(observeBuild(offered, running, { ...head, revision: 5 }, 4000)).toBeNull();
    expect(observeBuild(offered, { ...running, projectId: "b" }, head, 4000)).toBeNull();
    const gap = observeBuild(offered, null, head, 4000);
    expect(observeBuild(gap, running, head, 5000)?.offer?.offered).toBe(false);
    expect(observeBuild({ ...offered!, offer: undefined }, running, head, 5000)?.offer?.offered).toBe(false);
  });
  it("accepts only authoritative ready and discards a regressing or interrupted observation", () => {
    const first = observeBuild(null, running, head, 0);
    const ready = observeBuild(first, { ...running, status: "verified_native" }, head, 4000);
    expect(ready?.display).toEqual({ ready: true, percent: 100 });
    expect(ready?.identity).toBe(first?.identity);
    expect(ready?.offer?.offered).toBe(false);
    expect(observeBuild(ready, running, head, 5000)).toBeNull();
    for (const status of ["failed", "cancelled", "waiting_reconcile", "verified_package"]) {
      expect(observeBuild(first, { ...running, status }, head, 4000)).toBeNull();
    }
  });
});
