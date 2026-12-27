export interface Ball { x: number; y: number; vx: number; vy: number }
export interface Board { width: number; height: number; paddle: number }
export interface BrickBounds { id: string; left: number; right: number; top: number; bottom: number }
export const PADDLE_WIDTH: number;
export const BALL_RADIUS: number;
export function clamp(value: number, min: number, max: number): number;
export function paddlePosition(x: number, width: number): number;
export function newBall(width: number, height: number): Ball;
export function directionForKey(key: string): -1 | 0 | 1;
export function advanceBall(ball: Ball, seconds: number, board: Board, bricks: readonly BrickBounds[],
  broken: ReadonlySet<string>): { ball: Ball; hits: string[]; missed: boolean };
