/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { FootballGameEngine } from './game/engine';
import {
  CameraMode,
  DEFAULT_APPEARANCE,
  Difficulty,
  GameConfig,
  HudSnapshot,
  PersistentStats,
  PlayerAppearance,
  PlayerRole,
  TeamId,
  TimeOfDay,
} from './game/types';
import { MpRoomSettings } from './game/mpProtocol';
import { OnlineLobbyState, TitleScreen } from './components/TitleScreen';
import { Hud } from './components/Hud';
import { TouchControls } from './components/TouchControls';
import { MatchEndModal, PauseModal } from './components/MatchOverlays';
import { isFullscreenActive, toggleFullscreen } from './utils/fullscreen';
import { ErrorBoundary } from './components/ErrorBoundary';

const STORAGE_KEY = 'saha_pro_stats_v1';

const DEFAULT_STATS: PersistentStats = {
  matchesPlayed: 0,
  wins: 0,
  goalsScored: 0,
  preferredCamera: 'third',
  preferredTime: 'day',
  preferredDifficulty: 'medium',
  preferredMode: '5v5',
  appearance: DEFAULT_APPEARANCE,
};

function loadStats(): PersistentStats {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATS;
    const parsed = JSON.parse(raw) as Partial<PersistentStats>;
    const ap = parsed.appearance;
    const appearance: PlayerAppearance =
      ap && typeof ap === 'object'
        ? {
            hairStyle: ap.hairStyle || DEFAULT_APPEARANCE.hairStyle,
            hairColor: ap.hairColor || DEFAULT_APPEARANCE.hairColor,
            accessory: ap.accessory || DEFAULT_APPEARANCE.accessory,
            accessoryColor: ap.accessoryColor || DEFAULT_APPEARANCE.accessoryColor,
            skinColor: ap.skinColor || DEFAULT_APPEARANCE.skinColor,
          }
        : { ...DEFAULT_APPEARANCE };
    return {
      matchesPlayed: Number(parsed.matchesPlayed) || 0,
      wins: Number(parsed.wins) || 0,
      goalsScored: Number(parsed.goalsScored) || 0,
      preferredCamera: parsed.preferredCamera === 'first' ? 'first' : 'third',
      preferredTime: parsed.preferredTime === 'night' ? 'night' : 'day',
      preferredDifficulty:
        parsed.preferredDifficulty === 'easy' || parsed.preferredDifficulty === 'pro'
          ? parsed.preferredDifficulty
          : 'medium',
      preferredMode:
        parsed.preferredMode === '7v7' || parsed.preferredMode === 'practice'
          ? parsed.preferredMode
          : '5v5',
      appearance,
    };
  } catch {
    return DEFAULT_STATS;
  }
}

function saveStats(s: PersistentStats) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore storage quota errors
  }
}

const INITIAL_HUD: HudSnapshot = {
  phase: 'menu',
  mode: '5v5',
  cameraMode: 'third',
  timeOfDay: 'day',
  homeScore: 0,
  awayScore: 0,
  clockSec: 0,
  totalDurationSec: 180,
  homePossession: true,
  iHaveBall: false,
  ballLoose: true,
  controlledName: 'K. Yılmaz',
  controlledNumber: 10,
  controlledRole: 'FW',
  stamina: 1,
  powerCharge: 0,
  powerKind: 'none',
  powerShotWindup: 0,
  finesseTimingPos: 0,
  finesseQualityLabel: '',
  skillCooldown: 0,
  muted: false,
  sprinting: false,
  pressing: false,
  callingForPass: false,
  lastGoalTeam: null,
  lastGoalScorer: '',
  lastGoalInfo: '',
  bannerText: '',
  shotsHome: 0,
  shotsAway: 0,
  passesHome: 0,
  tacklesHome: 0,
  possessionPctHome: 50,
  fps: 60,
  radarPlayers: [],
  radarBall: { x: 0, z: 0, y: 0.22 },
  isMultiplayer: false,
  roomCode: '',
  myTeam: 'home',
  onlineCount: 0,
  pingMs: 0,
};

