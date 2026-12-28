import * as THREE from 'three';
import { ArticulatedPlayerRig } from './playerModel';
import { AnimState, DiveHeight } from './types';

export interface PlayerAnimData {
  state: AnimState;
  stateTime: number;
  stateDuration: number;
  stridePhase: number;
  speed: number;
  maxSpeed: number;
  isGK: boolean;
  hasBall: boolean;
  turnLean: number; // -1..1
  kickPower: number; // 0..1
  kickFoot: 'right' | 'left';
  curveSpin: number; // -1..1 visual whip lean
  callingPass?: boolean;
  gkDiveHeight?: DiveHeight;
  stunned?: boolean;

  // Motion Matching runtime features
  prevSpeed?: number;
  accelNorm?: number;
  matchedClip?: string;

  // Foot Locking runtime blend weights (0 = free swing, 1 = turf-locked)
  leftFootLock?: number;
  rightFootLock?: number;

  // Motion Warping target in player-local space (set by engine on kick/tackle/dive)
  warpActive?: boolean;
  warpTargetX?: number;
  warpTargetY?: number;
  warpTargetZ?: number;
  warpFoot?: 'left' | 'right' | 'both';
}

// Exact skeletal measurements matching playerModel.ts (zero floating / zero turf sink!)
const HIP_OFFSET_X = 0.102;
const HIP_OFFSET_Y = -0.055;
const THIGH_LEN = 0.405;
const SHIN_LEN = 0.405;
const ANKLE_TO_SOLE = 0.060;
const MAX_LEG_REACH = THIGH_LEN + SHIN_LEN - 0.008;
const MIN_LEG_REACH = 0.24;

// Reusable module-scope math temporaries (ZERO per-frame GC!)
const _footTmpL = new THREE.Vector3();
const _footTmpR = new THREE.Vector3();
const _rootInv = new THREE.Matrix4();
const _ikOut = { hipX: 0, hipZ: 0, kneeX: 0 };

function damp(curr: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.damp(curr, target, lambda, dt);
}

/**
 * Curated procedural Motion Matching clip database.
 * Each clip encodes both its query feature descriptor and biomechanical motion parameters.
 * On every locomotion frame the matcher scores all clips against the player's live
 * motion trajectory vector [speedNorm, accelNorm, turnAbs, hasBall, isGK].
 */
interface MotionClip {
  id: string;
  // Query features
  fSpeed: number;
  fAccel: number;
  fTurn: number;
  fBall: number;
  fGK: number;
  // Motion parameters
  strideFreq: number;
  hipsY: number;
  strideBob: number;
  swingAmp: number;
  forwardLean: number;
  hipYaw: number;
  torsoTwist: number;
  kneeLift: number;
  ankleRoll: number;
  armSwing: number;
  armAbduct: number;
  elbowFlex: number;
  blendRate: number;
}

