import { PITCH, PlayerRole, TeamId } from './types';

export type BotIntentMode =
  | 'wide_opposite'
  | 'diagonal_run'
  | 'drop_pocket'
  | 'roam_free'
  | 'hold_shape';

export interface BotOffBallIntent {
  nextSwitchTime: number;
  mode: BotIntentMode;
  targetX: number;
  targetZ: number;
  speedRatio: number;
  lastPossession: 'attack' | 'defend' | 'loose';
  lastBallSide: number;
}

export interface MatePosition {
  x: number;
  z: number;
  isOwner: boolean;
}

export function createBotIntent(): BotOffBallIntent {
  return {
    nextSwitchTime: 0,
    mode: 'hold_shape',
    targetX: 0,
    targetZ: 0,
    speedRatio: 0.82,
    lastPossession: 'loose',
    lastBallSide: 0,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function pickAttackMode(role: PlayerRole): BotIntentMode {
  const r = Math.random();
  if (role === 'FW') {
    if (r < 0.34) return 'diagonal_run';
    if (r < 0.64) return 'wide_opposite';
    if (r < 0.86) return 'roam_free';
    return 'drop_pocket';
  }
  if (role === 'MF') {
    if (r < 0.30) return 'wide_opposite';
    if (r < 0.56) return 'roam_free';
    if (r < 0.80) return 'drop_pocket';
    return 'diagonal_run';
  }
  // DF
  if (r < 0.32) return 'hold_shape';
  if (r < 0.60) return 'wide_opposite';
  if (r < 0.82) return 'drop_pocket';
  return 'roam_free';
}

/**
 * Computes an independent off-ball destination for a bot.
 * - When a teammate has the ball: opens up to the opposite flank, makes diagonal runs,
 *   drops into open pockets, or roams freely instead of drifting toward the ball.
 * - When defending: holds compact zonal cover without chasing the ball in a pack.
 * - Always separates from the ball carrier and nearby teammates to avoid bunching.
 */
export function computeBotOffBallTarget(
  intent: BotOffBallIntent,
  now: number,
  team: TeamId,
  role: PlayerRole,
  homeX: number,
  homeZ: number,
  selfX: number,
  selfZ: number,
  ballX: number,
  ballZ: number,
  ownerTeam: TeamId | null,
  ownerX: number,
  ownerZ: number,
  mates: MatePosition[],
  out: { x: number; z: number; speedRatio: number }
): void {
  const attackDir = team === 'home' ? 1 : -1;
  const posState: 'attack' | 'defend' | 'loose' =
    ownerTeam === team ? 'attack' : ownerTeam !== null ? 'defend' : 'loose';
  const ballSide = ballX > 3.5 ? 1 : ballX < -3.5 ? -1 : 0;

  const distToTarget = Math.hypot(intent.targetX - selfX, intent.targetZ - selfZ);
  const swungSide =
    posState === 'attack' &&
    ballSide !== 0 &&
    intent.lastBallSide !== 0 &&
    ballSide !== intent.lastBallSide;

  const shouldRepick =
    now >= intent.nextSwitchTime ||
    intent.lastPossession !== posState ||
    (posState === 'attack' && distToTarget < 2.4 && now >= intent.nextSwitchTime - 1.6) ||
    swungSide;

  if (shouldRepick) {
    intent.lastPossession = posState;
    intent.lastBallSide = ballSide;

    const minX = -PITCH.halfWidth + 2.8;
    const maxX = PITCH.halfWidth - 2.8;
    const minZ = -PITCH.halfLength + 4.2;
    const maxZ = PITCH.halfLength - 4.2;

    if (posState === 'attack') {
      const mode = pickAttackMode(role);
      intent.mode = mode;

      // Strongly bias opening runs to the OPPOSITE side from where the ball currently is!
      const oppSide =
        ballSide !== 0
          ? -ballSide
          : Math.abs(homeX) > 2
            ? Math.sign(homeX)
            : Math.random() < 0.5
              ? -1
              : 1;

      // Occasional independent wing switch even when roaming
      const freeSide = Math.random() < 0.72 ? oppSide : -oppSide;

      let tx = homeX;
      let tz = homeZ;

      switch (mode) {
        case 'wide_opposite': {
          tx = oppSide * (11.0 + Math.random() * 10.2);
          const anchorZ = role === 'FW' ? ballZ + attackDir * 10 : role === 'MF' ? ballZ + attackDir * 4 : homeZ + attackDir * 5;
          tz = anchorZ + (Math.random() - 0.35) * 10;
          intent.speedRatio = 0.80 + Math.random() * 0.16;
          break;
        }
        case 'diagonal_run': {
          tx = oppSide * (4.5 + Math.random() * 11.5);
          tz = Math.max(ballZ * attackDir, homeZ * attackDir) * attackDir + attackDir * (9 + Math.random() * 12);
          intent.speedRatio = 0.86 + Math.random() * 0.14;
          break;
        }
        case 'drop_pocket': {
          tx = freeSide * (3.5 + Math.random() * 9.5);
          tz = ballZ - attackDir * (3.5 + Math.random() * 6.5);
          if (role === 'FW') tz = Math.max(tz * attackDir, (ballZ - attackDir * 2) * attackDir) * attackDir;
          intent.speedRatio = 0.72 + Math.random() * 0.16;
          break;
        }
        case 'roam_free': {
          // Moves on its own will across open grass away from the ball
          tx = freeSide * (4.0 + Math.random() * 16.5);
          const bandMin = role === 'DF' ? -20 : role === 'MF' ? -10 : 2;
          const bandMax = role === 'DF' ? 4 : role === 'MF' ? 20 : 30;
          tz = (bandMin + Math.random() * (bandMax - bandMin)) * attackDir;
          intent.speedRatio = 0.70 + Math.random() * 0.22;
          break;
        }
        case 'hold_shape':
        default: {
          // Hold balance away from ball flank rather than pulling toward it
          tx = homeX - ballX * 0.18 + oppSide * 3.5;
          tz = homeZ + attackDir * (1.5 + Math.random() * 5.0);
          intent.speedRatio = 0.72 + Math.random() * 0.12;
          break;
        }
      }

      intent.targetX = clamp(tx, minX, maxX);
      intent.targetZ = clamp(tz, minZ, maxZ);
      intent.nextSwitchTime = now + 2.3 + Math.random() * 2.9;
    } else if (posState === 'defend') {
      intent.mode = 'hold_shape';
      // Compact cover lane shifted slightly toward goal — avoids swarming the ball
      const sideBias = Math.abs(homeX) > 2 ? Math.sign(homeX) * 2.0 : 0;
      const tx = homeX * 0.78 + ballX * 0.12 + sideBias;
      const tz = homeZ * 0.62 + (ballZ - attackDir * 9.5) * 0.38;
      intent.targetX = clamp(tx, minX, maxX);
      intent.targetZ = clamp(tz, minZ, maxZ);
      intent.speedRatio = 0.80;
      intent.nextSwitchTime = now + 1.15 + Math.random() * 1.15;
    } else {
      // Loose ball while another teammate goes for it: open up away from the ball immediately
      intent.mode = 'wide_opposite';
      const oppSide =
        ballSide !== 0
          ? -ballSide
          : Math.abs(homeX) > 2
            ? Math.sign(homeX)
            : Math.random() < 0.5
              ? -1
              : 1;
      const tx = oppSide * (7.5 + Math.random() * 11.5);
      const tz = homeZ + attackDir * (2 + (Math.random() - 0.35) * 8);
      intent.targetX = clamp(tx, minX, maxX);
      intent.targetZ = clamp(tz, minZ, maxZ);
      intent.speedRatio = 0.78;
      intent.nextSwitchTime = now + 1.6 + Math.random() * 1.5;
    }
  }

  let tx = intent.targetX;
  let tz = intent.targetZ;

  // Keep generous personal space away from the teammate who owns the ball so passing lanes stay wide open!
  if (posState === 'attack') {
    const odx = tx - ownerX;
    const odz = tz - ownerZ;
    const od = Math.hypot(odx, odz);
    const carrierRadius = 11.5;
    if (od < carrierRadius) {
      if (od > 0.05) {
        const push = carrierRadius - od;
        tx += (odx / od) * push;
        tz += (odz / od) * push;
      } else {
        tx += (ownerX >= 0 ? -1 : 1) * carrierRadius;
      }
    }
  } else if (posState === 'loose') {
    // Don't crowd the loose ball if another teammate is already going for it
    const bdx = tx - ballX;
    const bdz = tz - ballZ;
    const bd = Math.hypot(bdx, bdz);
    const looseRadius = 9.0;
    if (bd < looseRadius && bd > 0.05) {
      const push = looseRadius - bd;
      tx += (bdx / bd) * push;
      tz += (bdz / bd) * push;
    }
  }

  // Strong teammate-to-teammate separation so bots spread across the whole pitch
  for (let i = 0; i < mates.length; i++) {
    const m = mates[i];
    const mdx = tx - m.x;
    const mdz = tz - m.z;
    const md = Math.hypot(mdx, mdz);
    const sepRadius = m.isOwner ? 10.5 : 11.5;
    if (md < sepRadius && md > 0.05) {
      const push = (sepRadius - md) * 0.55;
      tx += (mdx / md) * push;
      tz += (mdz / md) * push;
    }
  }

  out.x = clamp(tx, -PITCH.halfWidth + 2.8, PITCH.halfWidth - 2.8);
  out.z = clamp(tz, -PITCH.halfLength + 4.0, PITCH.halfLength - 4.0);
  out.speedRatio = intent.speedRatio;
}
