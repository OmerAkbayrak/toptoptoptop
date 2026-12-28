import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import {
  applyBounceSpinFriction,
  BallAeroOut,
  ClientToServerMsg,
  GoalInterceptPrediction,
  MpRoomSettings,
  MpRoomSummary,
  MpSlotInfo,
  predictBallGoalIntercept,
  sanitizeAppearance,
  sanitizePlayerName,
  sanitizeRole,
  sanitizeRoomCode,
  ServerToClientMsg,
  solveDippingShot,
  stepBallMagnusStep,
} from './src/game/mpProtocol.ts';
import {
  ACCESSORY_COLOR_PRESETS,
  AnimState,
  DiveHeight,
  HAIR_COLOR_PRESETS,
  HairStyle,
  HeadAccessory,
  PITCH,
  PlayerAppearance,
  PlayerRole,
  SKIN_COLOR_PRESETS,
  TeamId,
  TimeOfDay,
} from './src/game/types.ts';
import {
  BotOffBallIntent,
  computeBotOffBallTarget,
  createBotIntent,
  MatePosition,
} from './src/game/botIntent.ts';
import {
  canPickupLooseBall,
  isBallHitByBodyContact,
  isBallHitBySlide,
  isBallHitByStandingTackle,
} from './src/game/ballHitbox.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const _srvAero: BallAeroOut = { vx: 0, vy: 0, vz: 0, ox: 0, oy: 0, oz: 0 };
const _srvGkPred: GoalInterceptPrediction = {
  willCross: false,
  onTarget: false,
  x: 0,
  y: 0,
  tHit: 99,
};

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

interface ServerPlayerSlot {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  name: string;
  defaultName: string;
  isGK: boolean;
  homeX: number;
  homeZ: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  anim: AnimState;
  stamina: number;
  client: WebSocket | null;
  botEnabled: boolean;
  lastActionMs: number;
  kickCooldown: number;
  tackleCooldown: number;
  slideTimer: number;
  stunTimer: number;
  callPassTimer: number;
  callPassSeq: number;
  diveHeight: DiveHeight;
  appearance?: PlayerAppearance;
  weavePhase: number;
  nextPassAt: number;
  intent: BotOffBallIntent;
}

interface ServerBall {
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
  lastTouchTeam: TeamId;
  lastTouchName: string;
  pickupLock: number;
  shotTimer: number;
}

interface Room {
  code: string;
  timeOfDay: TimeOfDay;
  hostSlotId: string;
  settings: MpRoomSettings;
  phase: 'lobby' | 'kickoff' | 'playing' | 'goal' | 'ended';
  phaseTimer: number;
  clockSec: number;
  matchDurationSec: number;
  homeScore: number;
  awayScore: number;
  bannerText: string;
  lastGoalTeam: TeamId | null;
  lastGoalScorer: string;
  slots: ServerPlayerSlot[];
  ball: ServerBall;
  tick: number;
  callSeq: number;
  lastBroadcastMs: number;
  emptySinceMs: number | null;
  slotsDirty: boolean;
}

const ALLOWED_ANIMS = new Set<AnimState>([
  'idle',
  'locomotion',
  'kick',
  'pass',
  'slideTackle',
  'standingTackle',
  'skill',
  'header',
  'gkDiveLeft',
  'gkDiveRight',
  'gkCatch',
  'celebrate',
]);

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;

// Well-spaced symmetric 5v5 formation covering wings, center & defense
const SLOT_TEMPLATE: {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  defaultName: string;
  x: number;
  z: number;
}[] = [
  { slotId: 'home_10', team: 'home', role: 'FW', number: 10, defaultName: 'K. Yılmaz', x: 0, z: -2.0 },
  { slotId: 'home_8', team: 'home', role: 'MF', number: 8, defaultName: 'M. Arslan', x: -12.5, z: -10 },
  { slotId: 'home_4', team: 'home', role: 'DF', number: 4, defaultName: 'E. Demir', x: -10.5, z: -23 },
  { slotId: 'home_5', team: 'home', role: 'DF', number: 5, defaultName: 'A. Kaya', x: 10.5, z: -23 },
  { slotId: 'home_1', team: 'home', role: 'GK', number: 1, defaultName: 'Y. Aksoy', x: 0, z: -35.8 },
  { slotId: 'away_9', team: 'away', role: 'FW', number: 9, defaultName: 'L. Silva', x: 0, z: 5.5 },
  { slotId: 'away_8', team: 'away', role: 'MF', number: 8, defaultName: 'M. Rossi', x: 12.5, z: 10 },
  { slotId: 'away_4', team: 'away', role: 'DF', number: 4, defaultName: 'D. Weber', x: -10.5, z: 23 },
  { slotId: 'away_5', team: 'away', role: 'DF', number: 5, defaultName: 'H. Brandt', x: 10.5, z: 23 },
  { slotId: 'away_1', team: 'away', role: 'GK', number: 1, defaultName: 'K. Mori', x: 0, z: 35.8 },
];

const rooms = new Map<string, Room>();
const socketMeta = new WeakMap<
  WebSocket,
  { roomCode: string; slotId: string; rateCount: number; rateReset: number; lastSeenMs: number }
>();

function sendMsg(ws: WebSocket | null, msg: ServerToClientMsg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket closing mid-send
    }
  }
}

function broadcastRoom(room: Room, msg: ServerToClientMsg) {
  const payload = JSON.stringify(msg);
  for (const s of room.slots) {
    if (s.client && s.client.readyState === WebSocket.OPEN) {
      try {
        s.client.send(payload);
      } catch {
        // socket closing mid-broadcast
      }
    }
  }
}