const LOCOMOTION_CLIPS: MotionClip[] = [
  {
    id: 'walk',
    fSpeed: 0.22, fAccel: 0.0, fTurn: 0.1, fBall: 0.0, fGK: 0.0,
    strideFreq: 5.4, hipsY: 0.916, strideBob: 0.028, swingAmp: 0.36,
    forwardLean: 0.07, hipYaw: 0.07, torsoTwist: 0.10, kneeLift: 0.38,
    ankleRoll: 0.18, armSwing: 0.34, armAbduct: 0.20, elbowFlex: -0.44, blendRate: 13,
  },
  {
    id: 'jog',
    fSpeed: 0.56, fAccel: 0.05, fTurn: 0.12, fBall: 0.0, fGK: 0.0,
    strideFreq: 8.8, hipsY: 0.900, strideBob: 0.062, swingAmp: 0.64,
    forwardLean: 0.20, hipYaw: 0.12, torsoTwist: 0.20, kneeLift: 0.72,
    ankleRoll: 0.26, armSwing: 0.66, armAbduct: 0.24, elbowFlex: -0.96, blendRate: 16,
  },
  {
    id: 'stride',
    fSpeed: 0.84, fAccel: 0.25, fTurn: 0.15, fBall: 0.0, fGK: 0.0,
    strideFreq: 11.6, hipsY: 0.882, strideBob: 0.088, swingAmp: 0.84,
    forwardLean: 0.30, hipYaw: 0.15, torsoTwist: 0.26, kneeLift: 0.98,
    ankleRoll: 0.34, armSwing: 0.92, armAbduct: 0.28, elbowFlex: -1.24, blendRate: 18,
  },
  {
    id: 'sprint',
    fSpeed: 1.15, fAccel: 0.45, fTurn: 0.08, fBall: 0.0, fGK: 0.0,
    strideFreq: 14.2, hipsY: 0.864, strideBob: 0.104, swingAmp: 1.00,
    forwardLean: 0.38, hipYaw: 0.18, torsoTwist: 0.30, kneeLift: 1.14,
    ankleRoll: 0.40, armSwing: 1.08, armAbduct: 0.32, elbowFlex: -1.36, blendRate: 20,
  },
  {
    id: 'dribbleControl',
    fSpeed: 0.52, fAccel: 0.0, fTurn: 0.22, fBall: 1.0, fGK: 0.0,
    strideFreq: 10.0, hipsY: 0.868, strideBob: 0.048, swingAmp: 0.52,
    forwardLean: 0.28, hipYaw: 0.15, torsoTwist: 0.20, kneeLift: 0.64,
    ankleRoll: 0.26, armSwing: 0.54, armAbduct: 0.42, elbowFlex: -0.82, blendRate: 18,
  },
  {
    id: 'dribbleSprint',
    fSpeed: 0.96, fAccel: 0.32, fTurn: 0.15, fBall: 1.0, fGK: 0.0,
    strideFreq: 13.6, hipsY: 0.848, strideBob: 0.072, swingAmp: 0.74,
    forwardLean: 0.34, hipYaw: 0.18, torsoTwist: 0.24, kneeLift: 0.86,
    ankleRoll: 0.32, armSwing: 0.78, armAbduct: 0.46, elbowFlex: -1.04, blendRate: 20,
  },
  {
    id: 'sharpCut',
    fSpeed: 0.74, fAccel: -0.15, fTurn: 0.82, fBall: 0.4, fGK: 0.0,
    strideFreq: 12.2, hipsY: 0.854, strideBob: 0.040, swingAmp: 0.58,
    forwardLean: 0.25, hipYaw: 0.18, torsoTwist: 0.26, kneeLift: 0.74,
    ankleRoll: 0.28, armSwing: 0.62, armAbduct: 0.40, elbowFlex: -0.88, blendRate: 22,
  },
  {
    id: 'decelBrake',
    fSpeed: 0.44, fAccel: -0.72, fTurn: 0.25, fBall: 0.2, fGK: 0.0,
    strideFreq: 10.2, hipsY: 0.848, strideBob: 0.024, swingAmp: 0.44,
    forwardLean: -0.04, hipYaw: 0.10, torsoTwist: 0.12, kneeLift: 0.56,
    ankleRoll: 0.22, armSwing: 0.46, armAbduct: 0.38, elbowFlex: -0.66, blendRate: 20,
  },
  {
    id: 'jockeyGK',
    fSpeed: 0.45, fAccel: 0.0, fTurn: 0.3, fBall: 0.0, fGK: 1.0,
    strideFreq: 9.2, hipsY: 0.828, strideBob: 0.028, swingAmp: 0.38,
    forwardLean: 0.26, hipYaw: 0.08, torsoTwist: 0.10, kneeLift: 0.64,
    ankleRoll: 0.18, armSwing: 0.22, armAbduct: 0.46, elbowFlex: -0.84, blendRate: 18,
  },
];

