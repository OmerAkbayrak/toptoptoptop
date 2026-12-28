import {
  AnimState,
  DEFAULT_APPEARANCE,
  DiveHeight,
  HairStyle,
  HeadAccessory,
  PlayerAppearance,
  PlayerRole,
  TeamId,
  TimeOfDay,
} from './types.ts';

export interface MpSlotInfo {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  name: string;
  isBot: boolean;
  active: boolean; // false when bot slot is disabled by room host
  isYou?: boolean;
  callingPass?: boolean;
  appearance?: PlayerAppearance;
}

export interface MpPlayerState {
  slotId: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  anim: AnimState;
  stamina: number;
  callingPass: boolean;
  diveHeight?: DiveHeight;
  stunned?: boolean;
}

export interface MpBallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ox: number;
  oy: number;
  oz: number;
  ownerSlotId: string | null;
}

export interface MpRoomSettings {
  fillOutfieldBots: boolean;
  fillGkBots: boolean;
}

export interface MpRoomSummary {
  code: string;
  humanCount: number;
  maxPlayers: number;
  phase: 'lobby' | 'playing' | 'ended';
  homeScore: number;
  awayScore: number;
  timeOfDay: TimeOfDay;
}

export interface MpStateSnapshot {
  type: 'state';
  tick: number;
  phase: 'lobby' | 'kickoff' | 'playing' | 'goal' | 'ended';
  clockSec: number;
  homeScore: number;
  awayScore: number;
  bannerText: string;
  lastGoalTeam: TeamId | null;
  lastGoalScorer: string;
  hostSlotId: string;
  settings: MpRoomSettings;
  ball: MpBallState;
  players: MpPlayerState[];
  slots: MpSlotInfo[];
}

export interface MpWelcomeMessage {
  type: 'welcome';
  roomCode: string;
  assignedSlotId: string;
  hostSlotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  playerName: string;
  timeOfDay: TimeOfDay;
  matchDurationSec: number;
  settings: MpRoomSettings;
  slots: MpSlotInfo[];
}

export interface MpEventMessage {
  type: 'event';
  kind: 'kick' | 'pass' | 'tackle' | 'post' | 'goal' | 'whistle' | 'callPass';
  x: number;
  y: number;
  z: number;
  power?: number;
  team?: TeamId;
  scorer?: string;
}

export interface MpPongMessage {
  type: 'pong';
  t: number;
}

export interface MpErrorMessage {
  type: 'error';
  message: string;
}

export type ServerToClientMsg =
  | MpWelcomeMessage
  | MpStateSnapshot
  | MpEventMessage
  | MpPongMessage
  | MpErrorMessage;

export type ClientToServerMsg =
  | {
      type: 'createRoom';
      playerName: string;
      preferredTeam?: TeamId | 'auto';
      preferredRole?: PlayerRole;
      timeOfDay?: TimeOfDay;
      appearance?: PlayerAppearance;
    }
  | {
      type: 'join';
      roomCode: string;
      playerName: string;
      preferredTeam?: TeamId | 'auto';
      preferredRole?: PlayerRole;
      timeOfDay?: TimeOfDay;
      appearance?: PlayerAppearance;
    }
  | {
      type: 'addBot';
      team: TeamId;
      botType: 'outfield' | 'gk';
    }
  | {
      type: 'removeBot';
      slotId: string;
    }
  | {
      type: 'settings';
      fillOutfieldBots?: boolean;
      fillGkBots?: boolean;
    }
  | {
      type: 'startMatch';
    }
  | {
      type: 'ping';
      t: number;
    }
  | {
      type: 'input';
      x: number;
      z: number;
      vx: number;
      vz: number;
      facing: number;
      anim: AnimState;
      stamina: number;
    }
  | {
      type: 'action';
      kind:
        | 'shoot'
        | 'finesse'
        | 'lob'
        | 'power'
        | 'volley'
        | 'pass'
        | 'through'
        | 'tackle'
        | 'slide'
        | 'skill'
        | 'callPass'
        | 'gkDiveLeft'
        | 'gkDiveRight'
        | 'gkRush'
        | 'gkPunt';
      dirX: number;
      dirZ: number;
      power: number;
      loft?: boolean;
      finesseQuality?: number; // 0 (terrible) .. 1 (perfect green sweet spot)
      finesseLate?: boolean; // true = released past green (too high/over)
      finesseRed?: boolean; // true = released inside red zone (wrong-way curve / spray)
      diveHeight?: DiveHeight; // low | mid | high for 6-direction GK dives
    }
  | {
      type: 'leave';
    };