const EMPTY_LOBBY: OnlineLobbyState = {
  connected: false,
  roomCode: '',
  mySlotId: '',
  isHost: false,
  myTeam: 'home',
  myRole: 'FW',
  settings: { fillOutfieldBots: false, fillGkBots: false },
  slots: [],
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FootballGameEngine | null>(null);
  const prevPhaseRef = useRef<HudSnapshot['phase']>('menu');

  const [stats, setStats] = useState<PersistentStats>(() => loadStats());
  const [camera, setCamera] = useState<CameraMode>(() => loadStats().preferredCamera);
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>(() => loadStats().preferredTime);
  const [difficulty] = useState<Difficulty>(() => loadStats().preferredDifficulty);
  const [soloRole] = useState<PlayerRole>('FW');
  const [appearance, setAppearance] = useState<PlayerAppearance>(
    () => loadStats().appearance || DEFAULT_APPEARANCE
  );
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [lobby, setLobby] = useState<OnlineLobbyState>(EMPTY_LOBBY);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => isFullscreenActive());

  useEffect(() => {
    const sync = () => setIsFullscreen(isFullscreenActive());
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  const handleToggleFullscreen = () => {
    void toggleFullscreen();
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const initial = loadStats();
    const initialConfig: GameConfig = {
      mode: initial.preferredMode,
      camera: initial.preferredCamera,
      timeOfDay: initial.preferredTime,
      difficulty: initial.preferredDifficulty,
      muted: false,
      matchDurationSec: 180,
      soloRole: 'FW',
      appearance: initial.appearance || DEFAULT_APPEARANCE,
    };

    const engine = new FootballGameEngine(
      container,
      initialConfig,
      (snapshot) => {
        if (
          snapshot.phase === 'ended' &&
          prevPhaseRef.current !== 'ended' &&
          snapshot.mode !== 'practice'
        ) {
          const myWin =
            snapshot.myTeam === 'home'
              ? snapshot.homeScore > snapshot.awayScore
              : snapshot.awayScore > snapshot.homeScore;
          const myGoals =
            snapshot.myTeam === 'home' ? snapshot.homeScore : snapshot.awayScore;
          setStats((curr) => {
            const next: PersistentStats = {
              ...curr,
              matchesPlayed: curr.matchesPlayed + 1,
              wins: curr.wins + (myWin ? 1 : 0),
              goalsScored: curr.goalsScored + myGoals,
            };
            saveStats(next);
            return next;
          });
        }
        prevPhaseRef.current = snapshot.phase;
        setHud(snapshot);
      },
      {
        onLobbyUpdate: (info) => {
          if (info.error) {
            setLobby({ ...EMPTY_LOBBY, error: info.error });
          } else {
            setLobby({
              connected: true,
              roomCode: info.roomCode,
              mySlotId: info.mySlotId,
              isHost: info.isHost,
              myTeam: info.myTeam,
              myRole: info.myRole,
              settings: info.settings,
              slots: info.slots,
            });
          }
        },
      }
    );

    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const persistPref = (patch: Partial<PersistentStats>) => {
    setStats((curr) => {
      const next = { ...curr, ...patch };
      saveStats(next);
      return next;
    });
  };

  const handleCameraChange = (c: CameraMode) => {
    setCamera(c);
    persistPref({ preferredCamera: c });
    engineRef.current?.setCameraMode(c);
  };

  const handleTimeChange = (t: TimeOfDay) => {
    setTimeOfDay(t);
    persistPref({ preferredTime: t });
    engineRef.current?.setTimeOfDay(t);
  };

  const handleAppearanceChange = (a: PlayerAppearance) => {
    setAppearance(a);
    persistPref({ appearance: a });
    engineRef.current?.setAppearance(a);
  };

  const handleCreateRoom = (playerName: string) => {
    engineRef.current?.createMultiplayerRoom(playerName, 'home', 'FW', timeOfDay, appearance);
  };

  const handleJoinRoom = (
    code: string,
    playerName: string,
    team: TeamId | 'auto',
    role: PlayerRole
  ) => {
    engineRef.current?.connectMultiplayer(code, playerName, team, role, timeOfDay, false, appearance);
  };

  const handleAddBot = (team: TeamId, botType: 'outfield' | 'gk') => {
    engineRef.current?.addRoomBot(team, botType);
  };

  const handleRemoveBot = (slotId: string) => {
    engineRef.current?.removeRoomBot(slotId);
  };

  const handleStartOnline = () => {
    engineRef.current?.startMultiplayerMatch();
  };

  const handleLeaveRoom = () => {
    setLobby(EMPTY_LOBBY);
    engineRef.current?.returnToMenu();
  };

  const handleToggleCamera = () => {
    const next: CameraMode = hud.cameraMode === 'third' ? 'first' : 'third';
    handleCameraChange(next);
  };

  const handleToggleTime = () => {
    const next: TimeOfDay = hud.timeOfDay === 'day' ? 'night' : 'day';
    handleTimeChange(next);
  };

  const handleToggleMute = () => {
    engineRef.current?.setMuted(!hud.muted);
  };

  const handleTogglePause = () => {
    engineRef.current?.togglePause();
  };

  const handleRestart = () => {
    if (hud.isMultiplayer) {
      engineRef.current?.startMultiplayerMatch();
    } else {
      engineRef.current?.startMatch({
        mode: hud.mode,
        camera: hud.cameraMode,
        timeOfDay: hud.timeOfDay,
        difficulty,
        soloRole,
      });
    }
  };

  const handleMenu = () => {
    setLobby(EMPTY_LOBBY);
    engineRef.current?.returnToMenu();
  };

  const inActivePlay =
    hud.phase === 'kickoff' || hud.phase === 'playing' || hud.phase === 'goal';

  return (
    <ErrorBoundary>
      <div className="relative h-full w-full overflow-hidden bg-[#0b1510]">
      <div ref={mountRef} className="h-full w-full" />

      {hud.phase === 'menu' && (
        <TitleScreen
          timeOfDay={timeOfDay}
          appearance={appearance}
          stats={stats}
          lobby={lobby}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
          onTimeChange={handleTimeChange}
          onAppearanceChange={handleAppearanceChange}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onAddBot={handleAddBot}
          onRemoveBot={handleRemoveBot}
          onStartOnlineMatch={handleStartOnline}
          onLeaveRoom={handleLeaveRoom}
          onShowcaseRotate={(dx) => engineRef.current?.addShowcaseRotateDelta(dx)}
          onShowcaseReset={() => engineRef.current?.resetShowcaseRotation()}
          onShowcaseRolePreview={(r) => engineRef.current?.setShowcaseRole(r)}
          onShowcasePose={(pose) => engineRef.current?.setShowcasePose(pose)}
        />
      )}

      {inActivePlay && (
        <>
          <Hud
            hud={hud}
            isFullscreen={isFullscreen}
            onToggleFullscreen={handleToggleFullscreen}
            onToggleCamera={handleToggleCamera}
            onTogglePause={handleTogglePause}
            onToggleMute={handleToggleMute}
            onResetPractice={handleRestart}
            onLeaveOnline={handleLeaveRoom}
          />
          <TouchControls engineRef={engineRef} hud={hud} />
        </>
      )}

      {hud.phase === 'paused' && (
        <PauseModal
          hud={hud}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
          onResume={handleTogglePause}
          onToggleCamera={handleToggleCamera}
          onToggleTime={handleToggleTime}
          onRestart={handleRestart}
          onMenu={handleMenu}
        />
      )}

      {hud.phase === 'ended' && (
        <MatchEndModal hud={hud} onRematch={handleRestart} onMenu={handleMenu} />
      )}
      </div>
    </ErrorBoundary>
  );
}
