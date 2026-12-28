import React, { useRef, useState } from 'react';
import {
  ArrowUpRight,
  Footprints,
  Hand,
  Megaphone,
  Send,
  Shield,
  Sparkles,
  Target,
  Zap,
} from 'lucide-react';
import { FootballGameEngine } from '../game/engine';
import { DiveHeight, HudSnapshot, ShotModifier } from '../game/types';

interface TouchControlsProps {
  engineRef: React.MutableRefObject<FootballGameEngine | null>;
  hud: HudSnapshot;
}

const JOY_RADIUS = 46;
const DIVE_RADIUS = 48;

function safeCapture(el: Element, pointerId: number) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // ignore InvalidStateError on cancelled/expired mobile pointers
  }
}

interface DiveTarget {
  side: 'left' | 'right';
  height: DiveHeight;
  label: string;
}

function getDiveTarget(kx: number, ky: number): DiveTarget | null {
  const dist = Math.hypot(kx, ky);
  if (dist < 13) return null;
  const normX = kx / DIVE_RADIUS;
  const normY = -ky / DIVE_RADIUS; // screen up = +1, down = -1
  const side: 'left' | 'right' = normX >= 0 ? 'right' : 'left';
  const height: DiveHeight = normY > 0.35 ? 'high' : normY < -0.35 ? 'low' : 'mid';
  const sideLabel = side === 'right' ? 'SAĞ' : 'SOL';
  const heightLabel = height === 'high' ? 'ÜST' : height === 'low' ? 'ALT' : 'ORTA';
  return { side, height, label: `${sideLabel} ${heightLabel}` };
}