const BOT_HAIRS: HairStyle[] = ['short', 'ronaldinho', 'curly', 'ponytail', 'bald'];
const BOT_ACCESSORIES: HeadAccessory[] = ['none', 'none', 'headband', 'cap', 'bandana'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateUniqueRoomCode(): string {
  for (let attempt = 0; attempt < 80; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return `S${String(Date.now()).slice(-4)}`;
}

function randomItem<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randomBotAppearance(): PlayerAppearance {
  return {
    hairStyle: randomItem(BOT_HAIRS),
    hairColor: randomItem(HAIR_COLOR_PRESETS),
    accessory: randomItem(BOT_ACCESSORIES),
    accessoryColor: randomItem(ACCESSORY_COLOR_PRESETS),
    skinColor: randomItem(SKIN_COLOR_PRESETS),
  };
}

function nextBotName(room: Room): string {
  const used = new Set<number>();
  for (const s of room.slots) {
    if (s.botEnabled && s.client === null) {
      const m = /^Bot(\d+)$/.exec(s.name);
      if (m) used.add(Number(m[1]));
    }
  }
  let n = 1;
  while (used.has(n)) n++;
  return `Bot${n}`;
}

function buildSlotsInfo(room: Room): MpSlotInfo[] {
  return room.slots.map((s) => ({
    slotId: s.slotId,
    team: s.team,
    role: s.role,
    number: s.number,
    name: s.name,
    isBot: s.client === null,
    active: isSlotActive(room, s),
    callingPass: s.callPassTimer > 0,
    appearance: s.appearance,
  }));
}

function ensureHost(room: Room) {
  const curr = room.slots.find((s) => s.slotId === room.hostSlotId && s.client !== null);
  if (curr) return;
  const next = room.slots.find((s) => s.client !== null);
  room.hostSlotId = next ? next.slotId : '';
}

function isSlotActive(_room: Room, s: ServerPlayerSlot): boolean {
  return s.client !== null || s.botEnabled;
}

function createRoom(code: string, timeOfDay: TimeOfDay = 'day'): Room {
  const slots: ServerPlayerSlot[] = SLOT_TEMPLATE.map((t) => ({
    slotId: t.slotId,
    team: t.team,
    role: t.role,
    number: t.number,
    name: t.defaultName,
    defaultName: t.defaultName,
    isGK: t.role === 'GK',
    homeX: t.x,
    homeZ: t.z,
    x: t.x,
    z: t.z,
    vx: 0,
    vz: 0,
    facing: t.team === 'home' ? 0 : Math.PI,
    anim: 'idle',
    stamina: 1,
    client: null,
    botEnabled: false,
    lastActionMs: 0,
    kickCooldown: 0,
    tackleCooldown: 0,
    slideTimer: 0,
    stunTimer: 0,
    callPassTimer: 0,
    callPassSeq: 0,
    diveHeight: 'mid',
    weavePhase: Math.random() * Math.PI * 2,
    nextPassAt: 0,
    intent: createBotIntent(),
  }));

  const room: Room = {
    code,
    timeOfDay,
    hostSlotId: '',
    settings: {
      fillOutfieldBots: false,
      fillGkBots: false,
    },
    phase: 'lobby',
    phaseTimer: 0,
    clockSec: 0,
    matchDurationSec: 180,
    homeScore: 0,
    awayScore: 0,
    bannerText: '',
    lastGoalTeam: null,
    lastGoalScorer: '',
    slots,
    ball: {
      x: 0,
      y: PITCH.ballRadius,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      ox: 0,
      oy: 0,
      oz: 0,
      ownerSlotId: null,
      lastTouchTeam: 'home',
      lastTouchName: '',
      pickupLock: 0,
      shotTimer: 0,
    },
    tick: 0,
    callSeq: 0,
    lastBroadcastMs: 0,
    emptySinceMs: null,
    slotsDirty: true,
  };
  rooms.set(code, room);
  return room;
}

function resetRoomKickoff(room: Room, kickoffTeam: TeamId, startPlaying = true) {
  for (const s of room.slots) {
    s.x = s.homeX;
    s.z = s.homeZ;
    if (s.slotId === 'home_10') s.z = kickoffTeam === 'home' ? -1.4 : -6.5;
    if (s.slotId === 'away_9') s.z = kickoffTeam === 'away' ? 1.4 : 6.5;
    s.vx = 0;
    s.vz = 0;
    s.facing = s.team === 'home' ? 0 : Math.PI;
    s.anim = 'idle';
    s.kickCooldown = 0;
    s.tackleCooldown = 0;
    s.slideTimer = 0;
    s.stunTimer = 0;
    s.callPassTimer = 0;
  }
  room.ball.x = 0;
  room.ball.y = PITCH.ballRadius;
  room.ball.z = 0;
  room.ball.vx = 0;
  room.ball.vy = 0;
  room.ball.vz = 0;
  room.ball.ox = 0;
  room.ball.oy = 0;
  room.ball.oz = 0;
  room.ball.ownerSlotId = null;
  room.ball.pickupLock = 0.25;
  room.ball.shotTimer = 0;

  if (startPlaying) {
    room.phase = 'kickoff';
    room.phaseTimer = 1.15;
    room.bannerText = kickoffTeam === 'home' ? 'BAŞLAMA VURUŞU' : 'RAKİP BAŞLIYOR';
    broadcastRoom(room, { type: 'event', kind: 'whistle', x: 0, y: 0, z: 0 });
  }
}

function humanCount(room: Room): number {
  return room.slots.filter((s) => s.client !== null).length;
}

function findFreeSlot(
  room: Room,
  preferredTeam: TeamId | 'auto',
  preferredRole: PlayerRole
): ServerPlayerSlot | null {
  const order: TeamId[] =
    preferredTeam === 'home'
      ? ['home', 'away']
      : preferredTeam === 'away'
        ? ['away', 'home']
        : (() => {
            const h = room.slots.filter((s) => s.team === 'home' && s.client).length;
            const a = room.slots.filter((s) => s.team === 'away' && s.client).length;
            return h <= a ? ['home', 'away'] : ['away', 'home'];
          })();

  // 1. Exact preferred team + exact preferred role
  for (const team of order) {
    const exact = room.slots.find((s) => s.team === team && s.role === preferredRole && s.client === null);
    if (exact) return exact;
  }
  // 2. Same team any outfield slot
  for (const team of order) {
    const outfield = room.slots.find((s) => s.team === team && !s.isGK && s.client === null);
    if (outfield) return outfield;
  }
  // 3. Any open slot
  return room.slots.find((s) => s.client === null) || null;
}

function handleAction(
  room: Room,
  slot: ServerPlayerSlot,
  msg: Extract<ClientToServerMsg, { type: 'action' }>
) {
  if (room.phase !== 'playing') return;
  const now = Date.now();
  if (now - slot.lastActionMs < 110) return;
  slot.lastActionMs = now;

  const b = room.ball;
  const dxBall = b.x - slot.x;
  const dzBall = b.z - slot.z;
  const distBall = Math.hypot(dxBall, dzBall);

  // Call for Pass (when player doesn't have the ball!)
  if (msg.kind === 'callPass') {
    slot.callPassTimer = 2.6;
    slot.callPassSeq = ++room.callSeq;
    broadcastRoom(room, { type: 'event', kind: 'callPass', x: slot.x, y: 2, z: slot.z, team: slot.team });
    return;
  }

  // Goalkeeper specific moves (6-direction low/mid/high diagonal dives!)
  if (msg.kind === 'gkDiveLeft' || msg.kind === 'gkDiveRight') {
    if (slot.tackleCooldown > 0) return;
    const dh: DiveHeight = msg.diveHeight === 'low' || msg.diveHeight === 'high' ? msg.diveHeight : 'mid';
    slot.tackleCooldown = 0.72;
    slot.anim = msg.kind;
    slot.diveHeight = dh;
    slot.facing = slot.team === 'home' ? 0 : Math.PI;
    const inHeightWindow =
      dh === 'low'
        ? b.y < 1.25
        : dh === 'high'
          ? b.y >= 0.65 && b.y < 2.95
          : b.y >= 0.15 && b.y < 2.2;
    const reach = dh === 'high' ? 3.25 : 3.05;
    if (distBall < reach && inHeightWindow && !b.ownerSlotId) {
      b.ownerSlotId = slot.slotId;
      b.lastTouchTeam = slot.team;
      b.lastTouchName = slot.name;
      b.pickupLock = 0.35;
      b.shotTimer = 0;
      broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
    }
    return;
  }

  if (msg.kind === 'gkRush') {
    if (distBall < 2.4 && b.y < 2.0) {
      b.ownerSlotId = slot.slotId;
      b.lastTouchTeam = slot.team;
      b.lastTouchName = slot.name;
      slot.anim = 'gkCatch';
      broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
    }
    return;
  }

  if (msg.kind === 'tackle' || msg.kind === 'slide') {
    if (slot.tackleCooldown > 0) return;
    const isSlide = msg.kind === 'slide';
    slot.tackleCooldown = isSlide ? 0.92 : 0.52;
    slot.anim = isSlide ? 'slideTackle' : 'standingTackle';
    if (isSlide) {
      slot.slideTimer = 0.54;
      const dl = Math.hypot(msg.dirX, msg.dirZ);
      if (dl > 0.1) {
        slot.facing = Math.atan2(msg.dirX / dl, msg.dirZ / dl);
        slot.vx = (msg.dirX / dl) * 11.4;
        slot.vz = (msg.dirZ / dl) * 11.4;
      }
    }
    const hit = isSlide
      ? isBallHitBySlide(slot.x, slot.z, slot.facing, b.x, b.y, b.z)
      : isBallHitByStandingTackle(slot.x, slot.z, slot.facing, b.x, b.y, b.z);
    if (hit && b.ownerSlotId !== slot.slotId) {
      const victim = b.ownerSlotId ? room.slots.find((s) => s.slotId === b.ownerSlotId) : null;
      if (victim && victim.stunTimer <= 0 && victim.team !== slot.team && !victim.isGK) {
        victim.stunTimer = 0.68;
        b.ownerSlotId = slot.slotId;
        b.lastTouchTeam = slot.team;
        b.lastTouchName = slot.name;
        b.pickupLock = 0.26;
        slot.tackleCooldown = Math.max(slot.tackleCooldown, 0.62);
        broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
      } else if (!victim && b.pickupLock <= 0.14) {
        b.ownerSlotId = slot.slotId;
        b.shotTimer = 0;
        b.lastTouchTeam = slot.team;
        b.lastTouchName = slot.name;
      }
    }
    return;
  }

  if (msg.kind === 'skill') {
    slot.anim = 'skill';
    // Skill move ("Çalım") briefly stuns nearby opposing defenders so they cannot steal!
    for (const opp of room.slots) {
      if (!isSlotActive(room, opp) || opp.team === slot.team || opp.isGK) continue;
      const d = Math.hypot(opp.x - slot.x, opp.z - slot.z);
      if (d < 3.95) {
        opp.stunTimer = Math.max(opp.stunTimer, 1.0);
        opp.tackleCooldown = Math.max(opp.tackleCooldown, 1.15);
        opp.vx *= 0.22;
        opp.vz *= 0.22;
      }
    }
    return;
  }

  // Kick / Finesse / Lob / Power / Volley / Pass / Through / GK Punt
  const maxReach = msg.kind === 'volley' ? 3.35 : 2.65;
  if (b.ownerSlotId !== slot.slotId && distBall > maxReach) return;

  let nx = Number.isFinite(msg.dirX) ? msg.dirX : Math.sin(slot.facing);
  let nz = Number.isFinite(msg.dirZ) ? msg.dirZ : Math.cos(slot.facing);
  const len = Math.hypot(nx, nz) || 1;
  nx /= len;
  nz /= len;

  const pwr = clamp(msg.power, 0.28, 1.0);
  let speed = 22;
  let vy = 2.8;
  let spinY = 0;
  let shotTopspin: number | null = null;

  if (msg.kind === 'gkPunt') {
    const attackDir = slot.team === 'home' ? 1 : -1;
    nx = clamp(nx * 0.45, -0.45, 0.45);
    nz = attackDir;
    const pl = Math.hypot(nx, nz) || 1;
    nx /= pl;
    nz /= pl;
    speed = 29;
    vy = 9.4;
    b.shotTimer = 0;
    slot.anim = 'kick';
    broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.9 });
  } else if (
    msg.kind === 'shoot' ||
    msg.kind === 'finesse' ||
    msg.kind === 'lob' ||
    msg.kind === 'power' ||
    msg.kind === 'volley'
  ) {
    b.shotTimer = msg.kind === 'power' || msg.kind === 'volley' ? 2.6 : 2.2;
    const goalZ = slot.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;
    const toGX = -slot.x;
    const toGZ = goalZ - slot.z;
    const gLen = Math.hypot(toGX, toGZ) || 1;
    const align = (nx * toGX + nz * toGZ) / gLen;

    if (msg.kind === 'volley') {
      const cornerSign = slot.x > 0.5 ? -1 : slot.x < -0.5 ? 1 : Math.random() > 0.5 ? 1 : -1;
      const cornerX = cornerSign * (PITCH.goalWidth * 0.418);
      const targetY = Math.random() < 0.72
        ? PITCH.goalHeight - 0.45 - Math.random() * 0.18
        : 0.75 + Math.random() * 0.55;
      speed = 41;
      shotTopspin = 28;
      spinY = 0;
      const solved = solveDippingShot(b.x, b.y, b.z, cornerX, targetY, goalZ, speed, shotTopspin, 0);
      nx = solved.nx;
      nz = solved.nz;
      vy = solved.vy;
    } else if (msg.kind === 'finesse') {
      // Timed Plase:
      // Green/yellow -> soars HIGH with inward curl, dropping cleanly inside the far corner!
      // Red -> curves the WRONG (opposite) direction away from goal!
      const q = clamp(msg.finesseQuality ?? 0.5, 0, 1);
      const late = Boolean(msg.finesseLate);
      const isRed = Boolean(msg.finesseRed);
      const inwardSign = (slot.x > 0.4 ? -1 : 1) * (slot.team === 'home' ? 1 : -1);

      if (!isRed) {
        const farCornerX = (slot.x > 0.4 ? -1 : 1) * (PITCH.goalWidth * 0.405);
        const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 0.85;
        const targetX = clamp(farCornerX + scatter, -PITCH.goalWidth * 0.43, PITCH.goalWidth * 0.43);
        const targetY = clamp(1.78 + q * 0.34, 1.55, PITCH.goalHeight - 0.38);
        speed = 20 + q * 6.5;
        spinY = inwardSign * (14 + q * 14);
        shotTopspin = 15 + q * 9;
        const solved = solveDippingShot(b.x, b.y, b.z, targetX, targetY, goalZ, speed, shotTopspin, spinY);
        const assist = align > -0.35 ? 0.65 + q * 0.35 : 0.35;
        nx = nx * (1 - assist) + solved.nx * assist;
        nz = nz * (1 - assist) + solved.nz * assist;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
        vy = solved.vy;
      } else {
        // Red zone: wrong-way outward curl away from goal!
        if (align > -0.25) {
          const wrongSideX = (slot.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.9 + (1 - q) * 5.2);
          const ax = wrongSideX - slot.x;
          const az = goalZ - slot.z;
          const aL = Math.hypot(ax, az) || 1;
          nx = nx * 0.25 + (ax / aL) * 0.75;
          nz = nz * 0.25 + (az / aL) * 0.75;
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
        }
        spinY = -inwardSign * (16 + (1 - q) * 12);
        speed = 16.5 + q * 5.5;
        shotTopspin = 9;
        vy = late ? 8.2 + (1 - q) * 6.5 : 4.2 + (1 - q) * 2.6;
      }
    } else if (msg.kind === 'power') {
      // 2-Second Long / Power Shot (Uzaktan Şut)
      const q = clamp(msg.finesseQuality ?? 0.5, 0, 1);
      const late = Boolean(msg.finesseLate);
      const isRed = Boolean(msg.finesseRed);
      const isGreen = !isRed && q >= 0.82;
      if (isGreen) {
        // Soaring high-arc thunderbolt diving straight into top-bins ("tam doksan") or sharp corner!
        const cornerSign = slot.x > 0.5 ? -1 : slot.x < -0.5 ? 1 : Math.random() > 0.5 ? 1 : -1;
        const cornerX = cornerSign * (PITCH.goalWidth * 0.422);
        const goDoksan = Math.random() < 0.74;
        const targetY = goDoksan
          ? PITCH.goalHeight - 0.42 - Math.random() * 0.14
          : 0.48 + Math.random() * 0.25;
        speed = 38 + ((q - 0.82) / 0.18) * 6;
        shotTopspin = goDoksan ? 32 + (q - 0.82) * 28 : 25;
        spinY = 0;
        const solved = solveDippingShot(b.x, b.y, b.z, cornerX, targetY, goalZ, speed, shotTopspin, 0);
        nx = solved.nx;
        nz = solved.nz;
        vy = solved.vy;
      } else if (!isRed) {
        const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 1.65;
        const targetX = clamp(scatter, -PITCH.goalWidth * 0.42, PITCH.goalWidth * 0.42);
        const targetY = clamp(1.65 + q * 0.42, 1.4, PITCH.goalHeight - 0.4);
        speed = 29 + q * 8;
        shotTopspin = 22 + q * 8;
        spinY = 0;
        const solved = solveDippingShot(b.x, b.y, b.z, targetX, targetY, goalZ, speed, shotTopspin, 0);
        const assist = align > -0.3 ? 0.68 + q * 0.28 : 0.4;
        nx = nx * (1 - assist) + solved.nx * assist;
        nz = nz * (1 - assist) + solved.nz * assist;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
        vy = solved.vy;
      } else {
        // Red power shot: sprays wide/over
        const missSide = (slot.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.78 + (1 - q) * 6.5);
        const ax = missSide - slot.x;
        const az = goalZ - slot.z;
        const aL = Math.hypot(ax, az) || 1;
        nx = ax / aL;
        nz = az / aL;
        speed = 22 + q * 7;
        shotTopspin = 9;
        vy = late ? 10.5 + (1 - q) * 6.0 : 5.5 + (1 - q) * 3.8;
        spinY = (slot.x >= 0 ? 1 : -1) * (slot.team === 'home' ? 1 : -1) * 14;
      }
    } else if (msg.kind === 'shoot') {
      // Assisted normal shot with reduced camera-angle dependence
      if (align > -0.15) {
        const tx = clamp(slot.x * 0.2 + nx * 4.5, -PITCH.goalWidth * 0.42, PITCH.goalWidth * 0.42);
        const ax = tx - slot.x;
        const az = goalZ - slot.z;
        const aL = Math.hypot(ax, az) || 1;
        nx = nx * 0.24 + (ax / aL) * 0.76;
        nz = nz * 0.24 + (az / aL) * 0.76;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
      }
      speed = 20 + pwr * 12;
      vy = 3.1 + pwr * 4.0;
      spinY = 0;
    } else {
      speed = 13 + pwr * 7.5;
      vy = 8.4 + pwr * 4.4;
    }
    slot.anim = 'kick';
    broadcastRoom(room, {
      type: 'event',
      kind: 'kick',
      x: b.x,
      y: b.y,
      z: b.z,
      power: msg.kind === 'power' ? 1.0 : pwr,
    });
  } else {
    b.shotTimer = 0;
    // Pass / Through ball — check PRIORITY call-for-pass queue first!
    let target: ServerPlayerSlot | null = null;
    if (slot.client === null) {
      const callers = room.slots
        .filter((s) => s.team === slot.team && s.slotId !== slot.slotId && s.callPassTimer > 0 && isSlotActive(room, s))
        .sort((a, c) => a.callPassSeq - c.callPassSeq);
      if (callers.length > 0) target = callers[0];
    }

    if (!target) {
      let bestScore = -Infinity;
      for (const m of room.slots) {
        if (m.team !== slot.team || m.slotId === slot.slotId || !isSlotActive(room, m)) continue;
        if (m.isGK && msg.kind === 'through') continue;
        const mdx = m.x - slot.x;
        const mdz = m.z - slot.z;
        const md = Math.hypot(mdx, mdz);
        if (md < 2.2 || md > 64) continue;
        const dot = (mdx * nx + mdz * nz) / md;
        if (dot < -0.2) continue;
        const attackBonus = slot.team === 'home' ? mdz * 0.025 : -mdz * 0.025;
        const score = dot * 3.1 - md * 0.012 + attackBonus;
        if (score > bestScore) {
          bestScore = score;
          target = m;
        }
      }
    }

    if (target) {
      target.callPassTimer = 0;
      const lead = msg.kind === 'through' ? 1.0 : 0.42;
      const tx = target.x + target.vx * lead;
      const tz = target.z + target.vz * lead + (msg.kind === 'through' ? (slot.team === 'home' ? 1 : -1) * 5.8 : 0);
      const pdx = tx - b.x;
      const pdz = tz - b.z;
      const pd = Math.hypot(pdx, pdz) || 1;
      nx = pdx / pd;
      nz = pdz / pd;
      speed = clamp(pd * 0.82 + 9.5 + pwr * 5.2, 11.5, 26);
      vy = msg.loft ? clamp(5.2 + pd * 0.13, 5.4, 11.0) : clamp(1.1 + pd * 0.085 + pwr * 1.1, 1.2, 4.9);
    } else {
      speed = 14 + pwr * 9;
      vy = msg.loft ? 6.6 : 1.8 + pwr * 1.5;
    }
    slot.anim = 'pass';
    broadcastRoom(room, { type: 'event', kind: 'pass', x: b.x, y: b.y, z: b.z, power: pwr });
  }

  b.ownerSlotId = null;
  b.lastTouchTeam = slot.team;
  b.lastTouchName = slot.name;
  b.pickupLock = 0.24;
  slot.kickCooldown = 0.34;
  b.vx = nx * speed;
  b.vy = vy;
  b.vz = nz * speed;
  const omegaHoriz = shotTopspin !== null ? shotTopspin : speed * 1.35;
  b.ox = nz * omegaHoriz;
  b.oy = spinY;
  b.oz = -nx * omegaHoriz;
}

