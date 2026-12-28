export type TeamId = 'home' | 'away';

export type PlayerRole = 'GK' | 'DF' | 'MF' | 'FW';

export type CameraMode = 'third' | 'first';

export type MatchMode = '5v5' | '7v7' | 'practice';

export type Difficulty = 'easy' | 'medium' | 'pro';

export type TimeOfDay = 'day' | 'night';

export type ShotModifier = 'normal' | 'finesse' | 'lob' | 'power';

export type DiveHeight = 'low' | 'mid' | 'high';

export type GamePhase =
  | 'menu'
  | 'kickoff'
  | 'playing'
  | 'goal'
  | 'paused'
  | 'ended';

export type AnimState =
  | 'idle'
  | 'locomotion'
  | 'kick'
  | 'pass'
  | 'slideTackle'
  | 'standingTackle'
  | 'skill'
  | 'header'
  | 'gkDiveLeft'
  | 'gkDiveRight'
  | 'gkCatch'
  | 'celebrate';

export interface PitchDimensions {
  length: number;
  width: number;
  halfLength: number;
  halfWidth: number;
  goalWidth: number;
  goalHeight: number;
  goalDepth: number;
  penaltyLength: number;
  penaltyWidth: number;
  sixYardLength: number;
  sixYardWidth: number;
  centerCircleRadius: number;
  ballRadius: number;
  postRadius: number;
}

export const PITCH: PitchDimensions = {
  length: 76,
  width: 50,
  halfLength: 38,
  halfWidth: 25,
  goalWidth: 7.32,
  goalHeight: 2.55,
  goalDepth: 2.6,
  penaltyLength: 13.5,
  penaltyWidth: 30,
  sixYardLength: 4.8,
  sixYardWidth: 14,
  centerCircleRadius: 7.2,
  ballRadius: 0.22,
  postRadius: 0.08,
};

export type HairStyle = 'short' | 'ronaldinho' | 'curly' | 'bald' | 'ponytail';

export type HeadAccessory = 'none' | 'headband' | 'cap' | 'bandana';

export interface PlayerAppearance {
  hairStyle: HairStyle;
  hairColor: string;
  accessory: HeadAccessory;
  accessoryColor: string;
  skinColor?: string;
}

export const DEFAULT_APPEARANCE: PlayerAppearance = {
  hairStyle: 'short',
  hairColor: '#3b2820',
  accessory: 'none',
  accessoryColor: '#0ea5e9',
  skinColor: '#e6a473',
};

export const SKIN_COLOR_PRESETS: string[] = [
  '#f6d8be',
  '#f0bc90',
  '#e6a473',
  '#cf8956',
  '#a6663d',
  '#744324',
];

export const HAIR_STYLE_OPTIONS: { id: HairStyle; label: string }[] = [
  { id: 'short', label: 'Kısa' },
  { id: 'ronaldinho', label: 'Uzun' },
  { id: 'curly', label: 'Kıvırcık' },
  { id: 'ponytail', label: 'Kuyruk' },
  { id: 'bald', label: 'Kel' },
];

export const HAIR_COLOR_PRESETS: string[] = [
  '#3b2820',
  '#1a120d',
  '#5d3a24',
  '#8c5828',
  '#d8b058',
  '#b83a24',
  '#d4dae3',
  '#0284c7',
];

export const ACCESSORY_OPTIONS: { id: HeadAccessory; label: string }[] = [
  { id: 'none', label: 'Yok' },
  { id: 'headband', label: 'Bant' },
  { id: 'cap', label: 'Şapka' },
  { id: 'bandana', label: 'Bandana' },
];

export const ACCESSORY_COLOR_PRESETS: string[] = [
  '#f8fafc',
  '#0f172a',
  '#ef4444',
  '#3b82f6',
  '#facc15',
  '#10b981',
];

export interface GameConfig {
  mode: MatchMode;
  camera: CameraMode;
  timeOfDay: TimeOfDay;
  difficulty: Difficulty;
  muted: boolean;
  matchDurationSec: number;
  soloRole?: PlayerRole;
  appearance?: PlayerAppearance;
}

export interface PersistentStats {
  matchesPlayed: number;
  wins: number;
  goalsScored: number;
  preferredCamera: CameraMode;
  preferredTime: TimeOfDay;
  preferredDifficulty: Difficulty;
  preferredMode: MatchMode;
  appearance?: PlayerAppearance;
}

export interface RadarPlayerDot {
  x: number;
  z: number;
  team: TeamId;
  controlled: boolean;
  isGK: boolean;
  callingPass?: boolean;
}

export interface HudSnapshot {
  phase: GamePhase;
  mode: MatchMode;
  cameraMode: CameraMode;
  timeOfDay: TimeOfDay;
  homeScore: number;
  awayScore: number;
  clockSec: number;
  totalDurationSec: number;
  homePossession: boolean;
  iHaveBall: boolean;
  ballLoose: boolean;
  controlledName: string;
  controlledNumber: number;
  controlledRole: PlayerRole;
  stamina: number;
  powerCharge: number; // 0..1
  powerKind: 'none' | 'shoot' | 'finesse' | 'lob' | 'power' | 'pass' | 'through';
  powerShotWindup: number; // 0..1 progress of 2.0s long-shot wind-up
  finesseTimingPos: number; // 0..1 moving needle across red-yellow-green-red bar
  finesseQualityLabel: string; // 'Mükemmel' | 'İyi' | 'Erken' | 'Geç' | ''
  skillCooldown: number;
  muted: boolean;
  sprinting: boolean;
  pressing: boolean;
  callingForPass: boolean;
  lastGoalTeam: TeamId | null;
  lastGoalScorer: string;
  lastGoalInfo: string;
  bannerText: string;
  shotsHome: number;
  shotsAway: number;
  passesHome: number;
  tacklesHome: number;
  possessionPctHome: number;
  fps: number;
  radarPlayers: RadarPlayerDot[];
  radarBall: { x: number; z: number; y: number };
  isMultiplayer: boolean;
  roomCode: string;
  myTeam: TeamId;
  onlineCount: number;
  pingMs: number;
}

export interface InputState {
  moveX: number;
  moveY: number;
  sprint: boolean;
  shootHeld: boolean;
  shootModifier: ShotModifier;
  finesseHeld: boolean;
  passHeld: boolean;
  passLoft: boolean;
  throughHeld: boolean;
  pressHeld: boolean;
  lookDeltaX: number;
  lookDeltaY: number;
}