export const TouchControls: React.FC<TouchControlsProps> = ({ engineRef, hud }) => {
  const isGK = hud.controlledRole === 'GK';
  const attacking = hud.iHaveBall || hud.homePossession || hud.mode === 'practice';
  const showCallPass = !isGK && !hud.iHaveBall;

  // Left virtual analog movement joystick
  const joyPointerId = useRef<number | null>(null);
  const joyOrigin = useRef({ x: 0, y: 0 });
  const [joyActive, setJoyActive] = useState(false);
  const [joyBase, setJoyBase] = useState({ x: 0, y: 0 });
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });

  // Right GK 6-direction release-to-dive joystick
  const divePointerId = useRef<number | null>(null);
  const diveOrigin = useRef({ x: 0, y: 0 });
  const diveTargetRef = useRef<DiveTarget | null>(null);
  const [diveActive, setDiveActive] = useState(false);
  const [diveKnob, setDiveKnob] = useState({ x: 0, y: 0 });
  const [diveLabel, setDiveLabel] = useState<string>('');

  // Shoot swipe gesture (Up = Lob, Down = Finesse timing, Right = 2s Power Long Shot)
  const shootPointerId = useRef<number | null>(null);
  const shootOrigin = useRef({ x: 0, y: 0 });
  const [shootMod, setShootMod] = useState<ShotModifier>('normal');
  const [shootPressed, setShootPressed] = useState(false);

  const [finessePressed, setFinessePressed] = useState(false);

  // Pass swipe gesture (Up = Lofted)
  const passPointerId = useRef<number | null>(null);
  const passOrigin = useRef({ x: 0, y: 0 });
  const [passLoft, setPassLoft] = useState(false);
  const [passPressed, setPassPressed] = useState(false);

  const [throughPressed, setThroughPressed] = useState(false);
  const [sprintPressed, setSprintPressed] = useState(false);
  const [pressPressed, setPressPressed] = useState(false);

  // Camera drag look zone
  const lookPointerId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });

  const handleJoyDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== null) return;
    e.stopPropagation();
    safeCapture(e.currentTarget, e.pointerId);
    joyPointerId.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    joyOrigin.current = { x: e.clientX, y: e.clientY };
    setJoyBase({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    setJoyKnob({ x: 0, y: 0 });
    setJoyActive(true);
  };

  const handleJoyMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    const dx = e.clientX - joyOrigin.current.x;
    const dy = e.clientY - joyOrigin.current.y;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(JOY_RADIUS, dist);
    const angle = Math.atan2(dy, dx);
    const kx = Math.cos(angle) * clamped;
    const ky = Math.sin(angle) * clamped;
    setJoyKnob({ x: kx, y: ky });

    const eng = engineRef.current;
    if (eng) {
      eng.input.moveX = kx / JOY_RADIUS;
      eng.input.moveY = -ky / JOY_RADIUS;
      if (dist > JOY_RADIUS * 1.18 && !sprintPressed) eng.input.sprint = true;
      else if (!sprintPressed) eng.input.sprint = false;
    }
  };

  const handleJoyUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    joyPointerId.current = null;
    setJoyActive(false);
    setJoyKnob({ x: 0, y: 0 });
    const eng = engineRef.current;
    if (eng) {
      eng.input.moveX = 0;
      eng.input.moveY = 0;
      if (!sprintPressed) eng.input.sprint = false;
    }
  };

  // --- GK 6-Direction Release-to-Dive Joystick ---
  const handleDiveDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (divePointerId.current !== null) return;
    e.stopPropagation();
    safeCapture(e.currentTarget, e.pointerId);
    divePointerId.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    diveOrigin.current = { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
    const dx = e.clientX - diveOrigin.current.x;
    const dy = e.clientY - diveOrigin.current.y;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(DIVE_RADIUS, dist);
    const angle = Math.atan2(dy, dx);
    const kx = dist > 0.5 ? Math.cos(angle) * clamped : 0;
    const ky = dist > 0.5 ? Math.sin(angle) * clamped : 0;
    const tgt = getDiveTarget(kx, ky);
    diveTargetRef.current = tgt;
    setDiveKnob({ x: kx, y: ky });
    setDiveLabel(tgt?.label || '');
    setDiveActive(true);
  };

  const handleDiveMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (divePointerId.current !== e.pointerId) return;
    const dx = e.clientX - diveOrigin.current.x;
    const dy = e.clientY - diveOrigin.current.y;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(DIVE_RADIUS, dist);
    const angle = Math.atan2(dy, dx);
    const kx = dist > 0.5 ? Math.cos(angle) * clamped : 0;
    const ky = dist > 0.5 ? Math.sin(angle) * clamped : 0;
    const tgt = getDiveTarget(kx, ky);
    diveTargetRef.current = tgt;
    setDiveKnob({ x: kx, y: ky });
    setDiveLabel(tgt?.label || '');
  };

  const handleDiveUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (divePointerId.current !== e.pointerId) return;
    divePointerId.current = null;
    const tgt = diveTargetRef.current;
    diveTargetRef.current = null;
    setDiveActive(false);
    setDiveKnob({ x: 0, y: 0 });
    setDiveLabel('');
    if (tgt) engineRef.current?.triggerGkDive(tgt.side, tgt.height);
  };

  const handleShootDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    safeCapture(e.currentTarget, e.pointerId);
    shootPointerId.current = e.pointerId;
    shootOrigin.current = { x: e.clientX, y: e.clientY };
    setShootPressed(true);
    setShootMod('normal');
    const eng = engineRef.current;
    if (eng) {
      eng.input.shootHeld = true;
      eng.input.shootModifier = 'normal';
    }
  };

  const handleShootMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (shootPointerId.current !== e.pointerId) return;
    const dx = e.clientX - shootOrigin.current.x;
    const dy = e.clientY - shootOrigin.current.y;
    const mod: ShotModifier =
      dx > 22 && Math.abs(dx) >= Math.abs(dy) * 0.85
        ? 'power'
        : dy < -24
          ? 'lob'
          : dy > 24
            ? 'finesse'
            : 'normal';
    if (mod !== shootMod) {
      setShootMod(mod);
      if (engineRef.current) engineRef.current.input.shootModifier = mod;
    }
  };

  const handleShootUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (shootPointerId.current !== e.pointerId) return;
    shootPointerId.current = null;
    setShootPressed(false);
    setShootMod('normal');
    if (engineRef.current) engineRef.current.input.shootHeld = false;
  };

  const handleFinesseDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    safeCapture(e.currentTarget, e.pointerId);
    setFinessePressed(true);
    if (engineRef.current) engineRef.current.input.finesseHeld = true;
  };

  const handleFinesseUp = () => {
    setFinessePressed(false);
    if (engineRef.current) engineRef.current.input.finesseHeld = false;
  };

  const handlePassDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (showCallPass) {
      engineRef.current?.requestCallForPass();
      setPassPressed(true);
      return;
    }
    safeCapture(e.currentTarget, e.pointerId);
    passPointerId.current = e.pointerId;
    passOrigin.current = { x: e.clientX, y: e.clientY };
    setPassPressed(true);
    setPassLoft(false);
    const eng = engineRef.current;
    if (eng) {
      eng.input.passHeld = true;
      eng.input.passLoft = false;
    }
  };

  const handlePassMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (passPointerId.current !== e.pointerId) return;
    const dy = e.clientY - passOrigin.current.y;
    const loft = dy < -24;
    if (loft !== passLoft) {
      setPassLoft(loft);
      if (engineRef.current) engineRef.current.input.passLoft = loft;
    }
  };

  const handlePassUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    setPassPressed(false);
    if (passPointerId.current !== e.pointerId) return;
    passPointerId.current = null;
    setPassLoft(false);
    if (engineRef.current) {
      engineRef.current.input.passHeld = false;
      engineRef.current.input.passLoft = false;
    }
  };

  const handleLookDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== null) return;
    lookPointerId.current = e.pointerId;
    lookLast.current = { x: e.clientX, y: e.clientY };
  };

  const handleLookMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== e.pointerId) return;
    const dx = e.clientX - lookLast.current.x;
    const dy = e.clientY - lookLast.current.y;
    lookLast.current = { x: e.clientX, y: e.clientY };
    engineRef.current?.addLookDelta(dx, dy);
  };

  const handleLookUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current === e.pointerId) lookPointerId.current = null;
  };

  const zoneCls = (lbl: string) =>
    `pointer-events-none absolute text-[8px] font-bold tracking-tight ${
      diveLabel === lbl ? 'text-sky-300' : 'text-white/45'
    }`;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-end">
      {/* Swipe-to-look upper zone */}
      <div
        className="pointer-events-auto absolute top-10 left-0 right-0 bottom-36 touch-none"
        onPointerDown={handleLookDown}
        onPointerMove={handleLookMove}
        onPointerUp={handleLookUp}
        onPointerCancel={handleLookUp}
      />

      <div className="flex items-end justify-between px-2 sm:px-5 pb-safe pl-safe pr-safe">
        {/* LEFT: Movement Joystick */}
        <div
          className="pointer-events-auto relative h-32 w-32 sm:h-40 sm:w-40 touch-none"
          onPointerDown={handleJoyDown}
          onPointerMove={handleJoyMove}
          onPointerUp={handleJoyUp}
          onPointerCancel={handleJoyUp}
          aria-label="Hareket"
        >
          <div
            className="absolute flex items-center justify-center rounded-full border-2"
            style={{
              width: JOY_RADIUS * 2,
              height: JOY_RADIUS * 2,
              left: joyActive ? joyBase.x - JOY_RADIUS : 14,
              top: joyActive ? joyBase.y - JOY_RADIUS : 28,
              borderColor: joyActive ? 'rgba(52,211,153,0.82)' : 'rgba(255,255,255,0.28)',
              backgroundColor: joyActive ? 'rgba(10,20,16,0.44)' : 'rgba(10,20,16,0.22)',
            }}
          >
            <div className="pointer-events-none absolute top-1.5 h-1.5 w-1.5 rounded-full bg-white/35" />
            <div className="pointer-events-none absolute bottom-1.5 h-1.5 w-1.5 rounded-full bg-white/35" />
            <div className="pointer-events-none absolute left-1.5 h-1.5 w-1.5 rounded-full bg-white/35" />
            <div className="pointer-events-none absolute right-1.5 h-1.5 w-1.5 rounded-full bg-white/35" />

            <div
              className="h-10 w-10 rounded-full border-2"
              style={{
                transform: `translate(${joyKnob.x}px, ${joyKnob.y}px)`,
                backgroundColor: joyActive ? 'rgba(52,211,153,0.9)' : 'rgba(255,255,255,0.42)',
                borderColor: 'rgba(255,255,255,0.88)',
              }}
            />
          </div>
        </div>

        {/* RIGHT: Clean Translucent Mobile Action Pad */}
        <div className="pointer-events-auto relative h-36 w-48 sm:h-48 sm:w-64 touch-none text-white">
          {/* KOŞU / Sprint */}
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              safeCapture(e.currentTarget, e.pointerId);
              setSprintPressed(true);
              if (engineRef.current) engineRef.current.input.sprint = true;
            }}
            onPointerUp={() => {
              setSprintPressed(false);
              if (engineRef.current) engineRef.current.input.sprint = false;
            }}
            onPointerCancel={() => {
              setSprintPressed(false);
              if (engineRef.current) engineRef.current.input.sprint = false;
            }}
            className="absolute right-0 top-0 flex h-11 w-11 sm:h-13 sm:w-13 flex-col items-center justify-center rounded-full border font-display text-[9px] sm:text-[10px] font-bold"
            style={{
              backgroundColor:
                sprintPressed || hud.sprinting ? 'rgba(250,204,21,0.88)' : 'rgba(10,16,20,0.48)',
              borderColor: sprintPressed || hud.sprinting ? '#fef08a' : 'rgba(255,255,255,0.28)',
              color: sprintPressed || hud.sprinting ? '#0f172a' : '#f8fafc',
            }}
          >
            <Zap className="h-3.5 w-3.5" />
            <span className="leading-none">KOŞU</span>
          </button>

          {isGK ? (
            <>
              {/* GK ACTION: YAKALA/ÇIK or DEGAJ */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (hud.iHaveBall) engineRef.current?.triggerGkPunt();
                  else engineRef.current?.triggerGkRush();
                }}
                className="absolute left-0 bottom-4 flex h-14 w-14 sm:h-16 sm:w-16 flex-col items-center justify-center rounded-full border-2 font-display text-[11px] font-extrabold"
                style={{
                  backgroundColor: hud.iHaveBall ? 'rgba(234,179,8,0.9)' : 'rgba(16,185,129,0.8)',
                  borderColor: '#ffffff',
                  color: hud.iHaveBall ? '#0f172a' : '#f8fafc',
                }}
              >
                <Hand className="h-4 w-4" />
                <span className="leading-none mt-0.5">{hud.iHaveBall ? 'DEGAJ' : 'ÇIK'}</span>
              </button>

              {/* RIGHT-SIDE 6-DIRECTION RELEASE-TO-DIVE JOYSTICK */}
              <div
                className="absolute right-2 bottom-0 flex h-32 w-32 items-center justify-center touch-none"
                onPointerDown={handleDiveDown}
                onPointerMove={handleDiveMove}
                onPointerUp={handleDiveUp}
                onPointerCancel={handleDiveUp}
                aria-label="Atla"
              >
                {diveActive && diveLabel && (
                  <div
                    className="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded border border-sky-300/80 px-2 py-0.5 font-display text-[11px] font-bold text-sky-200"
                    style={{ backgroundColor: 'rgba(8,22,36,0.92)' }}
                  >
                    {diveLabel}
                  </div>
                )}

                <div
                  className="relative flex items-center justify-center rounded-full border-2"
                  style={{
                    width: DIVE_RADIUS * 2,
                    height: DIVE_RADIUS * 2,
                    borderColor: diveActive ? 'rgba(56,189,248,0.92)' : 'rgba(56,189,248,0.5)',
                    backgroundColor: diveActive ? 'rgba(8,32,52,0.68)' : 'rgba(10,22,30,0.44)',
                  }}
                >
                  <span className={`${zoneCls('SOL ÜST')} -top-0.5 left-1 -translate-y-full`}>↖</span>
                  <span className={`${zoneCls('SAĞ ÜST')} -top-0.5 right-1 -translate-y-full`}>↗</span>
                  <span className={`${zoneCls('SOL ORTA')} left-0.5 top-1/2 -translate-y-1/2 -translate-x-full pr-1`}>←</span>
                  <span className={`${zoneCls('SAĞ ORTA')} right-0.5 top-1/2 -translate-y-1/2 translate-x-full pl-1`}>→</span>
                  <span className={`${zoneCls('SOL ALT')} -bottom-0.5 left-1 translate-y-full`}>↙</span>
                  <span className={`${zoneCls('SAĞ ALT')} -bottom-0.5 right-1 translate-y-full`}>↘</span>

                  <div className="pointer-events-none absolute top-2 bottom-2 left-1/2 w-px bg-sky-300/20" />
                  <div className="pointer-events-none absolute left-2 right-2 top-[32%] h-px bg-sky-300/20" />
                  <div className="pointer-events-none absolute left-2 right-2 bottom-[32%] h-px bg-sky-300/20" />

                  <div
                    className="flex h-10 w-10 items-center justify-center rounded-full border-2"
                    style={{
                      transform: `translate(${diveKnob.x}px, ${diveKnob.y}px)`,
                      backgroundColor: diveActive ? 'rgba(14,165,233,0.92)' : 'rgba(2,132,199,0.75)',
                      borderColor: diveActive ? '#ffffff' : '#bae6fd',
                    }}
                  >
                    <span className="font-display text-[9px] font-extrabold leading-none text-white">
                      {diveActive && diveLabel ? 'BIRAK' : 'ATLA'}
                    </span>
                  </div>
                </div>
              </div>
            </>
          ) : attacking ? (
            <>
              {/* Primary: ŞUT (Swipe → for 2s Power Shot, ↑ for Lob, ↓ for Plase) */}
              <button
                type="button"
                onPointerDown={handleShootDown}
                onPointerMove={handleShootMove}
                onPointerUp={handleShootUp}
                onPointerCancel={handleShootUp}
                className="absolute right-0 bottom-0 flex h-[64px] w-[64px] sm:h-[76px] sm:w-[76px] flex-col items-center justify-center rounded-full border-2 font-display text-xs sm:text-sm font-extrabold"
                style={{
                  backgroundColor:
                    hud.powerKind === 'power'
                      ? 'rgba(250,204,21,0.88)'
                      : shootPressed
                        ? shootMod === 'power'
                          ? 'rgba(250,204,21,0.88)'
                          : shootMod === 'finesse'
                            ? 'rgba(56,189,248,0.88)'
                            : shootMod === 'lob'
                              ? 'rgba(168,85,247,0.88)'
                              : 'rgba(255,255,255,0.90)'
                        : 'rgba(10,16,20,0.58)',
                  borderColor:
                    hud.powerKind === 'power' || shootMod === 'power'
                      ? '#fde047'
                      : shootPressed
                        ? '#ffffff'
                        : 'rgba(248,113,113,0.75)',
                  color:
                    shootPressed && shootMod === 'normal'
                      ? '#0f172a'
                      : '#f8fafc',
                }}
              >
                <Target className="h-4 w-4 sm:h-5 sm:w-5" />
                <span className="leading-none mt-0.5">
                  {hud.powerKind === 'power' || shootMod === 'power'
                    ? 'UZAK'
                    : shootMod === 'finesse'
                      ? 'PLASE'
                      : shootMod === 'lob'
                        ? 'AŞIRT'
                        : 'ŞUT'}
                </span>
              </button>

              {/* Timed PLASE */}
              <button
                type="button"
                onPointerDown={handleFinesseDown}
                onPointerUp={handleFinesseUp}
                onPointerCancel={handleFinesseUp}
                className="absolute right-[52px] top-0 flex h-11 w-11 sm:h-13 sm:w-13 flex-col items-center justify-center rounded-full border font-display text-[9px] sm:text-[10px] font-bold"
                style={{
                  backgroundColor: finessePressed ? 'rgba(56,189,248,0.88)' : 'rgba(10,16,20,0.48)',
                  borderColor: finessePressed ? '#ffffff' : 'rgba(125,211,252,0.45)',
                  color: finessePressed ? '#061836' : '#f8fafc',
                }}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="leading-none mt-0.5">PLASE</span>
              </button>

              {/* PAS or PAS İSTE */}
              <button
                type="button"
                onPointerDown={handlePassDown}
                onPointerMove={handlePassMove}
                onPointerUp={handlePassUp}
                onPointerCancel={handlePassUp}
                className="absolute right-[72px] bottom-0.5 flex h-13 w-13 sm:h-15 sm:w-15 flex-col items-center justify-center rounded-full border font-display text-[10px] sm:text-[11px] font-bold"
                style={{
                  backgroundColor: showCallPass
                    ? hud.callingForPass
                      ? 'rgba(250,204,21,0.88)'
                      : 'rgba(10,16,20,0.52)'
                    : passPressed
                      ? 'rgba(52,211,153,0.9)'
                      : 'rgba(10,16,20,0.52)',
                  borderColor:
                    passPressed || hud.callingForPass
                      ? '#fde047'
                      : 'rgba(110,231,183,0.55)',
                  color: passPressed || (showCallPass && hud.callingForPass) ? '#052414' : '#f8fafc',
                }}
              >
                {showCallPass ? (
                  <>
                    <Megaphone className="h-4 w-4" />
                    <span className="leading-none mt-0.5">İSTE</span>
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    <span className="leading-none mt-0.5">{passLoft ? 'HAVA' : 'PAS'}</span>
                  </>
                )}
              </button>

              {/* ARA PAS */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  safeCapture(e.currentTarget, e.pointerId);
                  setThroughPressed(true);
                  if (engineRef.current) engineRef.current.input.throughHeld = true;
                }}
                onPointerUp={() => {
                  setThroughPressed(false);
                  if (engineRef.current) engineRef.current.input.throughHeld = false;
                }}
                onPointerCancel={() => {
                  setThroughPressed(false);
                  if (engineRef.current) engineRef.current.input.throughHeld = false;
                }}
                className="absolute right-[116px] bottom-[52px] flex h-11 w-11 sm:h-13 sm:w-13 flex-col items-center justify-center rounded-full border font-display text-[9px] sm:text-[10px] font-bold"
                style={{
                  backgroundColor: throughPressed ? 'rgba(96,165,250,0.9)' : 'rgba(10,16,20,0.48)',
                  borderColor: throughPressed ? '#ffffff' : 'rgba(255,255,255,0.28)',
                }}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                <span className="leading-none">ARA</span>
              </button>

              {/* ÇALIM */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  engineRef.current?.triggerSkillMove();
                }}
                className="absolute right-[104px] top-1 flex h-10 w-10 sm:h-12 sm:w-12 flex-col items-center justify-center rounded-full border font-display text-[9px] font-bold"
                style={{
                  backgroundColor:
                    hud.skillCooldown > 0.05 ? 'rgba(10,16,20,0.28)' : 'rgba(10,16,20,0.48)',
                  borderColor:
                    hud.skillCooldown > 0.05 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.34)',
                  opacity: hud.skillCooldown > 0.05 ? 0.5 : 1,
                }}
              >
                <Footprints className="h-3.5 w-3.5" />
                <span className="leading-none">ÇALIM</span>
              </button>
            </>
          ) : (
            <>
              {/* DEFENDING: BASKI */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  safeCapture(e.currentTarget, e.pointerId);
                  setPressPressed(true);
                  engineRef.current?.triggerQuickTackleOrPress();
                  if (engineRef.current) engineRef.current.input.pressHeld = true;
                }}
                onPointerUp={() => {
                  setPressPressed(false);
                  if (engineRef.current) engineRef.current.input.pressHeld = false;
                }}
                onPointerCancel={() => {
                  setPressPressed(false);
                  if (engineRef.current) engineRef.current.input.pressHeld = false;
                }}
                className="absolute right-0 bottom-0 flex h-[64px] w-[64px] sm:h-[76px] sm:w-[76px] flex-col items-center justify-center rounded-full border-2 font-display text-xs font-extrabold"
                style={{
                  backgroundColor: pressPressed ? 'rgba(250,204,21,0.9)' : 'rgba(10,16,20,0.58)',
                  borderColor: pressPressed ? '#ffffff' : 'rgba(250,204,21,0.68)',
                  color: pressPressed ? '#0f172a' : '#f8fafc',
                }}
              >
                <Shield className="h-4 w-4 sm:h-5 sm:w-5" />
                <span className="leading-none mt-0.5">BASKI</span>
              </button>

              {/* DEFENDING: KAYMA */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  engineRef.current?.triggerSlideTackle();
                }}
                className="absolute right-[72px] bottom-0.5 flex h-13 w-13 sm:h-15 sm:w-15 flex-col items-center justify-center rounded-full border font-display text-[10px] font-bold"
                style={{
                  backgroundColor: 'rgba(10,16,20,0.52)',
                  borderColor: 'rgba(248,113,113,0.62)',
                }}
              >
                <Footprints className="h-4 w-4" />
                <span className="leading-none mt-0.5">KAYMA</span>
              </button>

              {/* Call for Pass */}
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  engineRef.current?.requestCallForPass();
                }}
                className="absolute right-[112px] bottom-[56px] flex h-11 w-11 sm:h-13 sm:w-13 flex-col items-center justify-center rounded-full border font-display text-[9px] sm:text-[10px] font-bold"
                style={{
                  backgroundColor: hud.callingForPass
                    ? 'rgba(250,204,21,0.88)'
                    : 'rgba(10,16,20,0.48)',
                  borderColor: hud.callingForPass ? '#fde047' : 'rgba(255,255,255,0.28)',
                  color: hud.callingForPass ? '#0f172a' : '#f8fafc',
                }}
              >
                <Megaphone className="h-3.5 w-3.5" />
                <span className="leading-none mt-0.5">İSTE</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