function stepRoom(room: Room, dt: number) {
  room.tick++;

  for (const s of room.slots) {
    if (s.kickCooldown > 0) s.kickCooldown -= dt;
    if (s.tackleCooldown > 0) s.tackleCooldown -= dt;
    if (s.slideTimer > 0) {
      s.slideTimer = Math.max(0, s.slideTimer - dt);
      s.vx *= Math.exp(-2.8 * dt);
      s.vz *= Math.exp(-2.8 * dt);
    }
    if (s.stunTimer > 0) s.stunTimer -= dt;
    if (s.callPassTimer > 0) s.callPassTimer -= dt;
  }

  if (room.phase === 'lobby') return;

  if (room.phase === 'kickoff') {
    room.phaseTimer -= dt;
    if (room.phaseTimer <= 0) {
      room.phase = 'playing';
      room.bannerText = '';
    }
    return;
  }

  if (room.phase === 'goal') {
    room.phaseTimer -= dt;
    const concedingTeam: TeamId = room.lastGoalTeam === 'home' ? 'away' : 'home';
    const celebrating = room.phaseTimer > 1.8;
    for (const s of room.slots) {
      if (!isSlotActive(room, s)) continue;
      s.callPassTimer = 0;
      if (celebrating) {
        s.vx *= Math.exp(-5 * dt);
        s.vz *= Math.exp(-5 * dt);
        s.anim = s.team === room.lastGoalTeam && !s.isGK ? 'celebrate' : 'idle';
        if (s.isGK) s.facing = s.team === 'home' ? 0 : Math.PI;
      } else {
        let tx = s.homeX;
        let tz = s.homeZ;
        if (s.slotId === 'home_10') {
          tx = 0;
          tz = concedingTeam === 'home' ? -1.4 : -6.5;
        } else if (s.slotId === 'away_9') {
          tx = 0;
          tz = concedingTeam === 'away' ? 1.4 : 6.5;
        }
        const dx = tx - s.x;
        const dz = tz - s.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.55) {
          const spd = Math.min(5.6, dist * 2.1);
          s.vx = (dx / dist) * spd;
          s.vz = (dz / dist) * spd;
          s.x += s.vx * dt;
          s.z += s.vz * dt;
          s.anim = 'locomotion';
          s.facing = s.isGK ? (s.team === 'home' ? 0 : Math.PI) : Math.atan2(dx, dz);
        } else {
          s.vx = 0;
          s.vz = 0;
          s.anim = 'idle';
          s.facing = s.team === 'home' ? 0 : Math.PI;
        }
      }
    }
    if (room.phaseTimer <= 0) {
      resetRoomKickoff(room, concedingTeam, true);
    }
    return;
  }

  if (room.phase === 'playing') {
    room.clockSec += dt;
    if (room.clockSec >= room.matchDurationSec) {
      room.phase = 'ended';
      room.bannerText = 'MAÇ SONA ERDİ';
      broadcastRoom(room, { type: 'event', kind: 'whistle', x: 0, y: 0, z: 0 });
      return;
    }
  }

  const b = room.ball;
  if (b.pickupLock > 0) b.pickupLock -= dt;

  const ownerSlot = b.ownerSlotId ? room.slots.find((sl) => sl.slotId === b.ownerSlotId) ?? null : null;
  const ownerTeam: TeamId | null = ownerSlot ? ownerSlot.team : null;
  const ownerX = ownerSlot ? ownerSlot.x : b.x;
  const ownerZ = ownerSlot ? ownerSlot.z : b.z;

  // Pick single closest active outfield bot per team ONLY when that team doesn't own the ball!
  // On loose balls, let a closer human teammate take it so bots open up instead of colliding with them.
  let homeChaser: ServerPlayerSlot | null = null;
  let awayChaser: ServerPlayerSlot | null = null;
  let homeBest = Infinity;
  let awayBest = Infinity;
  let homeHumanBest = Infinity;
  let awayHumanBest = Infinity;

  for (const s of room.slots) {
    if (!isSlotActive(room, s) || s.isGK) continue;
    const d = Math.hypot(s.x - b.x, s.z - b.z);
    if (s.client !== null) {
      if (s.team === 'home' && d < homeHumanBest) homeHumanBest = d;
      if (s.team === 'away' && d < awayHumanBest) awayHumanBest = d;
      continue;
    }
    if (s.team === 'home' && ownerTeam !== 'home' && d < homeBest) {
      homeBest = d;
      homeChaser = s;
    }
    if (s.team === 'away' && ownerTeam !== 'away' && d < awayBest) {
      awayBest = d;
      awayChaser = s;
    }
  }
  if (!ownerSlot) {
    if (homeChaser && homeHumanBest < 10.5 && homeHumanBest <= homeBest + 1.8) {
      homeChaser = null;
    }
    if (awayChaser && awayHumanBest < 10.5 && awayHumanBest <= awayBest + 1.8) {
      awayChaser = null;
    }
  }

  const srvMates: MatePosition[] = [];
  const srvTarget = { x: 0, z: 0, speedRatio: 0.82 };

  for (const s of room.slots) {
    if (!isSlotActive(room, s)) {
      s.vx = 0;
      s.vz = 0;
      continue;
    }
    if (s.client !== null) continue;

    if (s.isGK) {
      const gz = s.team === 'home' ? -PITCH.halfLength + 1.5 : PITCH.halfLength - 1.5;
      const attackDir = s.team === 'home' ? 1 : -1;
      if (b.ownerSlotId === s.slotId && s.kickCooldown <= 0) {
        handleAction(room, s, {
          type: 'action',
          kind: 'pass',
          dirX: (Math.random() - 0.5) * 0.5,
          dirZ: attackDir,
          power: 0.78,
          loft: true,
        });
        continue;
      }
      const distFromGoal = Math.abs(b.z - gz);
      const ownerIsOpp = b.ownerSlotId !== null && !b.ownerSlotId.startsWith(s.team);
      const pred = !b.ownerSlotId
        ? predictBallGoalIntercept(
            b.x,
            b.y,
            b.z,
            b.vx,
            b.vy,
            b.vz,
            b.ox,
            b.oy,
            b.oz,
            gz,
            PITCH.goalWidth,
            PITCH.goalHeight,
            b.shotTimer > 0 && b.y > PITCH.ballRadius + 0.02,
            _srvGkPred
          )
        : null;
      const baseStepOut = clamp((19 - distFromGoal) * 0.22, 0, 3.4);
      const wave =
        distFromGoal < 12.5 && (!b.ownerSlotId || ownerIsOpp)
          ? Math.max(0, Math.sin(Date.now() * 0.00115 + (s.team === 'home' ? 0 : 2.1))) * 1.6
          : 0;
      const stepOut =
        pred && pred.willCross && pred.tHit < 1.1
          ? clamp(baseStepOut * 0.45, 0, 1.5)
          : clamp(baseStepOut + wave, 0, 5.0);
      const tz = gz + attackDir * stepOut;
      const desiredX =
        pred && pred.willCross && pred.tHit < 1.15 && Math.abs(pred.x) < PITCH.goalWidth * 0.85
          ? b.x * 0.45 * 0.28 + pred.x * 0.72
          : b.x * 0.65;
      const tx = clamp(desiredX, -PITCH.goalWidth * 0.46, PITCH.goalWidth * 0.46);
      s.vx = clamp((tx - s.x) * 5.0, -8.2, 8.2);
      s.vz = clamp((tz - s.z) * 3.7, -4.4, 4.4);
      s.x += s.vx * dt;
      s.z += s.vz * dt;
      // GK always faces straight downfield parallel to the goal line
      s.facing = s.team === 'home' ? 0 : Math.PI;

      const d = Math.hypot(b.x - s.x, b.z - s.z);
      // Predictive dive start for curling/dipping shots heading on target
      const spdNow = Math.hypot(b.vx, b.vy, b.vz);
      if (
        pred &&
        pred.willCross &&
        pred.onTarget &&
        pred.tHit < 0.72 &&
        pred.tHit > 0.04 &&
        spdNow > 6.5 &&
        !b.ownerSlotId &&
        s.tackleCooldown <= 0
      ) {
        const offsetX = pred.x - s.x;
        if (Math.abs(offsetX) < 4.3 && Math.abs(offsetX) > 0.44) {
          const isScreenRight = s.team === 'home' ? offsetX < 0 : offsetX > 0;
          s.anim = isScreenRight ? 'gkDiveRight' : 'gkDiveLeft';
          s.diveHeight = pred.y < 0.72 ? 'low' : pred.y > 1.52 ? 'high' : 'mid';
          s.tackleCooldown = 1.15;
          s.vx = clamp(offsetX / Math.max(0.22, pred.tHit * 0.92), -9.2, 9.2);
        }
      }
      // Close-range auto-save when opposing ball carrier dribbles right up to GK
      if (ownerIsOpp && d < 1.62 && b.y < 1.95 && s.kickCooldown <= 0) {
        const prev = room.slots.find((o) => o.slotId === b.ownerSlotId);
        if (prev) prev.stunTimer = 0.65;
        b.ownerSlotId = s.slotId;
        b.lastTouchTeam = s.team;
        b.lastTouchName = s.name;
        b.pickupLock = 0.35;
        b.shotTimer = 0;
        s.anim = 'gkCatch';
        broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.42 });
        continue;
      }

      const speed = Math.hypot(b.vx, b.vy, b.vz);
      if (!b.ownerSlotId && d < 1.62 && b.y < 2.48 && b.pickupLock <= 0) {
        const isLiveShot = b.shotTimer > 0 && speed > 7.0;
        // Loose non-shot balls entering tight range are auto-collected cleanly
        if (!isLiveShot) {
          b.ownerSlotId = s.slotId;
          b.lastTouchTeam = s.team;
          b.lastTouchName = s.name;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          s.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
          continue;
        }
        const lateral = Math.abs(b.x - s.x);
        const powerShotBonusPenalty =
          speed > 35 ? 0.58 : speed > 27 ? clamp((speed - 26) / 11, 0, 0.44) : 0;
        const saveProb =
          speed < 16.5 && lateral < 1.25 && b.y < 1.85
            ? 0.96
            : clamp(
                0.78 -
                  clamp((b.y - 0.75) / 1.75, 0, 1) * 0.46 -
                  clamp((speed - 11) / 22, 0, 1) * 0.54 -
                  powerShotBonusPenalty -
                  clamp((lateral - 0.55) / 1.7, 0, 1) * 0.34 -
                  clamp((Math.abs(b.oy) - 8) / 22, 0, 1) * 0.22,
                0.02,
                0.96
              );
        if (Math.random() < saveProb) {
          b.vx = (Math.random() - 0.5) * 8;
          b.vy = 2.8;
          b.vz = attackDir * (9 + Math.random() * 5);
          b.ox = 0;
          b.oy = 0;
          b.oz = 0;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          b.lastTouchTeam = s.team;
          s.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
        } else {
          s.anim = b.x > s.x ? 'gkDiveRight' : 'gkDiveLeft';
          b.pickupLock = 0.45;
        }
      }
      continue;
    }

    const hasBall = b.ownerSlotId === s.slotId;
    const attackDir = s.team === 'home' ? 1 : -1;
    const oppGoalZ = s.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;

    if (hasBall) {
      // Immediate pass to calling teammate!
      const callers = room.slots
        .filter((m) => m.team === s.team && m.slotId !== s.slotId && m.callPassTimer > 0 && isSlotActive(room, m))
        .sort((a, c) => a.callPassSeq - c.callPassSeq);
      if (callers.length > 0 && s.kickCooldown <= 0) {
        const target = callers[0];
        handleAction(room, s, {
          type: 'action',
          kind: 'pass',
          dirX: target.x - s.x,
          dirZ: target.z - s.z,
          power: 0.72,
          loft: Math.hypot(target.x - s.x, target.z - s.z) > 20,
        });
        continue;
      }

      const distG = Math.hypot(s.x, oppGoalZ - s.z);
      if (distG < 19.5 && s.kickCooldown <= 0 && Math.random() < dt * 3.6) {
        handleAction(room, s, {
          type: 'action',
          kind: Math.random() > 0.45 ? 'shoot' : 'finesse',
          dirX: (Math.random() > 0.5 ? 1 : -1) * 2.2 - s.x,
          dirZ: oppGoalZ - s.z,
          power: 0.58 + Math.random() * 0.28,
          finesseQuality: 0.68,
        });
        continue;
      }

      // Smart bot passing inclination: look for open/forward teammates rather than only dribbling straight!
      if (s.kickCooldown <= 0 && room.clockSec >= s.nextPassAt) {
        const oppNear = room.slots.some(
          (o) =>
            isSlotActive(room, o) &&
            o.team !== s.team &&
            !o.isGK &&
            Math.hypot(o.x - s.x, o.z - s.z) < 6.2
        );
        if (oppNear || Math.random() < dt * 0.72) {
          let bestMate: ServerPlayerSlot | null = null;
          let bestScore = -Infinity;
          for (const m of room.slots) {
            if (!isSlotActive(room, m) || m.team !== s.team || m.slotId === s.slotId || m.isGK) continue;
            const md = Math.hypot(m.x - s.x, m.z - s.z);
            if (md < 5.5 || md > 32) continue;
            const advance = (m.z - s.z) * attackDir;
            if (advance < -4.5) continue;
            let minDef = 12;
            for (const o of room.slots) {
              if (!isSlotActive(room, o) || o.team === s.team) continue;
              const od = Math.hypot(o.x - m.x, o.z - m.z);
              if (od < minDef) minDef = od;
            }
            const score = advance * 0.35 + minDef * 0.8 + Math.random() * 2.2 - md * 0.08;
            if (score > bestScore) {
              bestScore = score;
              bestMate = m;
            }
          }
          if (bestMate && (oppNear || bestScore > 3.5)) {
            const mdx = bestMate.x - s.x;
            const mdz = bestMate.z - s.z;
            const mDist = Math.hypot(mdx, mdz);
            s.nextPassAt = room.clockSec + 1.15 + Math.random() * 1.1;
            handleAction(room, s, {
              type: 'action',
              kind: 'pass',
              dirX: mdx,
              dirZ: mdz,
              power: 0.68,
              loft: mDist > 18,
            });
            continue;
          }
        }
      }

      // Dynamic lateral left/right weaving instead of running straight forward!
      const weaveX = Math.sin(room.clockSec * 1.55 + s.weavePhase) * 8.5 + Math.sin(room.clockSec * 0.68 + s.weavePhase * 1.7) * 5.0;
      const targetLaneX = clamp(weaveX - s.x * 0.35, -14, 14);
      const dx = targetLaneX;
      const dz = (oppGoalZ - s.z) * 0.85;
      const l = Math.hypot(dx, dz) || 1;
      s.vx = (dx / l) * 6.6;
      s.vz = (dz / l) * 6.6;
      s.facing = Math.atan2(dx, dz);
    } else if (s === homeChaser || s === awayChaser) {
      if (s.stunTimer > 0) {
        s.vx *= 0.82;
        s.vz *= 0.82;
        continue;
      }
      const dx = b.x - s.x;
      const dz = b.z - s.z;
      const l = Math.hypot(dx, dz) || 1;
      s.vx = (dx / l) * 6.9;
      s.vz = (dz / l) * 6.9;
      s.facing = Math.atan2(dx, dz);

      // Fair dt-scaled NPC ball winning (blocked when stunned!)
      if (
        b.ownerSlotId &&
        !b.ownerSlotId.startsWith(s.team) &&
        l < 1.55 &&
        s.tackleCooldown <= 0 &&
        s.stunTimer <= 0 &&
        Math.random() < 1.9 * dt
      ) {
        const victim = room.slots.find((x) => x.slotId === b.ownerSlotId);
        if (victim && victim.stunTimer <= 0) {
          victim.stunTimer = 0.7;
          s.tackleCooldown = 0.9;
          s.anim = 'standingTackle';
          b.ownerSlotId = s.slotId;
          b.lastTouchTeam = s.team;
          b.lastTouchName = s.name;
          b.pickupLock = 0.25;
          broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
        }
      }
    } else {
      // Independent off-ball intent: open up to opposite side, make varied runs, and avoid crowding the ball!
      srvMates.length = 0;
      for (const m of room.slots) {
        if (!isSlotActive(room, m) || m.slotId === s.slotId || m.team !== s.team || m.isGK) continue;
        srvMates.push({ x: m.x, z: m.z, isOwner: m.slotId === b.ownerSlotId });
      }
      computeBotOffBallTarget(
        s.intent,
        room.clockSec,
        s.team,
        s.role,
        s.homeX,
        s.homeZ,
        s.x,
        s.z,
        b.x,
        b.z,
        ownerTeam,
        ownerX,
        ownerZ,
        srvMates,
        srvTarget
      );
      const dx = srvTarget.x - s.x;
      const dz = srvTarget.z - s.z;
      const l = Math.hypot(dx, dz);
      if (l > 1.2) {
        const spd = Math.min(7.2 * srvTarget.speedRatio, l * 1.55);
        s.vx = (dx / l) * spd;
        s.vz = (dz / l) * spd;
        s.facing = Math.atan2(dx, dz);
      } else {
        s.vx *= 0.85;
        s.vz *= 0.85;
        s.facing = Math.atan2(b.x - s.x, b.z - s.z);
      }
    }
    s.x = clamp(s.x + s.vx * dt, -PITCH.halfWidth - 2, PITCH.halfWidth + 2);
    s.z = clamp(s.z + s.vz * dt, -PITCH.halfLength - 1, PITCH.halfLength + 1);
    s.anim = Math.hypot(s.vx, s.vz) > 0.4 ? 'locomotion' : 'idle';
  }

  // Ball physics
  const R = PITCH.ballRadius;
  const owner = b.ownerSlotId ? room.slots.find((s) => s.slotId === b.ownerSlotId) : null;
  if (owner && isSlotActive(room, owner)) {
    const fX = Math.sin(owner.facing);
    const fZ = Math.cos(owner.facing);
    const dist = 0.6 + Math.min(0.26, Math.hypot(owner.vx, owner.vz) * 0.025);
    b.x += (owner.x + fX * dist - b.x) * Math.min(1, 20 * dt);
    b.z += (owner.z + fZ * dist - b.z) * Math.min(1, 20 * dt);
    b.y = R;
    b.vx = owner.vx;
    b.vy = 0;
    b.vz = owner.vz;

    // Continuous active slide-tackle hitbox sweep & body-contact steal on opposing ball carrier!
    if (!owner.isGK && owner.stunTimer <= 0) {
      for (const opp of room.slots) {
        if (opp.team === owner.team || opp.isGK || !isSlotActive(room, opp) || opp.stunTimer > 0) continue;
        const sliding = opp.slideTimer > 0;
        const hitSlide =
          sliding && isBallHitBySlide(opp.x, opp.z, opp.facing, b.x, b.y, b.z);
        const hitContact =
          !sliding &&
          b.pickupLock <= 0 &&
          opp.tackleCooldown <= 0 &&
          isBallHitByBodyContact(opp.x, opp.z, opp.facing, b.x, b.y, b.z, opp.client !== null);
        if (hitSlide || hitContact) {
          owner.stunTimer = hitSlide ? 0.68 : 0.56;
          opp.tackleCooldown = 0.62;
          b.ownerSlotId = opp.slotId;
          b.lastTouchTeam = opp.team;
          b.lastTouchName = opp.name;
          b.pickupLock = 0.28;
          b.shotTimer = 0;
          opp.callPassTimer = 0;
          broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
          break;
        }
      }
    }

    // Auto-save if opposing ball carrier dribbles very close to an active GK (human or AI)
    if (!owner.isGK && b.pickupLock <= 0 && b.ownerSlotId === owner.slotId) {
      for (const gk of room.slots) {
        if (!gk.isGK || gk.team === owner.team || !isSlotActive(room, gk) || gk.kickCooldown > 0) continue;
        const d = Math.hypot(b.x - gk.x, b.z - gk.z);
        if (d < 1.62 && b.y < 1.95) {
          owner.stunTimer = 0.65;
          b.ownerSlotId = gk.slotId;
          b.lastTouchTeam = gk.team;
          b.lastTouchName = gk.name;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          gk.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.42 });
          break;
        }
      }
    }
  } else {
    b.ownerSlotId = null;
    const inAir = b.y > R + 0.02;
    const isGlidingShot = inAir && b.shotTimer > 0;
    if (inAir) {
      stepBallMagnusStep(b.vx, b.vy, b.vz, b.ox, b.oy, b.oz, isGlidingShot, dt, _srvAero);
      b.vx = _srvAero.vx;
      b.vy = _srvAero.vy;
      b.vz = _srvAero.vz;
      b.ox = _srvAero.ox;
      b.oy = _srvAero.oy;
      b.oz = _srvAero.oz;
    } else {
      b.vy -= 9.81 * dt;
      const gd = Math.exp(-0.92 * dt);
      b.vx *= gd;
      b.vz *= gd;
      b.vy *= Math.exp(-0.12 * dt);
    }

    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;

    if (b.y < R) {
      b.y = R;
      if (b.vy < -1.1) {
        applyBounceSpinFriction(b.vx, b.vy, b.vz, b.ox, b.oy, b.oz, _srvAero);
        b.vx = _srvAero.vx;
        b.vy = _srvAero.vy;
        b.vz = _srvAero.vz;
        b.ox = _srvAero.ox;
        b.oy = _srvAero.oy;
        b.oz = _srvAero.oz;
      } else {
        b.vy = 0;
        b.vx *= Math.exp(-0.85 * dt);
        b.vz *= Math.exp(-0.85 * dt);
        b.ox = b.vz / R;
        b.oy *= Math.exp(-1.5 * dt);
        b.oz = -b.vx / R;
      }
    }

    const halfGW = PITCH.goalWidth * 0.5;
    const gH = PITCH.goalHeight;

    // Goalposts & crossbar cylinder collisions
    for (const side of [-1, 1] as const) {
      const gz = side * PITCH.halfLength;
      for (const px of [-halfGW, halfGW]) {
        if (b.y < gH + R) {
          const dx = b.x - px;
          const dz = b.z - gz;
          const dist = Math.hypot(dx, dz);
          const minD = R + PITCH.postRadius;
          if (dist < minD && dist > 0.0001) {
            const nx = dx / dist;
            const nz = dz / dist;
            b.x = px + nx * minD;
            b.z = gz + nz * minD;
            const dot = b.vx * nx + b.vz * nz;
            if (dot < 0) {
              b.vx -= 1.78 * dot * nx;
              b.vz -= 1.78 * dot * nz;
              broadcastRoom(room, { type: 'event', kind: 'post', x: b.x, y: b.y, z: b.z });
            }
          }
        }
      }
      if (Math.abs(b.x) < halfGW + R) {
        const dy = b.y - gH;
        const dz = b.z - gz;
        const dist = Math.hypot(dy, dz);
        const minD = R + PITCH.postRadius;
        if (dist < minD && dist > 0.0001) {
          const ny = dy / dist;
          const nz = dz / dist;
          b.y = gH + ny * minD;
          b.z = gz + nz * minD;
          const dot = b.vy * ny + b.vz * nz;
          if (dot < 0) {
            b.vy -= 1.78 * dot * ny;
            b.vz -= 1.78 * dot * nz;
            broadcastRoom(room, { type: 'event', kind: 'post', x: b.x, y: b.y, z: b.z });
          }
        }
      }
    }

    if (Math.abs(b.x) < halfGW - R * 0.3 && b.y < gH - R * 0.15 && Math.abs(b.z) > PITCH.halfLength + R * 0.25) {
      const scoring: TeamId = b.z > 0 ? 'home' : 'away';
      if (scoring === 'home') room.homeScore++;
      else room.awayScore++;
      room.lastGoalTeam = scoring;
      room.lastGoalScorer = b.lastTouchTeam === scoring ? b.lastTouchName : scoring === 'home' ? 'Mavi' : 'Kırmızı';
      room.bannerText = 'GOL!';
      room.phase = 'goal';
      room.phaseTimer = 3.6;
      broadcastRoom(room, {
        type: 'event',
        kind: 'goal',
        x: b.x,
        y: b.y,
        z: b.z,
        team: scoring,
        scorer: room.lastGoalScorer,
      });
      return;
    }

    if (b.x > PITCH.halfWidth - R) {
      b.x = PITCH.halfWidth - R;
      b.vx = -Math.abs(b.vx) * 0.65;
    }
    if (b.x < -PITCH.halfWidth + R) {
      b.x = -PITCH.halfWidth + R;
      b.vx = Math.abs(b.vx) * 0.65;
    }
    if (Math.abs(b.x) >= halfGW) {
      if (b.z > PITCH.halfLength - R) {
        b.z = PITCH.halfLength - R;
        b.vz = -Math.abs(b.vz) * 0.68;
      }
      if (b.z < -PITCH.halfLength + R) {
        b.z = -PITCH.halfLength + R;
        b.vz = Math.abs(b.vz) * 0.68;
      }
    }

    if (b.shotTimer > 0) {
      b.shotTimer = Math.max(0, b.shotTimer - dt);
      if (b.y <= R + 0.08 && Math.hypot(b.vx, b.vy, b.vz) < 7.0) {
        b.shotTimer = 0;
      }
    }

    if (b.pickupLock <= 0 && b.y < 2.35) {
      const isLiveShot = b.shotTimer > 0 && Math.hypot(b.vx, b.vy, b.vz) > 7.0;
      let bestSlot: ServerPlayerSlot | null = null;
      let bestDist = Infinity;
      if (b.pickupLock <= 0.14) {
        // Active sliding player sweeps up loose balls along their boot capsule even slightly earlier!
        for (const s of room.slots) {
          if (
            s.slideTimer > 0 &&
            !s.isGK &&
            isSlotActive(room, s) &&
            s.stunTimer <= 0 &&
            isBallHitBySlide(s.x, s.z, s.facing, b.x, b.y, b.z)
          ) {
            b.ownerSlotId = s.slotId;
            b.shotTimer = 0;
            b.lastTouchTeam = s.team;
            b.lastTouchName = s.name;
            s.callPassTimer = 0;
            break;
          }
        }
      }
      if (!b.ownerSlotId) {
        for (const s of room.slots) {
          if (!isSlotActive(room, s) || s.kickCooldown > 0 || s.stunTimer > 0) continue;
          // Live shots must go through GK save mechanics, never generic instant pickup!
          if (s.isGK && isLiveShot) continue;
          const check = canPickupLooseBall(s.x, s.z, b.x, b.y, b.z, s.isGK);
          if (check.ok && check.dist < bestDist) {
            bestDist = check.dist;
            bestSlot = s;
          }
        }
      }
      if (bestSlot) {
        b.ownerSlotId = bestSlot.slotId;
        b.shotTimer = 0;
        b.lastTouchTeam = bestSlot.team;
        b.lastTouchName = bestSlot.name;
        bestSlot.callPassTimer = 0;
      }
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/rooms', (_req, res) => {
    const list: MpRoomSummary[] = [];
    for (const room of rooms.values()) {
      const hc = humanCount(room);
      if (hc === 0) continue;
      list.push({
        code: room.code,
        humanCount: hc,
        maxPlayers: room.slots.length,
        phase: room.phase === 'ended' ? 'ended' : room.phase === 'lobby' ? 'lobby' : 'playing',
        homeScore: room.homeScore,
        awayScore: room.awayScore,
        timeOfDay: room.timeOfDay,
      });
    }
    res.json({ rooms: list });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    perMessageDeflate: false,
    maxPayload: 8192,
  });

  // Keep idle WebSocket connections alive through reverse proxies / mobile networks
  const keepAliveTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 25000);
  wss.on('close', () => clearInterval(keepAliveTimer));

  wss.on('connection', (ws, req) => {
    // Disable Nagle's algorithm so small game state/ping packets send instantly!
    const sock = req.socket as { setNoDelay?: (b: boolean) => void };
    if (typeof sock?.setNoDelay === 'function') sock.setNoDelay(true);

    // Prevent aborted client sockets from crashing the entire Node process
    ws.on('error', () => {
      // handled cleanly in close handler
    });

    ws.on('message', (raw) => {
      let msg: ClientToServerMsg;
      try {
        msg = JSON.parse(String(raw)) as ClientToServerMsg;
      } catch {
        return;
      }

      const now = Date.now();
      const existing = socketMeta.get(ws);
      if (existing) {
        existing.lastSeenMs = now;
        if (now > existing.rateReset) {
          existing.rateCount = 0;
          existing.rateReset = now + 1000;
        }
        existing.rateCount++;
        if (existing.rateCount > 100) return;
      }

      if (msg.type === 'ping') {
        sendMsg(ws, { type: 'pong', t: Number(msg.t) || 0 });
        return;
      }

      const detachExistingSlot = () => {
        if (!existing) return;
        const oldRoom = rooms.get(existing.roomCode);
        const oldSlot = oldRoom?.slots.find((s) => s.slotId === existing.slotId);
        if (oldSlot && oldSlot.client === ws && oldRoom) {
          oldSlot.client = null;
          oldSlot.botEnabled = false;
          oldSlot.name = oldSlot.defaultName;
          oldSlot.appearance = undefined;
          ensureHost(oldRoom);
          oldRoom.slotsDirty = true;
          if (humanCount(oldRoom) === 0) oldRoom.emptySinceMs = Date.now();
        }
      };

      const finishJoinRoom = (
        room: Room,
        playerNameRaw: string,
        preferredTeam: TeamId | 'auto',
        preferredRole: PlayerRole,
        appearanceRaw: unknown,
        isCreator: boolean
      ) => {
        detachExistingSlot();
        const name = sanitizePlayerName(playerNameRaw);
        room.emptySinceMs = null;

        const slot = findFreeSlot(room, preferredTeam, preferredRole);
        if (!slot) {
          sendMsg(ws, { type: 'error', message: 'Bu oda tamamen dolu.' });
          return;
        }

        // Human cleanly takes over the slot (if a bot was occupying it, bot steps aside)
        slot.client = ws;
        slot.botEnabled = false;
        slot.name = name;
        slot.appearance = sanitizeAppearance(appearanceRaw);
        if (isCreator || !room.hostSlotId) {
          room.hostSlotId = slot.slotId;
        } else {
          ensureHost(room);
        }
        room.slotsDirty = true;
        socketMeta.set(ws, {
          roomCode: room.code,
          slotId: slot.slotId,
          rateCount: 0,
          rateReset: now + 1000,
          lastSeenMs: now,
        });

        sendMsg(ws, {
          type: 'welcome',
          roomCode: room.code,
          assignedSlotId: slot.slotId,
          hostSlotId: room.hostSlotId,
          team: slot.team,
          role: slot.role,
          number: slot.number,
          playerName: name,
          timeOfDay: room.timeOfDay,
          matchDurationSec: room.matchDurationSec,
          settings: { ...room.settings },
          slots: buildSlotsInfo(room),
        });
      };

      if (msg.type === 'createRoom') {
        const code = generateUniqueRoomCode();
        const room = createRoom(code, msg.timeOfDay === 'night' ? 'night' : 'day');
        finishJoinRoom(
          room,
          msg.playerName,
          msg.preferredTeam || 'home',
          sanitizeRole(msg.preferredRole),
          msg.appearance,
          true
        );
        return;
      }

      if (msg.type === 'join') {
        const code = sanitizeRoomCode(msg.roomCode);
        const room = rooms.get(code);
        if (!room) {
          sendMsg(ws, { type: 'error', message: `"${code}" kodlu oda bulunamadı.` });
          return;
        }
        finishJoinRoom(
          room,
          msg.playerName,
          msg.preferredTeam || 'auto',
          sanitizeRole(msg.preferredRole),
          msg.appearance,
          false
        );
        return;
      }

      if (!existing) return;
      const room = rooms.get(existing.roomCode);
      if (!room) return;
      const slot = room.slots.find((s) => s.slotId === existing.slotId);
      if (!slot || slot.client !== ws) return;

      if (msg.type === 'addBot') {
        if (slot.slotId !== room.hostSlotId) return;
        const team: TeamId = msg.team === 'away' ? 'away' : 'home';
        const wantGK = msg.botType === 'gk';

        const activeOnTeam = room.slots.filter((s) => s.team === team && isSlotActive(room, s)).length;
        if (activeOnTeam >= 5) {
          sendMsg(ws, { type: 'error', message: 'Bir takımda en fazla 5 oyuncu olabilir.' });
          return;
        }
        if (wantGK) {
          const activeGK = room.slots.some((s) => s.team === team && s.isGK && isSlotActive(room, s));
          if (activeGK) {
            sendMsg(ws, { type: 'error', message: 'Her takımda en fazla 1 kaleci olabilir.' });
            return;
          }
        }
        const target = room.slots.find(
          (s) => s.team === team && s.isGK === wantGK && s.client === null && !s.botEnabled
        );
        if (!target) {
          sendMsg(ws, {
            type: 'error',
            message: wantGK ? 'Kaleci yuvası dolu.' : 'Saha oyuncusu yuvası kalmadı.',
          });
          return;
        }
        target.botEnabled = true;
        target.name = nextBotName(room);
        target.appearance = randomBotAppearance();
        target.x = target.homeX;
        target.z = target.homeZ;
        target.vx = 0;
        target.vz = 0;
        target.facing = team === 'home' ? 0 : Math.PI;
        target.anim = 'idle';
        room.slotsDirty = true;
      } else if (msg.type === 'removeBot') {
        if (slot.slotId !== room.hostSlotId) return;
        const target = room.slots.find(
          (s) => s.slotId === msg.slotId && s.client === null && s.botEnabled
        );
        if (target) {
          target.botEnabled = false;
          target.name = target.defaultName;
          target.appearance = undefined;
          room.slotsDirty = true;
        }
      } else if (msg.type === 'settings') {
        if (typeof msg.fillOutfieldBots === 'boolean') {
          room.settings.fillOutfieldBots = msg.fillOutfieldBots;
          room.slotsDirty = true;
        }
        if (typeof msg.fillGkBots === 'boolean') {
          room.settings.fillGkBots = msg.fillGkBots;
          room.slotsDirty = true;
        }
      } else if (msg.type === 'startMatch') {
        if (slot.slotId !== room.hostSlotId) return;
        if (room.phase === 'lobby' || room.phase === 'ended') {
          room.homeScore = 0;
          room.awayScore = 0;
          room.clockSec = 0;
          room.slotsDirty = true;
          resetRoomKickoff(room, 'home', true);
        }
      } else if (msg.type === 'input') {
        slot.x = clamp(msg.x, -PITCH.halfWidth - 2.2, PITCH.halfWidth + 2.2);
        slot.z = clamp(msg.z, -PITCH.halfLength - 1.2, PITCH.halfLength + 1.2);
        slot.vx = clamp(msg.vx, -14, 14);
        slot.vz = clamp(msg.vz, -14, 14);
        slot.facing = slot.isGK
          ? slot.team === 'home'
            ? 0
            : Math.PI
          : Number.isFinite(msg.facing)
            ? msg.facing
            : 0;
        slot.anim = ALLOWED_ANIMS.has(msg.anim) ? msg.anim : 'idle';
        slot.stamina = clamp(msg.stamina, 0, 1);
      } else if (msg.type === 'action') {
        handleAction(room, slot, msg);
      } else if (msg.type === 'leave') {
        slot.client = null;
        slot.botEnabled = false;
        slot.name = slot.defaultName;
        slot.appearance = undefined;
        ensureHost(room);
        room.slotsDirty = true;
        socketMeta.delete(ws);
        if (humanCount(room) === 0) {
          room.emptySinceMs = Date.now();
        }
      }
    });

    ws.on('close', () => {
      const meta = socketMeta.get(ws);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      const slot = room?.slots.find((s) => s.slotId === meta.slotId);
      if (slot && slot.client === ws) {
        slot.client = null;
        slot.botEnabled = false;
        slot.name = slot.defaultName;
        slot.appearance = undefined;
        if (room) {
          ensureHost(room);
          room.slotsDirty = true;
        }
      }
      if (room && humanCount(room) === 0) {
        room.emptySinceMs = Date.now();
      }
    });
  });

  // Authoritative 60Hz simulation & ~28Hz broadcast ticker
  let lastTickMs = Date.now();
  setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.05, Math.max(0.005, (now - lastTickMs) / 1000));
    lastTickMs = now;

    for (const [code, room] of rooms.entries()) {
      const hc = humanCount(room);
      if (hc === 0) {
        if (room.emptySinceMs && now - room.emptySinceMs > 30000) {
          rooms.delete(code);
        }
        continue;
      }
      try {
        stepRoom(room, dt);
      } catch (err) {
        console.error(`Room ${code} step error:`, err);
        continue;
      }
      const sendInterval = room.phase === 'lobby' ? 160 : 40; // ~25Hz active play, ~6Hz lobby
      if (now - room.lastBroadcastMs >= sendInterval) {
        room.lastBroadcastMs = now;
        const includeSlots = room.phase === 'lobby' || room.slotsDirty;
        room.slotsDirty = false;
        broadcastRoom(room, {
          type: 'state',
          tick: room.tick,
          phase: room.phase,
          clockSec: r1(room.clockSec),
          homeScore: room.homeScore,
          awayScore: room.awayScore,
          bannerText: room.bannerText,
          lastGoalTeam: room.lastGoalTeam,
          lastGoalScorer: room.lastGoalScorer,
          hostSlotId: room.hostSlotId,
          settings: room.settings,
          ball: {
            x: r2(room.ball.x),
            y: r2(room.ball.y),
            z: r2(room.ball.z),
            vx: r1(room.ball.vx),
            vy: r1(room.ball.vy),
            vz: r1(room.ball.vz),
            ox: r1(room.ball.ox),
            oy: r1(room.ball.oy),
            oz: r1(room.ball.oz),
            ownerSlotId: room.ball.ownerSlotId,
          },
          players: room.slots
            .filter((s) => includeSlots || isSlotActive(room, s))
            .map((s) => ({
              slotId: s.slotId,
              x: r2(s.x),
              z: r2(s.z),
              vx: r1(s.vx),
              vz: r1(s.vz),
              facing: r2(s.facing),
              anim: s.anim,
              stamina: r2(s.stamina),
              callingPass: s.callPassTimer > 0,
              diveHeight: s.diveHeight,
              stunned: s.stunTimer > 0,
            })),
          slots: includeSlots ? buildSlotsInfo(room) : [],
        });
      }
    }
  }, 16);

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Saha Pro server listening on http://localhost:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

startServer();
