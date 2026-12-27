// Coordinates are CSS pixels in the playfield. Small substeps prevent tunnelling
// through the thin paddle or a row of bricks, even after a delayed frame.
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const PADDLE_WIDTH = 136;
export const BALL_RADIUS = 7;
export function paddlePosition(x, width) {
  const half = Math.min(PADDLE_WIDTH, width) / 2;
  return clamp(x, half, width - half);
}
export function newBall(width, height) {
  return { x: width / 2, y: height - 70, vx: 135, vy: -220 };
}
export function directionForKey(key) {
  return ["ArrowLeft", "a", "A"].includes(key) ? -1 :
    ["ArrowRight", "d", "D"].includes(key) ? 1 : 0;
}
export function advanceBall(ball, seconds, board, bricks, broken) {
  let { x, y, vx, vy } = ball;
  const hits = [];
  const r = BALL_RADIUS;
  const elapsed = clamp(seconds, 0, 0.25);
  const steps = Math.max(1, Math.ceil(elapsed * 240));
  const dt = elapsed / steps;
  for (let i = 0; i < steps; i++) {
    const px = x, py = y;
    x += vx * dt; y += vy * dt;
    if (x < r || x > board.width - r) {
      x = clamp(x, r, board.width - r); vx = x === r ? Math.abs(vx) : -Math.abs(vx);
    }
    if (y < r) { y = r; vy = Math.abs(vy); }
    const paddleY = board.height - 31;
    const half = Math.min(PADDLE_WIDTH, board.width) / 2;
    if (vy > 0 && py + r <= paddleY && y + r >= paddleY && Math.abs(x - board.paddle) <= half + r) {
      y = paddleY - r;
      const offset = clamp((x - board.paddle) / half, -1, 1);
      vx = offset * 235; vy = -Math.sqrt(270 ** 2 - vx ** 2);
    }
    if (y - r > board.height) return { ball: newBall(board.width, board.height), hits, missed: true };
    for (const brick of bricks) {
      if (broken.has(brick.id) || hits.includes(brick.id) ||
          x + r < brick.left || x - r > brick.right || y + r < brick.top || y - r > brick.bottom) continue;
      hits.push(brick.id);
      if (py + r <= brick.top || py - r >= brick.bottom) { y = py; vy = -vy; }
      else if (px + r <= brick.left || px - r >= brick.right) { x = px; vx = -vx; }
      else { y = py; vy = -vy; }
      break;
    }
  }
  return { ball: { x, y, vx, vy }, hits, missed: false };
}