export function sanitizeRoomCode(raw: string): string {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return cleaned.length >= 3 ? cleaned : 'SAHA1';
}

export function sanitizePlayerName(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[<>"'&]/g, '')
    .trim()
    .slice(0, 14);
  return cleaned.length >= 2 ? cleaned : 'Oyuncu';
}

export function sanitizeRole(raw: unknown): PlayerRole {
  if (raw === 'GK' || raw === 'DF' || raw === 'MF' || raw === 'FW') return raw;
  return 'FW';
}

const VALID_HAIRS = new Set<HairStyle>(['short', 'ronaldinho', 'curly', 'bald', 'ponytail']);
const VALID_ACCESSORIES = new Set<HeadAccessory>(['none', 'headband', 'cap', 'bandana']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeAppearance(raw: unknown): PlayerAppearance {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<PlayerAppearance>;
  return {
    hairStyle: src.hairStyle && VALID_HAIRS.has(src.hairStyle) ? src.hairStyle : DEFAULT_APPEARANCE.hairStyle,
    hairColor: typeof src.hairColor === 'string' && HEX_COLOR_RE.test(src.hairColor)
      ? src.hairColor
      : DEFAULT_APPEARANCE.hairColor,
    accessory: src.accessory && VALID_ACCESSORIES.has(src.accessory)
      ? src.accessory
      : DEFAULT_APPEARANCE.accessory,
    accessoryColor: typeof src.accessoryColor === 'string' && HEX_COLOR_RE.test(src.accessoryColor)
      ? src.accessoryColor
      : DEFAULT_APPEARANCE.accessoryColor,
    skinColor: typeof src.skinColor === 'string' && HEX_COLOR_RE.test(src.skinColor)
      ? src.skinColor
      : DEFAULT_APPEARANCE.skinColor,
  };
}

export interface SolvedShot {
  nx: number;
  nz: number;
  vy: number;
}

export interface BallAeroOut {
  vx: number;
  vy: number;
  vz: number;
  ox: number;
  oy: number;
  oz: number;
}

/**
 * Shared physically grounded Magnus + aerodynamic drag integrator.
 * - Spin ratio S = (R * |ω|) / max(|v|, 0.5)
 * - Saturating lift coefficient Cl(S) = 0.54 * (1 - exp(-S / 0.24))
 * - Drag crisis + spin-induced drag Cd(v, S)
 * - Axis-split spin decay (topspin holds longer than sidespin for realistic dip!)
 * Zero GC: writes directly into `out`.
 */
export function stepBallMagnusStep(
  vx: number,
  vy: number,
  vz: number,
  ox: number,
  oy: number,
  oz: number,
  isGlidingShot: boolean,
  dt: number,
  out: BallAeroOut
): void {
  const gBase = isGlidingShot ? 8.95 : 9.81;
  vy -= gBase * dt;

  const spdSq = vx * vx + vy * vy + vz * vz;
  const spd = Math.sqrt(spdSq);
  const omSq = ox * ox + oy * oy + oz * oz;
  const om = Math.sqrt(omSq);

  // Spin ratio S & saturating Magnus lift coefficient Cl(S) (FIFA ball aerodynamic radius 0.11m)
  const spinRatio = om > 0.01 ? (0.11 * om) / Math.max(spd, 0.5) : 0;
  const cl = 0.56 * (1 - Math.exp(-spinRatio / 0.18));

  // Aerodynamic drag crisis (fast shots slice cleaner; spinning shots carry extra induced drag)
  const baseCd = isGlidingShot ? 0.115 : 0.155;
  const dragCrisis = spd < 13 ? 0.055 * (1 - spd / 13) : 0;
  const dragH = baseCd + dragCrisis + cl * 0.06;
  const dragY = isGlidingShot ? 0.075 : 0.11;
  const eH = Math.exp(-dragH * dt);
  const eY = Math.exp(-dragY * dt);
  vx *= eH;
  vz *= eH;
  vy *= eY;

  // Authentic Magnus force: a_m = (ρ·A/(2·m)) · Cl(S) · |v| · (ω̂ × v)
  // Note: (ω̂ × v) already has magnitude |v|, so multiplying by cl * spd * k gives true v² scaling!
  if (om > 0.25 && spd > 0.25) {
    const mx = (oy * vz - oz * vy) / om;
    const my = (oz * vx - ox * vz) / om;
    const mz = (ox * vy - oy * vx) / om;
    const magAccel = Math.min(0.65, cl * spd * 0.065) * dt;
    vx += mx * magAccel;
    vy += my * magAccel;
    vz += mz * magAccel;

    // Axis-split aerodynamic spin damping (topspin ox/oz preserves dip slightly longer than sidespin oy)
    const eTop = Math.exp(-0.44 * dt);
    const eSide = Math.exp(-0.56 * dt);
    ox *= eTop;
    oy *= eSide;
    oz *= eTop;
  }

  out.vx = vx;
  out.vy = vy;
  out.vz = vz;
  out.ox = ox;
  out.oy = oy;
  out.oz = oz;
}

/**
 * Turf bounce impulse coupling spin into tangential kick/skid velocity.
 */
export function applyBounceSpinFriction(
  vx: number,
  vy: number,
  vz: number,
  ox: number,
  oy: number,
  oz: number,
  out: BallAeroOut
): void {
  const R = 0.22;
  out.vy = -vy * 0.62;
  // Topspin kicks forward on bounce; backspin checks/slows the ball!
  out.vx = vx * 0.88 + oz * R * 0.18;
  out.vz = vz * 0.88 - ox * R * 0.18;
  out.ox = ox * 0.72 + (out.vz / R) * 0.28;
  out.oy = oy * 0.68;
  out.oz = oz * 0.72 - (out.vx / R) * 0.28;
}

export interface GoalInterceptPrediction {
  willCross: boolean;
  onTarget: boolean;
  x: number;
  y: number;
  tHit: number;
}

const _predAero: BallAeroOut = { vx: 0, vy: 0, vz: 0, ox: 0, oy: 0, oz: 0 };

/**
 * Predictive Goalkeeping trajectory rollout using the exact shared Magnus physics.
 * Correctly tracks heavily curving Plase shots and sharply dipping Power shots so
 * AI goalkeepers pre-position and dive toward the TRUE goal-line intercept point!
 */
export function predictBallGoalIntercept(
  startX: number,
  startY: number,
  startZ: number,
  vx0: number,
  vy0: number,
  vz0: number,
  ox0: number,
  oy0: number,
  oz0: number,
  goalLineZ: number,
  goalWidth: number,
  goalHeight: number,
  isGlidingShot: boolean,
  out: GoalInterceptPrediction
): GoalInterceptPrediction {
  out.willCross = false;
  out.onTarget = false;
  out.x = startX;
  out.y = startY;
  out.tHit = 99;

  const movingToward = (goalLineZ < startZ && vz0 < -2.0) || (goalLineZ > startZ && vz0 > 2.0);
  if (!movingToward) return out;

  const R = 0.22;
  const dirSign = goalLineZ >= startZ ? 1 : -1;
  const dt = 0.03;
  const maxSteps = 46; // ~1.38s lookahead

  let x = startX;
  let y = startY;
  let z = startZ;
  let vx = vx0;
  let vy = vy0;
  let vz = vz0;
  let ox = ox0;
  let oy = oy0;
  let oz = oz0;

  for (let i = 1; i <= maxSteps; i++) {
    stepBallMagnusStep(vx, vy, vz, ox, oy, oz, isGlidingShot, dt, _predAero);
    vx = _predAero.vx;
    vy = _predAero.vy;
    vz = _predAero.vz;
    ox = _predAero.ox;
    oy = _predAero.oy;
    oz = _predAero.oz;

    const prevZ = z;
    x += vx * dt;
    y += vy * dt;
    z += vz * dt;

    if (y < R) {
      y = R;
      if (vy < -1.1) {
        applyBounceSpinFriction(vx, vy, vz, ox, oy, oz, _predAero);
        vx = _predAero.vx;
        vy = _predAero.vy;
        vz = _predAero.vz;
        ox = _predAero.ox;
        oy = _predAero.oy;
        oz = _predAero.oz;
      } else {
        vy = 0;
        vx *= 0.96;
        vz *= 0.96;
      }
    }

    if ((dirSign > 0 && z >= goalLineZ) || (dirSign < 0 && z <= goalLineZ)) {
      const frac = Math.max(0, Math.min(1, (goalLineZ - prevZ) / (z - prevZ || 1e-6)));
      const hitX = x - vx * dt * (1 - frac);
      const hitY = Math.max(R, y - vy * dt * (1 - frac));
      const hitT = (i - 1 + frac) * dt;
      out.willCross = true;
      out.x = hitX;
      out.y = hitY;
      out.tHit = hitT;
      out.onTarget = Math.abs(hitX) <= goalWidth * 0.56 && hitY <= goalHeight + 0.35;
      return out;
    }
  }
  return out;
}

/**
 * Computes exact initial launch direction & vertical velocity for a dipping,
 * curving airborne shot so it soars high above the keeper and drops accurately
 * into (targetX, targetY, targetZ) using the exact shared Magnus physics.
 */
export function solveDippingShot(
  startX: number,
  startY: number,
  startZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  speed: number,
  topspin: number,
  spinY: number
): SolvedShot {
  const dirSignZ = targetZ >= startZ ? 1 : -1;
  const dist0 = Math.hypot(targetX - startX, targetZ - startZ) || 1;
  let aimX = targetX;
  let vy = 9.0;
  const dt = 0.025;

  const sim = (tryAimX: number, tryVy: number): { x: number; y: number } => {
    const dx = tryAimX - startX;
    const dz = targetZ - startZ;
    const dl = Math.hypot(dx, dz) || 1;
    const nnx = dx / dl;
    const nnz = dz / dl;
    let x = startX;
    let y = startY;
    let z = startZ;
    let vx = nnx * speed;
    let vz = nnz * speed;
    let cvy = tryVy;
    let ox = nnz * topspin;
    let oy = spinY;
    let oz = -nnx * topspin;
    const maxT = Math.min(2.5, (dist0 / Math.max(8, speed)) * 2.0 + 0.35);

    for (let t = 0; t < maxT; t += dt) {
      stepBallMagnusStep(vx, cvy, vz, ox, oy, oz, true, dt, _predAero);
      vx = _predAero.vx;
      cvy = _predAero.vy;
      vz = _predAero.vz;
      ox = _predAero.ox;
      oy = _predAero.oy;
      oz = _predAero.oz;
      const prevZ = z;
      x += vx * dt;
      y += cvy * dt;
      z += vz * dt;
      if ((dirSignZ > 0 && z >= targetZ) || (dirSignZ < 0 && z <= targetZ)) {
        const frac = (targetZ - prevZ) / (z - prevZ || 1e-6);
        return { x: x - vx * dt * (1 - frac), y: y - cvy * dt * (1 - frac) };
      }
    }
    return { x, y };
  };

  for (let i = 0; i < 6; i++) {
    const res = sim(aimX, vy);
    const errX = targetX - res.x;
    const errY = targetY - res.y;
    aimX += errX * 0.85;
    const tApprox = Math.max(0.24, dist0 / Math.max(10, speed));
    vy += (errY / tApprox) * 0.9;
    if (vy < 0.8) vy = 0.8;
    if (vy > 22) vy = 22;
  }

  const dx = aimX - startX;
  const dz = targetZ - startZ;
  const dl = Math.hypot(dx, dz) || 1;
  return { nx: dx / dl, nz: dz / dl, vy };
}
