import React from 'react';
import {
  Camera,
  Eye,
  Home,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  RotateCcw,
  Sun,
} from 'lucide-react';
import { HudSnapshot } from '../game/types';

interface PauseModalProps {
  hud: HudSnapshot;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onResume: () => void;
  onToggleCamera: () => void;
  onToggleTime: () => void;
  onRestart: () => void;
  onMenu: () => void;
}

export const PauseModal: React.FC<PauseModalProps> = ({
  hud,
  isFullscreen,
  onToggleFullscreen,
  onResume,
  onToggleCamera,
  onToggleTime,
  onRestart,
  onMenu,
}) => {
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-3"
      style={{ backgroundColor: 'rgba(6,12,9,0.76)' }}
    >
      <div
        className="w-full max-w-[300px] rounded-lg border border-white/15 p-4"
        style={{ backgroundColor: 'rgba(13,23,19,0.96)' }}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-2xl font-extrabold text-white">DURAKLAT</h2>
          <span className="font-mono-num text-sm font-bold text-white/80">
            {hud.homeScore}–{hud.awayScore}
          </span>
        </div>

        <div className="mt-3 flex flex-col gap-2">
          <button
            type="button"
            onClick={onResume}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-emerald-500 font-display text-base font-extrabold text-slate-950 hover:bg-emerald-400"
          >
            <Play className="h-4 w-4 fill-current" />
            DEVAM
          </button>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={onToggleCamera}
              className="flex h-10 items-center justify-center rounded border border-white/15 bg-white/5 text-white hover:bg-white/10"
              aria-label="Kamera"
              title="Kamera"
            >
              {hud.cameraMode === 'third' ? (
                <Camera className="h-4 w-4 text-emerald-400" />
              ) : (
                <Eye className="h-4 w-4 text-sky-300" />
              )}
            </button>
            <button
              type="button"
              onClick={onToggleTime}
              className="flex h-10 items-center justify-center rounded border border-white/15 bg-white/5 text-white hover:bg-white/10"
              aria-label="Zaman"
              title="Zaman"
            >
              {hud.timeOfDay === 'day' ? (
                <Moon className="h-4 w-4 text-sky-300" />
              ) : (
                <Sun className="h-4 w-4 text-amber-300" />
              )}
            </button>
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="flex h-10 items-center justify-center rounded border border-white/15 bg-white/5 text-white hover:bg-white/10"
              aria-label="Tam Ekran"
              title="Tam Ekran"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4 text-amber-300" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onRestart}
              className="flex h-10 items-center justify-center gap-1.5 rounded border border-white/15 bg-white/5 text-xs font-bold text-white hover:bg-white/10"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Sıfırla
            </button>
            <button
              type="button"
              onClick={onMenu}
              className="flex h-10 items-center justify-center gap-1.5 rounded border border-white/15 bg-white/5 text-xs font-bold text-white/85 hover:bg-white/10"
            >
              <Home className="h-3.5 w-3.5" />
              Menü
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface MatchEndModalProps {
  hud: HudSnapshot;
  onRematch: () => void;
  onMenu: () => void;
}

export const MatchEndModal: React.FC<MatchEndModalProps> = ({ hud, onRematch, onMenu }) => {
  const resultLabel =
    hud.homeScore > hud.awayScore
      ? 'GALİBİYET'
      : hud.homeScore < hud.awayScore
        ? 'MAĞLUBİYET'
        : 'BERABERE';

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-3"
      style={{ backgroundColor: 'rgba(6,12,9,0.8)' }}
    >
      <div
        className="w-full max-w-[320px] rounded-lg border border-white/15 p-4"
        style={{ backgroundColor: 'rgba(13,23,19,0.96)' }}
      >
        <div className="text-center">
          <h2 className="font-display text-3xl font-extrabold text-emerald-400">{resultLabel}</h2>
          <div className="mt-2 flex items-center justify-center gap-5">
            <div>
              <div className="text-[10px] font-bold text-blue-400">MAVİ</div>
              <div className="font-mono-num text-4xl font-bold text-white">{hud.homeScore}</div>
            </div>
            <div className="font-display text-xl text-white/30">–</div>
            <div>
              <div className="text-[10px] font-bold text-red-400">KIRM</div>
              <div className="font-mono-num text-4xl font-bold text-white">{hud.awayScore}</div>
            </div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-1 border-y border-white/10 py-2.5 text-center">
          <div>
            <div className="font-mono-num text-base font-bold text-white">%{hud.possessionPctHome}</div>
            <div className="text-[10px] text-white/55">TOP</div>
          </div>
          <div>
            <div className="font-mono-num text-base font-bold text-white">{hud.shotsHome}</div>
            <div className="text-[10px] text-white/55">ŞUT</div>
          </div>
          <div>
            <div className="font-mono-num text-base font-bold text-white">{hud.passesHome}</div>
            <div className="text-[10px] text-white/55">PAS</div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onRematch}
            className="flex h-11 items-center justify-center gap-1.5 rounded-md bg-emerald-500 font-display text-base font-extrabold text-slate-950 hover:bg-emerald-400"
          >
            <RotateCcw className="h-4 w-4" />
            TEKRAR
          </button>
          <button
            type="button"
            onClick={onMenu}
            className="flex h-11 items-center justify-center gap-1.5 rounded-md border border-white/15 bg-white/5 font-display text-base font-bold text-white hover:bg-white/10"
          >
            <Home className="h-4 w-4" />
            MENÜ
          </button>
        </div>
      </div>
    </div>
  );
};
