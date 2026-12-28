import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  Copy,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  Plus,
  RotateCcw,
  Shield,
  Sun,
  Users,
  X,
} from 'lucide-react';
import {
  ACCESSORY_COLOR_PRESETS,
  ACCESSORY_OPTIONS,
  HAIR_COLOR_PRESETS,
  HAIR_STYLE_OPTIONS,
  PersistentStats,
  PlayerAppearance,
  PlayerRole,
  SKIN_COLOR_PRESETS,
  TeamId,
  TimeOfDay,
} from '../game/types';
import { MpRoomSettings, MpSlotInfo } from '../game/mpProtocol';
import type { ShowcasePose } from '../game/menuShowcase';

export interface OnlineLobbyState {
  connected: boolean;
  roomCode: string;
  mySlotId: string;
  isHost: boolean;
  myTeam: TeamId;
  myRole: PlayerRole;
  settings: MpRoomSettings;
  slots: MpSlotInfo[];
  error?: string;
}

interface TitleScreenProps {
  timeOfDay: TimeOfDay;
  appearance: PlayerAppearance;
  stats: PersistentStats;
  lobby: OnlineLobbyState;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onTimeChange: (t: TimeOfDay) => void;
  onAppearanceChange: (a: PlayerAppearance) => void;
  onCreateRoom: (playerName: string) => void;
  onJoinRoom: (roomCode: string, playerName: string, team: TeamId | 'auto', role: PlayerRole) => void;
  onAddBot: (team: TeamId, botType: 'outfield' | 'gk') => void;
  onRemoveBot: (slotId: string) => void;
  onStartOnlineMatch: () => void;
  onLeaveRoom: () => void;
  onShowcaseRotate: (dx: number) => void;
  onShowcaseReset: () => void;
  onShowcaseRolePreview: (role: PlayerRole) => void;
  onShowcasePose: (pose: ShowcasePose) => void;
}

const ROLE_OPTIONS: { id: PlayerRole; short: string; label: string }[] = [
  { id: 'FW', short: 'FV', label: 'Forvet' },
  { id: 'MF', short: 'OS', label: 'Orta Saha' },
  { id: 'DF', short: 'DF', label: 'Defans' },
  { id: 'GK', short: 'KL', label: 'Kaleci' },
];

const POSE_OPTIONS: { id: ShowcasePose; label: string }[] = [
  { id: 'idle', label: 'Dur' },
  { id: 'walk', label: 'Yürü' },
  { id: 'run', label: 'Koş' },
  { id: 'kick', label: 'Şut' },
  { id: 'dribble', label: 'Sür' },
];