function matchBestLocomotionClip(
  speedNorm: number,
  accelNorm: number,
  turnAbs: number,
  hasBall: boolean,
  isGK: boolean
): MotionClip {
  let best = LOCOMOTION_CLIPS[1];
  let bestCost = Infinity;
  const fB = hasBall ? 1 : 0;
  const fG = isGK ? 1 : 0;

  for (let i = 0; i < LOCOMOTION_CLIPS.length; i++) {
    const c = LOCOMOTION_CLIPS[i];
    const ds = c.fSpeed - speedNorm;
    const da = c.fAccel - accelNorm;
    const dt = c.fTurn - turnAbs;
    const db = c.fBall - fB;
    const dg = c.fGK - fG;
    const cost = ds * ds * 2.4 + da * da * 1.1 + dt * dt * 1.5 + db * db * 2.2 + dg * dg * 4.5;
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

/**
 * Analytical 2-Bone Leg IK Solver (zero GC).
 * Computes hipX, hipZ, and forward-bending kneeX so the ankle reaches (tx, ty, tz)
 * in the hip-socket local frame without hyperextending or sinking through turf.
 */
function solveLeg2BoneIK(tx: number, ty: number, tz: number) {
  const distRaw = Math.hypot(tx, ty, tz);
  const dist = THREE.MathUtils.clamp(distRaw, MIN_LEG_REACH, MAX_LEG_REACH);
  const scale = distRaw > 0.0001 ? dist / distRaw : 1;
  const x = tx * scale;
  const y = ty * scale;
  const z = tz * scale;

  // Law of cosines for knee bend angle (positive rotation.x bends shin backward)
  const cosKnee = THREE.MathUtils.clamp(
    (dist * dist - THIGH_LEN * THIGH_LEN - SHIN_LEN * SHIN_LEN) / (2 * THIGH_LEN * SHIN_LEN),
    -0.98,
    0.98
  );
  const kneeAngle = Math.acos(cosKnee);

  // Pitch angle downward from -Y vertical toward forward (+Z); negative rotation.x swings leg forward (+Z)
  const downMag = Math.max(0.05, Math.hypot(y, x));
  const pitchToTarget = Math.atan2(z, downMag); // 0 straight down, >0 forward (+Z), <0 backward (-Z)
  const cosAlpha = THREE.MathUtils.clamp(
    (dist * dist + THIGH_LEN * THIGH_LEN - SHIN_LEN * SHIN_LEN) / (2 * dist * THIGH_LEN),
    -1,
    1
  );
  const alpha = Math.acos(cosAlpha);

  _ikOut.hipX = -(pitchToTarget + alpha);
  _ikOut.kneeX = kneeAngle;
  // Lateral abduction around Z axis
  _ikOut.hipZ = THREE.MathUtils.clamp(Math.atan2(x, Math.max(0.2, Math.abs(y))), -0.45, 0.45);
  return _ikOut;
}

/**
 * Updates dual-foot contact shadow decals directly underneath each cleat's real
 * world-projected position, shrinking & softening as the foot lifts during stride/jump.
 */
function updateFootContactShadows(rig: ArticulatedPlayerRig) {
  rig.root.updateMatrixWorld(true);
  _rootInv.copy(rig.root.matrixWorld).invert();

  // Left cleat contact shadow
  _footTmpL.set(0, -ANKLE_TO_SOLE, 0.045);
  rig.leftAnkle.localToWorld(_footTmpL);
  const liftL = Math.max(0, _footTmpL.y - rig.root.position.y);
  _footTmpL.applyMatrix4(_rootInv);
  rig.leftFootShadow.position.set(_footTmpL.x, 0.022, _footTmpL.z);
  const sL = THREE.MathUtils.clamp(1 + liftL * 0.72, 0.9, 1.65);
  rig.leftFootShadow.scale.setScalar(sL);
  (rig.leftFootShadow.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(
    0.84 - liftL * 0.95,
    0.10,
    0.84
  );

  // Right cleat contact shadow
  _footTmpR.set(0, -ANKLE_TO_SOLE, 0.045);
  rig.rightAnkle.localToWorld(_footTmpR);
  const liftR = Math.max(0, _footTmpR.y - rig.root.position.y);
  _footTmpR.applyMatrix4(_rootInv);
  rig.rightFootShadow.position.set(_footTmpR.x, 0.022, _footTmpR.z);
  const sR = THREE.MathUtils.clamp(1 + liftR * 0.72, 0.9, 1.65);
  rig.rightFootShadow.scale.setScalar(sR);
  (rig.rightFootShadow.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(
    0.84 - liftR * 0.95,
    0.10,
    0.84
  );
}

/**
 * Realistic-motion procedural biomechanical football animation solver with:
 *   - Motion Matching across curated locomotion clip database
 *   - Analytical 2-Bone IK Foot Locking (grounded cleats with zero float/sink)
 *   - Target-aligned Motion Warping on kicks, passes, headers, tackles & GK dives
 *   - Dual-foot dynamic Contact Shadows projection
 *   - Outward-cleared natural arm swings (lShZ < 0, rShZ > 0)
 *   - Pelvis/chest counter-rotation, hair sway & dizzy stun star ring
 */
export function updatePlayerAnimation(
  rig: ArticulatedPlayerRig,
  anim: PlayerAnimData,
  dt: number,
  elapsed: number,
  lightDirX = 0.42,
  lightDirZ = 0.34
) {
  anim.stateTime += dt;

  // Update real-time acceleration feature for Motion Matching
  const prevSpd = anim.prevSpeed ?? anim.speed;
  const rawAccel = dt > 0.0001 ? (anim.speed - prevSpd) / (dt * Math.max(1, anim.maxSpeed * 1.8)) : 0;
  anim.accelNorm = damp(anim.accelNorm ?? 0, THREE.MathUtils.clamp(rawAccel, -1, 1), 10, dt);
  anim.prevSpeed = anim.speed;

  let bodyY = 0;
  let bodyRotX = 0;
  let bodyRotZ = 0;
  let bodyRotY = 0;

  let hipsY = 0.925;
  let hipsRotX = 0;
  let hipsRotY = 0;
  let hipsRotZ = 0;

  let torsoRotX = 0;
  let torsoRotY = 0;
  let torsoRotZ = 0;

  let headRotX = 0;
  let headRotY = 0;

  // Outward-cleared neutral arm rest pose (lShZ < 0 outward, rShZ > 0 outward)
  let lShX = 0, lShZ = -0.14, lElX = -0.24;
  let rShX = 0, rShZ = 0.14, rElX = -0.24;

  let lHipX = 0, lHipZ = -0.03, lKneeX = 0.08, lAnkX = 0;
  let rHipX = 0, rHipZ = 0.03, rKneeX = 0.08, rAnkX = 0;

  // Desired foot-locking weights (1 = lock foot sole flush on y = 0 via 2-bone IK)
  let lockWeightL = 0;
  let lockWeightR = 0;
  let lockTargetLX = 0, lockTargetLZ = 0;
  let lockTargetRX = 0, lockTargetRZ = 0;

  let blend = 14;
  const speedNorm = Math.min(1.3, anim.speed / Math.max(0.1, anim.maxSpeed));

  switch (anim.state) {
    case 'idle': {
      anim.matchedClip = anim.isGK ? 'readyGK' : 'idle';
      const breath = Math.sin(elapsed * 2.3 + anim.stridePhase);
      const sway = Math.sin(elapsed * 1.15 + anim.stridePhase * 0.7);
      hipsY = (anim.isGK ? 0.835 : 0.908) + breath * 0.006;
      hipsRotZ = sway * (anim.isGK ? 0.026 : 0.012);
      torsoRotX = anim.isGK ? 0.24 : 0.045 + breath * 0.016;
      torsoRotY = sway * 0.022;
      headRotX = anim.isGK ? -0.16 : -0.03;

      // Both feet cleanly planted via analytical 2-Bone Foot Locking IK!
      lockWeightL = 1.0;
      lockWeightR = 1.0;
      lockTargetLX = anim.isGK ? -0.095 : -0.018;
      lockTargetLZ = anim.isGK ? 0.02 : 0.035;
      lockTargetRX = anim.isGK ? 0.095 : 0.018;
      lockTargetRZ = anim.isGK ? 0.02 : -0.025;

      lShX = anim.isGK ? -0.52 : 0.04 + breath * 0.02;
      rShX = anim.isGK ? -0.52 : -0.03 + breath * 0.02;
      lShZ = anim.isGK ? -0.46 : -0.14 - breath * 0.015;
      rShZ = anim.isGK ? 0.46 : 0.14 + breath * 0.015;
      lElX = anim.isGK ? -0.82 : -0.26;
      rElX = anim.isGK ? -0.82 : -0.26;
      blend = 10.0;
      break;
    }

    case 'locomotion': {
      // MOTION MATCHING: pick best-scoring clip from live trajectory feature vector
      const clip = matchBestLocomotionClip(
        speedNorm,
        anim.accelNorm ?? 0,
        Math.abs(anim.turnLean),
        anim.hasBall,
        anim.isGK
      );
      anim.matchedClip = clip.id;

      anim.stridePhase += dt * (clip.strideFreq * (0.72 + speedNorm * 0.34));
      const p = anim.stridePhase;
      const s = Math.sin(p);
      const c = Math.cos(p);
      const s2 = Math.sin(p * 2);

      const strideBob = Math.abs(s) * clip.strideBob - s2 * 0.006;
      hipsY = clip.hipsY + strideBob;
      hipsRotY = s * clip.hipYaw;
      hipsRotZ = c * 0.048 * speedNorm - THREE.MathUtils.clamp(anim.turnLean * 0.12, -0.14, 0.14);
      hipsRotX = clip.forwardLean * 0.22;

      torsoRotX = clip.forwardLean;
      torsoRotY = -s * clip.torsoTwist;
      torsoRotZ = THREE.MathUtils.clamp(-anim.turnLean * 0.32, -0.36, 0.36);

      headRotX = anim.hasBall ? -clip.forwardLean * 0.36 + 0.10 : -clip.forwardLean * 0.62;
      headRotY = THREE.MathUtils.clamp(anim.turnLean * 0.24 - torsoRotY * 0.45, -0.30, 0.30);

      // Left leg swing
      lHipX = -s * clip.swingAmp;
      lHipZ = -0.025;
      lKneeX = Math.max(0.06, (c + 0.45) * clip.kneeLift + (anim.hasBall ? 0.14 : 0.04));
      lAnkX = THREE.MathUtils.clamp(-c * clip.ankleRoll + s * (anim.hasBall ? 0.16 : 0.10), -0.44, 0.44);

      // Right leg opposite swing
      rHipX = s * clip.swingAmp;
      rHipZ = 0.025;
      rKneeX = Math.max(0.06, (-c + 0.45) * clip.kneeLift + (anim.hasBall ? 0.14 : 0.04));
      rAnkX = THREE.MathUtils.clamp(c * clip.ankleRoll - s * (anim.hasBall ? 0.16 : 0.10), -0.44, 0.44);

      // Foot Locking during mid-stance (eliminates floating/clipping cleats during walk/jog/dribble!)
      const stanceStrength = THREE.MathUtils.clamp(1.12 - speedNorm * 0.42, 0.28, 0.92);
      if (c < -0.15) {
        lockWeightL = THREE.MathUtils.clamp((-c - 0.15) * 1.45, 0, 1) * stanceStrength;
        lockTargetLX = -0.012;
        lockTargetLZ = THREE.MathUtils.clamp(s * 0.22, -0.24, 0.24);
      }
      if (c > 0.15) {
        lockWeightR = THREE.MathUtils.clamp((c - 0.15) * 1.45, 0, 1) * stanceStrength;
        lockTargetRX = 0.012;
        lockTargetRZ = THREE.MathUtils.clamp(-s * 0.22, -0.24, 0.24);
      }

      // Natural outward arm drive opposite to legs (lShZ < 0, rShZ > 0!)
      const outAbduct = clip.armAbduct + Math.abs(anim.turnLean) * 0.12;
      lShX = s * clip.armSwing;
      lShZ = -outAbduct;
      lElX = clip.elbowFlex - Math.max(0, -s) * 0.18;

      rShX = -s * clip.armSwing;
      rShZ = outAbduct;
      rElX = clip.elbowFlex - Math.max(0, s) * 0.18;
      blend = clip.blendRate;
      break;
    }

    case 'kick':
    case 'pass': {
      const dur = Math.max(0.3, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const isPower = anim.state === 'kick';
      const pwr = isPower ? 0.72 + anim.kickPower * 0.48 : 0.62;
      const right = anim.kickFoot === 'right';
      const whip = anim.curveSpin * 0.26;

      // Plant foot stays strictly turf-locked throughout wind-up & strike!
      if (right) {
        lockWeightL = t < 0.72 ? 0.96 : 0.4;
        lockTargetLX = -0.065;
        lockTargetLZ = 0.08;
      } else {
        lockWeightR = t < 0.72 ? 0.96 : 0.4;
        lockTargetRX = 0.065;
        lockTargetRZ = 0.08;
      }

      if (t < 0.30) {
        const w = 1 - Math.pow(1 - t / 0.30, 2);
        hipsY = 0.892 - w * 0.048;
        torsoRotX = -0.16 * w * pwr;
        torsoRotY = (right ? -0.48 : 0.48) * w * pwr;
        torsoRotZ = whip * w;
        headRotY = -torsoRotY * 0.5;
        if (right) {
          rHipX = 0.98 * w * pwr;
          rKneeX = 1.28 * w;
          rAnkX = 0.20 * w;
          lShX = -0.82 * w;
          lShZ = -0.68 * w;
          rShX = 0.48 * w;
          rShZ = 0.26 * w;
        } else {
          lHipX = 0.98 * w * pwr;
          lKneeX = 1.28 * w;
          lAnkX = 0.20 * w;
          rShX = -0.82 * w;
          rShZ = 0.68 * w;
          lShX = 0.48 * w;
          lShZ = -0.26 * w;
        }
        lElX = -0.42;
        rElX = -0.42;
      } else if (t < 0.56) {
        const k = (t - 0.30) / 0.26;
        const ease = 1 - Math.pow(1 - k, 3);
        hipsY = 0.862 + ease * 0.042;
        torsoRotX = 0.24 * ease * pwr;
        torsoRotY = (right ? 0.44 : -0.44) * ease * pwr;
        torsoRotZ = -whip * ease;
        headRotY = -torsoRotY * 0.4;
        if (right) {
          rHipX = THREE.MathUtils.lerp(0.98 * pwr, -1.28 * pwr, ease);
          rKneeX = THREE.MathUtils.lerp(1.28, 0.08, ease);
          rAnkX = 0.48;
          rHipZ = -whip * 0.5;
          lShX = 0.38;
          lShZ = -0.72;
          rShX = -0.72 * ease;
          rShZ = 0.28;
        } else {
          lHipX = THREE.MathUtils.lerp(0.98 * pwr, -1.28 * pwr, ease);
          lKneeX = THREE.MathUtils.lerp(1.28, 0.08, ease);
          lAnkX = 0.48;
          lHipZ = -whip * 0.5;
          rShX = 0.38;
          rShZ = 0.72;
          lShX = -0.72 * ease;
          lShZ = -0.28;
        }
        lElX = -0.38;
        rElX = -0.38;
      } else {
        const f = (t - 0.56) / 0.44;
        const sf = f * f * (3 - 2 * f);
        torsoRotX = THREE.MathUtils.lerp(0.24 * pwr, 0.06, sf);
        torsoRotY = (right ? 0.38 : -0.38) * (1 - sf);
        lShZ = THREE.MathUtils.lerp(-0.42, -0.15, sf);
        rShZ = THREE.MathUtils.lerp(0.42, 0.15, sf);
        if (right) {
          rHipX = THREE.MathUtils.lerp(-1.28 * pwr, -0.06, sf);
          rKneeX = THREE.MathUtils.lerp(0.08, 0.30, sf);
        } else {
          lHipX = THREE.MathUtils.lerp(-1.28 * pwr, -0.06, sf);
          lKneeX = THREE.MathUtils.lerp(0.08, 0.30, sf);
        }
      }
      blend = 28;
      break;
    }

    case 'slideTackle': {
      const dur = Math.max(0.58, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const dip = t < 0.68 ? 1 - Math.pow(1 - Math.min(1, t / 0.16), 3) : 1 - (t - 0.68) / 0.32;
      bodyY = -0.58 * dip;
      bodyRotX = -1.24 * dip;
      bodyRotZ = 0.32 * dip;
      hipsY = 0.89;
      torsoRotX = 0.26 * dip;
      rHipX = -0.38 * dip;
      rKneeX = 0.06;
      rAnkX = 0.38 * dip;
      lHipX = 0.46 * dip;
      lKneeX = 1.44 * dip;
      lShZ = -0.78 * dip;
      rShZ = 0.62 * dip;
      lShX = 0.54 * dip;
      rShX = -0.36 * dip;
      blend = 24;
      break;
    }

    case 'standingTackle': {
      const dur = Math.max(0.34, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const lunge = Math.sin(t * Math.PI);
      hipsY = 0.90 - 0.15 * lunge;
      torsoRotX = 0.38 * lunge;
      torsoRotY = -0.26 * lunge;
      lockWeightL = 0.92;
      lockTargetLX = -0.06;
      lockTargetLZ = -0.10;
      rHipX = -1.12 * lunge;
      rKneeX = 0.16 * lunge;
      lShZ = -0.48 * lunge;
      rShZ = 0.48 * lunge;
      lElX = -0.45;
      rElX = -0.45;
      blend = 24;
      break;
    }

    case 'skill': {
      const dur = Math.max(0.42, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const weave = Math.sin(t * Math.PI * 2);
      bodyRotY = ease * Math.PI * 2;
      hipsY = 0.855 + Math.abs(Math.sin(t * Math.PI)) * 0.065;
      torsoRotX = 0.22;
      lHipZ = -Math.abs(weave) * 0.32 - 0.05;
      rHipZ = Math.abs(weave) * 0.32 + 0.05;
      lHipX = weave * 0.54;
      rHipX = -weave * 0.54;
      lKneeX = 0.40;
      rKneeX = 0.40;
      lShZ = -0.52;
      rShZ = 0.52;
      lElX = -0.68;
      rElX = -0.68;
      blend = 26;
      break;
    }

    case 'header': {
      const dur = Math.max(0.46, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const jump = Math.sin(t * Math.PI);
      const warpLift = anim.warpActive && anim.warpTargetY ? THREE.MathUtils.clamp(anim.warpTargetY - 1.55, 0, 0.55) : 0;
      bodyY = jump * (0.66 + warpLift);
      torsoRotX = t < 0.4 ? -0.34 * jump : 0.44 * jump;
      headRotX = t < 0.4 ? -0.34 : 0.48;
      lKneeX = 0.72 * jump;
      rKneeX = 0.68 * jump;
      lShZ = -0.68 * jump;
      rShZ = 0.68 * jump;
      blend = 22;
      break;
    }

    case 'gkDiveLeft':
    case 'gkDiveRight': {
      const side = anim.state === 'gkDiveRight' ? 1 : -1;
      const heightMode = anim.gkDiveHeight || 'mid';
      const dur = Math.max(0.72, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const ext = t < 0.74 ? 1 - Math.pow(1 - Math.min(1, t / 0.16), 3) : 1 - (t - 0.74) / 0.26;
      const arc = Math.sin(t * Math.PI);

      // Motion Warping adjusts dive apex cleanly to the predicted intercept height!
      const warpY = anim.warpActive && anim.warpTargetY !== undefined
        ? THREE.MathUtils.clamp(anim.warpTargetY - 1.0, -0.45, 0.85)
        : 0;

      if (heightMode === 'low') {
        bodyY = arc * 0.08 - 0.42 * ext + warpY * 0.25 * ext;
        bodyRotZ = side * 1.52 * ext;
      } else if (heightMode === 'high') {
        bodyY = arc * (0.86 + Math.max(0, warpY * 0.38));
        bodyRotZ = side * 1.10 * ext;
      } else {
        bodyY = arc * (0.42 + warpY * 0.28) - 0.16 * ext;
        bodyRotZ = side * 1.44 * ext;
      }

      lShX = -2.85 * ext;
      rShX = -2.85 * ext;
      lShZ = -0.14;
      rShZ = 0.14;
      lElX = -0.06;
      rElX = -0.06;
      lHipX = 0.14 * ext;
      rHipX = -0.16 * ext;
      lKneeX = heightMode === 'high' ? 0.46 * ext : 0.28 * ext;
      rKneeX = heightMode === 'high' ? 0.22 * ext : 0.28 * ext;
      blend = 25;
      break;
    }

    case 'gkCatch': {
      hipsY = 0.86;
      torsoRotX = 0.24;
      lockWeightL = 0.85;
      lockWeightR = 0.85;
      lockTargetLX = -0.06;
      lockTargetRX = 0.06;
      lShX = -1.28;
      rShX = -1.28;
      lShZ = -0.18;
      rShZ = 0.18;
      lElX = -0.68;
      rElX = -0.68;
      blend = 22;
      break;
    }

    case 'celebrate': {
      const hop = Math.abs(Math.sin(elapsed * 7.6 + anim.stridePhase));
      bodyY = hop * 0.22;
      torsoRotX = -0.18;
      lShX = -2.42;
      rShX = -2.42;
      lShZ = -0.58;
      rShZ = 0.58;
      lElX = -0.18;
      rElX = -0.18;
      lKneeX = hop * 0.52;
      rKneeX = (1 - hop) * 0.44;
      blend = 14;
      break;
    }
  }

  // ---- APPLY ANALYTICAL 2-BONE FOOT LOCKING IK (zero floating/clipping cleats!) ----
  const groundAnkleInHipY = -(hipsY + HIP_OFFSET_Y + bodyY - ANKLE_TO_SOLE);
  if (lockWeightL > 0.02) {
    const ik = solveLeg2BoneIK(lockTargetLX, groundAnkleInHipY, lockTargetLZ);
    lHipX = THREE.MathUtils.lerp(lHipX, ik.hipX, lockWeightL);
    lHipZ = THREE.MathUtils.lerp(lHipZ, ik.hipZ, lockWeightL);
    lKneeX = THREE.MathUtils.lerp(lKneeX, ik.kneeX, lockWeightL);
    // Counter-rotate ankle so sole lies completely flat parallel to turf!
    lAnkX = THREE.MathUtils.lerp(lAnkX, -(lHipX + lKneeX), lockWeightL);
  }
  if (lockWeightR > 0.02) {
    const ik = solveLeg2BoneIK(lockTargetRX, groundAnkleInHipY, lockTargetRZ);
    rHipX = THREE.MathUtils.lerp(rHipX, ik.hipX, lockWeightR);
    rHipZ = THREE.MathUtils.lerp(rHipZ, ik.hipZ, lockWeightR);
    rKneeX = THREE.MathUtils.lerp(rKneeX, ik.kneeX, lockWeightR);
    rAnkX = THREE.MathUtils.lerp(rAnkX, -(rHipX + rKneeX), lockWeightR);
  }
  anim.leftFootLock = lockWeightL;
  anim.rightFootLock = lockWeightR;

  // ---- MOTION WARPING: align kicking/tackling foot cleanly onto ball contact point! ----
  if (anim.warpActive && (anim.state === 'kick' || anim.state === 'pass' || anim.state === 'standingTackle')) {
    const dur = Math.max(0.3, anim.stateDuration);
    const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
    const warpWindow = Math.sin(THREE.MathUtils.clamp((t - 0.18) / 0.44, 0, 1) * Math.PI);
    if (warpWindow > 0.01) {
      const targetLocalX = THREE.MathUtils.clamp(anim.warpTargetX ?? 0, -0.35, 0.35);
      const targetLocalY = THREE.MathUtils.clamp(
        (anim.warpTargetY ?? 0.22) - (hipsY + HIP_OFFSET_Y + bodyY),
        -0.78,
        0.15
      );
      const targetLocalZ = THREE.MathUtils.clamp(anim.warpTargetZ ?? 0.56, 0.20, 0.80);
      const isRight = anim.warpFoot === 'right' || anim.kickFoot === 'right';
      const legOffsetX = isRight ? HIP_OFFSET_X : -HIP_OFFSET_X;
      const ik = solveLeg2BoneIK(targetLocalX - legOffsetX, targetLocalY, targetLocalZ);
      const w = warpWindow * 0.65;
      if (isRight) {
        rHipX = THREE.MathUtils.lerp(rHipX, ik.hipX, w);
        rHipZ = THREE.MathUtils.lerp(rHipZ, ik.hipZ, w);
        rKneeX = THREE.MathUtils.lerp(rKneeX, ik.kneeX, w);
      } else {
        lHipX = THREE.MathUtils.lerp(lHipX, ik.hipX, w);
        lHipZ = THREE.MathUtils.lerp(lHipZ, ik.hipZ, w);
        lKneeX = THREE.MathUtils.lerp(lKneeX, ik.kneeX, w);
      }
    }
  }

  // Layered arm-raise call-for-pass gesture!
  if (anim.callingPass && anim.state !== 'kick' && anim.state !== 'pass' && anim.state !== 'slideTackle') {
    const wave = Math.sin(elapsed * 9.5) * 0.15;
    rShX = -2.82 + wave;
    rShZ = 0.24 + Math.abs(wave) * 0.4;
    rElX = -0.16;
  }

  // Stunned dizzy wobble + spinning star ring
  if (anim.stunned) {
    const wob = Math.sin(elapsed * 11.5);
    torsoRotZ += wob * 0.22;
    headRotY += wob * 0.35;
    hipsY -= 0.04;
    lShZ = Math.min(lShZ, -0.34);
    rShZ = Math.max(rShZ, 0.34);
    rig.dizzyRing.visible = true;
    rig.dizzyRing.rotation.y = elapsed * 4.6;
  } else if (rig.dizzyRing.visible) {
    rig.dizzyRing.visible = false;
  }

  // Dynamic hair flow reacting to sprint speed, vertical bounce & turning lean
  const targetHairX = Math.min(0.55, speedNorm * 0.38) + Math.abs(Math.sin(anim.stridePhase)) * speedNorm * 0.08;
  const targetHairZ = THREE.MathUtils.clamp(-anim.turnLean * 0.34, -0.36, 0.36);
  rig.hairSwayPivot.rotation.x = damp(rig.hairSwayPivot.rotation.x, targetHairX, 11, dt);
  rig.hairSwayPivot.rotation.z = damp(rig.hairSwayPivot.rotation.z, targetHairZ, 10, dt);

  rig.bodyRoot.position.y = damp(rig.bodyRoot.position.y, bodyY, blend, dt);
  rig.bodyRoot.rotation.x = damp(rig.bodyRoot.rotation.x, bodyRotX, blend, dt);
  rig.bodyRoot.rotation.z = damp(rig.bodyRoot.rotation.z, bodyRotZ, blend, dt);
  rig.bodyRoot.rotation.y =
    anim.state === 'skill' ? bodyRotY : damp(rig.bodyRoot.rotation.y, 0, 12, dt);

  rig.hips.position.y = damp(rig.hips.position.y, hipsY, blend, dt);
  rig.hips.rotation.x = damp(rig.hips.rotation.x, hipsRotX, blend, dt);
  rig.hips.rotation.y = damp(rig.hips.rotation.y, hipsRotY, blend, dt);
  rig.hips.rotation.z = damp(rig.hips.rotation.z, hipsRotZ, blend, dt);

  rig.torso.rotation.x = damp(rig.torso.rotation.x, torsoRotX, blend, dt);
  rig.torso.rotation.y = damp(rig.torso.rotation.y, torsoRotY, blend, dt);
  rig.torso.rotation.z = damp(rig.torso.rotation.z, torsoRotZ, blend, dt);

  rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, headRotX, blend, dt);
  rig.headGroup.rotation.y = damp(rig.headGroup.rotation.y, headRotY, blend, dt);

  rig.leftShoulder.rotation.x = damp(rig.leftShoulder.rotation.x, lShX, blend, dt);
  rig.leftShoulder.rotation.z = damp(rig.leftShoulder.rotation.z, lShZ, blend, dt);
  rig.leftElbow.rotation.x = damp(rig.leftElbow.rotation.x, lElX, blend, dt);

  rig.rightShoulder.rotation.x = damp(rig.rightShoulder.rotation.x, rShX, blend, dt);
  rig.rightShoulder.rotation.z = damp(rig.rightShoulder.rotation.z, rShZ, blend, dt);
  rig.rightElbow.rotation.x = damp(rig.rightElbow.rotation.x, rElX, blend, dt);

  rig.leftHip.rotation.x = damp(rig.leftHip.rotation.x, lHipX, blend, dt);
  rig.leftHip.rotation.z = damp(rig.leftHip.rotation.z, lHipZ, blend, dt);
  rig.leftKnee.rotation.x = damp(rig.leftKnee.rotation.x, lKneeX, blend, dt);
  rig.leftAnkle.rotation.x = damp(rig.leftAnkle.rotation.x, lAnkX, blend, dt);

  rig.rightHip.rotation.x = damp(rig.rightHip.rotation.x, rHipX, blend, dt);
  rig.rightHip.rotation.z = damp(rig.rightHip.rotation.z, rHipZ, blend, dt);
  rig.rightKnee.rotation.x = damp(rig.rightKnee.rotation.x, rKneeX, blend, dt);
  rig.rightAnkle.rotation.x = damp(rig.rightAnkle.rotation.x, rAnkX, blend, dt);

  // Light-shifted soft AO body contact shadow + exact dual-foot cleat contact shadows
  const airHeight = Math.max(0, rig.bodyRoot.position.y);
  const shadowScale = THREE.MathUtils.clamp(1 - airHeight * 0.36, 0.58, 1.25);
  rig.shadowDisc.scale.setScalar(shadowScale);
  rig.shadowDisc.position.set(
    lightDirX * (0.04 + airHeight * 0.45),
    0.018,
    lightDirZ * (0.04 + airHeight * 0.45)
  );
  (rig.shadowDisc.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(
    0.64 - airHeight * 0.32,
    0.22,
    0.64
  );

  updateFootContactShadows(rig);
}
