import { PITCH } from './types';

/**
 * Shortest distance in 2D (XZ plane) from point (px, pz) to segment A(ax, az) -> B(bx, bz).
 */
export function distPointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) {
    return Math.hypot(px - ax, pz - az);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return Math.hypot(px - cx, pz - cz);
}

/**
 * Capsule + ball-radius hitbox check for a sliding tackle.
 * Models the player's body sweeping forward into their outstretched sliding boots.
 */
export function isBallHitBySlide(
  px: number,
  pz: number,
  facing: number,
  bx: number,
  by: number,
  bz: number
): boolean {
  const R = PITCH.ballRadius;
  if (by > 1.2 + R) return false;
  const fx = Math.sin(facing);
  const fz = Math.cos(facing);
  const segDist = distPointToSegment2D(bx, bz, px - fx * 0.2, pz - fz * 0.2, px + fx * 1.45, pz + fz * 1.45);
  if (segDist <= 0.68 + R) return true;
  const centerDist = Math.hypot(bx - px, bz - pz);
  return centerDist <= 1.68 + R;
}

/**
 * Capsule + ball-radius hitbox check for a standing lunge / quick tackle.
 */
export function isBallHitByStandingTackle(
  px: number,
  pz: number,
  facing: number,
  bx: number,
  by: number,
  bz: number
): boolean {
  const R = PITCH.ballRadius;
  if (by > 1.38 + R) return false;
  const fx = Math.sin(facing);
  const fz = Math.cos(facing);
  const segDist = distPointToSegment2D(bx, bz, px, pz, px + fx * 1.1, pz + fz * 1.1);
  if (segDist <= 0.62 + R) return true;
  const centerDist = Math.hypot(bx - px, bz - pz);
  return centerDist <= 1.82 + R;
}

/**
 * Body-contact ball steal check (factoring in ball radius & front foot reach).
 * Slightly more generous for active human defenders than bots so dribbling past AI still feels fair.
 */
export function isBallHitByBodyContact(
  px: number,
  pz: number,
  facing: number,
  bx: number,
  by: number,
  bz: number,
  isHuman: boolean
): boolean {
  const R = PITCH.ballRadius;
  if (by > 1.32 + R) return false;
  const fx = Math.sin(facing);
  const fz = Math.cos(facing);
  const bodyRadius = isHuman ? 0.88 : 0.72;
  const strideLen = isHuman ? 0.42 : 0.25;
  const segDist = distPointToSegment2D(bx, bz, px, pz, px + fx * strideLen, pz + fz * strideLen);
  if (segDist <= bodyRadius + R) return true;
  return Math.hypot(bx - px, bz - pz) <= (isHuman ? 0.98 : 0.8) + R;
}

/**
 * Loose ball pickup check explicitly accounting for ball radius.
 */
export function canPickupLooseBall(
  px: number,
  pz: number,
  bx: number,
  by: number,
  bz: number,
  isGK: boolean
): { ok: boolean; dist: number } {
  const R = PITCH.ballRadius;
  const maxY = (isGK ? 2.35 : 1.65) + R;
  if (by > maxY) return { ok: false, dist: Infinity };
  const reach = (isGK ? 1.44 : 1.34) + R;
  const dist = Math.hypot(bx - px, bz - pz);
  return { ok: dist <= reach, dist };
}
