import React from 'react';
import {
  Camera,
  Eye,
  LogOut,
  Maximize2,
  Minimize2,
  Pause,
  RotateCcw,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { HudSnapshot, PlayerRole } from '../game/types';

interface HudProps {
  hud: HudSnapshot;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onToggleCamera: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onResetPractice?: () => void;
  onLeaveOnline?: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function roleLabel(role: PlayerRole): string {
  if (role === 'GK') return 'KL';
  if (role === 'DF') return 'DF';
  if (role === 'MF') return 'OS';
  return 'FV';
}

export const Hud: React.FC<HudProps> = ({
  hud,
  isFullscreen,
  onToggleFullscreen,
  onToggleCamera,
  onTogglePause,
  onToggleMute,
  onResetPractice,
  onLeaveOnline,
}) => {
  const powerColor =
    hud.powerKind === 'lob'
      ? '#c084fc'
      : hud.powerKind === 'pass' || hud.powerKind === 'through'
        ? '#34d399'
        : hud.powerCharge > 0.78
          ? '#ef4444'
          : '#facc15';

  const powerLabel =
    hud.powerKind === 'lob'
      ? 'AŞIRTMA'
      : hud.powerKind === 'pass'
        ? 'PAS'
        : hud.powerKind === 'through'
          ? 'ARA PAS'
          : 'ŞUT';

  const qualityColor =
    hud.finesseQualityLabel === 'Mükemmel'
      ? 'text-emerald-300'
      : hud.finesseQualityLabel.startsWith('İyi')
        ? 'text-amber-300'
        : 'text-red-400';

  const iconBtnCls =
    'flex h-7 w-7 sm:h-9 sm:w-9 items-center justify-center rounded-md border border-white/15 text-white hover:bg-white/15 shrink-0';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between">
      {/* COMPACT TOP BAR */}
      <div className="flex items-start justify-between px-2 sm:px-3 pt-safe pl-safe pr-safe">
        <div
          className="flex h-7 sm:h-9 items-center overflow-hidden rounded-md border border-white/15"
          style={{ backgroundColor: 'rgba(10,16,20,0.78)' }}
        >
          {hud.mode === 'practice' ? (
            <div className="flex items-center gap-1.5 px-2 text-xs font-bold">
              <span className="font-mono-num text-emerald-400">{hud.homeScore}</span>
              <span className="text-white/50">GOL</span>
            </div>
          ) : (
            <>
              <div className="flex h-full items-center gap-1 bg-blue-800/90 px-1.5 sm:px-2">
                <span className="font-mono-num text-xs sm:text-sm font-bold text-white">{hud.homeScore}</span>
              </div>
              <div className="px-1.5 sm:px-2 text-center">
                <span className="font-mono-num text-[10px] sm:text-[11px] font-bold text-white/95">
                  {formatClock(hud.clockSec)}
                </span>
              </div>
              <div className="flex h-full items-center gap-1 bg-rose-800/90 px-1.5 sm:px-2">
                <span className="font-mono-num text-xs sm:text-sm font-bold text-white">{hud.awayScore}</span>
              </div>
              {hud.isMultiplayer && (
                <div className="flex h-full items-center gap-1 border-l border-white/15 px-1.5 text-[10px] font-mono-num text-emerald-300">
                  <Users className="h-2.5 w-2.5 sm:h-3 sm:w-3 shrink-0" />
                  <span>{hud.onlineCount}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleCamera}
            className={iconBtnCls}
            style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
            aria-label="Kamera"
            title={hud.cameraMode === 'third' ? '1. Şahıs' : '3. Şahıs'}
          >
            {hud.cameraMode === 'third' ? (
              <Camera className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-sky-300" />
            )}
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            className={iconBtnCls}
            style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
            aria-label="Tam Ekran"
            title="Tam Ekran"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-amber-300" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            )}
          </button>

          {hud.mode === 'practice' && onResetPractice && (
            <button
              type="button"
              onClick={onResetPractice}
              className={iconBtnCls}
              style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
              aria-label="Sıfırla"
            >
              <RotateCcw className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleMute}
            className={iconBtnCls}
            style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
            aria-label={hud.muted ? 'Sesi Aç' : 'Sesi Kapat'}
          >
            {hud.muted ? (
              <VolumeX className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-red-400" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            )}
          </button>

          {hud.isMultiplayer && onLeaveOnline ? (
            <button
              type="button"
              onClick={onLeaveOnline}
              className={iconBtnCls}
              style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
              aria-label="Ayrıl"
            >
              <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-red-300" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onTogglePause}
              className={iconBtnCls}
              style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
              aria-label="Duraklat"
            >
              <Pause className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
          )}
        </div>
      </div>

      {/* CENTER BANNER */}
      {hud.bannerText && (
        <div className="flex flex-col items-center justify-center px-3">
          <div
            className="rounded-lg border border-white/20 px-5 py-2 text-center"
            style={{
              backgroundColor:
                hud.phase === 'goal'
                  ? hud.lastGoalTeam === 'home'
                    ? 'rgba(29,78,216,0.92)'
                    : 'rgba(220,38,38,0.92)'
                  : 'rgba(10,18,15,0.85)',
            }}
          >
            <div className="font-display text-3xl sm:text-5xl font-extrabold tracking-wider text-white">
              {hud.bannerText}
            </div>
            {hud.phase === 'goal' && hud.lastGoalScorer && (
              <div className="mt-0.5 text-xs font-semibold text-white/90">
                {hud.lastGoalScorer} · {hud.lastGoalInfo}
              </div>
            )}
          </div>
        </div>
      )}

      {/* BOTTOM CENTER */}
      <div className="flex flex-col items-center gap-1 pb-safe px-2">
        {hud.callingForPass && (
          <div
            className="rounded border border-amber-300/60 px-2 py-0.5 font-display text-[11px] font-bold tracking-wider text-amber-300"
            style={{ backgroundColor: 'rgba(10,18,15,0.85)' }}
          >
            PAS İSTE
          </div>
        )}

        {/* TIMED RED-YELLOW-GREEN-RED GAUGE (PLASE & 2s UZAKTAN ŞUT) */}
        {hud.powerKind === 'finesse' || hud.powerKind === 'power' ? (
          <div className="flex w-48 sm:w-56 flex-col items-center gap-0.5">
            <div className="flex w-full items-center justify-between px-0.5 font-display text-[11px] font-bold tracking-wider">
              <span className={hud.powerKind === 'power' ? 'text-amber-300' : 'text-sky-300'}>
                {hud.powerKind === 'power' ? 'UZAKTAN ŞUT' : 'PLASE'}
              </span>
              {hud.finesseQualityLabel && (
                <span className={qualityColor}>{hud.finesseQualityLabel}</span>
              )}
            </div>
            <div className="relative h-3 w-full overflow-hidden rounded-full border border-white/60 bg-black/80">
              <div
                className="h-full w-full"
                style={{
                  background:
                    'linear-gradient(90deg, #dc2626 0%, #ef4444 33%, #facc15 34%, #facc15 53%, #22c55e 54%, #4ade80 69%, #22c55e 84%, #facc15 85%, #facc15 93%, #dc2626 94%, #b91c1c 100%)',
                }}
              />
              <div className="absolute top-0 bottom-0 w-px bg-white/80" style={{ left: '54%' }} />
              <div className="absolute top-0 bottom-0 w-px bg-white/80" style={{ left: '84%' }} />
              <div
                className="absolute -top-0.5 -bottom-0.5 w-1.5 -translate-x-1/2 rounded-sm bg-white"
                style={{ left: `${Math.round(hud.finesseTimingPos * 100)}%` }}
              />
            </div>
            {hud.powerKind === 'power' && (
              <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full border border-amber-300/40 bg-black/75">
                <div
                  className="h-full bg-amber-400"
                  style={{ width: `${Math.round(hud.powerShotWindup * 100)}%` }}
                />
              </div>
            )}
          </div>
        ) : (
          hud.powerCharge > 0.01 && (
            <div className="flex w-36 sm:w-44 flex-col items-center gap-0.5">
              <div className="font-display text-[10px] font-bold tracking-wider text-white">
                {powerLabel}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full border border-white/30 bg-black/75">
                <div
                  className="h-full"
                  style={{
                    width: `${Math.round(hud.powerCharge * 100)}%`,
                    backgroundColor: powerColor,
                  }}
                />
              </div>
            </div>
          )
        )}

        {/* Active Player Compact Chip */}
        <div
          className="flex items-center gap-1.5 rounded border border-white/15 px-2 py-0.5"
          style={{ backgroundColor: 'rgba(10,18,15,0.75)' }}
        >
          <span className="font-mono-num text-[10px] font-bold text-amber-300">
            {roleLabel(hud.controlledRole)}
          </span>
          <span className="font-mono-num text-[10px] font-bold text-emerald-400">
            #{hud.controlledNumber}
          </span>
          <div className="h-1.5 w-12 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.round(hud.stamina * 100)}%`,
                backgroundColor:
                  hud.stamina > 0.45 ? '#34d399' : hud.stamina > 0.2 ? '#facc15' : '#ef4444',
              }}
            />
          </div>
        </div>

        {/* Minimal Tactical Radar */}
        <div
          className="relative hidden md:block h-12 w-22 overflow-hidden rounded border border-white/20"
          style={{ backgroundColor: 'rgba(16,42,22,0.74)' }}
        >
          <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/25" />
          <div className="absolute top-1/2 left-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25" />

          {hud.radarPlayers.map((rp, i) => {
            const leftPct = (rp.z * 0.5 + 0.5) * 92 + 4;
            const topPct = (rp.x * 0.5 + 0.5) * 86 + 7;
            return (
              <div
                key={i}
                className="absolute rounded-full"
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: rp.controlled ? 6 : 4,
                  height: rp.controlled ? 6 : 4,
                  transform: 'translate(-50%, -50%)',
                  backgroundColor: rp.team === 'home' ? '#3b82f6' : '#ef4444',
                  border: rp.callingPass
                    ? '1.5px solid #f59e0b'
                    : rp.controlled
                      ? '1.5px solid #fde047'
                      : '1px solid rgba(255,255,255,0.65)',
                }}
              />
            );
          })}
          <div
            className="absolute h-1.5 w-1.5 rounded-full bg-white"
            style={{
              left: `${(hud.radarBall.z * 0.5 + 0.5) * 92 + 4}%`,
              top: `${(hud.radarBall.x * 0.5 + 0.5) * 86 + 7}%`,
              transform: 'translate(-50%, -50%)',
            }}
          />
        </div>
      </div>
    </div>
  );
};
