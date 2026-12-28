import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyPlayerAppearance, ArticulatedPlayerRig, createPlayerRig } from './playerModel';
import { PlayerAnimData, updatePlayerAnimation } from './animations';
import { createBallTexture } from './textures';
import { DEFAULT_APPEARANCE, PlayerAppearance, PlayerRole } from './types';

export type ShowcasePose = 'idle' | 'walk' | 'run' | 'kick' | 'dribble';

export interface MenuShowcaseHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  setAppearance: (appearance: PlayerAppearance) => void;
  setRole: (role: PlayerRole) => void;
  setPose: (pose: ShowcasePose) => void;
  addRotateDelta: (dx: number) => void;
  resetRotation: () => void;
  resize: (width: number, height: number) => void;
  update: (dt: number, elapsed: number) => void;
  dispose: () => void;
}

/**
 * Dedicated vibrant Navy-to-Light-Blue gradient studio showroom rendered on the Main Menu.
 * Displays the user's large, live-animated faceted low-poly #10 athlete on the LEFT side
 * with interactive 360° drag rotation and live animation preview (idle/walk/run/kick/dribble).
 */
export function buildMenuShowcase(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
  initialAppearance: PlayerAppearance = DEFAULT_APPEARANCE
): MenuShowcaseHandle {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#faf6ee');
  scene.fog = new THREE.Fog('#f5efe0', 14, 34);

  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 60);
  const disposables: { dispose: () => void }[] = [];

  // Procedural studio IBL environment kept gentle so player skin/hair colors stay faithful
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envTex = pmrem.fromScene(roomEnv, 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.35;
  roomEnv.dispose();
  pmrem.dispose();
  disposables.push(envTex);

  // Helper: radial gradient canvas texture (used for calm cream-white studio floor & plinth top)
  const makeRadialWhiteGoldTex = (innerHex: string, midHex: string, outerHex: string) => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(256, 256, 12, 256, 256, 256);
    g.addColorStop(0, innerHex);
    g.addColorStop(0.60, midHex);
    g.addColorStop(1, outerHex);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    disposables.push(tex);
    return tex;
  };

  // Helper: vertical cream-white gradient with refined bright-gold trim at the bottom edge of the pedestal
  const makeVerticalWhiteGoldTex = () => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.45, '#f8f4ea');
    g.addColorStop(0.78, '#f0e2be');
    g.addColorStop(1, '#e8c15a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    disposables.push(tex);
    return tex;
  };

  // Calm off-white & cream studio cyclorama dome (easy on the eyes, lets gold details pop)
  const domeGeo = new THREE.SphereGeometry(28, 32, 20);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color('#ffffff') },
      uMid: { value: new THREE.Color('#fcfaf4') },
      uHorizon: { value: new THREE.Color('#f3ebd8') },
      uBottom: { value: new THREE.Color('#faf7f0') },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uBottom;
      varying vec3 vPos;
      void main() {
        float y = vPos.y;
        vec3 col;
        if (y >= 0.0) {
          vec3 base = mix(uHorizon, uMid, smoothstep(0.0, 0.24, y));
          col = mix(base, uTop, smoothstep(0.18, 0.72, y));
        } else {
          col = mix(uHorizon, uBottom, smoothstep(0.0, -0.32, y));
        }
        float glow = smoothstep(-0.25, 0.45, -abs(vPos.x + 0.18)) * 0.08;
        col = mix(col, vec3(1.0), glow);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  scene.add(new THREE.Mesh(domeGeo, domeMat));
  disposables.push(domeGeo, domeMat);

  // Soft ivory-white to warm cream studio floor
  const floorTex = makeRadialWhiteGoldTex('#ffffff', '#f7f3e9', '#ede4d0');
  const floorGeo = new THREE.CircleGeometry(18, 48);
  const floorMat = new THREE.MeshPhysicalMaterial({
    map: floorTex,
    roughness: 0.50,
    metalness: 0.04,
    clearcoat: 0.16,
    clearcoatRoughness: 0.38,
    envMapIntensity: 0.24,
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.14;
  floor.receiveShadow = !isSoftwareGl;
  scene.add(floor);
  disposables.push(floorGeo, floorMat);

  // Sculpted cream-white turntable pedestal with crisp bright-gold detail accents
  const stageGroup = new THREE.Group();
  scene.add(stageGroup);

  const plinthTopTex = makeRadialWhiteGoldTex('#ffffff', '#faf6ee', '#f0e5c8');
  const plinthSideTex = makeVerticalWhiteGoldTex();
  const plinthGeo = new THREE.CylinderGeometry(1.22, 1.34, 0.14, 16);
  const plinthSideMat = new THREE.MeshPhysicalMaterial({
    map: plinthSideTex,
    roughness: 0.38,
    metalness: 0.18,
    clearcoat: 0.24,
    clearcoatRoughness: 0.28,
    envMapIntensity: 0.36,
    flatShading: true,
  });
  const plinthTopMat = new THREE.MeshPhysicalMaterial({
    map: plinthTopTex,
    roughness: 0.44,
    metalness: 0.08,
    clearcoat: 0.20,
    clearcoatRoughness: 0.32,
    envMapIntensity: 0.28,
    flatShading: true,
  });
  const plinth = new THREE.Mesh(plinthGeo, [plinthSideMat, plinthTopMat, plinthSideMat]);
  plinth.position.y = -0.07;
  plinth.receiveShadow = !isSoftwareGl;
  stageGroup.add(plinth);

  const outerRingGeo = new THREE.RingGeometry(1.18, 1.25, 64);
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: '#eab308',
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  outerRing.rotation.x = -Math.PI / 2;
  outerRing.position.y = 0.002;
  stageGroup.add(outerRing);

  const innerRingGeo = new THREE.RingGeometry(0.84, 0.87, 64);
  const innerRingMat = new THREE.MeshBasicMaterial({
    color: '#facc15',
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
  });
  const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
  innerRing.rotation.x = -Math.PI / 2;
  innerRing.position.y = 0.002;
  stageGroup.add(innerRing);

  // Sleek bright-gold framing detail arc behind the athlete silhouette
  const archGeo = new THREE.TorusGeometry(1.66, 0.022, 8, 64, Math.PI * 1.18);
  const archMat = new THREE.MeshBasicMaterial({
    color: '#eab308',
    transparent: true,
    opacity: 0.68,
  });
  const arch = new THREE.Mesh(archGeo, archMat);
  arch.position.set(0, 1.04, -1.16);
  arch.rotation.z = -Math.PI * 0.09;
  stageGroup.add(arch);

  disposables.push(
    plinthGeo,
    plinthSideMat,
    plinthTopMat,
    outerRingGeo,
    outerRingMat,
    innerRingGeo,
    innerRingMat,
    archGeo,
    archMat
  );

  // Neutral color-accurate 3-point studio lighting (navy-sky atmosphere lives on backdrop, NOT on skin/hair!)
  const hemiLight = new THREE.HemisphereLight('#f8fafc', '#cbd5e1', 0.92);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight('#ffffff', 1.35);
  keyLight.position.set(2.4, 4.0, 3.8);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.width = 1024;
  keyLight.shadow.mapSize.height = 1024;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 14;
  keyLight.shadow.camera.left = -2.2;
  keyLight.shadow.camera.right = 2.2;
  keyLight.shadow.camera.top = 2.8;
  keyLight.shadow.camera.bottom = -1.2;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.02;
  keyLight.target.position.set(0, 0.9, 0);
  scene.add(keyLight, keyLight.target);

  const fillLight = new THREE.DirectionalLight('#f8fafc', 0.62);
  fillLight.position.set(-3.0, 2.0, 2.6);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight('#e2f2ff', 0.58);
  rimLight.position.set(-1.4, 2.8, -3.2);
  scene.add(rimLight);

  // Turntable pivot holding BOTH outfield #10 and GK #1 rigs + showcase ball for kick/dribble poses!
  const turntable = new THREE.Group();
  scene.add(turntable);

  let currentAppearance: PlayerAppearance = { ...initialAppearance };
  const outfieldRig: ArticulatedPlayerRig = createPlayerRig(
    renderer,
    'home',
    10,
    false,
    isSoftwareGl,
    currentAppearance
  );
  const gkRig: ArticulatedPlayerRig = createPlayerRig(
    renderer,
    'home',
    1,
    true,
    isSoftwareGl,
    currentAppearance
  );
  gkRig.root.visible = false;

  // Classic faceted soccer ball used for Kick & Dribble preview poses!
  const ballTex = createBallTexture(renderer);
  const ballGeo = new THREE.IcosahedronGeometry(0.175, 1);
  const ballMat = new THREE.MeshStandardMaterial({
    map: ballTex,
    roughness: 0.42,
    metalness: 0.08,
    flatShading: true,
  });
  const showcaseBall = new THREE.Mesh(ballGeo, ballMat);
  showcaseBall.position.set(0.18, 0.175, 0.56);
  showcaseBall.castShadow = !isSoftwareGl;
  showcaseBall.visible = false;
  disposables.push(ballTex, ballGeo, ballMat);

  turntable.add(outfieldRig.root, gkRig.root, showcaseBall);

  let activeRole: PlayerRole = 'FW';
  let activePose: ShowcasePose = 'idle';
  let activeRig: ArticulatedPlayerRig = outfieldRig;
  let targetYaw = 0.24;
  let currYaw = 0.24;
  let userDragged = false;
  let idleSpinPause = 0;

  const animData: PlayerAnimData = {
    state: 'idle',
    stateTime: 0,
    stateDuration: 1,
    stridePhase: 0,
    speed: 0,
    maxSpeed: 7.8,
    isGK: false,
    hasBall: false,
    turnLean: 0,
    kickPower: 0.85,
    kickFoot: 'right',
    curveSpin: 0,
  };

  const lLen = Math.hypot(-keyLight.position.x, -keyLight.position.z) || 1;
  const lightDirX = -keyLight.position.x / lLen;
  const lightDirZ = -keyLight.position.z / lLen;

  const updateCameraFraming = (width: number, height: number) => {
    const aspect = width / Math.max(1, height);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();

    if (aspect >= 1.15) {
      const offsetX = THREE.MathUtils.clamp(aspect * 0.62, 0.72, 1.12);
      camera.position.set(offsetX, 1.26, 3.72);
      camera.lookAt(offsetX, 0.94, 0);
    } else if (aspect >= 0.85) {
      camera.position.set(0.55, 1.30, 4.20);
      camera.lookAt(0.55, 0.92, 0);
    } else {
      camera.position.set(0, 1.34, 4.95);
      camera.lookAt(0, 0.38, 0);
    }
  };

  updateCameraFraming(renderer.domElement.clientWidth || 1280, renderer.domElement.clientHeight || 720);

  return {
    scene,
    camera,
    setAppearance(appearance: PlayerAppearance) {
      currentAppearance = { ...appearance };
      applyPlayerAppearance(outfieldRig, currentAppearance);
      applyPlayerAppearance(gkRig, currentAppearance);
    },
    setRole(role: PlayerRole) {
      activeRole = role;
      const isGK = role === 'GK';
      outfieldRig.root.visible = !isGK;
      gkRig.root.visible = isGK;
      activeRig = isGK ? gkRig : outfieldRig;
      animData.isGK = isGK;
    },
    setPose(pose: ShowcasePose) {
      activePose = pose;
      animData.stateTime = 0;
      showcaseBall.visible = pose === 'kick' || pose === 'dribble';
    },
    addRotateDelta(dx: number) {
      targetYaw += dx * 0.011;
      userDragged = true;
      idleSpinPause = 3.2;
    },
    resetRotation() {
      targetYaw = 0.24;
      userDragged = false;
      idleSpinPause = 0;
    },
    resize(width: number, height: number) {
      updateCameraFraming(width, height);
    },
    update(dt: number, elapsed: number) {
      if (idleSpinPause > 0) {
        idleSpinPause -= dt;
      } else if (!userDragged) {
        targetYaw = 0.22 + Math.sin(elapsed * 0.42) * 0.30;
      }
      currYaw = THREE.MathUtils.damp(currYaw, targetYaw, 9.5, dt);
      turntable.rotation.y = currYaw;

      outerRingMat.opacity = 0.68 + Math.sin(elapsed * 1.8) * 0.16;
      animData.isGK = activeRole === 'GK';

      // Drive live preview pose (walk / run / kick / dribble / idle) matching reference poses!
      switch (activePose) {
        case 'idle':
          animData.state = 'idle';
          animData.speed = 0;
          animData.hasBall = false;
          break;
        case 'walk':
          animData.state = 'locomotion';
          animData.speed = 1.9;
          animData.hasBall = false;
          break;
        case 'run':
          animData.state = 'locomotion';
          animData.speed = 7.4;
          animData.hasBall = false;
          break;
        case 'dribble':
          animData.state = 'locomotion';
          animData.speed = 4.6;
          animData.hasBall = true;
          showcaseBall.position.set(
            0.12 + Math.sin(elapsed * 4.5) * 0.08,
            0.175,
            0.54 + Math.cos(elapsed * 9) * 0.04
          );
          showcaseBall.rotation.x += dt * 4.5;
          showcaseBall.rotation.z -= dt * 1.8;
          break;
        case 'kick': {
          animData.state = 'kick';
          animData.stateDuration = 0.92;
          animData.kickPower = 0.9;
          animData.hasBall = true;
          if (animData.stateTime >= 0.92) animData.stateTime = 0;
          const kt = animData.stateTime / 0.92;
          const strikeFly = kt > 0.44 ? Math.min(1, (kt - 0.44) / 0.42) : 0;
          showcaseBall.position.set(
            0.22 + strikeFly * 0.36,
            0.175 + Math.sin(strikeFly * Math.PI) * 0.22,
            0.52 + strikeFly * 0.55
          );
          showcaseBall.rotation.x += dt * (strikeFly > 0 ? 11 : 1);
          break;
        }
      }

      updatePlayerAnimation(activeRig, animData, dt, elapsed, lightDirX, lightDirZ);
    },
    dispose() {
      outfieldRig.disposables.forEach((d) => d.dispose());
      gkRig.disposables.forEach((d) => d.dispose());
      disposables.forEach((d) => d.dispose());
    },
  };
}