function roleShort(r: PlayerRole): string {
  return ROLE_OPTIONS.find((o) => o.id === r)?.short ?? 'FV';
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  timeOfDay,
  appearance,
  stats,
  lobby,
  isFullscreen,
  onToggleFullscreen,
  onTimeChange,
  onAppearanceChange,
  onCreateRoom,
  onJoinRoom,
  onAddBot,
  onRemoveBot,
  onStartOnlineMatch,
  onLeaveRoom,
  onShowcaseRotate,
  onShowcaseReset,
  onShowcaseRolePreview,
  onShowcasePose,
}) => {
  const [panelView, setPanelView] = useState<'room' | 'style'>('room');
  const [roomStep, setRoomStep] = useState<'root' | 'join'>('root');
  const [playerName, setPlayerName] = useState('Oyuncu');
  const [joinCode, setJoinCode] = useState('');
  const [prefTeam, setPrefTeam] = useState<TeamId | 'auto'>('auto');
  const [joinRole, setJoinRole] = useState<PlayerRole>('FW');
  const [previewRole, setPreviewRole] = useState<PlayerRole>('FW');
  const [pose, setPose] = useState<ShowcasePose>('idle');
  const [copied, setCopied] = useState(false);
  const draggingRef = useRef(false);
  const lastXRef = useRef(0);

  const effectiveRole = lobby.connected ? lobby.myRole : previewRole;

  useEffect(() => {
    onShowcaseRolePreview(effectiveRole);
  }, [effectiveRole, onShowcaseRolePreview]);

  useEffect(() => {
    onShowcasePose(pose);
  }, [pose, onShowcasePose]);

  useEffect(() => {
    if (lobby.connected) {
      setPanelView('room');
      setRoomStep('root');
    }
  }, [lobby.connected]);

  const handleCopyCode = () => {
    if (!lobby.roomCode) return;
    try {
      void navigator.clipboard?.writeText(lobby.roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    lastXRef.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - lastXRef.current;
    lastXRef.current = e.clientX;
    onShowcaseRotate(dx);
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const greenBtn = (active: boolean) =>
    `flex h-8 items-center justify-center gap-1 rounded-lg border text-[11px] font-bold transition-colors whitespace-nowrap px-2 ${
      active
        ? 'border-emerald-300 bg-emerald-400 text-[#052414]'
        : 'border-white/15 bg-black/25 text-emerald-100 hover:bg-black/40'
    }`;

  const styleBtn = (active: boolean) =>
    `flex h-7 sm:h-8 items-center justify-center rounded-md border text-[11px] font-bold transition-colors whitespace-nowrap px-1.5 ${
      active
        ? 'border-sky-300 bg-sky-400 text-[#061836]'
        : 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
    }`;

  const renderTeamRosterCard = (team: TeamId, label: string, accentClass: string) => {
    const teamSlots = lobby.slots.filter((s) => s.team === team);
    const activeMembers = teamSlots.filter((s) => s.active);
    const teamCount = activeMembers.length;
    const hasGK = activeMembers.some((s) => s.role === 'GK');
    const freeOutfield = teamSlots.some((s) => s.role !== 'GK' && !s.active && s.isBot);
    const canAddOutfield = lobby.isHost && teamCount < 5 && freeOutfield;
    const canAddGK = lobby.isHost && teamCount < 5 && !hasGK;

    return (
      <div className="flex flex-col gap-1.5 rounded-xl border border-white/15 bg-black/25 p-2">
        <div className="flex items-center justify-between px-0.5">
          <span className={`font-display text-xs sm:text-sm font-extrabold tracking-wide ${accentClass}`}>
            {label}
          </span>
          <span className="font-mono-num text-[10px] font-bold text-white/75">
            {teamCount}/5
          </span>
        </div>

        <div className="flex flex-col gap-1">
          {activeMembers.length === 0 ? (
            <div className="py-2 text-center text-[10px] text-white/40">—</div>
          ) : (
            activeMembers.map((s) => (
              <div
                key={s.slotId}
                className={`flex items-center justify-between gap-1 rounded px-1.5 py-0.5 text-[11px] ${
                  s.isYou
                    ? 'bg-emerald-400/25 font-bold text-white'
                    : 'bg-white/5 text-emerald-50'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1">
                  {s.role === 'GK' ? (
                    <Shield className="h-2.5 w-2.5 shrink-0 text-amber-300" />
                  ) : s.isBot ? (
                    <Bot className="h-2.5 w-2.5 shrink-0 text-emerald-300" />
                  ) : null}
                  <span className="truncate">{s.name}</span>
                </span>
                {lobby.isHost && s.isBot && (
                  <button
                    type="button"
                    onClick={() => onRemoveBot(s.slotId)}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-rose-500/30 text-rose-100 hover:bg-rose-500/60"
                    aria-label={`${s.name} sil`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {lobby.isHost && (
          <div className="grid grid-cols-2 gap-1 pt-1 border-t border-white/10">
            <button
              type="button"
              disabled={!canAddOutfield}
              onClick={() => onAddBot(team, 'outfield')}
              className={`flex h-6 items-center justify-center gap-0.5 rounded text-[10px] font-bold transition-colors ${
                canAddOutfield
                  ? 'bg-emerald-400 text-[#052414] hover:bg-emerald-300'
                  : 'bg-white/5 text-white/30 cursor-not-allowed'
              }`}
            >
              <Plus className="h-2.5 w-2.5" />
              Bot
            </button>
            <button
              type="button"
              disabled={!canAddGK}
              onClick={() => onAddBot(team, 'gk')}
              className={`flex h-6 items-center justify-center gap-0.5 rounded text-[10px] font-bold transition-colors ${
                canAddGK
                  ? 'bg-amber-300 text-[#261802] hover:bg-amber-200'
                  : 'bg-white/5 text-white/30 cursor-not-allowed'
              }`}
            >
              <Plus className="h-2.5 w-2.5" />
              KL
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-30 flex h-[100dvh] w-full flex-col overflow-hidden pl-safe pr-safe pt-safe pb-safe">
      {/* Subtle cream-white atmospheric edge over left 3D stage */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 26% 45%, rgba(255,255,255,0.18) 0%, rgba(245,236,214,0.04) 48%, rgba(234,179,8,0) 72%)',
        }}
      />

      {/* Minimal Top Bar */}
      <header className="relative z-10 flex h-10 sm:h-11 shrink-0 items-center justify-between border-b border-white/10 bg-[#0b1f44] px-3 sm:px-5">
        <span className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-white whitespace-nowrap">
          Saha Pro
        </span>

        <div className="flex items-center gap-3 shrink-0">
          {stats.matchesPlayed > 0 && (
            <div className="hidden sm:flex items-center gap-2 font-mono-num text-[11px] text-slate-200">
              <span>{stats.wins}G</span>
              <span aria-hidden="true" className="text-white/30">·</span>
              <span className="text-amber-300">{stats.goalsScored} Gol</span>
            </div>
          )}
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-md border border-white/15 bg-white/10 text-white hover:bg-white/20"
            aria-label="Tam Ekran"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5 text-amber-300" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </header>

      {/* Main Split: Compact 3D Athlete + Zero-Scroll Clean Panel */}
      <main className="relative z-10 flex min-h-0 flex-1 flex-col md:flex-row overflow-hidden">
        {/* LEFT: Clean Interactive 3D Stage */}
        <section
          className="relative flex min-h-[140px] flex-[1] basis-[34%] md:basis-auto flex-col justify-end p-2.5 sm:p-5 cursor-grab active:cursor-grabbing touch-none select-none"
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          aria-label="Oyuncu"
        >
          <div className="pointer-events-none flex flex-col gap-1.5">
            <div className="flex items-end justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono-num text-[10px] sm:text-xs font-bold text-amber-900">
                  #{effectiveRole === 'GK' ? '01' : '10'} · {roleShort(effectiveRole)}
                </div>
                <h2 className="truncate font-display text-2xl sm:text-4xl font-extrabold leading-none tracking-tight text-stone-900">
                  {playerName || 'Oyuncu'}
                </h2>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onShowcaseReset();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                className="pointer-events-auto flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md border border-amber-600/40 bg-white/90 text-amber-900 hover:bg-amber-50"
                aria-label="Sıfırla"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>

            <div
              className="pointer-events-auto flex items-center gap-1"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {POSE_OPTIONS.map((po) => {
                const active = pose === po.id;
                return (
                  <button
                    key={po.id}
                    type="button"
                    onClick={() => setPose(po.id)}
                    className={`h-6 sm:h-7 rounded border px-2 text-[10px] sm:text-[11px] font-bold transition-colors whitespace-nowrap ${
                      active
                        ? 'border-amber-600 bg-amber-400 text-stone-900'
                        : 'border-amber-700/25 bg-white/85 text-amber-950 hover:bg-amber-50'
                    }`}
                  >
                    {po.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* RIGHT: Calm, Low-Text, Zero-Scroll Panel */}
        <aside
          className={`flex w-full md:w-[350px] lg:w-[410px] xl:w-[440px] shrink-0 flex-col border-t md:border-t-0 md:border-l overflow-hidden ${
            panelView === 'room'
              ? 'border-emerald-400/25 bg-gradient-to-b from-[#082c1b] to-[#0f4f30]'
              : 'border-sky-300/20 bg-gradient-to-b from-[#0a1d3f] to-[#112d60]'
          }`}
        >
          {/* Compact 2-Tab Switcher */}
          <div className="shrink-0 px-3 pt-2.5 sm:px-4 sm:pt-3">
            <div className="grid w-full grid-cols-2 gap-1 rounded-lg bg-black/25 p-1">
              <button
                type="button"
                onClick={() => setPanelView('room')}
                className={`h-8 rounded-md text-xs font-bold transition-colors whitespace-nowrap ${
                  panelView === 'room'
                    ? 'bg-emerald-400 text-[#052414]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                {lobby.connected ? 'Lobi' : 'Odalar'}
              </button>
              <button
                type="button"
                onClick={() => setPanelView('style')}
                className={`h-8 rounded-md text-xs font-bold transition-colors whitespace-nowrap ${
                  panelView === 'style'
                    ? 'bg-sky-400 text-[#061836]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                Görünüm
              </button>
            </div>
          </div>

          {/* Panel Body (Strictly NO Scroll on Mobile!) */}
          <div className="flex min-h-0 flex-1 flex-col justify-center px-3 py-2.5 sm:px-4 sm:py-3 overflow-hidden">
            {panelView === 'style' ? (
              <div className="flex flex-col gap-2">
                {/* Skin */}
                <div className="rounded-lg border border-white/10 bg-white/5 p-2">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-300">
                    Ten
                  </div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {SKIN_COLOR_PRESETS.map((hex) => {
                      const active = (appearance.skinColor || SKIN_COLOR_PRESETS[2]) === hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => onAppearanceChange({ ...appearance, skinColor: hex })}
                          className={`h-6 sm:h-7 rounded border ${
                            active ? 'border-white ring-2 ring-sky-300' : 'border-white/20'
                          }`}
                          style={{ backgroundColor: hex }}
                          aria-label={hex}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Hair */}
                <div className="rounded-lg border border-white/10 bg-white/5 p-2">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-300">
                    Saç
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {HAIR_STYLE_OPTIONS.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => onAppearanceChange({ ...appearance, hairStyle: h.id })}
                        className={styleBtn(appearance.hairStyle === h.id)}
                      >
                        {h.label}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1.5 grid grid-cols-8 gap-1">
                    {HAIR_COLOR_PRESETS.map((hex) => {
                      const active = appearance.hairColor === hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => onAppearanceChange({ ...appearance, hairColor: hex })}
                          className={`h-5 sm:h-6 rounded border ${
                            active ? 'border-white ring-2 ring-sky-300' : 'border-white/20'
                          }`}
                          style={{ backgroundColor: hex }}
                          aria-label={hex}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Hat & Jersey */}
                <div className="rounded-lg border border-white/10 bg-white/5 p-2">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-300">
                    Şapka
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {ACCESSORY_OPTIONS.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => onAppearanceChange({ ...appearance, accessory: acc.id })}
                        className={styleBtn(appearance.accessory === acc.id)}
                      >
                        {acc.label}
                      </button>
                    ))}
                  </div>
                  {appearance.accessory !== 'none' && (
                    <div className="mt-1.5 grid grid-cols-6 gap-1.5">
                      {ACCESSORY_COLOR_PRESETS.map((hex) => {
                        const active = appearance.accessoryColor === hex;
                        return (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => onAppearanceChange({ ...appearance, accessoryColor: hex })}
                            className={`h-5 sm:h-6 rounded border ${
                              active ? 'border-white ring-2 ring-sky-300' : 'border-white/20'
                            }`}
                            style={{ backgroundColor: hex }}
                            aria-label={hex}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewRole('FW')}
                    className={styleBtn(effectiveRole !== 'GK')}
                  >
                    Saha #10
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewRole('GK')}
                    className={styleBtn(effectiveRole === 'GK')}
                  >
                    Kaleci #01
                  </button>
                </div>
              </div>
            ) : lobby.connected ? (
              /* ---- CONNECTED LOBBY ---- */
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300/30 bg-black/30 px-3 py-1.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[10px] font-bold text-emerald-200/80">KOD</span>
                    <span className="font-mono-num text-xl font-extrabold tracking-widest text-white">
                      {lobby.roomCode}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="flex h-7 w-7 items-center justify-center rounded border border-white/15 bg-white/10 text-emerald-200 hover:bg-white/20"
                      aria-label="Kopyala"
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={onLeaveRoom}
                      className="flex h-7 w-7 items-center justify-center rounded border border-rose-300/30 bg-rose-500/20 text-rose-100 hover:bg-rose-500/35"
                      aria-label="Ayrıl"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {renderTeamRosterCard('home', 'Mavi', 'text-sky-300')}
                  {renderTeamRosterCard('away', 'Kırmızı', 'text-rose-300')}
                </div>

                {lobby.error && (
                  <div className="rounded bg-rose-500/25 px-2.5 py-1 text-[11px] font-bold text-rose-100">
                    {lobby.error}
                  </div>
                )}
              </div>
            ) : roomStep === 'root' ? (
              /* ---- ONLY "ODA KUR" & "ODAYA KATIL" ---- */
              <div className="flex flex-col items-center justify-center gap-2.5 py-2">
                <button
                  type="button"
                  onClick={() => onCreateRoom(playerName || 'Oyuncu')}
                  className="flex h-12 sm:h-14 w-full max-w-[300px] items-center justify-center gap-2 rounded-xl bg-emerald-400 font-display text-xl font-extrabold tracking-wide text-[#052414] hover:bg-emerald-300 active:scale-[0.98] transition-all"
                >
                  <Plus className="h-5 w-5 stroke-[3]" />
                  ODA KUR
                </button>

                <button
                  type="button"
                  onClick={() => setRoomStep('join')}
                  className="flex h-12 sm:h-14 w-full max-w-[300px] items-center justify-center gap-2 rounded-xl border border-emerald-300/40 bg-black/25 font-display text-xl font-extrabold tracking-wide text-white hover:bg-black/40 active:scale-[0.98] transition-all"
                >
                  <Users className="h-5 w-5" />
                  ODAYA KATIL
                </button>

                {lobby.error && (
                  <div className="rounded bg-rose-500/25 px-2.5 py-1 text-[11px] font-bold text-rose-100">
                    {lobby.error}
                  </div>
                )}
              </div>
            ) : (
              /* ---- COMPACT JOIN FORM ---- */
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setRoomStep('root')}
                  className="flex w-fit items-center gap-1 text-[11px] font-bold text-emerald-200 hover:text-white"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Geri
                </button>

                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    maxLength={8}
                    value={joinCode}
                    onChange={(e) =>
                      setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                    }
                    className="h-9 w-full rounded-lg border border-white/20 bg-black/30 px-2.5 font-mono-num text-xs font-extrabold tracking-widest text-white placeholder-white/40 outline-none focus:border-emerald-300"
                    placeholder="KOD"
                  />
                  <input
                    type="text"
                    maxLength={14}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    className="h-9 w-full rounded-lg border border-white/20 bg-black/30 px-2.5 text-xs font-bold text-white placeholder-white/40 outline-none focus:border-emerald-300"
                    placeholder="Ad"
                  />
                </div>

                <div className="grid grid-cols-4 gap-1">
                  {ROLE_OPTIONS.map((ro) => (
                    <button
                      key={ro.id}
                      type="button"
                      onClick={() => setJoinRole(ro.id)}
                      className={greenBtn(joinRole === ro.id)}
                    >
                      {ro.short}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  <div className="grid flex-1 grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => setPrefTeam('auto')}
                      className={greenBtn(prefTeam === 'auto')}
                    >
                      Oto
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrefTeam('home')}
                      className={greenBtn(prefTeam === 'home')}
                    >
                      Mavi
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrefTeam('away')}
                      className={greenBtn(prefTeam === 'away')}
                    >
                      Kır
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTimeChange(timeOfDay === 'day' ? 'night' : 'day')}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-black/25 text-white hover:bg-black/40"
                    aria-label="Zaman"
                  >
                    {timeOfDay === 'day' ? (
                      <Sun className="h-3.5 w-3.5 text-amber-300" />
                    ) : (
                      <Moon className="h-3.5 w-3.5 text-sky-300" />
                    )}
                  </button>
                </div>

                {lobby.error && (
                  <div className="rounded bg-rose-500/25 px-2.5 py-1 text-[11px] font-bold text-rose-100">
                    {lobby.error}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer Action */}
          {(lobby.connected || (panelView === 'room' && roomStep === 'join')) && (
            <div className="shrink-0 border-t border-white/10 bg-black/20 p-2.5 sm:p-3">
              {lobby.connected ? (
                lobby.isHost ? (
                  <button
                    type="button"
                    onClick={onStartOnlineMatch}
                    className="flex h-10 sm:h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-400 font-display text-lg font-extrabold tracking-wide text-[#052414] hover:bg-emerald-300 active:scale-[0.99]"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    BAŞLAT
                  </button>
                ) : (
                  <div className="flex h-9 w-full items-center justify-center rounded-lg bg-black/25 text-xs font-bold text-emerald-100/80">
                    Bekleniyor...
                  </div>
                )
              ) : (
                <button
                  type="button"
                  disabled={joinCode.trim().length < 3}
                  onClick={() =>
                    onJoinRoom(joinCode.trim(), playerName || 'Oyuncu', prefTeam, joinRole)
                  }
                  className={`flex h-10 sm:h-11 w-full items-center justify-center gap-2 rounded-lg font-display text-lg font-extrabold tracking-wide ${
                    joinCode.trim().length >= 3
                      ? 'bg-emerald-400 text-[#052414] hover:bg-emerald-300'
                      : 'bg-white/10 text-white/35 cursor-not-allowed'
                  }`}
                >
                  <Users className="h-4 w-4" />
                  KATIL
                </button>
              )}
            </div>
          )}
        </aside>
      </main>
    </div>
  );
};
