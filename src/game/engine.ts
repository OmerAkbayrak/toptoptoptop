import * as THREE from 'three';
import {
  AnimState,
  CameraMode,
  DEFAULT_APPEARANCE,
  Difficulty,
  DiveHeight,
  GameConfig,
  GamePhase,
  HudSnapshot,
  InputState,
  MatchMode,
  PITCH,
  PlayerAppearance,
  PlayerRole,
  RadarPlayerDot,
  ShotModifier,
  TeamId,
  TimeOfDay,
} from './types';
import {
  applyBounceSpinFriction,
  BallAeroOut,
  ClientToServerMsg,
  GoalInterceptPrediction,
  MpRoomSettings,
  MpSlotInfo,
  MpStateSnapshot,
  predictBallGoalIntercept,
  ServerToClientMsg,
  solveDippingShot,
  stepBallMagnusStep,
} from './mpProtocol';
import { createBallTexture, createShadowDiscTexture } from './textures';
import { buildStadium, StadiumHandle } from './stadium';
import { buildMenuShowcase, MenuShowcaseHandle, ShowcasePose } from './menuShowcase';
import { applyPlayerAppearance, ArticulatedPlayerRig, createPlayerRig } from './playerModel';
import { PlayerAnimData, updatePlayerAnimation } from './animations';
import { SoundEngine } from './audio';
import {
  BotOffBallIntent,
  computeBotOffBallTarget,
  createBotIntent,
  MatePosition,
} from './botIntent';
import {
  canPickupLooseBall,
  isBallHitByBodyContact,
  isBallHitBySlide,
  isBallHitByStandingTackle,
} from './ballHitbox';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _ballSpinAxis = new THREE.Vector3();
const _qStep = new THREE.Quaternion();
const _turfDummy = new THREE.Object3D();
const _aeroOut: BallAeroOut = { vx: 0, vy: 0, vz: 0, ox: 0, oy: 0, oz: 0 };
const _gkPred: GoalInterceptPrediction = {
  willCross: false,
  onTarget: false,
  x: 0,
  y: 0,
  tHit: 99,
};

const HOME_NAMES = ['K. Yılmaz', 'E. Demir', 'A. Kaya', 'M. Arslan', 'Y. Aksoy', 'B. Çelik', 'T. Aydın'];
const AWAY_NAMES = ['L. Silva', 'M. Rossi', 'D. Weber', 'H. Brandt', 'K. Mori', 'N. Costa', 'P. Novak'];

// Timed green-zone finesse (Plase) calibration
const FINESSE_SWEET_CENTER = 0.69;
const FINESSE_GREEN_MIN = 0.54;
const FINESSE_GREEN_MAX = 0.84;
const FINESSE_EARLY_YELLOW = 0.34;
const FINESSE_LATE_YELLOW = 0.94;

interface SimPlayer {
  id: number;
  slotId: string;
  team: TeamId;
  name: string;
  number: number;
  role: PlayerRole;
  isGK: boolean;
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  netTargetPos: THREE.Vector3;
  netTargetFacing: number;
  homePos: THREE.Vector3;
  facing: number;
  maxSpeed: number;
  sprintSpeed: number;
  stamina: number;
  rig: ArticulatedPlayerRig;
  anim: PlayerAnimData;
  actionLockTimer: number;
  tackleCooldown: number;
  skillCooldown: number;
  kickCooldown: number;
  stunTimer: number; // prevents instant tackle ping-pong
  callPassTimer: number;
  callPassSeq: number;
  isBot: boolean;
}

interface BallState {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  omega: THREE.Vector3;
  netTargetPos: THREE.Vector3;
  mesh: THREE.Mesh;
  shadow: THREE.Mesh;
  owner: SimPlayer | null;
  lastTouchTeam: TeamId;
  lastTouchPlayer: SimPlayer | null;
  pickupLockTimer: number;
  shotTimer: number;
}

interface TurfParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
  noGravity?: boolean;
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const diff = normalizeAngle(target - current);
  return current + diff * (1 - Math.exp(-lambda * dt));
}

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function evaluateFinesseTiming(pos: number): {
  quality: number;
  late: boolean;
  isRed: boolean;
  label: string;
} {
  const isRed = pos < FINESSE_EARLY_YELLOW || pos > FINESSE_LATE_YELLOW;
  const late = pos > FINESSE_GREEN_MAX;
  let quality: number;
  let label: string;
  if (pos >= FINESSE_GREEN_MIN && pos <= FINESSE_GREEN_MAX) {
    const dist = Math.abs(pos - FINESSE_SWEET_CENTER) / (FINESSE_GREEN_MAX - FINESSE_SWEET_CENTER);
    quality = THREE.MathUtils.clamp(1 - dist * 0.16, 0.84, 1);
    label = 'Mükemmel';
  } else if (pos >= FINESSE_EARLY_YELLOW && pos < FINESSE_GREEN_MIN) {
    const t = (pos - FINESSE_EARLY_YELLOW) / (FINESSE_GREEN_MIN - FINESSE_EARLY_YELLOW);
    quality = 0.45 + t * 0.36;
    label = 'İyi (Erken)';
  } else if (pos > FINESSE_GREEN_MAX && pos <= FINESSE_LATE_YELLOW) {
    const t = 1 - (pos - FINESSE_GREEN_MAX) / (FINESSE_LATE_YELLOW - FINESSE_GREEN_MAX);
    quality = 0.45 + t * 0.36;
    label = 'İyi (Geç)';
  } else if (pos < FINESSE_EARLY_YELLOW) {
    const t = Math.max(0, pos / FINESSE_EARLY_YELLOW);
    quality = t * 0.28;
    label = 'Kırmızı (Erken)';
  } else {
    const t = Math.max(0, (1 - pos) / (1 - FINESSE_LATE_YELLOW));
    quality = t * 0.28;
    label = 'Kırmızı (Geç)';
  }
  return { quality, late, isRed, label };
}

export interface MultiplayerCallbacks {
  onLobbyUpdate: (info: {
    roomCode: string;
    mySlotId: string;
    isHost: boolean;
    myTeam: TeamId;
    myRole: PlayerRole;
    settings: MpRoomSettings;
    slots: MpSlotInfo[];
    phase: 'lobby' | 'kickoff' | 'playing' | 'goal' | 'ended';
    error?: string;
  }) => void;
}

export class FootballGameEngine {
  private container: HTMLElement;
  private onHudUpdate: (snapshot: HudSnapshot) => void;
  private mpCallbacks?: MultiplayerCallbacks;

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private stadium!: StadiumHandle;
  private menuShowcase!: MenuShowcaseHandle;
  private sound = new SoundEngine();
  private isSoftwareGl = false;

  private players: SimPlayer[] = [];
  private controlled!: SimPlayer;
  private ball!: BallState;
  private intendedReceiver: SimPlayer | null = null;

  private turfMesh!: THREE.InstancedMesh;
  private turfPool: TurfParticle[] = [];
  private readonly MAX_PARTICLES = 96;
  private trailTimer = 0;

  // Dynamic 3D airborne shot flight ribbon (zero GC)
  private readonly TRAIL_LEN = 22;
  private trailPoints: THREE.Vector3[] = [];
  private trailCount = 0;
  private trailMesh!: THREE.Mesh;
  private trailPositions!: Float32Array;
  private trailColors!: Float32Array;
  private trailColorActive = new THREE.Color('#e0f2fe');
  private trailColorTarget = new THREE.Color('#e0f2fe');
  private trailLastKind: 'none' | 'normal' | 'finesseGood' | 'finesseRed' | 'powerGreen' | 'powerRed' | 'volleyFire' = 'none';
  private trailFade = 0;
  private botWeavePhase = new Map<number, number>();
  private botPassTimer = new Map<number, number>();
  private botIntents = new Map<number, BotOffBallIntent>();
  private botMatesScratch: MatePosition[] = [];
  private botTargetScratch = { x: 0, z: 0, speedRatio: 0.82 };
  private fireParticleTimer = 0;
  private volleyFlameTimer = 0;

  // Config & State
  private config: GameConfig;
  private phase: GamePhase = 'menu';
  private homeScore = 0;
  private awayScore = 0;
  private clockSec = 0;
  private phaseTimer = 0;
  private lastGoalTeam: TeamId | null = null;
  private lastGoalScorer = '';
  private lastGoalInfo = '';
  private bannerText = '';
  private crowdBoost = 0;
  private cameraShake = 0;
  private callSeq = 0;

  // Stats
  private shotsHome = 0;
  private shotsAway = 0;
  private passesHome = 0;
  private tacklesHome = 0;
  private possHomeTime = 0.001;
  private possAwayTime = 0.001;

  // Camera
  private camPos = new THREE.Vector3(0, 14, -26);
  private camLook = new THREE.Vector3(0, 1, 0);
  private lookYawOffset = 0;
  private lookPitchOffset = 0;
  private camFov = 56;
  private firstPersonHeadHidden: SimPlayer | null = null;
  private cineMode: 'none' | 'turnover' | 'goal' | 'kickoff' | 'shot' = 'none';
  private cineTimer = 0;
  private cineDuration = 1.6;
  private cineBlend = 0;
  private cineOrbitAngle = 0;
  private cineFocus = new THREE.Vector3();
  private prevBallOwnerTeam: TeamId | null = null;
  private cineCooldown = 0;

  // Action charging, Timed Green-Zone Finesse (Plase), & 2-second Power Long Shot
  private powerCharge = 0;
  private powerKind: HudSnapshot['powerKind'] = 'none';
  private shotModLocked: ShotModifier = 'normal';
  private finesseTimingPos = 0;
  private finesseQualityLabel = '';
  private wasShootHeld = false;
  private wasFinesseHeld = false;
  private wasPassHeld = false;
  private wasThroughHeld = false;

  private powerShotActive = false;
  private powerShotTimer = 0;
  private readonly POWER_SHOT_DURATION = 2.0;
  private powerShotZoomBlend = 0;
  private powerShotGoalX = 0;
  private powerShotGoalZ = 0;

  // Multiplayer WebSocket state
  private ws: WebSocket | null = null;
  private isMultiplayer = false;
  private roomCode = '';
  private mySlotId = '';
  private hostSlotId = '';
  private myTeam: TeamId = 'home';
  private myRole: PlayerRole = 'FW';
  private roomSettings: MpRoomSettings = { fillOutfieldBots: false, fillGkBots: false };
  private onlineCount = 0;
  private pingMs = 0;
  private pingTimer = 0;
  private mpSendTimer = 0;
  private _intentionalClose = false;
  private _reconnectTimer = 0;
  private _reconnectAttempts = 0;
  private _lastJoinInfo: {
    roomCode: string;
    playerName: string;
    preferredTeam: TeamId | 'auto';
    preferredRole: PlayerRole;
    timeOfDay: TimeOfDay;
    appearance?: PlayerAppearance;
  } | null = null;

  public input: InputState = {
    moveX: 0,
    moveY: 0,
    sprint: false,
    shootHeld: false,
    shootModifier: 'normal',
    finesseHeld: false,
    passHeld: false,
    passLoft: false,
    throughHeld: false,
    pressHeld: false,
    lookDeltaX: 0,
    lookDeltaY: 0,
  };

  private frameId = 0;
  private disposed = false;
  private lastTime = 0;
  private elapsed = 0;
  private accumulator = 0;
  private hudEmitTimer = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private fpsValue = 60;
  private contextLost = false;
  private keyState: Record<string, boolean> = {};
  private disposables: { dispose: () => void }[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private onContextLostBound: (e: Event) => void;
  private onContextRestoredBound: () => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;

  private _kbMoveActive = false;
  private _sprintFromKb = false;
  private _shootFromKb = false;
  private _finesseFromKb = false;
  private _powerFromKb = false;
  private _passFromKb = false;
  private _throughFromKb = false;

  constructor(
    container: HTMLElement,
    initialConfig: GameConfig,
    onHudUpdate: (snapshot: HudSnapshot) => void,
    mpCallbacks?: MultiplayerCallbacks
  ) {
    this.container = container;
    this.config = { ...initialConfig };
    this.onHudUpdate = onHudUpdate;
    this.mpCallbacks = mpCallbacks;
    this.sound.setMuted(initialConfig.muted);

    this.onContextLostBound = (e) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
    };
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.handleKeyUp(e);

    this.initScene();
    this.spawnTeams(this.config.mode, this.config.soloRole || 'FW');
    this.resetKickoff('home', true);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
    this.handleResize();

    this.emitHud();
    this.lastTime = performance.now();
    this.scheduleNextFrame();
  }

  private initScene() {
    this.isSoftwareGl = detectSoftwareGl();
    const isMobile =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches || Math.min(window.innerWidth, window.innerHeight) < 768);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, isMobile ? 1.2 : 1.5)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = isMobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
    this.container.appendChild(canvas);

    this.scene = new THREE.Scene();

    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const baseFov = w / h < 0.9 ? 66 : 56;
    this.camera = new THREE.PerspectiveCamera(baseFov, w / h, 0.12, 340);

    this.stadium = buildStadium(this.renderer, this.scene, this.isSoftwareGl, isMobile);
    this.stadium.applyTimeOfDay(this.config.timeOfDay, this.scene);

    this.menuShowcase = buildMenuShowcase(
      this.renderer,
      this.isSoftwareGl,
      this.config.appearance || DEFAULT_APPEARANCE
    );
    this.menuShowcase.setRole(this.config.soloRole || 'FW');

    const ballTex = createBallTexture(this.renderer);
    const ballGeo = new THREE.SphereGeometry(PITCH.ballRadius, isMobile ? 20 : 28, isMobile ? 14 : 20);
    const ballMat = new THREE.MeshPhysicalMaterial({
      map: ballTex,
      roughness: 0.30,
      metalness: 0.06,
      clearcoat: 0.32,
      clearcoatRoughness: 0.24,
      sheen: 0.22,
      sheenRoughness: 0.55,
      anisotropy: 0.35,
    });
    const ballMesh = new THREE.Mesh(ballGeo, ballMat);
    ballMesh.castShadow = !this.isSoftwareGl;
    this.scene.add(ballMesh);

    const ballShadowTex = createShadowDiscTexture();
    const ballShadowGeo = new THREE.PlaneGeometry(0.86, 0.86);
    const ballShadowMat = new THREE.MeshBasicMaterial({
      map: ballShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const ballShadow = new THREE.Mesh(ballShadowGeo, ballShadowMat);
    ballShadow.rotation.x = -Math.PI / 2;
    ballShadow.position.y = 0.025;
    this.scene.add(ballShadow);

    this.disposables.push(ballTex, ballGeo, ballMat, ballShadowTex, ballShadowGeo, ballShadowMat);

    this.ball = {
      pos: new THREE.Vector3(0, PITCH.ballRadius, 0),
      vel: new THREE.Vector3(),
      omega: new THREE.Vector3(),
      netTargetPos: new THREE.Vector3(0, PITCH.ballRadius, 0),
      mesh: ballMesh,
      shadow: ballShadow,
      owner: null,
      lastTouchTeam: 'home',
      lastTouchPlayer: null,
      pickupLockTimer: 0,
      shotTimer: 0,
    };

    // High-visibility tapered airborne shot flight ribbon (single draw call, zero GC)
    for (let i = 0; i < this.TRAIL_LEN; i++) {
      this.trailPoints.push(new THREE.Vector3(0, -10, 0));
    }
    const vertCount = this.TRAIL_LEN * 2;
    this.trailPositions = new Float32Array(vertCount * 3);
    this.trailColors = new Float32Array(vertCount * 3);
    const trailIndices: number[] = [];
    for (let i = 0; i < this.TRAIL_LEN - 1; i++) {
      const a = i * 2;
      trailIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    trailGeo.setIndex(trailIndices);
    const trailMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.trailMesh = new THREE.Mesh(trailGeo, trailMat);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.renderOrder = 4;
    this.scene.add(this.trailMesh);
    this.disposables.push(trailGeo, trailMat);

    const turfGeo = new THREE.BoxGeometry(0.11, 0.055, 0.11);
    const turfMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    this.turfMesh = new THREE.InstancedMesh(turfGeo, turfMat, this.MAX_PARTICLES);
    this.turfMesh.frustumCulled = false;
    this.scene.add(this.turfMesh);
    this.disposables.push(turfGeo, turfMat);

    for (let i = 0; i < this.MAX_PARTICLES; i++) {
      this.turfPool.push({
        pos: new THREE.Vector3(0, -10, 0),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        size: 1,
        color: new THREE.Color('#3f8f3b'),
      });
      _turfDummy.position.set(0, -10, 0);
      _turfDummy.scale.setScalar(0);
      _turfDummy.updateMatrix();
      this.turfMesh.setMatrixAt(i, _turfDummy.matrix);
      this.turfMesh.setColorAt(i, new THREE.Color('#3f8f3b'));
    }
    this.turfMesh.instanceMatrix.needsUpdate = true;
    if (this.turfMesh.instanceColor) this.turfMesh.instanceColor.needsUpdate = true;
  }

  private clearTeams() {
    for (const p of this.players) {
      this.scene.remove(p.rig.root);
      p.rig.disposables.forEach((d) => d.dispose());
    }
    this.players = [];
    this.firstPersonHeadHidden = null;
  }

  private getFormation(mode: MatchMode): {
    home: { slotId: string; role: PlayerRole; x: number; z: number; num: number }[];
    away: { slotId: string; role: PlayerRole; x: number; z: number; num: number }[];
  } {
    if (mode === 'practice') {
      return {
        home: [
          { slotId: 'home_1', role: 'GK', x: 0, z: -35.8, num: 1 },
          { slotId: 'home_4', role: 'DF', x: -11, z: -18, num: 4 },
          { slotId: 'home_8', role: 'MF', x: -12.5, z: 10, num: 8 },
          { slotId: 'home_7', role: 'FW', x: 12.5, z: 10, num: 7 },
          { slotId: 'home_10', role: 'FW', x: 0, z: -4.5, num: 10 },
        ],
        away: [{ slotId: 'away_1', role: 'GK', x: 0, z: 35.8, num: 1 }],
      };
    }
    if (mode === '7v7') {
      return {
        home: [
          { slotId: 'home_1', role: 'GK', x: 0, z: -35.8, num: 1 },
          { slotId: 'home_4', role: 'DF', x: -12.5, z: -23, num: 4 },
          { slotId: 'home_5', role: 'DF', x: 12.5, z: -23, num: 5 },
          { slotId: 'home_8', role: 'MF', x: -16.5, z: -8, num: 8 },
          { slotId: 'home_6', role: 'MF', x: 16.5, z: -8, num: 6 },
          { slotId: 'home_11', role: 'FW', x: -8, z: -2.6, num: 11 },
          { slotId: 'home_10', role: 'FW', x: 0, z: -1.6, num: 10 },
        ],
        away: [
          { slotId: 'away_1', role: 'GK', x: 0, z: 35.8, num: 1 },
          { slotId: 'away_4', role: 'DF', x: -12.5, z: 23, num: 4 },
          { slotId: 'away_5', role: 'DF', x: 12.5, z: 23, num: 5 },
          { slotId: 'away_8', role: 'MF', x: -16.5, z: 8, num: 8 },
          { slotId: 'away_6', role: 'MF', x: 16.5, z: 8, num: 6 },
          { slotId: 'away_11', role: 'FW', x: 8, z: 4.5, num: 11 },
          { slotId: 'away_9', role: 'FW', x: 0, z: 6.2, num: 9 },
        ],
      };
    }
    // Well-spaced symmetric 5v5 matching server SLOT_TEMPLATE!
    return {
      home: [
        { slotId: 'home_10', role: 'FW', x: 0, z: -2.0, num: 10 },
        { slotId: 'home_8', role: 'MF', x: -12.5, z: -10, num: 8 },
        { slotId: 'home_4', role: 'DF', x: -10.5, z: -23, num: 4 },
        { slotId: 'home_5', role: 'DF', x: 10.5, z: -23, num: 5 },
        { slotId: 'home_1', role: 'GK', x: 0, z: -35.8, num: 1 },
      ],
      away: [
        { slotId: 'away_9', role: 'FW', x: 0, z: 5.5, num: 9 },
        { slotId: 'away_8', role: 'MF', x: 12.5, z: 10, num: 8 },
        { slotId: 'away_4', role: 'DF', x: -10.5, z: 23, num: 4 },
        { slotId: 'away_5', role: 'DF', x: 10.5, z: 23, num: 5 },
        { slotId: 'away_1', role: 'GK', x: 0, z: 35.8, num: 1 },
      ],
    };
  }

  private pickRoleSlotId(role: PlayerRole): string {
    if (role === 'GK') return 'home_1';
    if (role === 'DF') return 'home_4';
    if (role === 'MF') return 'home_8';
    return 'home_10';
  }

  private spawnTeams(mode: MatchMode, soloRole: PlayerRole = 'FW') {
    this.clearTeams();
    const form = this.getFormation(mode);
    let idCounter = 1;

    const addPlayer = (
      team: TeamId,
      slot: { slotId: string; role: PlayerRole; x: number; z: number; num: number },
      idx: number
    ) => {
      const isGK = slot.role === 'GK';
      const rig = createPlayerRig(this.renderer, team, slot.num, isGK, this.isSoftwareGl);
      this.scene.add(rig.root);

      const nameList = team === 'home' ? HOME_NAMES : AWAY_NAMES;
      const baseMax = isGK ? 7.1 : slot.role === 'FW' ? 7.9 : slot.role === 'MF' ? 7.7 : 7.3;
      const p: SimPlayer = {
        id: idCounter++,
        slotId: slot.slotId,
        team,
        name: nameList[idx % nameList.length],
        number: slot.num,
        role: slot.role,
        isGK,
        active: true,
        pos: new THREE.Vector3(slot.x, 0, slot.z),
        vel: new THREE.Vector3(),
        netTargetPos: new THREE.Vector3(slot.x, 0, slot.z),
        netTargetFacing: team === 'home' ? 0 : Math.PI,
        homePos: new THREE.Vector3(slot.x, 0, slot.z),
        facing: team === 'home' ? 0 : Math.PI,
        maxSpeed: baseMax,
        sprintSpeed: baseMax * 1.32,
        stamina: 1,
        rig,
        anim: {
          state: 'idle',
          stateTime: 0,
          stateDuration: 0.4,
          stridePhase: Math.random() * Math.PI * 2,
          speed: 0,
          maxSpeed: baseMax,
          isGK,
          hasBall: false,
          turnLean: 0,
          kickPower: 0.65,
          kickFoot: 'right',
          curveSpin: 0,
          callingPass: false,
        },
        actionLockTimer: 0,
        tackleCooldown: 0,
        skillCooldown: 0,
        kickCooldown: 0,
        stunTimer: 0,
        callPassTimer: 0,
        callPassSeq: 0,
        isBot: true,
      };
      rig.root.position.copy(p.pos);
      rig.root.rotation.y = p.facing;
      this.players.push(p);
    };

    form.home.forEach((s, i) => addPlayer('home', s, i));
    form.away.forEach((s, i) => addPlayer('away', s, i));

    const targetSlotId = this.pickRoleSlotId(soloRole);
    this.controlled =
      this.players.find((p) => p.slotId === targetSlotId) ||
      this.players.find((p) => p.team === 'home' && p.role === soloRole) ||
      this.players.find((p) => p.team === 'home') ||
      this.players[0];
    this.myTeam = this.controlled.team;
    this.mySlotId = this.controlled.slotId;
    this.myRole = this.controlled.role;
    // Apply user's selected character customization (hair style, color, headgear)
    if (this.controlled) {
      applyPlayerAppearance(this.controlled.rig, this.config.appearance || DEFAULT_APPEARANCE);
    }
    this.updateSelectionVisuals();
  }

  private resetKickoff(kickoffTeam: TeamId, immediate = false) {
    const form = this.getFormation(this.config.mode);
    const allSlots = [
      ...form.home.map((s) => ({ team: 'home' as TeamId, ...s })),
      ...form.away.map((s) => ({ team: 'away' as TeamId, ...s })),
    ];

    this.players.forEach((p, idx) => {
      const s = allSlots[idx];
      if (!s) return;
      p.pos.set(s.x, 0, s.z);
      if (p.role === 'FW' && p.number === (p.team === 'home' ? 10 : 9)) {
        if (this.config.mode === 'practice') p.pos.set(0, 0, -4.5);
        else if (p.team === kickoffTeam) p.pos.set(0, 0, p.team === 'home' ? -1.4 : 1.4);
        else p.pos.set(0, 0, p.team === 'home' ? -6.5 : 6.5);
      }
      p.vel.set(0, 0, 0);
      p.facing = p.team === 'home' ? 0 : Math.PI;
      p.actionLockTimer = 0;
      p.tackleCooldown = 0;
      p.kickCooldown = 0;
      p.stunTimer = 0;
      p.callPassTimer = 0;
      p.stamina = Math.min(1, p.stamina + 0.3);
      p.anim.state = 'idle';
      p.anim.stateTime = 0;
      p.anim.callingPass = false;
      p.rig.root.position.copy(p.pos);
      p.rig.root.rotation.y = p.facing;
    });

    this.ball.pos.set(0, PITCH.ballRadius, this.config.mode === 'practice' ? -3 : 0);
    this.ball.vel.set(0, 0, 0);
    this.ball.omega.set(0, 0, 0);
    this.ball.owner = null;
    this.ball.pickupLockTimer = 0.2;
    this.ball.shotTimer = 0;
    this.ball.mesh.position.copy(this.ball.pos);

    this.lookYawOffset = this.myTeam === 'home' ? 0 : Math.PI;
    this.lookPitchOffset = 0;
    this.powerCharge = 0;
    this.powerKind = 'none';
    this.finesseTimingPos = 0;
    this.finesseQualityLabel = '';
    this.powerShotActive = false;
    this.powerShotTimer = 0;
    this.powerShotZoomBlend = 0;
    this.trailCount = 0;
    this.trailFade = 0;
    this.trailLastKind = 'none';

    if (immediate && this.phase === 'menu') return;
    if (this.config.mode === 'practice') {
      this.phase = 'playing';
      this.bannerText = '';
    } else {
      this.phase = 'kickoff';
      this.phaseTimer = 1.15;
      this.bannerText = kickoffTeam === 'home' ? 'BAŞLAMA VURUŞU' : 'RAKİP BAŞLIYOR';
      this.sound.playWhistle('short');
    }
    this.updateSelectionVisuals();
  }

  // ---------------- REAL WEBSOCKET ONLINE MULTIPLAYER ----------------

  public connectMultiplayer(
    roomCode: string,
    playerName: string,
    preferredTeam: TeamId | 'auto',
    preferredRole: PlayerRole,
    timeOfDay: TimeOfDay,
    isReconnect = false,
    appearance?: PlayerAppearance
  ) {
    if (!isReconnect) {
      this._reconnectAttempts = 0;
    }
    const chosenAppearance = appearance || this.config.appearance || DEFAULT_APPEARANCE;
    this.config.appearance = chosenAppearance;
    this._lastJoinInfo = {
      roomCode,
      playerName,
      preferredTeam,
      preferredRole,
      timeOfDay,
      appearance: chosenAppearance,
    };
    this.disconnectMultiplayer(true);
    this._intentionalClose = false;
    this.sound.unlock();

    let ws: WebSocket;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws`;
      ws = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this._reconnectAttempts = 0;
      this.sendMp({
        type: 'join',
        roomCode,
        playerName,
        preferredTeam,
        preferredRole,
        timeOfDay,
        appearance: chosenAppearance,
      });
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg: ServerToClientMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerToClientMsg;
      } catch {
        return;
      }
      try {
        this.handleServerMessage(msg);
      } catch {
        // prevent malformed message from breaking game loop
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this._intentionalClose && this._lastJoinInfo && !this.disposed) {
        this.scheduleReconnect();
      } else {
        this.isMultiplayer = false;
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      if (!isReconnect && this._reconnectAttempts === 0) {
        this.mpCallbacks?.onLobbyUpdate({
          roomCode,
          mySlotId: '',
          isHost: false,
          myTeam: 'home',
          myRole: preferredRole,
          settings: { ...this.roomSettings },
          slots: [],
          phase: 'lobby',
          error: 'Bağlantı koptu, yeniden bağlanılıyor...',
        });
      }
    };
  }

  private scheduleReconnect() {
    if (this._reconnectTimer) window.clearTimeout(this._reconnectTimer);
    if (this._reconnectAttempts >= 5 || !this._lastJoinInfo || this.disposed) {
      this.isMultiplayer = false;
      this.bannerText = 'BAĞLANTI KOPTU';
      this.mpCallbacks?.onLobbyUpdate({
        roomCode: this._lastJoinInfo?.roomCode || '',
        mySlotId: '',
        isHost: false,
        myTeam: 'home',
        myRole: this._lastJoinInfo?.preferredRole || 'FW',
        settings: { ...this.roomSettings },
        slots: [],
        phase: 'lobby',
        error: 'Sunucuya bağlanılamadı. Tekrar deneyin.',
      });
      return;
    }
    this._reconnectAttempts++;
    const delay = Math.min(4000, 900 + this._reconnectAttempts * 600);
    const info = this._lastJoinInfo;
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = 0;
      if (!this._intentionalClose && !this.disposed) {
        this.connectMultiplayer(
          info.roomCode,
          info.playerName,
          info.preferredTeam,
          info.preferredRole,
          info.timeOfDay,
          true,
          info.appearance
        );
      }
    }, delay);
  }

  public createMultiplayerRoom(
    playerName: string,
    preferredTeam: TeamId | 'auto',
    preferredRole: PlayerRole,
    timeOfDay: TimeOfDay,
    appearance?: PlayerAppearance
  ) {
    this._reconnectAttempts = 0;
    const chosenAppearance = appearance || this.config.appearance || DEFAULT_APPEARANCE;
    this.config.appearance = chosenAppearance;
    this._lastJoinInfo = null;
    this.disconnectMultiplayer(true);
    this._intentionalClose = false;
    this.sound.unlock();

    let ws: WebSocket;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws`;
      ws = new WebSocket(wsUrl);
    } catch {
      this.mpCallbacks?.onLobbyUpdate({
        roomCode: '',
        mySlotId: '',
        isHost: false,
        myTeam: 'home',
        myRole: preferredRole,
        settings: { ...this.roomSettings },
        slots: [],
        phase: 'lobby',
        error: 'Sunucuya bağlanılamadı.',
      });
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.sendMp({
        type: 'createRoom',
        playerName,
        preferredTeam,
        preferredRole,
        timeOfDay,
        appearance: chosenAppearance,
      });
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg: ServerToClientMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerToClientMsg;
      } catch {
        return;
      }
      try {
        this.handleServerMessage(msg);
      } catch {
        // ignore malformed packet
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.isMultiplayer = false;
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.mpCallbacks?.onLobbyUpdate({
        roomCode: '',
        mySlotId: '',
        isHost: false,
        myTeam: 'home',
        myRole: preferredRole,
        settings: { ...this.roomSettings },
        slots: [],
        phase: 'lobby',
        error: 'Sunucu bağlantısı başarısız.',
      });
    };
  }

  public addRoomBot(team: TeamId, botType: 'outfield' | 'gk') {
    this.sendMp({ type: 'addBot', team, botType });
  }

  public removeRoomBot(slotId: string) {
    this.sendMp({ type: 'removeBot', slotId });
  }

  public updateRoomSettings(settings: Partial<MpRoomSettings>) {
    this.roomSettings = { ...this.roomSettings, ...settings };
    this.sendMp({
      type: 'settings',
      fillOutfieldBots: this.roomSettings.fillOutfieldBots,
      fillGkBots: this.roomSettings.fillGkBots,
    });
  }

  public startMultiplayerMatch() {
    this.sendMp({ type: 'startMatch' });
  }

  public disconnectMultiplayer(keepJoinInfo = false) {
    this._intentionalClose = true;
    if (this._reconnectTimer) {
      window.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = 0;
    }
    if (!keepJoinInfo) {
      this._lastJoinInfo = null;
      this._reconnectAttempts = 0;
    }
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      try {
        if (!keepJoinInfo && oldWs.readyState === WebSocket.OPEN) {
          oldWs.send(JSON.stringify({ type: 'leave' }));
        }
        oldWs.close();
      } catch {
        // ignore
      }
    }
    if (!keepJoinInfo) {
      this.isMultiplayer = false;
      this.roomCode = '';
      this.onlineCount = 0;
      this.pingMs = 0;
    }
  }

  private sendMp(msg: ClientToServerMsg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // ignore transient socket errors
      }
    }
  }

  private handleServerMessage(msg: ServerToClientMsg) {
    if (msg.type === 'pong') {
      if (msg.t > 0) {
        const sample = Math.max(1, Math.min(999, performance.now() - msg.t));
        this.pingMs =
          this.pingMs > 0 ? Math.round(this.pingMs * 0.65 + sample * 0.35) : Math.round(sample);
      }
      return;
    }

    if (msg.type === 'error') {
      this.mpCallbacks?.onLobbyUpdate({
        roomCode: this.roomCode,
        mySlotId: this.mySlotId,
        isHost: this.mySlotId !== '' && this.mySlotId === this.hostSlotId,
        myTeam: this.myTeam,
        myRole: this.myRole,
        settings: { ...this.roomSettings },
        slots: [],
        phase: 'lobby',
        error: msg.message,
      });
      return;
    }

    if (msg.type === 'welcome') {
      this.isMultiplayer = true;
      this.roomCode = msg.roomCode;
      this.mySlotId = msg.assignedSlotId;
      this.hostSlotId = msg.hostSlotId;
      this.myTeam = msg.team;
      this.myRole = msg.role;
      this.roomSettings = { ...msg.settings };
      this.config.mode = '5v5';
      this.config.timeOfDay = msg.timeOfDay;
      this.config.matchDurationSec = msg.matchDurationSec;
      this.stadium.applyTimeOfDay(msg.timeOfDay, this.scene);
      this.spawnTeams('5v5', msg.role);

      const myPlayer = this.players.find((p) => p.slotId === msg.assignedSlotId);
      if (myPlayer) {
        this.controlled = myPlayer;
        myPlayer.name = msg.playerName;
        myPlayer.isBot = false;
        myPlayer.active = true;
      }

      for (const s of msg.slots) {
        const pl = this.players.find((x) => x.slotId === s.slotId);
        if (pl) {
          pl.active = s.active;
          pl.isBot = s.isBot;
          pl.name = s.name;
          pl.rig.root.visible = s.active;
          if (s.appearance) {
            applyPlayerAppearance(pl.rig, s.appearance);
          }
        }
      }

      const wasInLiveMatch =
        this.phase === 'kickoff' || this.phase === 'playing' || this.phase === 'goal';
      this.lookYawOffset = this.myTeam === 'home' ? 0 : Math.PI;
      this.onlineCount = msg.slots.filter((s) => !s.isBot).length;
      if (!wasInLiveMatch) {
        this.phase = 'menu';
      }
      this.updateSelectionVisuals();
      this.updateFirstPersonHeadVisibility();

      this.mpCallbacks?.onLobbyUpdate({
        roomCode: msg.roomCode,
        mySlotId: msg.assignedSlotId,
        isHost: msg.assignedSlotId === msg.hostSlotId,
        myTeam: msg.team,
        myRole: msg.role,
        settings: { ...msg.settings },
        slots: msg.slots.map((s) => ({ ...s, isYou: s.slotId === msg.assignedSlotId })),
        phase: wasInLiveMatch ? 'playing' : 'lobby',
      });
      return;
    }

    if (msg.type === 'event') {
      if (msg.kind === 'kick' || msg.kind === 'pass') {
        this.sound.playKick(msg.power ?? 0.55);
      } else if (msg.kind === 'tackle') {
        this.sound.playTackle();
      } else if (msg.kind === 'post') {
        this.sound.playPostClang();
        this.cameraShake = 0.28;
        this.triggerCinematicCamera('shot', 1.25);
      } else if (msg.kind === 'whistle') {
        this.sound.playWhistle('short');
      } else if (msg.kind === 'goal') {
        this.sound.playWhistle('long');
        this.sound.playGoalCheer();
        this.crowdBoost = 1.0;
        this.cameraShake = 0.36;
        this.cineOrbitAngle = (msg.x >= 0 ? 1 : -1) * 0.55;
        this.spawnGoalConfetti(new THREE.Vector3(msg.x, msg.y, msg.z), msg.team || 'home');
      }
      return;
    }

    if (msg.type === 'state') {
      this.applyMpSnapshot(msg);
    }
  }

  private applyMpSnapshot(s: MpStateSnapshot) {
    this.homeScore = s.homeScore;
    this.awayScore = s.awayScore;
    this.clockSec = s.clockSec;
    this.bannerText = s.bannerText;
    this.lastGoalTeam = s.lastGoalTeam;
    this.lastGoalScorer = s.lastGoalScorer;
    this.roomSettings = { ...s.settings };
    if (s.hostSlotId) this.hostSlotId = s.hostSlotId;
    const hasSlots = s.slots.length > 0;
    if (hasSlots) {
      this.onlineCount = s.slots.filter((sl) => !sl.isBot).length;
    }

    const prevPhase = this.phase;
    if (s.phase === 'lobby') {
      this.phase = 'menu';
    } else if (s.phase === 'kickoff' || s.phase === 'playing' || s.phase === 'goal' || s.phase === 'ended') {
      this.phase = s.phase;
    }

    if (prevPhase === 'menu' && this.phase !== 'menu') {
      this.updateFirstPersonHeadVisibility();
      this.updateSelectionVisuals();
    }

    const leadSec = Math.min(0.055, (this.pingMs > 0 ? this.pingMs : 30) * 0.0005);

    if (hasSlots) {
      for (const meta of s.slots) {
        const p = this.players.find((x) => x.slotId === meta.slotId);
        if (p) {
          p.name = meta.name;
          p.isBot = meta.isBot;
          p.active = meta.active;
          p.rig.root.visible = meta.active;
          if (meta.appearance) {
            applyPlayerAppearance(p.rig, meta.appearance);
          }
        }
      }
    }

    for (const ps of s.players) {
      const p = this.players.find((x) => x.slotId === ps.slotId);
      if (!p) continue;
      p.anim.callingPass = ps.callingPass;
      p.anim.stunned = Boolean(ps.stunned);
      if (ps.diveHeight) p.anim.gkDiveHeight = ps.diveHeight;
      if (p.isGK) p.facing = p.team === 'home' ? 0 : Math.PI;
      if (p === this.controlled && this.phase === 'playing') continue;
      p.netTargetPos.set(ps.x + ps.vx * leadSec, 0, ps.z + ps.vz * leadSec);
      p.netTargetFacing = p.isGK ? (p.team === 'home' ? 0 : Math.PI) : ps.facing;
      p.vel.set(ps.vx, 0, ps.vz);
      p.anim.speed = Math.hypot(ps.vx, ps.vz);
      if (p.actionLockTimer <= 0) p.anim.state = ps.anim;
      if (this.phase === 'kickoff' && p === this.controlled) {
        p.pos.set(ps.x, 0, ps.z);
        p.facing = p.isGK ? (p.team === 'home' ? 0 : Math.PI) : ps.facing;
      }
    }

    this.ball.netTargetPos.set(
      s.ball.x + s.ball.vx * leadSec,
      Math.max(PITCH.ballRadius, s.ball.y + s.ball.vy * leadSec),
      s.ball.z + s.ball.vz * leadSec
    );
    this.ball.vel.set(s.ball.vx, s.ball.vy, s.ball.vz);
    this.ball.omega.set(s.ball.ox, s.ball.oy, s.ball.oz);
    this.ball.owner = s.ball.ownerSlotId
      ? this.players.find((x) => x.slotId === s.ball.ownerSlotId && x.active) || null
      : null;

    // Only notify React lobby state when in lobby or when slot metadata actually changed!
    if (s.phase === 'lobby' || hasSlots) {
      this.mpCallbacks?.onLobbyUpdate({
        roomCode: this.roomCode,
        mySlotId: this.mySlotId,
        isHost: this.mySlotId !== '' && this.mySlotId === this.hostSlotId,
        myTeam: this.myTeam,
        myRole: this.myRole,
        settings: { ...s.settings },
        slots: s.slots.map((sl) => ({ ...sl, isYou: sl.slotId === this.mySlotId })),
        phase: s.phase,
      });
    }
  }

  // ---------------- PUBLIC UI API ----------------

  public startMatch(newConfig?: Partial<GameConfig>) {
    this.disconnectMultiplayer();
    this.sound.unlock();
    if (newConfig) {
      this.config = { ...this.config, ...newConfig };
      if (newConfig.timeOfDay) this.stadium.applyTimeOfDay(newConfig.timeOfDay, this.scene);
      if (newConfig.muted !== undefined) this.sound.setMuted(newConfig.muted);
    }
    this.spawnTeams(this.config.mode, this.config.soloRole || 'FW');
    this.myTeam = 'home';
    this.homeScore = 0;
    this.awayScore = 0;
    this.clockSec = 0;
    this.shotsHome = 0;
    this.shotsAway = 0;
    this.passesHome = 0;
    this.tacklesHome = 0;
    this.possHomeTime = 0.001;
    this.possAwayTime = 0.001;
    this.lastGoalTeam = null;
    this.lastGoalScorer = '';
    this.lastGoalInfo = '';
    this.crowdBoost = 0;
    this.phase = this.config.mode === 'practice' ? 'playing' : 'kickoff';
    this.resetKickoff('home');
    this.updateFirstPersonHeadVisibility();
    this.emitHud();
  }

  public setCameraMode(mode: CameraMode) {
    this.config.camera = mode;
    this.lookYawOffset = this.myTeam === 'home' ? 0 : Math.PI;
    this.lookPitchOffset = 0;
    this.updateFirstPersonHeadVisibility();
    this.emitHud();
  }

  public toggleCamera() {
    this.setCameraMode(this.config.camera === 'third' ? 'first' : 'third');
  }

  public setTimeOfDay(t: TimeOfDay) {
    this.config.timeOfDay = t;
    this.stadium.applyTimeOfDay(t, this.scene);
    this.emitHud();
  }

  public setDifficulty(d: Difficulty) {
    this.config.difficulty = d;
  }

  public setAppearance(a: PlayerAppearance) {
    this.config.appearance = { ...a };
    if (this.controlled) {
      applyPlayerAppearance(this.controlled.rig, a);
    }
    this.menuShowcase?.setAppearance(a);
  }

  public setShowcaseRole(role: PlayerRole) {
    this.menuShowcase?.setRole(role);
  }

  public setShowcasePose(pose: ShowcasePose) {
    this.menuShowcase?.setPose(pose);
  }

  public addShowcaseRotateDelta(dx: number) {
    this.menuShowcase?.addRotateDelta(dx);
  }

  public resetShowcaseRotation() {
    this.menuShowcase?.resetRotation();
  }

  public setMuted(m: boolean) {
    this.config.muted = m;
    this.sound.setMuted(m);
    this.emitHud();
  }

  public togglePause() {
    if (this.isMultiplayer) return;
    if (this.phase === 'playing' || this.phase === 'kickoff') {
      this.phase = 'paused';
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      this.lastTime = performance.now();
      this.emitHud();
    }
  }

  public returnToMenu() {
    this.disconnectMultiplayer();
    this.phase = 'menu';
    this.bannerText = '';
    this.crowdBoost = 0;
    this.myTeam = 'home';
    this.spawnTeams(this.config.mode, this.config.soloRole || 'FW');
    this.resetKickoff('home', true);
    this.emitHud();
  }

  public requestCallForPass() {
    if (this.phase !== 'playing' || !this.controlled) return;
    if (this.hasBallPossession(this.controlled)) return;
    this.sound.unlock();
    const p = this.controlled;
    p.callPassTimer = 2.6;
    p.callPassSeq = ++this.callSeq;
    p.anim.callingPass = true;
    if (this.isMultiplayer) {
      this.sendMp({ type: 'action', kind: 'callPass', dirX: 0, dirZ: 0, power: 1 });
    }
  }

  public triggerGkDive(side: 'left' | 'right', height: DiveHeight = 'mid') {
    if (this.phase !== 'playing' || !this.controlled || !this.controlled.isGK) return;
    this.sound.unlock();
    const p = this.controlled;
    if (p.tackleCooldown > 0 || p.actionLockTimer > 0) return;

    // Facing pitch center (+Z for home, -Z for away): screen right is -X for home, +X for away
    const lookSign = p.team === 'home' ? 1 : -1;
    const diveDirX = side === 'right' ? -lookSign : lookSign;
    const lateralSpeed = height === 'low' ? 10.8 : height === 'high' ? 9.4 : 10.2;

    p.anim.state = side === 'right' ? 'gkDiveRight' : 'gkDiveLeft';
    p.anim.gkDiveHeight = height;
    p.anim.stateTime = 0;
    p.anim.stateDuration = 0.72;
    p.actionLockTimer = 0.56;
    p.tackleCooldown = 0.78;
    p.vel.set(diveDirX * lateralSpeed, 0, 0);
    // Keep GK shoulders locked parallel to the goal line!
    p.facing = p.team === 'home' ? 0 : Math.PI;
    this.spawnTurfBurst(p.pos, 8, '#3f8f3b');

    if (this.isMultiplayer) {
      this.sendMp({
        type: 'action',
        kind: side === 'right' ? 'gkDiveRight' : 'gkDiveLeft',
        dirX: diveDirX,
        dirZ: 0,
        power: 1,
        diveHeight: height,
      });
    } else {
      this.checkGkDiveSave(p, height);
    }
  }

  private checkGkDiveSave(p: SimPlayer, height: DiveHeight): boolean {
    if (this.ball.owner) return false;
    const dBall = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
    const inHeightWindow =
      height === 'low'
        ? this.ball.pos.y < 1.25
        : height === 'high'
          ? this.ball.pos.y >= 0.65 && this.ball.pos.y < 2.95
          : this.ball.pos.y >= 0.15 && this.ball.pos.y < 2.2;
    const reach = height === 'high' ? 3.2 : 2.95;
    if (dBall < reach && inHeightWindow && this.ball.pickupLockTimer <= 0) {
      this.ball.owner = p;
      this.ball.lastTouchTeam = p.team;
      this.ball.lastTouchPlayer = p;
      this.ball.pickupLockTimer = 0.35;
      this.ball.shotTimer = 0;
      p.anim.state = 'gkCatch';
      p.anim.stateTime = 0;
      p.actionLockTimer = 0.24;
      this.sound.playKick(0.45);
      return true;
    }
    return false;
  }

  public triggerGkRush() {
    if (this.phase !== 'playing' || !this.controlled || !this.controlled.isGK) return;
    this.sound.unlock();
    const p = this.controlled;
    if (p.actionLockTimer > 0) return;

    const dx = this.ball.pos.x - p.pos.x;
    const dz = this.ball.pos.z - p.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    p.vel.set((dx / d) * p.sprintSpeed * 1.12, 0, (dz / d) * p.sprintSpeed * 1.12);
    // Keep GK always facing straight out onto the pitch parallel to goal line
    p.facing = p.team === 'home' ? 0 : Math.PI;

    if (this.isMultiplayer) {
      this.sendMp({
        type: 'action',
        kind: 'gkRush',
        dirX: dx / d,
        dirZ: dz / d,
        power: 1,
      });
    } else if (d < 2.4 && this.ball.pos.y < 2.15) {
      this.ball.owner = p;
      this.ball.lastTouchTeam = p.team;
      this.ball.lastTouchPlayer = p;
      p.anim.state = 'gkCatch';
      p.anim.stateTime = 0;
      p.actionLockTimer = 0.32;
      this.sound.playTackle();
    }
  }

  public triggerGkPunt() {
    if (this.phase !== 'playing' || !this.controlled || !this.controlled.isGK) return;
    if (this.ball.owner !== this.controlled) return;
    this.sound.unlock();
    const p = this.controlled;
    const attackDir = p.team === 'home' ? 1 : -1;
    let nx = Math.sin(p.facing) * 0.45;
    let nz = attackDir;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;

    p.anim.state = 'kick';
    p.anim.stateTime = 0;
    p.anim.kickPower = 0.92;
    p.actionLockTimer = 0.36;
    p.kickCooldown = 0.4;
    this.sound.playKick(0.92);
    this.spawnTurfBurst(this.ball.pos, 9, '#418e3b');

    if (this.isMultiplayer) {
      this.sendMp({ type: 'action', kind: 'gkPunt', dirX: nx, dirZ: nz, power: 1 });
    } else {
      this.ball.owner = null;
      this.ball.lastTouchTeam = p.team;
      this.ball.lastTouchPlayer = p;
      this.ball.pickupLockTimer = 0.25;
      this.ball.vel.set(nx * 29, 9.4, nz * 29);
      this.ball.omega.set(nz * 26, 0, -nx * 26);
    }
  }

  public triggerSkillMove() {
    if (this.phase !== 'playing' || !this.controlled) return;
    this.sound.unlock();
    const p = this.controlled;
    if (p.skillCooldown > 0 || p.actionLockTimer > 0) return;

    p.anim.state = 'skill';
    p.anim.stateTime = 0;
    p.anim.stateDuration = 0.44;
    p.actionLockTimer = 0.4;
    p.skillCooldown = 1.35;

    const bx = Math.sin(p.facing);
    const bz = Math.cos(p.facing);
    p.vel.x = bx * p.sprintSpeed * 1.15;
    p.vel.z = bz * p.sprintSpeed * 1.15;
    this.spawnTurfBurst(p.pos, 6, '#3f8f3b');

    if (this.isMultiplayer) {
      this.sendMp({ type: 'action', kind: 'skill', dirX: bx, dirZ: bz, power: 1 });
    } else {
      if (this.ball.owner === p) {
        this.ball.vel.set(bx * p.sprintSpeed * 1.15, 0.35, bz * p.sprintSpeed * 1.15);
        this.sound.playKick(0.35);
      }
      // Skill move ("Çalım") briefly stuns nearby opposing defenders so they cannot steal!
      for (const opp of this.players) {
        if (!opp.active || opp.team === p.team || opp.isGK) continue;
        const d = Math.hypot(opp.pos.x - p.pos.x, opp.pos.z - p.pos.z);
        if (d < 3.95) {
          opp.stunTimer = Math.max(opp.stunTimer, 1.0);
          opp.tackleCooldown = Math.max(opp.tackleCooldown, 1.15);
          opp.vel.multiplyScalar(0.22);
          this.spawnTurfBurst(opp.pos, 5, '#facc15');
        }
      }
    }
  }

  public triggerSlideTackle() {
    if (this.phase !== 'playing' || !this.controlled) return;
    this.sound.unlock();
    const p = this.controlled;
    if (p.tackleCooldown > 0 || p.actionLockTimer > 0) return;

    const dx = this.ball.pos.x - p.pos.x;
    const dz = this.ball.pos.z - p.pos.z;
    const d = Math.hypot(dx, dz);
    let tx = Math.sin(p.facing);
    let tz = Math.cos(p.facing);
    if (d < 5.8 && d > 0.2) {
      tx = dx / d;
      tz = dz / d;
      p.facing = Math.atan2(tx, tz);
    }

    p.anim.state = 'slideTackle';
    p.anim.stateTime = 0;
    p.anim.stateDuration = 0.62;
    p.actionLockTimer = 0.56;
    p.tackleCooldown = 0.92;
    p.vel.set(tx * 11.8, 0, tz * 11.8);
    this.sound.playTackle();
    this.spawnTurfBurst(p.pos, 12, '#3b7f36');

    if (this.isMultiplayer) {
      this.sendMp({ type: 'action', kind: 'slide', dirX: tx, dirZ: tz, power: 1 });
    }
  }

  public triggerQuickTackleOrPress() {
    if (this.phase !== 'playing' || !this.controlled) return;
    const p = this.controlled;
    if (p.tackleCooldown > 0 || p.actionLockTimer > 0) return;
    const distBall = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
    if (distBall < 2.55 + PITCH.ballRadius) {
      p.anim.state = 'standingTackle';
      p.anim.stateTime = 0;
      p.anim.stateDuration = 0.34;
      const bx = this.ball.pos.x - p.pos.x;
      const bz = this.ball.pos.z - p.pos.z;
      const sinF = Math.sin(p.facing);
      const cosF = Math.cos(p.facing);
      p.anim.warpActive = true;
      p.anim.warpTargetX = bx * cosF - bz * sinF;
      p.anim.warpTargetY = this.ball.pos.y;
      p.anim.warpTargetZ = bx * sinF + bz * cosF;
      p.anim.warpFoot = 'right';
      p.actionLockTimer = 0.24;
      p.tackleCooldown = 0.52;
      this.sound.playTackle();

      if (this.isMultiplayer) {
        this.sendMp({
          type: 'action',
          kind: 'tackle',
          dirX: Math.sin(p.facing),
          dirZ: Math.cos(p.facing),
          power: 1,
        });
      } else if (
        this.ball.owner &&
        this.ball.owner.team !== p.team &&
        isBallHitByStandingTackle(
          p.pos.x,
          p.pos.z,
          p.facing,
          this.ball.pos.x,
          this.ball.pos.y,
          this.ball.pos.z
        )
      ) {
        this.dispossess(p, this.ball.owner);
      }
    }
  }

  public addLookDelta(dx: number, dy: number) {
    // Camera rotation only — NEVER affects shot curve!
    const dyaw = -dx * 0.0058;
    const dpitch = -dy * 0.0042;
    this.lookYawOffset = normalizeAngle(this.lookYawOffset + dyaw);
    this.lookPitchOffset = THREE.MathUtils.clamp(this.lookPitchOffset + dpitch, -0.4, 0.4);
  }

  private handleKeyDown(e: KeyboardEvent) {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    this.sound.unlock();
    const isRepeat = Boolean(this.keyState[code]);
    this.keyState[code] = true;

    if (isRepeat) return;

    if (code === 'KeyC' || code === 'KeyV') {
      this.toggleCamera();
    } else if (code === 'Escape' || code === 'KeyP') {
      if (
        !this.isMultiplayer &&
        (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'kickoff')
      ) {
        this.togglePause();
      }
    } else if (code === 'KeyF' || code === 'KeyI') {
      if (this.controlled?.isGK) {
        this.triggerGkRush();
      } else if (this.isMyTeamAttacking()) {
        this.triggerSkillMove();
      } else {
        this.triggerSlideTackle();
      }
    } else if (code === 'KeyQ' && this.controlled?.isGK) {
      this.triggerGkDive('left');
    } else if (code === 'KeyE' && this.controlled?.isGK) {
      this.triggerGkDive('right');
    } else if (code === 'Space' && this.controlled?.isGK && this.ball.owner === this.controlled) {
      this.triggerGkPunt();
    } else if (code === 'KeyR' && this.config.mode === 'practice') {
      this.resetKickoff('home');
    }
  }

  private handleKeyUp(e: KeyboardEvent) {
    this.keyState[e.code] = false;
  }

  private syncKeyboardToInput() {
    const kx =
      (this.keyState['KeyD'] || this.keyState['ArrowRight'] ? 1 : 0) -
      (this.keyState['KeyA'] || this.keyState['ArrowLeft'] ? 1 : 0);
    const ky =
      (this.keyState['KeyW'] || this.keyState['ArrowUp'] ? 1 : 0) -
      (this.keyState['KeyS'] || this.keyState['ArrowDown'] ? 1 : 0);

    if (kx !== 0 || ky !== 0) {
      this._kbMoveActive = true;
      this.input.moveX = kx;
      this.input.moveY = ky;
    } else if (this._kbMoveActive) {
      this._kbMoveActive = false;
      this.input.moveX = 0;
      this.input.moveY = 0;
    }

    const kbSprint = Boolean(this.keyState['ShiftLeft'] || this.keyState['ShiftRight']);
    const kbShoot = Boolean(this.keyState['Space'] || this.keyState['KeyJ']);
    const kbFinesse = Boolean(this.keyState['KeyZ']);
    const kbPower = Boolean(this.keyState['KeyF']);
    const kbLob = Boolean(this.keyState['KeyX']);
    const kbPass = Boolean(this.keyState['KeyE'] || this.keyState['KeyK']);
    const kbThrough = Boolean(this.keyState['KeyQ'] || this.keyState['KeyL']);

    if (kbSprint) this._sprintFromKb = true;
    else if (this._sprintFromKb) {
      this._sprintFromKb = false;
      this.input.sprint = false;
    }
    if (kbSprint) this.input.sprint = true;

    if (!this.controlled?.isGK) {
      if (kbFinesse) {
        this._finesseFromKb = true;
        this.input.finesseHeld = true;
      } else if (this._finesseFromKb) {
        this._finesseFromKb = false;
        this.input.finesseHeld = false;
      }

      if (kbPower) {
        this._powerFromKb = true;
        this.input.shootHeld = true;
        this.input.shootModifier = 'power';
      } else if (this._powerFromKb) {
        this._powerFromKb = false;
        this.input.shootHeld = false;
        this.input.shootModifier = 'normal';
      } else if (kbShoot) {
        this._shootFromKb = true;
        this.input.shootHeld = true;
        this.input.shootModifier = kbLob ? 'lob' : 'normal';
      } else if (this._shootFromKb) {
        this._shootFromKb = false;
        this.input.shootHeld = false;
        this.input.shootModifier = 'normal';
      }

      if (kbPass) {
        this._passFromKb = true;
        this.input.passHeld = true;
      } else if (this._passFromKb) {
        this._passFromKb = false;
        this.input.passHeld = false;
      }

      if (kbThrough) {
        this._throughFromKb = true;
        this.input.throughHeld = true;
      } else if (this._throughFromKb) {
        this._throughFromKb = false;
        this.input.throughHeld = false;
      }
    }

    if (this.input.lookDeltaX !== 0 || this.input.lookDeltaY !== 0) {
      this.addLookDelta(this.input.lookDeltaX, this.input.lookDeltaY);
      this.input.lookDeltaX = 0;
      this.input.lookDeltaY = 0;
    }
  }

  private hasBallPossession(p: SimPlayer | null | undefined): boolean {
    if (!p) return false;
    if (this.ball.owner === p) return true;
    if (
      !this.ball.owner &&
      p.kickCooldown <= 0 &&
      p.stunTimer <= 0 &&
      this.ball.pickupLockTimer <= 0.12
    ) {
      const d = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
      const maxD = p.isGK ? 2.15 : 1.95;
      const maxY = p.isGK ? 2.35 : 1.75;
      if (d < maxD && this.ball.pos.y < maxY) return true;
    }
    return false;
  }

  private isMyTeamAttacking(): boolean {
    if (this.config.mode === 'practice') return true;
    if (!this.controlled) return this.ball.lastTouchTeam === this.myTeam;
    if (this.hasBallPossession(this.controlled)) return true;
    if (this.ball.owner) return this.ball.owner.team === this.myTeam;
    const dCtrl = Math.hypot(
      this.ball.pos.x - this.controlled.pos.x,
      this.ball.pos.z - this.controlled.pos.z
    );
    return this.ball.lastTouchTeam === this.myTeam || dCtrl < 4.5;
  }

  private updateFirstPersonHeadVisibility() {
    if (this.firstPersonHeadHidden) {
      this.firstPersonHeadHidden.rig.headGroup.visible = true;
      this.firstPersonHeadHidden = null;
    }
    if (this.config.camera === 'first' && this.phase !== 'menu' && this.controlled) {
      this.controlled.rig.headGroup.visible = false;
      this.firstPersonHeadHidden = this.controlled;
    }
  }

  private updateSelectionVisuals() {
    for (const p of this.players) {
      const isCtrl = p === this.controlled && this.phase !== 'menu' && p.active;
      p.rig.selectRing.visible = isCtrl;
      p.rig.targetRing.visible =
        p.active &&
        p === this.intendedReceiver &&
        p !== this.controlled &&
        this.phase === 'playing' &&
        !this.controlled.isGK;
    }
  }

  private spawnTurfBurst(pos: THREE.Vector3, count: number, hexColor: string) {
    const c = new THREE.Color(hexColor);
    let spawned = 0;
    for (let i = 0; i < this.turfPool.length && spawned < count; i++) {
      const pt = this.turfPool[i];
      if (pt.life <= 0) {
        pt.pos.set(
          pos.x + (Math.random() - 0.5) * 0.4,
          Math.max(0.05, pos.y + 0.08),
          pos.z + (Math.random() - 0.5) * 0.4
        );
        pt.vel.set(
          (Math.random() - 0.5) * 4.5,
          2.2 + Math.random() * 3.8,
          (Math.random() - 0.5) * 4.5
        );
        pt.maxLife = 0.42 + Math.random() * 0.48;
        pt.life = pt.maxLife;
        pt.size = 0.8 + Math.random() * 1.1;
        pt.color.copy(c);
        pt.noGravity = false;
        spawned++;
      }
    }
  }

  private spawnCurveTrailParticle(pos: THREE.Vector3) {
    for (let i = 0; i < this.turfPool.length; i++) {
      const pt = this.turfPool[i];
      if (pt.life <= 0) {
        pt.pos.copy(pos);
        pt.vel.set((Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4);
        pt.maxLife = 0.36;
        pt.life = pt.maxLife;
        pt.size = 1.65;
        pt.color.set('#38bdf8');
        pt.noGravity = true;
        break;
      }
    }
  }

  private spawnFireTrailBurst(pos: THREE.Vector3, count = 2) {
    const palette = ['#fef08a', '#f97316', '#ef4444', '#fb923c'];
    let spawned = 0;
    for (let i = 0; i < this.turfPool.length && spawned < count; i++) {
      const pt = this.turfPool[i];
      if (pt.life <= 0) {
        pt.pos.set(
          pos.x + (Math.random() - 0.5) * 0.28,
          pos.y + (Math.random() - 0.5) * 0.28,
          pos.z + (Math.random() - 0.5) * 0.28
        );
        pt.vel.set(
          (Math.random() - 0.5) * 1.8,
          1.2 + Math.random() * 2.2,
          (Math.random() - 0.5) * 1.8
        );
        pt.maxLife = 0.28 + Math.random() * 0.22;
        pt.life = pt.maxLife;
        pt.size = 1.9 + Math.random() * 1.3;
        pt.color.set(palette[Math.floor(Math.random() * palette.length)]);
        pt.noGravity = true;
        spawned++;
      }
    }
  }

  private spawnGoalConfetti(pos: THREE.Vector3, team: TeamId) {
    const palette =
      team === 'home' ? ['#3b82f6', '#f8fafc', '#34d399'] : ['#ef4444', '#facc15', '#f8fafc'];
    for (let i = 0; i < 42; i++) {
      const pt = this.turfPool[i % this.turfPool.length];
      pt.pos.set(pos.x + (Math.random() - 0.5) * 5, 1.8 + Math.random() * 2.2, pos.z);
      pt.vel.set((Math.random() - 0.5) * 7.5, 4.2 + Math.random() * 5.2, (Math.random() - 0.5) * 6);
      pt.maxLife = 1.5 + Math.random() * 1.2;
      pt.life = pt.maxLife;
      pt.size = 1.5;
      pt.color.set(palette[i % palette.length]);
      pt.noGravity = false;
    }
  }

  private updateParticles(dt: number) {
    let anyChange = false;
    for (let i = 0; i < this.turfPool.length; i++) {
      const pt = this.turfPool[i];
      if (pt.life > 0) {
        anyChange = true;
        pt.life -= dt;
        if (!pt.noGravity) {
          pt.vel.y -= 9.81 * dt;
        }
        pt.pos.addScaledVector(pt.vel, dt);
        if (pt.pos.y < 0.02) {
          pt.pos.y = 0.02;
          pt.vel.multiplyScalar(0.3);
        }
        const s = pt.life > 0 ? Math.min(1, pt.life / (pt.maxLife * 0.4)) * pt.size : 0;
        _turfDummy.position.copy(pt.pos);
        _turfDummy.rotation.set(pt.life * 6, pt.life * 4, pt.life * 3);
        _turfDummy.scale.setScalar(s);
        _turfDummy.updateMatrix();
        this.turfMesh.setMatrixAt(i, _turfDummy.matrix);
        this.turfMesh.setColorAt(i, pt.color);
      }
    }
    if (anyChange) {
      this.turfMesh.instanceMatrix.needsUpdate = true;
      if (this.turfMesh.instanceColor) this.turfMesh.instanceColor.needsUpdate = true;
    }
  }

  private findBestPassTarget(
    passer: SimPlayer,
    dirX: number,
    dirZ: number,
    isThrough: boolean
  ): SimPlayer | null {
    let best: SimPlayer | null = null;
    let bestScore = -Infinity;
    const len = Math.hypot(dirX, dirZ);
    const nx = len > 0.1 ? dirX / len : Math.sin(passer.facing);
    const nz = len > 0.1 ? dirZ / len : Math.cos(passer.facing);

    for (const m of this.players) {
      if (!m.active || m.team !== passer.team || m === passer) continue;
      if (m.isGK && isThrough) continue;
      const dx = m.pos.x - passer.pos.x;
      const dz = m.pos.z - passer.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2 || dist > 64) continue;

      const dot = (dx * nx + dz * nz) / dist;
      if (dot < -0.22) continue;

      let minDefDist = 6;
      for (const o of this.players) {
        if (!o.active || o.team === passer.team) continue;
        const t = THREE.MathUtils.clamp(
          ((o.pos.x - passer.pos.x) * dx + (o.pos.z - passer.pos.z) * dz) / (dist * dist),
          0.1,
          0.9
        );
        const cx = passer.pos.x + dx * t;
        const cz = passer.pos.z + dz * t;
        const dLine = Math.hypot(o.pos.x - cx, o.pos.z - cz);
        if (dLine < minDefDist) minDefDist = dLine;
      }

      const forwardBonus = passer.team === 'home' ? dz * 0.028 : -dz * 0.028;
      const opennessBonus = Math.min(4.5, minDefDist) * 0.25;
      const score = dot * 3.1 - dist * 0.012 + forwardBonus + opennessBonus + (m.isGK ? -1.8 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = m;
      }
    }
    return best;
  }

  private executeKick(
    kicker: SimPlayer,
    dirX: number,
    dirZ: number,
    power: number,
    kind: 'shoot' | 'finesse' | 'lob' | 'power' | 'volley' | 'pass' | 'through',
    loftPass = false,
    finesseQuality = 0.72,
    finesseLate = false,
    forcedTarget: SimPlayer | null = null,
    finesseRed = false
  ) {
    const pwr = THREE.MathUtils.clamp(power, 0.28, 1.0);

    if (this.isMultiplayer && kicker === this.controlled) {
      this.sendMp({
        type: 'action',
        kind,
        dirX,
        dirZ,
        power: pwr,
        loft: loftPass,
        finesseQuality: kind === 'finesse' || kind === 'power' ? finesseQuality : undefined,
        finesseLate: kind === 'finesse' || kind === 'power' ? finesseLate : undefined,
        finesseRed: kind === 'finesse' || kind === 'power' ? finesseRed : undefined,
      });
      kicker.anim.state = kind === 'pass' || kind === 'through' ? 'pass' : 'kick';
      kicker.anim.stateTime = 0;
      kicker.anim.kickPower = kind === 'power' || kind === 'volley' ? 1.0 : pwr;
      if (kind === 'volley') {
        kicker.anim.curveSpin = 0;
        this.trailLastKind = 'volleyFire';
        this.volleyFlameTimer = 1.85;
        this.cameraShake = Math.max(this.cameraShake, 0.48);
        this.spawnFireTrailBurst(this.ball.pos, 14);
      } else if (kind === 'finesse') {
        const inward = (kicker.pos.x > 0.4 ? -1 : 1) * (kicker.team === 'home' ? 1 : -1);
        kicker.anim.curveSpin = (finesseRed ? -inward : inward) * (0.5 + finesseQuality * 0.5);
        this.trailLastKind = finesseRed ? 'finesseRed' : 'finesseGood';
      } else if (kind === 'power') {
        kicker.anim.curveSpin = 0;
        this.trailLastKind = finesseRed ? 'powerRed' : 'powerGreen';
        this.cameraShake = Math.max(this.cameraShake, finesseRed ? 0.22 : 0.42);
      } else {
        kicker.anim.curveSpin = 0;
        if (kind === 'shoot' || kind === 'lob') this.trailLastKind = 'normal';
      }
      kicker.actionLockTimer = 0.28;
      this.sound.playKick(
        kind === 'power' || kind === 'volley' ? 1.0 : kind === 'pass' || kind === 'through' ? 0.52 : 0.78
      );
      return;
    }

    const distBall = Math.hypot(this.ball.pos.x - kicker.pos.x, this.ball.pos.z - kicker.pos.z);
    const maxReach = kind === 'volley' ? 3.35 : 2.6;
    if (this.ball.owner !== kicker && distBall > maxReach) return;

    this.ball.owner = null;
    this.ball.lastTouchTeam = kicker.team;
    this.ball.lastTouchPlayer = kicker;
    this.ball.pickupLockTimer = 0.24;
    kicker.kickCooldown = 0.34;
    kicker.actionLockTimer = 0.28;

    const len = Math.hypot(dirX, dirZ) || 1;
    let nx = dirX / len;
    let nz = dirZ / len;
    let speed = 22;
    let vy = 2.8;
    let spinY = 0;
    let shotTopspin: number | null = null;

    if (kind === 'shoot' || kind === 'finesse' || kind === 'lob' || kind === 'power' || kind === 'volley') {
      this.ball.shotTimer = kind === 'power' || kind === 'volley' ? 2.6 : 2.3;
      const goalZ = kicker.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;
      const toGoalX = -kicker.pos.x;
      const toGoalZ = goalZ - kicker.pos.z;
      const gLen = Math.hypot(toGoalX, toGoalZ) || 1;
      const align = (nx * toGoalX + nz * toGoalZ) / gLen;

      if (kind === 'volley') {
        // BLAZING AIRBORNE VOLLEY: regardless of shot color, rockets straight into a sharp corner with flames!
        const cornerSign =
          kicker.pos.x > 0.5 ? -1 : kicker.pos.x < -0.5 ? 1 : Math.random() > 0.5 ? 1 : -1;
        const cornerX = cornerSign * (PITCH.goalWidth * 0.418);
        const targetY = Math.random() < 0.72
          ? PITCH.goalHeight - 0.45 - Math.random() * 0.18
          : 0.75 + Math.random() * 0.55;
        speed = 41;
        shotTopspin = 28;
        spinY = 0;
        const solved = solveDippingShot(
          this.ball.pos.x,
          this.ball.pos.y,
          this.ball.pos.z,
          cornerX,
          targetY,
          goalZ,
          speed,
          shotTopspin,
          0
        );
        nx = solved.nx;
        nz = solved.nz;
        vy = solved.vy;
        this.trailLastKind = 'volleyFire';
        this.volleyFlameTimer = 1.9;
        this.spawnFireTrailBurst(this.ball.pos, 18);
      } else if (kind === 'finesse') {
        // Timed Plase:
        // - Green or yellow -> soars HIGH with dramatic inward curl, dropping cleanly inside the far corner!
        // - Red -> curves the OPPOSITE (wrong) direction away from goal!
        const q = THREE.MathUtils.clamp(finesseQuality, 0, 1);
        const inwardSign = (kicker.pos.x > 0.4 ? -1 : 1) * (kicker.team === 'home' ? 1 : -1);

        if (!finesseRed) {
          const farCornerX = (kicker.pos.x > 0.4 ? -1 : 1) * (PITCH.goalWidth * 0.405);
          const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 0.85;
          const targetX = THREE.MathUtils.clamp(
            farCornerX + scatter,
            -PITCH.goalWidth * 0.43,
            PITCH.goalWidth * 0.43
          );
          const targetY = THREE.MathUtils.clamp(
            1.78 + q * 0.34,
            1.55,
            PITCH.goalHeight - 0.38
          );
          speed = 20 + q * 6.5; // crisp readable soaring hang-time (~20..26.5 m/s)
          spinY = inwardSign * (14 + q * 14); // unmistakable aerial curve bending back into corner!
          shotTopspin = 15 + q * 9; // climbs high and dips sharply under crossbar!
          const solved = solveDippingShot(
            this.ball.pos.x,
            this.ball.pos.y,
            this.ball.pos.z,
            targetX,
            targetY,
            goalZ,
            speed,
            shotTopspin,
            spinY
          );
          const assist = align > -0.35 ? 0.65 + q * 0.35 : 0.35;
          nx = THREE.MathUtils.lerp(nx, solved.nx, assist);
          nz = THREE.MathUtils.lerp(nz, solved.nz, assist);
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
          vy = solved.vy;
          this.trailLastKind = 'finesseGood';
        } else {
          // Red zone: wrong-way outward bend away from goal!
          if (align > -0.25) {
            const wrongSideX =
              (kicker.pos.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.9 + (1 - q) * 5.2);
            const ax = wrongSideX - kicker.pos.x;
            const az = goalZ - kicker.pos.z;
            const aLen = Math.hypot(ax, az) || 1;
            nx = THREE.MathUtils.lerp(nx, ax / aLen, 0.75);
            nz = THREE.MathUtils.lerp(nz, az / aLen, 0.75);
            const nL = Math.hypot(nx, nz) || 1;
            nx /= nL;
            nz /= nL;
          }
          spinY = -inwardSign * (16 + (1 - q) * 12);
          speed = 16.5 + q * 5.5;
          shotTopspin = 9;
          vy = finesseLate ? 8.2 + (1 - q) * 6.5 : 4.2 + (1 - q) * 2.6;
          this.trailLastKind = 'finesseRed';
        }
      } else if (kind === 'power') {
        // 2-second wind-up Long / Power Shot!
        const q = THREE.MathUtils.clamp(finesseQuality, 0, 1);
        const isGreen = !finesseRed && q >= 0.82;
        if (isGreen) {
          // Soaring high-arc thunderbolt diving straight into top-bins ("tam doksan") or sharp corner!
          const cornerSign =
            kicker.pos.x > 0.5 ? -1 : kicker.pos.x < -0.5 ? 1 : Math.random() > 0.5 ? 1 : -1;
          const cornerX = cornerSign * (PITCH.goalWidth * 0.422);
          const goDoksan = Math.random() < 0.74;
          const targetY = goDoksan
            ? PITCH.goalHeight - 0.42 - Math.random() * 0.14 // ~1.99..2.13m right under crossbar!
            : 0.48 + Math.random() * 0.25;
          speed = 38 + ((q - 0.82) / 0.18) * 6; // 38..44 m/s screaming dipping rocket!
          shotTopspin = goDoksan ? 32 + (q - 0.82) * 28 : 25; // climbs dramatically high & dips hard!
          spinY = 0;
          const solved = solveDippingShot(
            this.ball.pos.x,
            this.ball.pos.y,
            this.ball.pos.z,
            cornerX,
            targetY,
            goalZ,
            speed,
            shotTopspin,
            0
          );
          nx = solved.nx;
          nz = solved.nz;
          vy = solved.vy;
          this.trailLastKind = 'powerGreen';
        } else if (!finesseRed) {
          // Yellow Power Shot: soaring dipping arc still dropping inside the goal frame!
          const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 1.65;
          const targetX = THREE.MathUtils.clamp(scatter, -PITCH.goalWidth * 0.42, PITCH.goalWidth * 0.42);
          const targetY = THREE.MathUtils.clamp(1.65 + q * 0.42, 1.4, PITCH.goalHeight - 0.4);
          speed = 29 + q * 8;
          shotTopspin = 22 + q * 8;
          spinY = 0;
          const solved = solveDippingShot(
            this.ball.pos.x,
            this.ball.pos.y,
            this.ball.pos.z,
            targetX,
            targetY,
            goalZ,
            speed,
            shotTopspin,
            0
          );
          const assist = align > -0.3 ? 0.68 + q * 0.28 : 0.4;
          nx = THREE.MathUtils.lerp(nx, solved.nx, assist);
          nz = THREE.MathUtils.lerp(nz, solved.nz, assist);
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
          vy = solved.vy;
          this.trailLastKind = 'powerGreen';
        } else {
          const missSide =
            (kicker.pos.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.78 + (1 - q) * 6.5);
          const ax = missSide - kicker.pos.x;
          const az = goalZ - kicker.pos.z;
          const aLen = Math.hypot(ax, az) || 1;
          nx = ax / aLen;
          nz = az / aLen;
          speed = 22 + q * 7;
          shotTopspin = 9;
          vy = finesseLate ? 10.5 + (1 - q) * 6.0 : 5.5 + (1 - q) * 3.8;
          spinY = (kicker.pos.x >= 0 ? 1 : -1) * (kicker.team === 'home' ? 1 : -1) * 14;
          this.trailLastKind = 'powerRed';
        }
      } else if (kind === 'shoot') {
        // Assisted normal shot — reduced camera-angle weight, NO camera-whip curve!
        if (align > -0.15) {
          const targetCornerX = THREE.MathUtils.clamp(
            kicker.pos.x * 0.2 + nx * 4.5,
            -PITCH.goalWidth * 0.42,
            PITCH.goalWidth * 0.42
          );
          const ax = targetCornerX - kicker.pos.x;
          const az = goalZ - kicker.pos.z;
          const aLen = Math.hypot(ax, az) || 1;
          nx = THREE.MathUtils.lerp(nx, ax / aLen, 0.76);
          nz = THREE.MathUtils.lerp(nz, az / aLen, 0.76);
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
        }
        speed = 20 + pwr * 12;
        vy = 3.1 + pwr * 4.0;
        spinY = 0;
        this.trailLastKind = 'normal';
      } else {
        // High dipping Lob / Chip shot
        if (align > 0.05) {
          const ax = -kicker.pos.x * 0.4;
          const az = goalZ - kicker.pos.z;
          const aLen = Math.hypot(ax, az) || 1;
          nx = THREE.MathUtils.lerp(nx, ax / aLen, 0.52);
          nz = THREE.MathUtils.lerp(nz, az / aLen, 0.52);
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
        }
        speed = 13 + pwr * 7.5;
        vy = 8.4 + pwr * 4.4;
        this.trailLastKind = 'normal';
      }

      if (kicker.team === 'home') this.shotsHome++;
      else this.shotsAway++;
      this.cameraShake = Math.max(
        this.cameraShake,
        kind === 'power' ? (finesseRed ? 0.22 : 0.44) : 0.16 + pwr * 0.22
      );
      if (this.phase === 'playing') {
        this.triggerCinematicCamera('shot', kind === 'power' ? 1.5 : 1.25);
      }
      this.spawnTurfBurst(this.ball.pos, kind === 'power' ? 14 : 8, '#418e3b');
      this.sound.playKick(kind === 'power' ? 1.0 : 0.65 + pwr * 0.35);
      kicker.anim.state = 'kick';
      kicker.anim.kickPower = kind === 'power' ? 1.0 : pwr;
      kicker.anim.stateDuration = 0.44;
      kicker.anim.curveSpin = THREE.MathUtils.clamp(spinY / 22, -1, 1);
    } else {
      this.ball.shotTimer = 0;
      const target = forcedTarget || this.findBestPassTarget(kicker, nx, nz, kind === 'through');
      if (target) {
        target.callPassTimer = 0;
        target.anim.callingPass = false;
        const attackDir = kicker.team === 'home' ? 1 : -1;
        const leadTime = kind === 'through' ? 1.0 : 0.42;
        const tx = target.pos.x + target.vel.x * leadTime;
        const tz =
          target.pos.z + target.vel.z * leadTime + (kind === 'through' ? attackDir * 5.8 : 0);
        const dx = tx - this.ball.pos.x;
        const dz = tz - this.ball.pos.z;
        const dist = Math.hypot(dx, dz) || 1;
        nx = dx / dist;
        nz = dz / dist;
        speed = THREE.MathUtils.clamp(dist * 0.82 + 9.5 + pwr * 5.2, 11.5, 26);
        vy = loftPass
          ? THREE.MathUtils.clamp(5.2 + dist * 0.13, 5.4, 11.0)
          : THREE.MathUtils.clamp(1.1 + dist * 0.085 + pwr * 1.1, 1.2, 4.9);
      } else {
        speed = 14 + pwr * 9;
        vy = loftPass ? 6.6 : 1.8 + pwr * 1.5;
      }

      if (kicker.team === 'home') this.passesHome++;
      this.sound.playKick(0.45 + pwr * 0.28);
      kicker.anim.state = 'pass';
      kicker.anim.kickPower = 0.58;
      kicker.anim.stateDuration = 0.32;
      kicker.anim.curveSpin = 0;
    }

    kicker.anim.stateTime = 0;
    kicker.anim.kickFoot = Math.random() > 0.2 ? 'right' : 'left';
    kicker.facing = Math.atan2(nx, nz);

    // Motion Warping: align kicking foot cleanly onto the ball's real local contact point!
    const relBx = this.ball.pos.x - kicker.pos.x;
    const relBz = this.ball.pos.z - kicker.pos.z;
    const sinF = Math.sin(kicker.facing);
    const cosF = Math.cos(kicker.facing);
    kicker.anim.warpActive = true;
    kicker.anim.warpTargetX = relBx * cosF - relBz * sinF;
    kicker.anim.warpTargetY = this.ball.pos.y;
    kicker.anim.warpTargetZ = Math.max(0.28, relBx * sinF + relBz * cosF);
    kicker.anim.warpFoot = kicker.anim.kickFoot;

    this.ball.vel.set(nx * speed, vy, nz * speed);
    const omegaHoriz = shotTopspin !== null ? shotTopspin : speed * 1.35;
    this.ball.omega.set(nz * omegaHoriz, spinY, -nx * omegaHoriz);
  }

  private dispossess(tackler: SimPlayer, victim: SimPlayer) {
    if (victim.stunTimer > 0) return;
    victim.stunTimer = 0.72;
    victim.actionLockTimer = 0.4;
    this.ball.owner = tackler;
    this.ball.lastTouchTeam = tackler.team;
    this.ball.lastTouchPlayer = tackler;
    this.ball.pickupLockTimer = 0.28;
    tackler.tackleCooldown = 0.62;
    if (tackler.team === 'home') this.tacklesHome++;
    if (victim.team === this.myTeam && tackler.team !== this.myTeam) {
      this.triggerCinematicCamera('turnover', 1.85);
    }
    this.sound.playTackle();
    this.spawnTurfBurst(this.ball.pos, 9, '#3d8638');
  }

  private triggerCinematicCamera(
    mode: 'turnover' | 'goal' | 'kickoff' | 'shot',
    duration: number
  ) {
    if (this.phase === 'menu' || this.phase === 'paused') return;
    if (mode !== 'goal' && this.phase === 'goal') return;
    if (mode !== 'goal' && mode !== 'kickoff' && this.cineCooldown > 0 && this.cineMode !== 'none') {
      return;
    }
    this.cineMode = mode;
    this.cineDuration = Math.max(0.4, duration);
    this.cineTimer = this.cineDuration;
    this.cineCooldown = mode === 'turnover' ? 2.8 : 1.4;
  }

  private stepPhysics(dt: number) {
    if (this.ball.pickupLockTimer > 0) this.ball.pickupLockTimer -= dt;
    if (this.crowdBoost > 0) this.crowdBoost = Math.max(0, this.crowdBoost - dt * 0.26);
    if (this.cameraShake > 0) this.cameraShake = Math.max(0, this.cameraShake - dt * 1.9);
    if (this.cineCooldown > 0) this.cineCooldown = Math.max(0, this.cineCooldown - dt);

    // Detect possession turnover automatically (works in both solo & online!)
    const currOwnerTeam = this.ball.owner?.team ?? null;
    if (currOwnerTeam && currOwnerTeam !== this.prevBallOwnerTeam) {
      if (this.prevBallOwnerTeam === this.myTeam && currOwnerTeam !== this.myTeam && this.phase === 'playing') {
        this.triggerCinematicCamera('turnover', 1.8);
      }
      this.prevBallOwnerTeam = currOwnerTeam;
    }

    if (this.isMultiplayer) {
      // Heartbeat ping every 2.5s
      this.pingTimer += dt;
      if (this.pingTimer >= 2.5) {
        this.pingTimer = 0;
        this.sendMp({ type: 'ping', t: performance.now() });
      }

      if (this.phase === 'playing') {
        this.processControlledPlayer(dt);
        const p = this.controlled;
        if (p.isGK) {
          p.facing = p.team === 'home' ? 0 : Math.PI;
          const minZ = p.team === 'home' ? -PITCH.halfLength + 0.55 : PITCH.halfLength - PITCH.penaltyLength - 6;
          const maxZ = p.team === 'home' ? -PITCH.halfLength + PITCH.penaltyLength + 6 : PITCH.halfLength - 0.55;
          p.pos.z = THREE.MathUtils.clamp(p.pos.z + p.vel.z * dt, minZ, maxZ);
          p.pos.x = THREE.MathUtils.clamp(p.pos.x + p.vel.x * dt, -PITCH.penaltyWidth * 0.5, PITCH.penaltyWidth * 0.5);
        } else {
          p.pos.x = THREE.MathUtils.clamp(
            p.pos.x + p.vel.x * dt,
            -PITCH.halfWidth - 2.2,
            PITCH.halfWidth + 2.2
          );
          p.pos.z = THREE.MathUtils.clamp(
            p.pos.z + p.vel.z * dt,
            -PITCH.halfLength - 1.2,
            PITCH.halfLength + 1.2
          );
        }
        p.anim.speed = Math.hypot(p.vel.x, p.vel.z);
        p.anim.hasBall = this.hasBallPossession(p);
        if (p.actionLockTimer > 0) p.actionLockTimer -= dt;
        if (p.tackleCooldown > 0) p.tackleCooldown -= dt;
        if (p.skillCooldown > 0) p.skillCooldown -= dt;
        if (p.callPassTimer > 0) {
          p.callPassTimer -= dt;
          p.anim.callingPass = p.callPassTimer > 0 && !p.anim.hasBall;
        }
        if (p.actionLockTimer <= 0) {
          p.anim.state = p.anim.speed > 0.35 ? 'locomotion' : 'idle';
        }
      }

      for (const p of this.players) {
        if (!p.active) continue;
        if (p === this.controlled && this.phase === 'playing') continue;
        p.pos.lerp(p.netTargetPos, 1 - Math.exp(-16 * dt));
        p.facing = p.isGK
          ? p.team === 'home'
            ? 0
            : Math.PI
          : dampAngle(p.facing, p.netTargetFacing, 16, dt);
        if (this.phase === 'goal') {
          p.anim.state = p.team === this.lastGoalTeam && !p.isGK ? 'celebrate' : 'idle';
        }
      }

      // Smooth dribble tether for local player in multiplayer (zero rubber-band delay!)
      if (this.controlled && this.ball.owner === this.controlled && this.phase === 'playing') {
        const o = this.controlled;
        const fX = Math.sin(o.facing);
        const fZ = Math.cos(o.facing);
        const dDist = o.isGK ? 0.48 : 0.58;
        this.ball.pos.x = THREE.MathUtils.damp(this.ball.pos.x, o.pos.x + fX * dDist, 28, dt);
        this.ball.pos.z = THREE.MathUtils.damp(this.ball.pos.z, o.pos.z + fZ * dDist, 28, dt);
        this.ball.pos.y = THREE.MathUtils.damp(this.ball.pos.y, o.isGK ? 1.15 : PITCH.ballRadius, 22, dt);
      } else {
        this.ball.pos.lerp(this.ball.netTargetPos, 1 - Math.exp(-22 * dt));
      }
      this.ball.mesh.position.copy(this.ball.pos);
      const omegaLen = this.ball.omega.length();
      if (omegaLen > 0.08) {
        _ballSpinAxis.copy(this.ball.omega).divideScalar(omegaLen);
        _qStep.setFromAxisAngle(_ballSpinAxis, omegaLen * dt);
        this.ball.mesh.quaternion.premultiply(_qStep);
      }
      // Dynamic airborne shot ribbon trail & fire embers in multiplayer too!
      this.updateBallTrail(dt);
      if (this.volleyFlameTimer > 0) this.volleyFlameTimer = Math.max(0, this.volleyFlameTimer - dt);
      if (!this.ball.owner && this.ball.pos.y > PITCH.ballRadius + 0.08) {
        if (this.trailLastKind === 'volleyFire' || this.volleyFlameTimer > 0) {
          this.fireParticleTimer += dt;
          if (this.fireParticleTimer >= 0.012) {
            this.fireParticleTimer = 0;
            this.spawnFireTrailBurst(this.ball.pos, 2);
          }
        } else if (Math.abs(this.ball.omega.y) > 7) {
          this.trailTimer += dt;
          if (this.trailTimer >= 0.018) {
            this.trailTimer = 0;
            this.spawnCurveTrailParticle(this.ball.pos);
          }
        }
      }
      this.updateBallShadow();

      this.mpSendTimer += dt;
      if (this.mpSendTimer >= 0.045 && this.controlled) {
        this.mpSendTimer = 0;
        const c = this.controlled;
        const r2 = (n: number) => Math.round(n * 100) / 100;
        const r1 = (n: number) => Math.round(n * 10) / 10;
        this.sendMp({
          type: 'input',
          x: r2(c.pos.x),
          z: r2(c.pos.z),
          vx: r1(c.vel.x),
          vz: r1(c.vel.z),
          facing: r2(c.facing),
          anim: c.anim.state,
          stamina: r2(c.stamina),
        });
      }
      return;
    }

    // ---------------- LOCAL / SOLO / PRACTICE SIMULATION ----------------
    if (this.phase === 'kickoff') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.phase = 'playing';
        this.bannerText = '';
      }
    } else if (this.phase === 'goal') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        const concedingTeam: TeamId = this.lastGoalTeam === 'home' ? 'away' : 'home';
        this.resetKickoff(concedingTeam);
      }
    } else if (this.phase === 'playing') {
      if (this.config.mode !== 'practice') {
        this.clockSec += dt;
        if (this.clockSec >= this.config.matchDurationSec) {
          this.phase = 'ended';
          this.sound.playWhistle('double');
          this.bannerText = 'MAÇ SONA ERDİ';
          this.emitHud();
          return;
        }
      }
      if (this.ball.owner?.team === 'home') this.possHomeTime += dt;
      else if (this.ball.owner?.team === 'away') this.possAwayTime += dt;
    }

    if (this.phase === 'playing') {
      this.processControlledPlayer(dt);
      this.processAIPlayers(dt);
    } else if (this.phase === 'goal') {
      const concedingTeam: TeamId = this.lastGoalTeam === 'home' ? 'away' : 'home';
      const celebrating = this.phaseTimer > 1.8;
      for (const p of this.players) {
        if (!p.active) continue;
        p.anim.callingPass = false;
        if (celebrating) {
          p.anim.state = p.team === this.lastGoalTeam && !p.isGK ? 'celebrate' : 'idle';
          p.vel.multiplyScalar(Math.exp(-5 * dt));
          if (p.isGK) p.facing = p.team === 'home' ? 0 : Math.PI;
        } else {
          // Jog smoothly back to kickoff/santra spot
          let tx = p.homePos.x;
          let tz = p.homePos.z;
          if (p.role === 'FW' && p.number === (p.team === 'home' ? 10 : 9)) {
            tx = 0;
            tz =
              p.team === concedingTeam
                ? p.team === 'home'
                  ? -1.4
                  : 1.4
                : p.team === 'home'
                  ? -6.5
                  : 6.5;
          }
          const dx = tx - p.pos.x;
          const dz = tz - p.pos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.55) {
            const spd = Math.min(5.6, dist * 2.1);
            p.vel.x = THREE.MathUtils.damp(p.vel.x, (dx / dist) * spd, 7.5, dt);
            p.vel.z = THREE.MathUtils.damp(p.vel.z, (dz / dist) * spd, 7.5, dt);
            p.anim.state = 'locomotion';
            p.facing = p.isGK
              ? p.team === 'home'
                ? 0
                : Math.PI
              : dampAngle(p.facing, Math.atan2(dx, dz), 9.0, dt);
          } else {
            p.vel.x = THREE.MathUtils.damp(p.vel.x, 0, 10, dt);
            p.vel.z = THREE.MathUtils.damp(p.vel.z, 0, 10, dt);
            p.anim.state = 'idle';
            p.facing = p.team === 'home' ? 0 : Math.PI;
          }
        }
      }
    } else if (this.phase === 'menu') {
      for (const p of this.players) {
        p.anim.state = 'idle';
        p.anim.callingPass = false;
      }
    }

    for (const p of this.players) {
      if (!p.active) continue;
      if (p.actionLockTimer > 0) p.actionLockTimer -= dt;
      if (p.tackleCooldown > 0) p.tackleCooldown -= dt;
      if (p.skillCooldown > 0) p.skillCooldown -= dt;
      if (p.kickCooldown > 0) p.kickCooldown -= dt;
      if (p.stunTimer > 0) p.stunTimer -= dt;
      if (p.callPassTimer > 0) p.callPassTimer -= dt;
      p.anim.callingPass = p.callPassTimer > 0 && this.ball.owner !== p;

      if (p.anim.state === 'slideTackle' && p.actionLockTimer > 0) {
        p.vel.multiplyScalar(Math.exp(-2.8 * dt));
        if (
          this.ball.owner !== p &&
          isBallHitBySlide(
            p.pos.x,
            p.pos.z,
            p.facing,
            this.ball.pos.x,
            this.ball.pos.y,
            this.ball.pos.z
          )
        ) {
          if (this.ball.owner && this.ball.owner.team !== p.team && !this.ball.owner.isGK) {
            this.dispossess(p, this.ball.owner);
          } else if (!this.ball.owner && this.ball.pickupLockTimer <= 0.14) {
            this.ball.owner = p;
            this.ball.shotTimer = 0;
            this.ball.lastTouchTeam = p.team;
            this.ball.lastTouchPlayer = p;
            p.callPassTimer = 0;
            p.anim.callingPass = false;
          }
        }
      } else if (
        !this.isMultiplayer &&
        this.phase === 'playing' &&
        !p.isGK &&
        p.stunTimer <= 0 &&
        p.tackleCooldown <= 0 &&
        this.ball.owner &&
        this.ball.owner.team !== p.team &&
        !this.ball.owner.isGK &&
        this.ball.pickupLockTimer <= 0 &&
        isBallHitByBodyContact(
          p.pos.x,
          p.pos.z,
          p.facing,
          this.ball.pos.x,
          this.ball.pos.y,
          this.ball.pos.z,
          p === this.controlled
        )
      ) {
        this.dispossess(p, this.ball.owner);
      }

      if ((p.anim.state === 'gkDiveLeft' || p.anim.state === 'gkDiveRight') && p.actionLockTimer > 0) {
        p.vel.multiplyScalar(Math.exp(-2.8 * dt));
        if (p === this.controlled && p.isGK) {
          this.checkGkDiveSave(p, p.anim.gkDiveHeight || 'mid');
        }
      }

      if (p.isGK) {
        p.facing = p.team === 'home' ? 0 : Math.PI;
        const minZ = p.team === 'home' ? -PITCH.halfLength + 0.55 : PITCH.halfLength - PITCH.penaltyLength - 6;
        const maxZ = p.team === 'home' ? -PITCH.halfLength + PITCH.penaltyLength + 6 : PITCH.halfLength - 0.55;
        p.pos.z = THREE.MathUtils.clamp(p.pos.z + p.vel.z * dt, minZ, maxZ);
        p.pos.x = THREE.MathUtils.clamp(p.pos.x + p.vel.x * dt, -PITCH.penaltyWidth * 0.5, PITCH.penaltyWidth * 0.5);
      } else {
        p.pos.x = THREE.MathUtils.clamp(
          p.pos.x + p.vel.x * dt,
          -PITCH.halfWidth - 2.2,
          PITCH.halfWidth + 2.2
        );
        p.pos.z = THREE.MathUtils.clamp(
          p.pos.z + p.vel.z * dt,
          -PITCH.halfLength - 1.2,
          PITCH.halfLength + 1.2
        );
      }

      const speed = Math.hypot(p.vel.x, p.vel.z);
      p.anim.speed = speed;
      p.anim.hasBall = this.ball.owner === p;

      if (p.actionLockTimer <= 0 && this.phase === 'playing') {
        p.anim.state = speed > 0.35 ? 'locomotion' : 'idle';
      }
    }

    // Soft player-player body separation
    for (let i = 0; i < this.players.length; i++) {
      const a = this.players[i];
      if (!a.active) continue;
      for (let j = i + 1; j < this.players.length; j++) {
        const b = this.players[j];
        if (!b.active) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const dSq = dx * dx + dz * dz;
        const minD = 0.9;
        if (dSq > 0.0001 && dSq < minD * minD) {
          const d = Math.sqrt(dSq);
          const push = (minD - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          a.pos.x -= nx * push;
          a.pos.z -= nz * push;
          b.pos.x += nx * push;
          b.pos.z += nz * push;
        }
      }
    }

    this.stepBallPhysics(dt);
  }

  private processControlledPlayer(dt: number) {
    const p = this.controlled;
    if (!p) return;

    const gkBaseYaw = p.team === 'home' ? 0 : Math.PI;
    // In 1st-person mode, movement & view yaw are driven directly by USER manual look (decoupled from body rotation!)
    const baseYaw = p.isGK ? gkBaseYaw : this.lookYawOffset;
    const fwdX = Math.sin(baseYaw);
    const fwdZ = Math.cos(baseYaw);
    const rightX = -fwdZ;
    const rightZ = fwdX;

    let ix = this.input.moveX;
    let iy = this.input.moveY;
    const mag = Math.hypot(ix, iy);
    if (mag > 1) {
      ix /= mag;
      iy /= mag;
    }

    const pressing =
      this.input.pressHeld &&
      this.ball.owner !== null &&
      this.ball.owner.team !== p.team;

    if (pressing && p.actionLockTimer <= 0 && p.stunTimer <= 0 && !p.isGK) {
      const dx = this.ball.pos.x - p.pos.x;
      const dz = this.ball.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz) || 1;
      const spd = p.sprintSpeed * 0.98;
      p.vel.x = THREE.MathUtils.damp(p.vel.x, (dx / d) * spd, 12.5, dt);
      p.vel.z = THREE.MathUtils.damp(p.vel.z, (dz / d) * spd, 12.5, dt);
      p.facing = dampAngle(p.facing, Math.atan2(dx, dz), 15, dt);
      if (
        p.tackleCooldown <= 0 &&
        isBallHitByStandingTackle(
          p.pos.x,
          p.pos.z,
          p.facing,
          this.ball.pos.x,
          this.ball.pos.y,
          this.ball.pos.z
        )
      ) {
        p.anim.state = 'standingTackle';
        p.anim.stateTime = 0;
        p.anim.stateDuration = 0.28;
        if (this.isMultiplayer) {
          this.triggerQuickTackleOrPress();
        } else if (this.ball.owner) {
          this.dispossess(p, this.ball.owner);
        }
      }
    } else if (p.actionLockTimer <= 0) {
      let desiredX = rightX * ix + fwdX * iy;
      let desiredZ = rightZ * ix + fwdZ * iy;
      const dLen = Math.hypot(desiredX, desiredZ);

      const sprinting = this.input.sprint && p.stamina > 0.06 && dLen > 0.14;
      if (sprinting) p.stamina = Math.max(0, p.stamina - dt * 0.16);
      else p.stamina = Math.min(1, p.stamina + dt * (dLen < 0.1 ? 0.3 : 0.13));

      const hasBall = this.ball.owner === p;
      const baseTop = (sprinting ? p.sprintSpeed : p.maxSpeed) * (hasBall ? 0.96 : 1.0);
      const stunSlow = p.stunTimer > 0 ? 0.48 : 1.0;
      const topSpeed = baseTop * stunSlow;
      if (dLen > 0.04) {
        desiredX /= dLen;
        desiredZ /= dLen;
        const throttle = Math.min(1, mag);
        // Responsive athletic physics: slightly tighter grip when dribbling, smooth inertia on hard reversals
        const currSpd = Math.hypot(p.vel.x, p.vel.z);
        const dotVel =
          currSpd > 0.4 ? (p.vel.x * desiredX + p.vel.z * desiredZ) / currSpd : 1;
        const isCut = dotVel < 0.25 && currSpd > 3.0;
        const accel = isCut ? 17.5 : hasBall ? 14.5 : 13.8;
        p.vel.x = THREE.MathUtils.damp(p.vel.x, desiredX * topSpeed * throttle, accel, dt);
        p.vel.z = THREE.MathUtils.damp(p.vel.z, desiredZ * topSpeed * throttle, accel, dt);

        if (p.isGK) {
          p.facing = gkBaseYaw;
          p.anim.turnLean = 0;
        } else {
          const targetFacing = Math.atan2(desiredX, desiredZ);
          const turnDiff = normalizeAngle(targetFacing - p.facing);
          p.anim.turnLean = THREE.MathUtils.damp(p.anim.turnLean, turnDiff * 1.15, 16, dt);
          p.facing = dampAngle(p.facing, targetFacing, hasBall ? 17 : 15, dt);
        }
      } else {
        p.vel.x = THREE.MathUtils.damp(p.vel.x, 0, hasBall ? 14 : 11.5, dt);
        p.vel.z = THREE.MathUtils.damp(p.vel.z, 0, hasBall ? 14 : 11.5, dt);
        p.anim.turnLean = THREE.MathUtils.damp(p.anim.turnLean, 0, 12, dt);
        if (p.isGK) {
          p.facing = gkBaseYaw;
        }
      }
    }

    // Receiver highlight ring
    this.intendedReceiver = this.findBestPassTarget(p, Math.sin(p.facing), Math.cos(p.facing), false);
    this.updateSelectionVisuals();

    if (p.isGK) {
      // Goalkeeper auto-collects dribbling opponents and loose non-shot balls ONLY; shots use save mechanics
      const dBall = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
      const ballSpeed = this.ball.vel.length();
      const isLiveShot = this.ball.shotTimer > 0 && ballSpeed > 7.0;
      const opponentClose =
        this.ball.owner !== null &&
        this.ball.owner.team !== p.team &&
        dBall < 1.58 &&
        this.ball.pos.y < 1.95;
      const looseClose =
        !this.ball.owner &&
        !isLiveShot &&
        this.ball.pickupLockTimer <= 0 &&
        dBall < 1.58 &&
        this.ball.pos.y < 2.35;
      if (!this.isMultiplayer && p.kickCooldown <= 0 && (opponentClose || looseClose)) {
        if (this.ball.owner && this.ball.owner.team !== p.team) {
          this.ball.owner.stunTimer = 0.65;
          this.ball.owner.actionLockTimer = 0.25;
        }
        this.ball.owner = p;
        this.ball.lastTouchTeam = p.team;
        this.ball.lastTouchPlayer = p;
        this.ball.pickupLockTimer = 0.35;
        this.ball.shotTimer = 0;
        p.anim.state = 'gkCatch';
        p.anim.stateTime = 0;
        p.actionLockTimer = 0.28;
        this.sound.playKick(0.42);
      } else if (
        !this.isMultiplayer &&
        isLiveShot &&
        !this.ball.owner &&
        this.ball.pickupLockTimer <= 0 &&
        dBall < 1.48 &&
        this.ball.pos.y < 2.48
      ) {
        // Standing shot save check (not instant guaranteed pickup)
        const lateralOffset = Math.abs(this.ball.pos.x - p.pos.x);
        const heightPenalty = THREE.MathUtils.clamp((this.ball.pos.y - 0.75) / 1.75, 0, 1) * 0.46;
        const speedPenalty = THREE.MathUtils.clamp((ballSpeed - 13) / 25, 0, 1) * 0.52;
        const offsetPenalty = THREE.MathUtils.clamp((lateralOffset - 0.55) / 1.7, 0, 1) * 0.34;
        const curlPenalty = THREE.MathUtils.clamp((Math.abs(this.ball.omega.y) - 6) / 20, 0, 1) * 0.22;
        const saveChance =
          ballSpeed < 16.5 && lateralOffset < 1.25 && this.ball.pos.y < 1.85
            ? 0.96
            : THREE.MathUtils.clamp(0.86 - heightPenalty - speedPenalty - offsetPenalty - curlPenalty, 0.08, 0.96);
        if (Math.random() < saveChance) {
          this.ball.owner = p;
          this.ball.lastTouchTeam = p.team;
          this.ball.lastTouchPlayer = p;
          this.ball.pickupLockTimer = 0.35;
          this.ball.shotTimer = 0;
          p.anim.state = 'gkCatch';
          p.anim.stateTime = 0;
          p.actionLockTimer = 0.28;
          this.sound.playKick(0.42);
        } else {
          this.ball.pickupLockTimer = 0.45;
        }
      }
      this.powerCharge = 0;
      this.powerKind = 'none';
      this.finesseTimingPos = 0;
      this.finesseQualityLabel = '';
      return;
    }

    const aimX = Math.sin(p.facing);
    const aimZ = Math.cos(p.facing);
    const iHaveBall = this.hasBallPossession(p);
    const distBallAir = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
    // Airborne incoming ball before it bounces: triggers blazing Volley Fire Shot regardless of shot color!
    const isVolleyOpportunity =
      !this.ball.owner &&
      this.ball.pos.y > PITCH.ballRadius + 0.14 &&
      this.ball.pos.y < 2.38 &&
      distBallAir < 3.25 &&
      p.kickCooldown <= 0;

    if (
      isVolleyOpportunity &&
      ((this.input.shootHeld && !this.wasShootHeld) ||
        (this.input.finesseHeld && !this.wasFinesseHeld))
    ) {
      this.executeKick(p, aimX, aimZ, 1.0, 'volley');
      this.powerCharge = 0;
      this.powerKind = 'none';
      this.powerShotActive = false;
      this.finesseTimingPos = 0;
      this.finesseQualityLabel = '';
      this.wasShootHeld = this.input.shootHeld;
      this.wasFinesseHeld = this.input.finesseHeld;
      this.wasPassHeld = this.input.passHeld;
      this.wasThroughHeld = this.input.throughHeld;
      return;
    }

    // 2-second Power Long Shot (swipe right on Shoot button OR hold F key; fires on release!)
    const powerTrigger = this.input.shootHeld && this.input.shootModifier === 'power';
    if (
      !this.powerShotActive &&
      powerTrigger &&
      iHaveBall &&
      p.kickCooldown <= 0 &&
      (!this.wasShootHeld || this.shotModLocked !== 'power')
    ) {
      this.powerShotActive = true;
      this.powerShotTimer = 0;
      this.finesseTimingPos = 0.04;
      this.finesseQualityLabel = evaluateFinesseTiming(this.finesseTimingPos).label;
      this.powerShotGoalX = 0;
      this.powerShotGoalZ = p.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;
      this.shotModLocked = 'power';
    }

    if (this.powerShotActive) {
      if (!iHaveBall && this.powerShotTimer > 0.2 && this.ball.owner && this.ball.owner !== p) {
        // Lost ball cleanly during wind-up -> cancel
        this.powerShotActive = false;
        this.powerShotTimer = 0;
        this.powerCharge = 0;
        this.powerKind = 'none';
        this.finesseTimingPos = 0;
        this.finesseQualityLabel = '';
      } else {
        this.powerShotTimer = Math.min(this.POWER_SHOT_DURATION, this.powerShotTimer + dt);
        // Player plants feet and faces opposing goal during wind-up while screen zooms in
        p.vel.x = THREE.MathUtils.damp(p.vel.x, 0, 12, dt);
        p.vel.z = THREE.MathUtils.damp(p.vel.z, 0, 12, dt);
        const goalFacing = Math.atan2(this.powerShotGoalX - p.pos.x, this.powerShotGoalZ - p.pos.z);
        p.facing = dampAngle(p.facing, goalFacing, 10, dt);

        // Single clean sweep 0.04 -> 1.0 across the 2.0s wind-up (green sweet spot ~1.17s - 1.67s)
        this.finesseTimingPos = THREE.MathUtils.clamp(
          0.04 + (this.powerShotTimer / this.POWER_SHOT_DURATION) * 0.96,
          0.04,
          1.0
        );
        const ev = evaluateFinesseTiming(this.finesseTimingPos);
        this.finesseQualityLabel = ev.label;
        this.powerKind = 'power';
        this.powerCharge = THREE.MathUtils.clamp(this.powerShotTimer / this.POWER_SHOT_DURATION, 0, 1);

        // Fire immediately when the user stops holding (or auto-fire at 2.0s)
        const released = !this.input.shootHeld;
        const timedOut = this.powerShotTimer >= this.POWER_SHOT_DURATION;
        if (released || timedOut) {
          this.executeKick(
            p,
            Math.sin(p.facing),
            Math.cos(p.facing),
            THREE.MathUtils.clamp(0.32 + this.powerCharge * 0.68, 0.32, 1.0),
            'power',
            false,
            ev.quality,
            ev.late,
            null,
            ev.isRed
          );
          this.powerShotActive = false;
          this.powerShotTimer = 0;
          this.shotModLocked = this.input.shootHeld ? 'power' : 'normal';
          this.powerCharge = 0;
          this.powerKind = 'none';
          this.finesseTimingPos = 0;
          this.finesseQualityLabel = '';
        }
      }
      this.wasShootHeld = this.input.shootHeld;
      this.wasFinesseHeld = false;
      this.wasPassHeld = this.input.passHeld;
      this.wasThroughHeld = this.input.throughHeld;
      return;
    }

    // Dedicated TIMED GREEN-ZONE PLASE (hold finesse button / Z key OR swipe-down on shoot)
    const finesseActive =
      this.input.finesseHeld || (this.input.shootHeld && this.input.shootModifier === 'finesse');
    if (finesseActive) {
      if (!this.wasFinesseHeld) {
        this.finesseTimingPos = 0.04;
        this.powerCharge = 0.35;
      } else {
        this.finesseTimingPos = Math.min(1, this.finesseTimingPos + dt * 0.82);
        this.powerCharge = THREE.MathUtils.clamp(0.35 + this.finesseTimingPos * 0.65, 0.35, 1);
      }
      this.powerKind = 'finesse';
      this.finesseQualityLabel = evaluateFinesseTiming(this.finesseTimingPos).label;
    } else if (this.wasFinesseHeld) {
      const ev = evaluateFinesseTiming(this.finesseTimingPos);
      this.executeKick(
        p,
        aimX,
        aimZ,
        this.powerCharge,
        'finesse',
        false,
        ev.quality,
        ev.late,
        null,
        ev.isRed
      );
      this.powerCharge = 0;
      this.powerKind = 'none';
      this.finesseTimingPos = 0;
      this.finesseQualityLabel = '';
    } else {
      // Standard Shot / Lob charging
      if (this.input.shootHeld) {
        if (!this.wasShootHeld) {
          this.powerCharge = 0.14;
          this.shotModLocked = this.input.shootModifier;
        } else {
          this.shotModLocked = this.input.shootModifier;
          this.powerCharge = Math.min(1, this.powerCharge + dt * 1.15);
        }
        this.powerKind = this.shotModLocked === 'lob' ? 'lob' : 'shoot';
      } else if (
        this.wasShootHeld &&
        this.shotModLocked !== 'finesse' &&
        this.shotModLocked !== 'power'
      ) {
        this.executeKick(
          p,
          aimX,
          aimZ,
          this.powerCharge,
          this.shotModLocked === 'lob' ? 'lob' : 'shoot'
        );
        this.powerCharge = 0;
        this.powerKind = 'none';
      }
    }

    // Pass OR Call for Pass when off-ball!
    if (this.input.passHeld) {
      if (!this.wasPassHeld && !iHaveBall) {
        this.requestCallForPass();
      } else if (iHaveBall) {
        if (!this.wasPassHeld) this.powerCharge = 0.16;
        else this.powerCharge = Math.min(1, this.powerCharge + dt * 1.25);
        this.powerKind = 'pass';
      }
    } else if (this.wasPassHeld) {
      if (this.powerKind === 'pass') {
        this.executeKick(p, aimX, aimZ, this.powerCharge, 'pass', this.input.passLoft);
        this.powerCharge = 0;
        this.powerKind = 'none';
      }
    }

    if (this.input.throughHeld) {
      if (!this.wasThroughHeld) this.powerCharge = 0.16;
      else this.powerCharge = Math.min(1, this.powerCharge + dt * 1.25);
      this.powerKind = 'through';
    } else if (this.wasThroughHeld) {
      this.executeKick(p, aimX, aimZ, this.powerCharge, 'through', false);
      this.powerCharge = 0;
      this.powerKind = 'none';
    }

    this.wasFinesseHeld = finesseActive;
    this.wasShootHeld = this.input.shootHeld;
    this.wasPassHeld = this.input.passHeld;
    this.wasThroughHeld = this.input.throughHeld;
  }

  private processAIPlayers(dt: number) {
    const diffMult =
      this.config.difficulty === 'easy' ? 0.78 : this.config.difficulty === 'pro' ? 1.01 : 0.91;

    const owner = this.ball.owner;
    const ownerTeam = owner ? owner.team : null;
    const ownerX = owner ? owner.pos.x : this.ball.pos.x;
    const ownerZ = owner ? owner.pos.z : this.ball.pos.z;

    // Pick single closest non-GK chaser per team ONLY when that team doesn't own the ball!
    // If a loose ball is already closer to the human controlled player, don't let a bot rush into them.
    let awayChaser: SimPlayer | null = null;
    let awayChaserD = Infinity;
    let homeChaser: SimPlayer | null = null;
    let homeChaserD = Infinity;
    let controlledLooseDist = Infinity;
    if (!owner && this.controlled && this.controlled.active && !this.controlled.isGK) {
      controlledLooseDist = Math.hypot(
        this.controlled.pos.x - this.ball.pos.x,
        this.controlled.pos.z - this.ball.pos.z
      );
    }

    for (const p of this.players) {
      if (!p.active || p.isGK) continue;
      const d = p.pos.distanceToSquared(this.ball.pos);
      if (p.team === 'away' && ownerTeam !== 'away' && d < awayChaserD) {
        awayChaserD = d;
        awayChaser = p;
      }
      if (p.team === 'home' && ownerTeam !== 'home' && p !== this.controlled && d < homeChaserD) {
        homeChaserD = d;
        homeChaser = p;
      }
    }
    // Let the controlled player take loose balls within reach instead of a bot crowding them
    if (
      !owner &&
      homeChaser &&
      controlledLooseDist < 10.5 &&
      controlledLooseDist <= Math.sqrt(homeChaserD) + 1.8
    ) {
      homeChaser = null;
    }

    for (const p of this.players) {
      if (!p.active) continue;
      if (p === this.controlled && this.phase === 'playing') continue;
      if (p.actionLockTimer > 0) continue;

      if (p.isGK) {
        this.processGoalkeeperAI(p, dt, diffMult);
        continue;
      }

      const attackDir = p.team === 'home' ? 1 : -1;
      const oppGoalZ = p.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;
      const hasBall = this.ball.owner === p;

      if (hasBall) {
        // PRIORITY: Immediately pass to the FIRST teammate who raised their arm calling for the ball!
        const callers = this.players
          .filter((m) => m.active && m.team === p.team && m !== p && m.callPassTimer > 0)
          .sort((a, b) => a.callPassSeq - b.callPassSeq);
        if (callers.length > 0 && p.kickCooldown <= 0) {
          const target = callers[0];
          const dx = target.pos.x - p.pos.x;
          const dz = target.pos.z - p.pos.z;
          const dist = Math.hypot(dx, dz);
          this.executeKick(p, dx, dz, 0.72, 'pass', dist > 20, 0.72, false, target);
          continue;
        }

        const distGoal = Math.hypot(p.pos.x, oppGoalZ - p.pos.z);
        if (distGoal < 19.5 && p.kickCooldown <= 0 && Math.random() < dt * 3.6) {
          const cornerX = (Math.random() > 0.5 ? 1 : -1) * (1.5 + Math.random() * 1.9);
          const aiQuality =
            this.config.difficulty === 'easy'
              ? 0.56
              : this.config.difficulty === 'pro'
                ? 0.78
                : 0.68;
          this.executeKick(
            p,
            cornerX - p.pos.x,
            oppGoalZ - p.pos.z,
            0.58 + Math.random() * 0.28,
            Math.random() > 0.45 ? 'shoot' : 'finesse',
            false,
            aiQuality
          );
          continue;
        }

        // Smart bot passing inclination: look for open/forward teammates rather than only dribbling straight!
        const nextPassTime = this.botPassTimer.get(p.id) ?? 0;
        if (p.kickCooldown <= 0 && this.elapsed >= nextPassTime) {
          const oppNear = this.players.some(
            (o) =>
              o.active &&
              o.team !== p.team &&
              !o.isGK &&
              Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z) < 6.2
          );
          if (oppNear || Math.random() < dt * 0.72) {
            let bestMate: SimPlayer | null = null;
            let bestMateScore = -Infinity;
            for (const m of this.players) {
              if (!m.active || m.team !== p.team || m === p || m.isGK) continue;
              const md = Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z);
              if (md < 5.5 || md > 32) continue;
              const advance = (m.pos.z - p.pos.z) * attackDir;
              if (advance < -4.5) continue;
              let minDef = 12;
              for (const o of this.players) {
                if (!o.active || o.team === p.team) continue;
                const od = Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z);
                if (od < minDef) minDef = od;
              }
              const score = advance * 0.35 + minDef * 0.8 + Math.random() * 2.2 - md * 0.08;
              if (score > bestMateScore) {
                bestMateScore = score;
                bestMate = m;
              }
            }
            if (bestMate && (oppNear || bestMateScore > 3.5)) {
              const mdx = bestMate.pos.x - p.pos.x;
              const mdz = bestMate.pos.z - p.pos.z;
              const mDist = Math.hypot(mdx, mdz);
              this.botPassTimer.set(p.id, this.elapsed + 1.15 + Math.random() * 1.1);
              this.executeKick(p, mdx, mdz, 0.68, 'pass', mDist > 18, 0.72, false, bestMate);
              continue;
            }
          }
        }

        // Dynamic lateral left/right weaving instead of running straight forward!
        let phase = this.botWeavePhase.get(p.id);
        if (phase === undefined) {
          phase = Math.random() * Math.PI * 2;
          this.botWeavePhase.set(p.id, phase);
        }
        const weaveX = Math.sin(this.elapsed * 1.55 + phase) * 8.5 + Math.sin(this.elapsed * 0.68 + phase * 1.7) * 5.0;
        const targetLaneX = THREE.MathUtils.clamp(weaveX - p.pos.x * 0.35, -14, 14);
        const dirX = targetLaneX;
        const dirZ = (oppGoalZ - p.pos.z) * 0.85;
        const len = Math.hypot(dirX, dirZ) || 1;
        const spd = p.maxSpeed * 0.9 * diffMult;
        p.vel.x = THREE.MathUtils.damp(p.vel.x, (dirX / len) * spd, 9.0, dt);
        p.vel.z = THREE.MathUtils.damp(p.vel.z, (dirZ / len) * spd, 9.0, dt);
        p.facing = dampAngle(p.facing, Math.atan2(dirX, dirZ), 11, dt);
        continue;
      }

      const shouldChase =
        (p.team === 'away' && p === awayChaser && this.ball.owner?.team !== 'away') ||
        (p.team === 'home' && p === homeChaser && this.ball.owner?.team !== 'home');

      if (shouldChase) {
        if (p.stunTimer > 0) {
          p.vel.x = THREE.MathUtils.damp(p.vel.x, 0, 8, dt);
          p.vel.z = THREE.MathUtils.damp(p.vel.z, 0, 8, dt);
          continue;
        }
        const dx = this.ball.pos.x - p.pos.x;
        const dz = this.ball.pos.z - p.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        const spd = p.maxSpeed * 0.99 * (p.team === 'away' ? diffMult : 0.98);
        p.vel.x = THREE.MathUtils.damp(p.vel.x, (dx / d) * spd, 10.5, dt);
        p.vel.z = THREE.MathUtils.damp(p.vel.z, (dz / d) * spd, 10.5, dt);
        p.facing = dampAngle(p.facing, Math.atan2(dx, dz), 12, dt);

        // Proactive ball-winning standing tackle (blocked when stunned!)
        if (
          this.ball.owner &&
          this.ball.owner.team !== p.team &&
          d < 1.56 &&
          p.tackleCooldown <= 0 &&
          p.stunTimer <= 0
        ) {
          const tackleRate =
            this.config.difficulty === 'easy'
              ? 1.1
              : this.config.difficulty === 'pro'
                ? 2.8
                : 1.9;
          if (Math.random() < tackleRate * dt) {
            p.anim.state = 'standingTackle';
            p.anim.stateTime = 0;
            p.anim.stateDuration = 0.3;
            p.actionLockTimer = 0.24;
            this.dispossess(p, this.ball.owner);
          }
        }
      } else {
        // Independent off-ball intent: when a teammate has the ball, open up to the opposite flank,
        // make diagonal runs, drop into open pockets, or roam freely instead of following the ball!
        let intent = this.botIntents.get(p.id);
        if (!intent) {
          intent = createBotIntent();
          this.botIntents.set(p.id, intent);
        }

        const mates = this.botMatesScratch;
        mates.length = 0;
        for (const mate of this.players) {
          if (!mate.active || mate === p || mate.team !== p.team || mate.isGK) continue;
          mates.push({ x: mate.pos.x, z: mate.pos.z, isOwner: mate === owner });
        }

        computeBotOffBallTarget(
          intent,
          this.elapsed,
          p.team,
          p.role,
          p.homePos.x,
          p.homePos.z,
          p.pos.x,
          p.pos.z,
          this.ball.pos.x,
          this.ball.pos.z,
          ownerTeam,
          ownerX,
          ownerZ,
          mates,
          this.botTargetScratch
        );

        const dx = this.botTargetScratch.x - p.pos.x;
        const dz = this.botTargetScratch.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 1.2) {
          const spd = Math.min(p.maxSpeed * this.botTargetScratch.speedRatio, d * 1.55);
          p.vel.x = THREE.MathUtils.damp(p.vel.x, (dx / d) * spd, 8.0, dt);
          p.vel.z = THREE.MathUtils.damp(p.vel.z, (dz / d) * spd, 8.0, dt);
          p.facing = dampAngle(p.facing, Math.atan2(dx, dz), 9.5, dt);
        } else {
          p.vel.x = THREE.MathUtils.damp(p.vel.x, 0, 8, dt);
          p.vel.z = THREE.MathUtils.damp(p.vel.z, 0, 8, dt);
          const toBallAngle = Math.atan2(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
          p.facing = dampAngle(p.facing, toBallAngle, 6, dt);
        }
      }
    }
  }

  private processGoalkeeperAI(gk: SimPlayer, dt: number, diffMult: number) {
    const goalLineZ = gk.team === 'home' ? -PITCH.halfLength + 1.4 : PITCH.halfLength - 1.4;
    const attackDir = gk.team === 'home' ? 1 : -1;

    if (this.ball.owner === gk && gk.kickCooldown <= 0) {
      // Check if someone called for a pass first!
      const callers = this.players
        .filter((m) => m.active && m.team === gk.team && m !== gk && m.callPassTimer > 0)
        .sort((a, b) => a.callPassSeq - b.callPassSeq);
      if (callers.length > 0) {
        const t = callers[0];
        this.executeKick(gk, t.pos.x - gk.pos.x, t.pos.z - gk.pos.z, 0.8, 'pass', true, 0.72, false, t);
      } else {
        this.executeKick(gk, (Math.random() - 0.5) * 0.55, attackDir, 0.78, 'pass', true);
      }
      return;
    }

    const distFromGoal = Math.abs(this.ball.pos.z - goalLineZ);
    const isGlidingShot = this.ball.shotTimer > 0 && this.ball.pos.y > PITCH.ballRadius + 0.02;

    // PREDICTIVE GOALKEEPING: roll forward the exact Magnus + drag + bounce trajectory!
    const pred = !this.ball.owner
      ? predictBallGoalIntercept(
          this.ball.pos.x,
          this.ball.pos.y,
          this.ball.pos.z,
          this.ball.vel.x,
          this.ball.vel.y,
          this.ball.vel.z,
          this.ball.omega.x,
          this.ball.omega.y,
          this.ball.omega.z,
          goalLineZ,
          PITCH.goalWidth,
          PITCH.goalHeight,
          isGlidingShot,
          _gkPred
        )
      : null;

    const baseStepOut = THREE.MathUtils.clamp((19 - distFromGoal) * 0.22, 0, 3.4);
    const boxRushWave =
      distFromGoal < 12.5 && (!this.ball.owner || this.ball.owner.team !== gk.team)
        ? Math.max(0, Math.sin(this.elapsed * 1.15 + (gk.team === 'home' ? 0 : 2.1))) * 1.65
        : 0;
    const stepOut = pred && pred.willCross && pred.tHit < 1.1
      ? THREE.MathUtils.clamp(baseStepOut * 0.45, 0, 1.5)
      : THREE.MathUtils.clamp(baseStepOut + boxRushWave, 0, 5.0);
    const targetZ = goalLineZ + attackDir * stepOut;

    // Pre-position smoothly toward the predicted CURVED goal-line crossing point!
    const desiredX =
      pred && pred.willCross && pred.tHit < 1.15 && Math.abs(pred.x) < PITCH.goalWidth * 0.85
        ? THREE.MathUtils.lerp(this.ball.pos.x * 0.45, pred.x, 0.72)
        : this.ball.pos.x * 0.65;
    const targetX = THREE.MathUtils.clamp(
      desiredX,
      -PITCH.goalWidth * 0.46,
      PITCH.goalWidth * 0.46
    );

    const dx = targetX - gk.pos.x;
    const dz = targetZ - gk.pos.z;
    const spd = gk.maxSpeed * (1.06 * diffMult);
    gk.vel.x = THREE.MathUtils.damp(gk.vel.x, THREE.MathUtils.clamp(dx * 5.2, -spd, spd), 12, dt);
    gk.vel.z = THREE.MathUtils.damp(gk.vel.z, THREE.MathUtils.clamp(dz * 3.8, -4.6, 4.6), 11, dt);
    // AI GK also stays strictly square/parallel to goal line
    gk.facing = gk.team === 'home' ? 0 : Math.PI;

    const dBall = Math.hypot(this.ball.pos.x - gk.pos.x, this.ball.pos.z - gk.pos.z);

    // Close-range auto-save when opponent dribbles right up to the GK
    if (
      this.ball.owner &&
      this.ball.owner.team !== gk.team &&
      dBall < 1.62 &&
      this.ball.pos.y < 1.95 &&
      gk.kickCooldown <= 0
    ) {
      const prevOwner = this.ball.owner;
      prevOwner.stunTimer = 0.65;
      prevOwner.actionLockTimer = 0.25;
      this.ball.owner = gk;
      this.ball.lastTouchTeam = gk.team;
      this.ball.lastTouchPlayer = gk;
      this.ball.pickupLockTimer = 0.35;
      this.ball.shotTimer = 0;
      gk.anim.state = 'gkCatch';
      gk.anim.stateTime = 0;
      gk.actionLockTimer = 0.28;
      this.sound.playKick(0.42);
      return;
    }

    const shotSpeed = this.ball.vel.length();

    if (
      pred &&
      pred.willCross &&
      pred.onTarget &&
      pred.tHit < 0.72 &&
      pred.tHit > 0.04 &&
      shotSpeed > 6.5 &&
      !this.ball.owner &&
      gk.tackleCooldown <= 0
    ) {
      const offsetX = pred.x - gk.pos.x;
      if (Math.abs(offsetX) < 4.3 && Math.abs(offsetX) > 0.44) {
        // Screen right is -X for home (looking +Z) and +X for away (looking -Z)
        const isScreenRight = gk.team === 'home' ? offsetX < 0 : offsetX > 0;
        gk.anim.state = isScreenRight ? 'gkDiveRight' : 'gkDiveLeft';
        gk.anim.gkDiveHeight = pred.y < 0.72 ? 'low' : pred.y > 1.52 ? 'high' : 'mid';
        // Motion Warping: calibrate dive apex height to the true predicted intercept height!
        gk.anim.warpActive = true;
        gk.anim.warpTargetY = pred.y;
        gk.anim.stateTime = 0;
        gk.anim.stateDuration = 0.72;
        gk.actionLockTimer = 0.56;
        gk.tackleCooldown = 1.15;
        const neededVx = offsetX / Math.max(0.22, pred.tHit * 0.92);
        const maxDiveVx = 9.4 * diffMult;
        gk.vel.x = THREE.MathUtils.clamp(neededVx, -maxDiveVx, maxDiveVx);
      }
    }

    const reach = gk.actionLockTimer > 0 ? 1.95 : 1.6;
    const maxHeightReach = 2.48;

    if (dBall < reach && this.ball.pos.y < maxHeightReach && this.ball.pickupLockTimer <= 0 && !this.ball.owner) {
      const isLiveShot = this.ball.shotTimer > 0 && shotSpeed > 7.0;
      // Loose non-shot balls entering tight range are cleanly collected
      if (!isLiveShot && dBall < 1.6) {
        this.ball.owner = gk;
        this.ball.lastTouchTeam = gk.team;
        this.ball.lastTouchPlayer = gk;
        this.ball.pickupLockTimer = 0.35;
        this.ball.shotTimer = 0;
        gk.anim.state = 'gkCatch';
        gk.anim.stateTime = 0;
        gk.actionLockTimer = 0.28;
        this.sound.playKick(0.4);
        return;
      }

      const lateralOffset = Math.abs(this.ball.pos.x - gk.pos.x);
      let saveChance: number;

      if (shotSpeed < 16.5 && lateralOffset < 1.25 && this.ball.pos.y < 1.85) {
        saveChance = 0.96;
      } else {
        const heightPenalty = THREE.MathUtils.clamp((this.ball.pos.y - 0.75) / 1.75, 0, 1) * 0.46;
        const speedPenalty = THREE.MathUtils.clamp((shotSpeed - 11) / 22, 0, 1) * 0.54;
        const powerShotBonusPenalty =
          shotSpeed > 35
            ? 0.58
            : shotSpeed > 27
              ? THREE.MathUtils.clamp((shotSpeed - 26) / 11, 0, 0.44)
              : 0;
        const offsetPenalty = THREE.MathUtils.clamp((lateralOffset - 0.55) / 1.7, 0, 1) * 0.34;
        const curlPenalty = THREE.MathUtils.clamp((Math.abs(this.ball.omega.y) - 8) / 22, 0, 1) * 0.22;
        const baseSkill =
          this.config.difficulty === 'easy' ? 0.68 : this.config.difficulty === 'pro' ? 0.87 : 0.78;
        saveChance = THREE.MathUtils.clamp(
          baseSkill - heightPenalty - speedPenalty - powerShotBonusPenalty - offsetPenalty - curlPenalty,
          0.02,
          0.96
        );
      }

      if (Math.random() < saveChance) {
        this.sound.playKick(0.45);
        this.ball.vel.x = (Math.random() - 0.5) * 9;
        this.ball.vel.z = attackDir * (8.5 + Math.random() * 5);
        this.ball.vel.y = 2.8;
        this.ball.omega.set(0, 0, 0);
        this.ball.pickupLockTimer = 0.34;
        this.ball.shotTimer = 0;
        this.ball.lastTouchTeam = gk.team;
        gk.anim.state = 'gkCatch';
        gk.anim.stateTime = 0;
      } else {
        this.ball.pickupLockTimer = 0.45;
      }
    }
  }

  private updateBallTrail(dt: number) {
    const b = this.ball;
    const speed = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
    const inAir = !b.owner && b.pos.y > PITCH.ballRadius + 0.08 && speed > 10.5;

    if (inAir) {
      this.trailFade = Math.min(1, this.trailFade + dt * 12);
      // Shift trail ring points back cleanly
      const maxShift = Math.min(this.trailCount, this.TRAIL_LEN - 1);
      for (let i = maxShift; i > 0; i--) {
        this.trailPoints[i].copy(this.trailPoints[i - 1]);
      }
      this.trailPoints[0].copy(b.pos);
      if (this.trailCount < this.TRAIL_LEN) this.trailCount++;

      // Dynamic color coding for clear flight reading!
      if (this.trailLastKind === 'volleyFire' || this.volleyFlameTimer > 0) {
        this.trailColorTarget.set('#ff6b00'); // roaring flame orange for airborne volley fire shot!
      } else if (this.trailLastKind === 'powerGreen' || speed > 36) {
        this.trailColorTarget.set('#facc15'); // blazing gold for green power shots
      } else if (this.trailLastKind === 'powerRed' || this.trailLastKind === 'finesseRed') {
        this.trailColorTarget.set('#ef4444'); // red warning trail for mis-timed red shots
      } else if (this.trailLastKind === 'finesseGood' || Math.abs(b.omega.y) > 8) {
        this.trailColorTarget.set('#38bdf8'); // vibrant cyan-blue for curving plase
      } else {
        this.trailColorTarget.set('#f0f9ff'); // crisp white-sky trail for normal shots / lobs
      }
      this.trailColorActive.lerp(this.trailColorTarget, 1 - Math.exp(-16 * dt));
    } else {
      this.trailFade = Math.max(0, this.trailFade - dt * 5.2);
      if (this.trailFade <= 0.01) {
        this.trailCount = 0;
        this.trailMesh.visible = false;
        return;
      }
    }

    if (this.trailCount < 2) {
      this.trailMesh.visible = false;
      return;
    }

    this.trailMesh.visible = true;
    const mat = this.trailMesh.material as THREE.MeshBasicMaterial;
    const isFire = this.trailLastKind === 'volleyFire' || this.volleyFlameTimer > 0;
    mat.opacity = (isFire ? 0.92 : 0.68) * this.trailFade;
    const isBigShot = isFire || this.trailLastKind === 'powerGreen' || speed > 34;
    const baseHalfW = isFire ? 0.36 : isBigShot ? 0.28 : Math.abs(b.omega.y) > 8 ? 0.23 : 0.17;

    // Build camera-facing tapered ribbon vertices in-place (zero GC)
    const camPos = this.camera.position;
    for (let i = 0; i < this.TRAIL_LEN; i++) {
      const idx = Math.min(i, this.trailCount - 1);
      const curr = this.trailPoints[idx];
      const next = this.trailPoints[Math.min(idx + 1, this.trailCount - 1)];
      _v1.subVectors(curr, next);
      if (_v1.lengthSq() < 0.00001) _v1.set(0, 0, 1);
      _v2.subVectors(camPos, curr);
      _v3.crossVectors(_v1, _v2).normalize();

      const t = i / (this.TRAIL_LEN - 1);
      const halfW = baseHalfW * (1 - t) * (1 - t * 0.35);
      const fade = (1 - t) * (1 - t);
      const vIdx = i * 6;

      this.trailPositions[vIdx] = curr.x + _v3.x * halfW;
      this.trailPositions[vIdx + 1] = curr.y + _v3.y * halfW;
      this.trailPositions[vIdx + 2] = curr.z + _v3.z * halfW;
      this.trailPositions[vIdx + 3] = curr.x - _v3.x * halfW;
      this.trailPositions[vIdx + 4] = curr.y - _v3.y * halfW;
      this.trailPositions[vIdx + 5] = curr.z - _v3.z * halfW;

      this.trailColors[vIdx] = this.trailColorActive.r * fade;
      this.trailColors[vIdx + 1] = this.trailColorActive.g * fade;
      this.trailColors[vIdx + 2] = this.trailColorActive.b * fade;
      this.trailColors[vIdx + 3] = this.trailColorActive.r * fade;
      this.trailColors[vIdx + 4] = this.trailColorActive.g * fade;
      this.trailColors[vIdx + 5] = this.trailColorActive.b * fade;
    }

    const posAttr = this.trailMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.trailMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private updateBallShadow() {
    const b = this.ball;
    const lp = this.stadium.keyLight.position;
    const lt = this.stadium.keyLight.target.position;
    const lx = lt.x - lp.x;
    const ly = Math.max(10, lp.y - lt.y);
    const lz = lt.z - lp.z;
    // Project subtle light-angle offset onto turf contact shadow
    const hShiftX = THREE.MathUtils.clamp((lx / ly) * b.pos.y * 0.45, -1.6, 1.6);
    const hShiftZ = THREE.MathUtils.clamp((lz / ly) * b.pos.y * 0.45, -1.6, 1.6);
    b.shadow.position.set(b.pos.x + hShiftX, 0.024, b.pos.z + hShiftZ);
    const shScale = THREE.MathUtils.clamp(0.95 + b.pos.y * 0.24, 0.85, 2.35);
    b.shadow.scale.setScalar(shScale);
    (b.shadow.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(
      0.78 - b.pos.y * 0.085,
      0.16,
      0.78
    );
  }

  private stepBallPhysics(dt: number) {
    const b = this.ball;
    const R = PITCH.ballRadius;

    if (b.owner) {
      const o = b.owner;
      const fwdX = Math.sin(o.facing);
      const fwdZ = Math.cos(o.facing);
      const rightX = -fwdZ;
      const rightZ = fwdX;
      const speed = Math.hypot(o.vel.x, o.vel.z);
      // Tighter foot-synced dribble touch swaying slightly left/right with each step!
      const strideSin = Math.sin(o.anim.stridePhase);
      const strideTouch = Math.abs(strideSin) * 0.12;
      const lateralTouch = strideSin * (speed > 0.8 ? 0.085 : 0.0);
      const dribbleDist = o.isGK ? 0.48 : 0.48 + Math.min(0.28, speed * 0.028) + strideTouch;
      const targetX = o.pos.x + fwdX * dribbleDist + rightX * lateralTouch;
      const targetZ = o.pos.z + fwdZ * dribbleDist + rightZ * lateralTouch;

      b.pos.x = THREE.MathUtils.damp(b.pos.x, targetX, 32, dt);
      b.pos.z = THREE.MathUtils.damp(b.pos.z, targetZ, 32, dt);
      b.pos.y = THREE.MathUtils.damp(b.pos.y, o.isGK ? 1.15 : R, 24, dt);
      b.vel.copy(o.vel);

      if (speed > 0.15 && !o.isGK) {
        _ballSpinAxis.set(fwdZ, 0, -fwdX).normalize();
        _qStep.setFromAxisAngle(_ballSpinAxis, (speed / R) * dt);
        b.mesh.quaternion.premultiply(_qStep);
      }
    } else {
      const inAir = b.pos.y > R + 0.02;
      const isGlidingShot = inAir && b.shotTimer > 0;

      if (inAir) {
        // Authentic spin-parameter Magnus Physics + aerodynamic drag crisis + axis-split spin decay
        stepBallMagnusStep(
          b.vel.x,
          b.vel.y,
          b.vel.z,
          b.omega.x,
          b.omega.y,
          b.omega.z,
          isGlidingShot,
          dt,
          _aeroOut
        );
        b.vel.set(_aeroOut.vx, _aeroOut.vy, _aeroOut.vz);
        b.omega.set(_aeroOut.ox, _aeroOut.oy, _aeroOut.oz);
      } else {
        b.vel.y -= 9.81 * dt;
        const groundDrag = Math.exp(-0.94 * dt);
        b.vel.x *= groundDrag;
        b.vel.z *= groundDrag;
        b.vel.y *= Math.exp(-0.12 * dt);
      }

      if (this.volleyFlameTimer > 0) this.volleyFlameTimer = Math.max(0, this.volleyFlameTimer - dt);
      if (inAir) {
        if (this.trailLastKind === 'volleyFire' || this.volleyFlameTimer > 0) {
          this.fireParticleTimer += dt;
          if (this.fireParticleTimer >= 0.012) {
            this.fireParticleTimer = 0;
            this.spawnFireTrailBurst(b.pos, 2);
          }
        } else if (Math.abs(b.omega.y) > 7) {
          this.trailTimer += dt;
          if (this.trailTimer >= 0.018) {
            this.trailTimer = 0;
            this.spawnCurveTrailParticle(b.pos);
          }
        }
      }

      b.pos.addScaledVector(b.vel, dt);

      if (b.pos.y < R) {
        b.pos.y = R;
        if (b.vel.y < -1.1) {
          this.sound.playBounce(Math.min(1, Math.abs(b.vel.y) / 14));
          applyBounceSpinFriction(
            b.vel.x,
            b.vel.y,
            b.vel.z,
            b.omega.x,
            b.omega.y,
            b.omega.z,
            _aeroOut
          );
          b.vel.set(_aeroOut.vx, _aeroOut.vy, _aeroOut.vz);
          b.omega.set(_aeroOut.ox, _aeroOut.oy, _aeroOut.oz);
        } else {
          b.vel.y = 0;
          b.vel.x *= Math.exp(-0.85 * dt);
          b.vel.z *= Math.exp(-0.85 * dt);
          b.omega.set(b.vel.z / R, b.omega.y * Math.exp(-1.5 * dt), -b.vel.x / R);
        }
      }

      const spdOmega = b.omega.length();
      if (spdOmega > 0.05) {
        _ballSpinAxis.copy(b.omega).divideScalar(spdOmega);
        _qStep.setFromAxisAngle(_ballSpinAxis, spdOmega * dt);
        b.mesh.quaternion.premultiply(_qStep);
      }

      this.checkGoalAndBoundaries();

      if (b.shotTimer > 0) {
        b.shotTimer = Math.max(0, b.shotTimer - dt);
        if (b.pos.y <= R + 0.08 && b.vel.length() < 7.0) {
          b.shotTimer = 0;
        }
      }

      if (b.pickupLockTimer <= 0 && b.pos.y < 2.35 && this.phase === 'playing') {
        const isLiveShot = b.shotTimer > 0 && b.vel.length() > 7.0;
        let bestPlayer: SimPlayer | null = null;
        let bestDist = Infinity;
        for (const p of this.players) {
          if (!p.active || p.kickCooldown > 0 || p.stunTimer > 0 || p.actionLockTimer > 0.28) continue;
          // Live shots must go through GK save mechanics, never generic instant pickup!
          if (p.isGK && isLiveShot) continue;
          const check = canPickupLooseBall(
            p.pos.x,
            p.pos.z,
            b.pos.x,
            b.pos.y,
            b.pos.z,
            p.isGK
          );
          if (check.ok && check.dist < bestDist) {
            bestDist = check.dist;
            bestPlayer = p;
          }
        }
        if (bestPlayer) {
          b.owner = bestPlayer;
          b.shotTimer = 0;
          b.lastTouchTeam = bestPlayer.team;
          b.lastTouchPlayer = bestPlayer;
          bestPlayer.callPassTimer = 0;
          bestPlayer.anim.callingPass = false;
        }
      }
    }

    b.mesh.position.copy(b.pos);
    this.updateBallTrail(dt);
    this.updateBallShadow();
  }

  private checkGoalAndBoundaries() {
    const b = this.ball;
    const R = PITCH.ballRadius;
    const halfGW = PITCH.goalWidth * 0.5;
    const gH = PITCH.goalHeight;
    const gD = PITCH.goalDepth;

    for (const side of [-1, 1] as const) {
      const gz = side * PITCH.halfLength;
      for (const px of [-halfGW, halfGW]) {
        if (b.pos.y < gH + R) {
          const dx = b.pos.x - px;
          const dz = b.pos.z - gz;
          const dist = Math.hypot(dx, dz);
          const minD = R + PITCH.postRadius;
          if (dist < minD && dist > 0.0001) {
            const nx = dx / dist;
            const nz = dz / dist;
            b.pos.x = px + nx * minD;
            b.pos.z = gz + nz * minD;
            const dot = b.vel.x * nx + b.vel.z * nz;
            if (dot < 0) {
              b.vel.x -= 1.78 * dot * nx;
              b.vel.z -= 1.78 * dot * nz;
              this.sound.playPostClang();
              this.cameraShake = 0.28;
            }
          }
        }
      }
      if (Math.abs(b.pos.x) < halfGW + R) {
        const dy = b.pos.y - gH;
        const dz = b.pos.z - gz;
        const dist = Math.hypot(dy, dz);
        const minD = R + PITCH.postRadius;
        if (dist < minD && dist > 0.0001) {
          const ny = dy / dist;
          const nz = dz / dist;
          b.pos.y = gH + ny * minD;
          b.pos.z = gz + nz * minD;
          const dot = b.vel.y * ny + b.vel.z * nz;
          if (dot < 0) {
            b.vel.y -= 1.78 * dot * ny;
            b.vel.z -= 1.78 * dot * nz;
            this.sound.playPostClang();
            this.cameraShake = 0.28;
          }
        }
      }
    }

    if (
      this.phase === 'playing' &&
      Math.abs(b.pos.x) < halfGW - R * 0.3 &&
      b.pos.y < gH - R * 0.15 &&
      Math.abs(b.pos.z) > PITCH.halfLength + R * 0.25
    ) {
      const scoringTeam: TeamId = b.pos.z > 0 ? 'home' : 'away';
      this.onGoalScored(scoringTeam);
      return;
    }

    if (Math.abs(b.pos.x) < halfGW && Math.abs(b.pos.z) > PITCH.halfLength) {
      const maxZ = PITCH.halfLength + gD - R;
      if (Math.abs(b.pos.z) > maxZ) {
        b.pos.z = Math.sign(b.pos.z) * maxZ;
        b.vel.z *= -0.22;
        b.vel.x *= 0.6;
        const rig = this.stadium.goals.find((g) => g.side === Math.sign(b.pos.z));
        if (rig) {
          rig.impactStrength = Math.min(1.4, rig.impactStrength + 0.85);
          rig.impactX = b.pos.x;
          rig.impactY = b.pos.y;
        }
      }
      if (b.pos.y > gH - R) {
        b.pos.y = gH - R;
        b.vel.y *= -0.25;
      }
      return;
    }

    if (b.pos.x > PITCH.halfWidth - R) {
      b.pos.x = PITCH.halfWidth - R;
      b.vel.x = -Math.abs(b.vel.x) * 0.65;
    } else if (b.pos.x < -PITCH.halfWidth + R) {
      b.pos.x = -PITCH.halfWidth + R;
      b.vel.x = Math.abs(b.vel.x) * 0.65;
    }

    if (Math.abs(b.pos.x) >= halfGW) {
      if (b.pos.z > PITCH.halfLength - R) {
        b.pos.z = PITCH.halfLength - R;
        b.vel.z = -Math.abs(b.vel.z) * 0.68;
      } else if (b.pos.z < -PITCH.halfLength + R) {
        b.pos.z = -PITCH.halfLength + R;
        b.vel.z = Math.abs(b.vel.z) * 0.68;
      }
    }
  }

  private onGoalScored(team: TeamId) {
    if (team === 'home') this.homeScore++;
    else this.awayScore++;

    this.lastGoalTeam = team;
    this.lastGoalScorer =
      this.ball.lastTouchPlayer?.team === team
        ? this.ball.lastTouchPlayer.name
        : team === 'home'
          ? 'Mavi'
          : 'Kırmızı';
    this.lastGoalInfo = `${Math.floor(this.clockSec / 60)}:${String(Math.floor(this.clockSec % 60)).padStart(2, '0')}`;
    this.bannerText = 'GOL!';
    this.phase = 'goal';
    this.phaseTimer = 3.6;
    this.cineOrbitAngle = (this.ball.pos.x >= 0 ? 1 : -1) * 0.55;
    this.crowdBoost = 1.0;
    this.cameraShake = 0.36;

    const rig = this.stadium.goals.find((g) => g.side === (team === 'home' ? 1 : -1));
    if (rig) {
      rig.impactStrength = 1.3;
      rig.impactX = this.ball.pos.x;
      rig.impactY = this.ball.pos.y;
    }

    this.sound.playWhistle('long');
    this.sound.playGoalCheer();
    this.spawnGoalConfetti(this.ball.pos, team);
    this.emitHud();
  }

  private updateCamera(dt: number) {
    if (this.phase === 'menu') {
      const angle = this.elapsed * 0.16;
      _camDesired.set(
        Math.sin(angle) * 26,
        9.2 + Math.sin(this.elapsed * 0.28) * 2,
        Math.cos(angle) * 22
      );
      _camLookTarget.set(0, 1.4, 2);
      this.camPos.lerp(_camDesired, 1 - Math.exp(-3.5 * dt));
      this.camLook.lerp(_camLookTarget, 1 - Math.exp(-4 * dt));
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    const p = this.controlled;
    if (!p) return;

    // Compute smooth cinematic blend envelope (0 = tight player cam, 1 = wide high cinematic angle)
    let cineTarget = 0;
    let activeCine: 'none' | 'turnover' | 'goal' | 'kickoff' | 'shot' = this.cineMode;

    if (this.phase === 'goal') {
      activeCine = 'goal';
      cineTarget = 1;
    } else if (this.phase === 'kickoff') {
      activeCine = 'kickoff';
      cineTarget = THREE.MathUtils.clamp(this.phaseTimer / 1.15, 0, 1);
    } else if (this.cineTimer > 0) {
      this.cineTimer = Math.max(0, this.cineTimer - dt);
      const t = 1 - this.cineTimer / Math.max(0.01, this.cineDuration); // 0..1
      // Smooth rise -> hold -> ease-out curve
      cineTarget =
        t < 0.25
          ? (t / 0.25) * (t / 0.25) * (3 - 2 * (t / 0.25))
          : t > 0.6
            ? 1 - ((t - 0.6) / 0.4) * ((t - 0.6) / 0.4) * (3 - 2 * ((t - 0.6) / 0.4))
            : 1;
      if (this.cineTimer <= 0) this.cineMode = 'none';
    } else {
      activeCine = 'none';
      cineTarget = 0;
    }

    const cineSpeed = activeCine === 'goal' ? 3.2 : cineTarget > this.cineBlend ? 4.2 : 2.8;
    this.cineBlend = THREE.MathUtils.damp(this.cineBlend, cineTarget, cineSpeed, dt);

    // Keep player's head visible whenever the camera pulls cinematically away in 1st-person mode!
    if (this.config.camera === 'first') {
      const showHead = this.cineBlend > 0.22;
      if (showHead && this.firstPersonHeadHidden) {
        this.firstPersonHeadHidden.rig.headGroup.visible = true;
        this.firstPersonHeadHidden = null;
      } else if (!showHead && !this.firstPersonHeadHidden) {
        p.rig.headGroup.visible = false;
        this.firstPersonHeadHidden = p;
      }
    }

    // Dramatic zoom-in during the 2-second Power Long Shot wind-up!
    const powerZoomTarget = this.powerShotActive
      ? THREE.MathUtils.clamp(this.powerShotTimer / this.POWER_SHOT_DURATION, 0, 1)
      : 0;
    this.powerShotZoomBlend = THREE.MathUtils.damp(
      this.powerShotZoomBlend,
      powerZoomTarget,
      powerZoomTarget > this.powerShotZoomBlend ? 5.5 : 8.5,
      dt
    );

    const speed = Math.hypot(p.vel.x, p.vel.z);
    const baseFov =
      this.config.camera === 'first'
        ? 68 + Math.min(8, speed * 0.85)
        : p.isGK
          ? 60
          : 54 + Math.min(9, speed * 0.78);
    const cineFovAdd =
      activeCine === 'goal'
        ? 11 * this.cineBlend
        : activeCine === 'turnover'
          ? 7.5 * this.cineBlend
          : activeCine === 'kickoff'
            ? 6 * this.cineBlend
            : activeCine === 'shot'
              ? 4.5 * this.cineBlend
              : 0;
    const targetFov = baseFov + cineFovAdd - this.powerShotZoomBlend * 15.5;
    this.camFov = THREE.MathUtils.damp(this.camFov, targetFov, 7, dt);
    if (Math.abs(this.camera.fov - this.camFov) > 0.05) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    // 1) Base player-locked camera position & look target
    let basePosX = 0,
      basePosY = 3.5,
      basePosZ = 0;
    let baseLookX = 0,
      baseLookY = 1.2,
      baseLookZ = 0;
    let posDamp = 7.5;
    let lookDamp = 10;

    if (this.config.camera === 'first') {
      const gkForward = p.team === 'home' ? 0 : Math.PI;
      // Truly independent 1st-person view: driven directly by USER touch/mouse look, NEVER glued to body rotation!
      const yaw = p.isGK
        ? gkForward + THREE.MathUtils.clamp(normalizeAngle(this.lookYawOffset - gkForward), -0.58, 0.58)
        : this.lookYawOffset;
      const bobY =
        speed > 0.4
          ? Math.abs(Math.sin(p.anim.stridePhase)) * 0.055
          : Math.sin(this.elapsed * 2.4) * 0.014;
      basePosX = p.pos.x + Math.sin(yaw) * 0.12;
      basePosY = (p.isGK ? 1.84 : 1.66) + bobY + p.rig.bodyRoot.position.y * 0.55;
      basePosZ = p.pos.z + Math.cos(yaw) * 0.12;
      const basePitch = this.ball.owner === p ? -0.14 : -0.05;
      const pitch = THREE.MathUtils.clamp(basePitch + this.lookPitchOffset, -0.55, 0.42);
      baseLookX = basePosX + Math.sin(yaw) * 14;
      baseLookY = basePosY + Math.sin(pitch) * 14;
      baseLookZ = basePosZ + Math.cos(yaw) * 14;
      posDamp = this.cineBlend > 0.05 ? 5.2 : 28;
      lookDamp = this.cineBlend > 0.05 ? 6.0 : 28;
    } else if (p.isGK) {
      const behindSign = p.team === 'home' ? -1 : 1;
      const gkGoalZ = behindSign * (PITCH.halfLength + 4.6);
      basePosX = THREE.MathUtils.clamp(p.pos.x * 0.88 + this.ball.pos.x * 0.08, -6.5, 6.5);
      basePosY = 4.4;
      basePosZ = gkGoalZ;
      baseLookX = THREE.MathUtils.lerp(p.pos.x, this.ball.pos.x, 0.48);
      baseLookY = 1.15 + Math.min(1.6, this.ball.pos.y * 0.28);
      baseLookZ = THREE.MathUtils.lerp(p.pos.z, this.ball.pos.z, 0.44);
      posDamp = 12.0;
      lookDamp = 14.0;
    } else {
      const camYaw = this.lookYawOffset;
      const hasBall = this.ball.owner === p;
      const ballDist = Math.hypot(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
      const dist =
        6.4 +
        (hasBall ? 0 : Math.min(3.4, ballDist * 0.12)) +
        (this.ball.pos.y > 1.8 ? 1.3 : 0) +
        Math.min(1.0, speed * 0.1) -
        this.powerShotZoomBlend * 2.1;
      const height =
        2.95 +
        (hasBall ? 0 : Math.min(1.4, ballDist * 0.045)) +
        Math.min(1.6, this.ball.pos.y * 0.28) -
        this.powerShotZoomBlend * 0.9;
      // Keep camera anchored behind the player while pulling smoothly toward distant play
      const ballPosPull = hasBall ? 0 : THREE.MathUtils.clamp(ballDist * 0.011, 0.08, 0.24);
      const anchorX = THREE.MathUtils.lerp(p.pos.x, this.ball.pos.x, ballPosPull);
      const anchorZ = THREE.MathUtils.lerp(p.pos.z, this.ball.pos.z, ballPosPull);
      basePosX = anchorX - Math.sin(camYaw) * dist;
      basePosY = height;
      basePosZ = anchorZ - Math.cos(camYaw) * dist;

      // Dynamic off-ball look target keeps both player and ball clearly framed
      const offX = THREE.MathUtils.clamp(this.ball.pos.x - p.pos.x, -18, 18);
      const offZ = THREE.MathUtils.clamp(this.ball.pos.z - p.pos.z, -18, 18);
      const lookPull = hasBall ? 0.10 : THREE.MathUtils.clamp(0.28 + ballDist * 0.008, 0.28, 0.48);
      const lookAhead = hasBall ? 2.1 : 1.0;
      baseLookX = p.pos.x + offX * lookPull + Math.sin(camYaw) * lookAhead;
      baseLookY = 1.2 + Math.min(1.25, this.ball.pos.y * 0.24);
      baseLookZ = p.pos.z + offZ * lookPull + Math.cos(camYaw) * lookAhead;
      posDamp = 10.5;
      lookDamp = 13.0;
    }

    // 2) Cinematic wide elevated target blended smoothly on top
    if (this.cineBlend > 0.005) {
      let cineX = basePosX;
      let cineY = basePosY;
      let cineZ = basePosZ;
      let cLookX = baseLookX;
      let cLookY = baseLookY;
      let cLookZ = baseLookZ;

      if (activeCine === 'goal' || this.phase === 'goal') {
        // Dramatic broadcast aerial orbit during celebration, then gliding wide toward santra!
        const celebrating = this.phaseTimer > 1.8;
        if (celebrating) {
          this.cineOrbitAngle += dt * 0.42;
          const goalZ = this.lastGoalTeam === 'home' ? PITCH.halfLength - 9 : -PITCH.halfLength + 9;
          this.cineFocus.set(
            THREE.MathUtils.damp(this.cineFocus.x, this.ball.pos.x * 0.45, 3.0, dt),
            1.4,
            THREE.MathUtils.damp(this.cineFocus.z, goalZ, 3.0, dt)
          );
          const orbitRadius = 15.5;
          cineX = this.cineFocus.x + Math.sin(this.cineOrbitAngle) * orbitRadius;
          cineY = 9.2 + Math.sin(this.elapsed * 0.9) * 0.7;
          cineZ = this.cineFocus.z + Math.cos(this.cineOrbitAngle) * orbitRadius * (this.lastGoalTeam === 'home' ? -1 : 1);
          cLookX = this.cineFocus.x;
          cLookY = 1.5;
          cLookZ = this.cineFocus.z;
        } else {
          // Wide aerial pull gliding smoothly to midfield as players jog back to santra
          this.cineFocus.set(
            THREE.MathUtils.damp(this.cineFocus.x, 0, 2.5, dt),
            1.0,
            THREE.MathUtils.damp(this.cineFocus.z, 0, 2.5, dt)
          );
          const sideSign = this.myTeam === 'home' ? -1 : 1;
          cineX = 18.5 * sideSign;
          cineY = 14.5;
          cineZ = -18.5 * (this.myTeam === 'home' ? 1 : -1);
          cLookX = this.cineFocus.x;
          cLookY = 0.8;
          cLookZ = this.cineFocus.z;
        }
        posDamp = 3.2;
        lookDamp = 4.0;
      } else {
        // Elevated wide broadcast pull for Turnover, Kickoff, and Big Shots
        const camYaw = this.myTeam === 'home' ? 0 : Math.PI;
        const extraDist = activeCine === 'turnover' ? 6.8 : activeCine === 'kickoff' ? 7.2 : 4.2;
        const extraH = activeCine === 'turnover' ? 5.2 : activeCine === 'kickoff' ? 5.8 : 3.2;
        const sideSwing =
          activeCine === 'turnover'
            ? Math.sin(this.cineTimer * 1.4) * 2.2
            : activeCine === 'shot'
              ? 1.4 * Math.sign(this.ball.pos.x || 1)
              : 0;
        const focusX = THREE.MathUtils.lerp(p.pos.x, this.ball.pos.x, activeCine === 'shot' ? 0.72 : 0.58);
        const focusZ = THREE.MathUtils.lerp(p.pos.z, this.ball.pos.z, activeCine === 'shot' ? 0.72 : 0.58);
        cineX = focusX - Math.sin(camYaw) * (9.5 + extraDist) + sideSwing;
        cineY = 4.4 + extraH;
        cineZ = focusZ - Math.cos(camYaw) * (9.5 + extraDist);
        cLookX = focusX;
        cLookY = 1.0 + Math.min(1.6, this.ball.pos.y * 0.3);
        cLookZ = focusZ + Math.cos(camYaw) * 1.8;
        posDamp = 4.4;
        lookDamp = 5.4;
      }

      _camDesired.set(
        THREE.MathUtils.lerp(basePosX, cineX, this.cineBlend),
        THREE.MathUtils.lerp(basePosY, cineY, this.cineBlend),
        THREE.MathUtils.lerp(basePosZ, cineZ, this.cineBlend)
      );
      _camLookTarget.set(
        THREE.MathUtils.lerp(baseLookX, cLookX, this.cineBlend),
        THREE.MathUtils.lerp(baseLookY, cLookY, this.cineBlend),
        THREE.MathUtils.lerp(baseLookZ, cLookZ, this.cineBlend)
      );
    } else {
      _camDesired.set(basePosX, basePosY, basePosZ);
      _camLookTarget.set(baseLookX, baseLookY, baseLookZ);
    }

    this.camPos.set(
      THREE.MathUtils.damp(this.camPos.x, _camDesired.x, posDamp, dt),
      THREE.MathUtils.damp(this.camPos.y, _camDesired.y, posDamp, dt),
      THREE.MathUtils.damp(this.camPos.z, _camDesired.z, posDamp, dt)
    );
    this.camLook.lerp(_camLookTarget, 1 - Math.exp(-lookDamp * dt));

    if (this.cameraShake > 0.005) {
      _v3.set(
        (Math.random() - 0.5) * this.cameraShake * 0.55,
        (Math.random() - 0.5) * this.cameraShake * 0.35,
        0
      );
      this.camera.position.copy(this.camPos).add(_v3);
    } else {
      this.camera.position.copy(this.camPos);
    }
    this.camera.lookAt(this.camLook);
  }

  private updateVisuals(dt: number) {
    const lp = this.stadium.keyLight.position;
    const lt = this.stadium.keyLight.target.position;
    const lLen = Math.hypot(lt.x - lp.x, lt.z - lp.z) || 1;
    const lDirX = (lt.x - lp.x) / lLen;
    const lDirZ = (lt.z - lp.z) / lLen;

    for (const p of this.players) {
      if (!p.active) continue;
      p.rig.root.position.copy(p.pos);
      p.rig.root.rotation.y = p.facing;
      if (!this.isMultiplayer) {
        p.anim.stunned = p.stunTimer > 0;
      }
      updatePlayerAnimation(p.rig, p.anim, dt, this.elapsed, lDirX, lDirZ);
    }
    this.updateParticles(dt);
    const focus = this.ball.owner ? this.ball.owner.pos : this.ball.pos;
    this.stadium.update(dt, this.elapsed, this.crowdBoost, focus.x, focus.z);
  }

  private emitHud() {
    const radarPlayers: RadarPlayerDot[] = this.players
      .filter((p) => p.active)
      .map((p) => ({
        x: p.pos.x / PITCH.halfWidth,
        z: p.pos.z / PITCH.halfLength,
        team: p.team,
        controlled: p === this.controlled,
        isGK: p.isGK,
        callingPass: p.anim.callingPass,
      }));

    const totalPoss = this.possHomeTime + this.possAwayTime;
    const ctrl = this.controlled;

    this.onHudUpdate({
      phase: this.phase,
      mode: this.config.mode,
      cameraMode: this.config.camera,
      timeOfDay: this.config.timeOfDay,
      homeScore: this.homeScore,
      awayScore: this.awayScore,
      clockSec: this.clockSec,
      totalDurationSec: this.config.matchDurationSec,
      homePossession: this.isMyTeamAttacking(),
      iHaveBall: this.hasBallPossession(ctrl),
      ballLoose: !this.ball.owner,
      controlledName: ctrl?.name || '',
      controlledNumber: ctrl?.number || 10,
      controlledRole: ctrl?.role || 'FW',
      stamina: ctrl?.stamina ?? 1,
      powerCharge: this.powerCharge,
      powerKind: this.powerKind,
      powerShotWindup: this.powerShotActive
        ? THREE.MathUtils.clamp(this.powerShotTimer / this.POWER_SHOT_DURATION, 0, 1)
        : 0,
      finesseTimingPos: this.finesseTimingPos,
      finesseQualityLabel: this.finesseQualityLabel,
      skillCooldown: ctrl ? Math.max(0, Math.min(1, ctrl.skillCooldown / 1.35)) : 0,
      muted: this.sound.isMuted(),
      sprinting: this.input.sprint,
      pressing: this.input.pressHeld,
      callingForPass: Boolean(ctrl?.anim.callingPass),
      lastGoalTeam: this.lastGoalTeam,
      lastGoalScorer: this.lastGoalScorer,
      lastGoalInfo: this.lastGoalInfo,
      bannerText: this.bannerText,
      shotsHome: this.shotsHome,
      shotsAway: this.shotsAway,
      passesHome: this.passesHome,
      tacklesHome: this.tacklesHome,
      possessionPctHome: Math.round((this.possHomeTime / totalPoss) * 100),
      fps: this.fpsValue,
      radarPlayers,
      radarBall: {
        x: this.ball.pos.x / PITCH.halfWidth,
        z: this.ball.pos.z / PITCH.halfLength,
        y: this.ball.pos.y,
      },
      isMultiplayer: this.isMultiplayer,
      roomCode: this.roomCode,
      myTeam: this.myTeam,
      onlineCount: this.onlineCount,
      pingMs: this.pingMs,
    });
  }

  private handleResize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.9 ? 66 : 56;
    this.camera.updateProjectionMatrix();
    this.menuShowcase?.resize(w, h);
    this.renderer.setSize(w, h, false);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const poll = () => {
      if (this.disposed) {
        gl.deleteSync(sync);
        return;
      }
      const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private scheduleNextFrame() {
    if (this.disposed) return;
    if (this.isSoftwareGl) this.afterDraw(() => this.tick());
    else this.frameId = requestAnimationFrame(() => this.tick());
  }

  private tick() {
    if (this.disposed) return;
    const now = performance.now();
    const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.fpsValue = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    try {
      if (!this.contextLost && this.phase === 'menu') {
        this.elapsed += rawDt;
        this.menuShowcase.update(rawDt, this.elapsed);
        this.renderer.render(this.menuShowcase.scene, this.menuShowcase.camera);
      } else if (!this.contextLost && this.phase !== 'paused') {
        this.elapsed += rawDt;
        this.syncKeyboardToInput();

        const fixedStep = 1 / 120;
        this.accumulator = Math.min(0.08, this.accumulator + rawDt);
        while (this.accumulator >= fixedStep) {
          this.stepPhysics(fixedStep);
          this.accumulator -= fixedStep;
        }

        this.updateVisuals(rawDt);
        this.updateCamera(rawDt);
        this.renderer.render(this.scene, this.camera);
      } else if (!this.contextLost) {
        this.renderer.render(this.scene, this.camera);
      }

      this.hudEmitTimer += rawDt;
      const hudInterval = this.powerKind !== 'none' ? 0.025 : 0.1;
      if (this.hudEmitTimer >= hudInterval && this.phase !== 'paused') {
        this.hudEmitTimer = 0;
        this.emitHud();
      }
    } catch {
      // keep animation loop alive even after transient WebGL/physics edge case
    }

    this.scheduleNextFrame();
  }

  public dispose() {
    this.disposed = true;
    this.disconnectMultiplayer();
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    this.resizeObserver?.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);
    this.clearTeams();
    this.menuShowcase?.dispose();
    this.stadium.dispose();
    this.sound.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    canvas.remove();
  }
}

export type { AnimState };
