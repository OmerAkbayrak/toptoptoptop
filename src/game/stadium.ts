import * as THREE from 'three';
import { PITCH, TimeOfDay } from './types';
import {
  createAdBoardTexture,
  createNetTexture,
  createPitchTextures,
  createSkyDomeTexture,
} from './textures';

export interface GoalNetRig {
  side: -1 | 1; // -1 home goal (at -halfLength), +1 away goal (at +halfLength)
  backMesh: THREE.Mesh;
  topMesh: THREE.Mesh;
  leftMesh: THREE.Mesh;
  rightMesh: THREE.Mesh;
  impactStrength: number;
  impactX: number;
  impactY: number;
  update: (dt: number) => void;
}

export interface StadiumHandle {
  group: THREE.Group;
  goals: GoalNetRig[];
  crowdMesh: THREE.InstancedMesh;
  cornerFlags: THREE.Mesh[];
  skyDome: THREE.Mesh;
  keyLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  rimLight: THREE.DirectionalLight;
  floodGlowMeshes: THREE.Mesh[];
  applyTimeOfDay: (mode: TimeOfDay, scene: THREE.Scene) => void;
  update: (
    dt: number,
    elapsed: number,
    goalCelebrationBoost: number,
    focusX?: number,
    focusZ?: number
  ) => void;
  dispose: () => void;
}

/**
 * Generates a procedural HDR-range stadium environment texture via PMREMGenerator
 * so metallic cleats, studs, goalposts, ball sheen, and athletic fabrics catch
 * true sky/sun (day) or floodlight/night reflections.
 */
function buildHdrStadiumEnv(renderer: THREE.WebGLRenderer, night: boolean): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  // Gradient sky sphere
  const skyGeo = new THREE.SphereGeometry(20, 20, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(night ? '#0a1932' : '#1d66c2') },
      uMid: { value: new THREE.Color(night ? '#163052' : '#7ebbf0') },
      uGround: { value: new THREE.Color(night ? '#0b2412' : '#245824') },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uGround;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 col = h >= 0.0 ? mix(uMid, uTop, smoothstep(0.0, 0.75, h)) : mix(uMid * 0.65, uGround, smoothstep(0.0, -0.35, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  // Emissive HDR light cards (sun disk in day, 4 floodlight banks at night)
  const panelGeo = new THREE.PlaneGeometry(5.5, 3.0);
  const disposables: { dispose: () => void }[] = [skyGeo, skyMat, panelGeo];
  if (night) {
    const floodMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 5.1, 4.2) });
    disposables.push(floodMat);
    const coords: [number, number, number][] = [
      [-10, 9, -12],
      [10, 9, -12],
      [-10, 9, 12],
      [10, 9, 12],
    ];
    for (const [fx, fy, fz] of coords) {
      const m = new THREE.Mesh(panelGeo, floodMat);
      m.position.set(fx, fy, fz);
      m.lookAt(0, 0, 0);
      envScene.add(m);
    }
    const rimStrip = new THREE.Mesh(
      new THREE.RingGeometry(11, 11.6, 24),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 2.1, 3.4), side: THREE.DoubleSide })
    );
    rimStrip.rotation.x = Math.PI / 2;
    rimStrip.position.y = 3.2;
    envScene.add(rimStrip);
    disposables.push(rimStrip.geometry, rimStrip.material as THREE.Material);
  } else {
    const sunGeo = new THREE.SphereGeometry(2.2, 12, 10);
    const sunMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6.8, 5.9, 4.4) });
    const sun = new THREE.Mesh(sunGeo, sunMat);
    sun.position.set(11, 13, 7);
    envScene.add(sun);

    const bounceMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 2.0, 2.4) });
    const fill = new THREE.Mesh(panelGeo, bounceMat);
    fill.position.set(-10, 7, -10);
    fill.lookAt(0, 0, 0);
    envScene.add(fill);
    disposables.push(sunGeo, sunMat, bounceMat);
  }

  const rt = pmrem.fromScene(envScene, 0.035);
  disposables.forEach((d) => d.dispose());
  pmrem.dispose();
  return rt.texture;
}

interface CrowdSeat {
  x: number;
  y: number;
  z: number;
  rotY: number;
  phase: number;
  scaleY: number;
}

export function buildStadium(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  isSoftwareGl: boolean,
  isMobile = false
): StadiumHandle {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];

  // 1. Pitch turf plane (rotated so U runs along Z length, V runs along X width)
  const pitchTex = createPitchTextures(renderer);
  disposables.push(pitchTex.colorMap, pitchTex.roughnessMap);

  const pitchTotalLength = PITCH.length / 0.84;
  const pitchTotalWidth = PITCH.width / 0.84;

  const pitchGeo = new THREE.PlaneGeometry(pitchTotalLength, pitchTotalWidth);
  const pitchMat = new THREE.MeshStandardMaterial({
    map: pitchTex.colorMap,
    roughnessMap: pitchTex.roughnessMap,
    bumpMap: pitchTex.bumpMap,
    bumpScale: 0.032,
    roughness: 0.9,
    metalness: 0.0,
  });
  const pitchMesh = new THREE.Mesh(pitchGeo, pitchMat);
  pitchMesh.rotation.x = -Math.PI / 2;
  pitchMesh.rotation.z = Math.PI / 2; // Maps texture X (field length) to world -Z/+Z
  pitchMesh.receiveShadow = !isSoftwareGl;
  group.add(pitchMesh);
  disposables.push(pitchGeo, pitchMat, pitchTex.bumpMap);

  // Extended surrounding grass/apron ground so outdoor arena never floats in a void
  const apronGeo = new THREE.PlaneGeometry(420, 420);
  const apronMat = new THREE.MeshStandardMaterial({
    color: '#19351e',
    roughness: 0.98,
    metalness: 0.0,
  });
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.06;
  group.add(apron);
  disposables.push(apronGeo, apronMat);

  // 2. Goalposts, crossbars, stanchions & animated nets
  const netTex = createNetTexture(renderer);
  disposables.push(netTex);

  const postMat = new THREE.MeshStandardMaterial({
    color: '#f2f5f7',
    roughness: 0.25,
    metalness: 0.72,
  });
  const netMat = new THREE.MeshStandardMaterial({
    map: netTex,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    depthWrite: false,
    roughness: 0.9,
  });
  disposables.push(postMat, netMat);

  const goals: GoalNetRig[] = [];
  const halfGW = PITCH.goalWidth * 0.5;
  const gH = PITCH.goalHeight;
  const gD = PITCH.goalDepth;
  const pR = PITCH.postRadius;

  const postGeo = new THREE.CylinderGeometry(pR, pR, gH, 10);
  const barGeo = new THREE.CylinderGeometry(pR, pR, PITCH.goalWidth + pR * 2, 10);
  const stanchionGeo = new THREE.CylinderGeometry(pR * 0.45, pR * 0.45, gD, 8);
  disposables.push(postGeo, barGeo, stanchionGeo);

  for (const side of [-1, 1] as const) {
    const goalGroup = new THREE.Group();
    const goalZ = side * PITCH.halfLength;
    const outDir = side; // points outward from pitch

    goalGroup.position.set(0, 0, goalZ);

    // Left & right upright posts
    const leftPost = new THREE.Mesh(postGeo, postMat);
    leftPost.position.set(-halfGW, gH * 0.5, 0);
    leftPost.castShadow = !isSoftwareGl;
    goalGroup.add(leftPost);

    const rightPost = new THREE.Mesh(postGeo, postMat);
    rightPost.position.set(halfGW, gH * 0.5, 0);
    rightPost.castShadow = !isSoftwareGl;
    goalGroup.add(rightPost);

    // Crossbar
    const crossbar = new THREE.Mesh(barGeo, postMat);
    crossbar.rotation.z = Math.PI / 2;
    crossbar.position.set(0, gH, 0);
    crossbar.castShadow = !isSoftwareGl;
    goalGroup.add(crossbar);

    // Side top bars & back frame bars
    for (const sx of [-halfGW, halfGW]) {
      const topBar = new THREE.Mesh(stanchionGeo, postMat);
      topBar.rotation.x = Math.PI / 2;
      topBar.position.set(sx, gH, outDir * gD * 0.5);
      goalGroup.add(topBar);

      const backPost = new THREE.Mesh(postGeo, postMat);
      backPost.position.set(sx, gH * 0.5, outDir * gD);
      goalGroup.add(backPost);

      const groundBar = new THREE.Mesh(stanchionGeo, postMat);
      groundBar.rotation.x = Math.PI / 2;
      groundBar.position.set(sx, pR * 0.5, outDir * gD * 0.5);
      goalGroup.add(groundBar);
    }
    const backGroundBar = new THREE.Mesh(barGeo, postMat);
    backGroundBar.rotation.z = Math.PI / 2;
    backGroundBar.position.set(0, pR * 0.5, outDir * gD);
    goalGroup.add(backGroundBar);

    const backTopBar = new THREE.Mesh(barGeo, postMat);
    backTopBar.rotation.z = Math.PI / 2;
    backTopBar.position.set(0, gH, outDir * gD);
    goalGroup.add(backTopBar);

    // Subdivided back net so impact wave ripples look authentic!
    const backNetGeo = new THREE.PlaneGeometry(PITCH.goalWidth, gH, 10, 5);
    const backNetMat = netMat.clone();
    const backTex = netTex.clone();
    backTex.needsUpdate = true;
    backTex.repeat.set(9, 3.2);
    backNetMat.map = backTex;
    const backMesh = new THREE.Mesh(backNetGeo, backNetMat);
    backMesh.position.set(0, gH * 0.5, outDir * gD);
    goalGroup.add(backMesh);
    disposables.push(backNetGeo, backNetMat, backTex);

    // Store base Z positions for wave bulge
    const posAttr = backNetGeo.attributes.position as THREE.BufferAttribute;
    const baseZ = new Float32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) baseZ[i] = posAttr.getZ(i);

    const topNetGeo = new THREE.PlaneGeometry(PITCH.goalWidth, gD, 4, 2);
    const topNetMat = netMat.clone();
    const topTex = netTex.clone();
    topTex.needsUpdate = true;
    topTex.repeat.set(9, 3);
    topNetMat.map = topTex;
    const topMesh = new THREE.Mesh(topNetGeo, topNetMat);
    topMesh.rotation.x = Math.PI / 2;
    topMesh.position.set(0, gH, outDir * gD * 0.5);
    goalGroup.add(topMesh);
    disposables.push(topNetGeo, topNetMat, topTex);

    const sideNetGeo = new THREE.PlaneGeometry(gD, gH, 3, 3);
    const sideNetMat = netMat.clone();
    const sideTex = netTex.clone();
    sideTex.needsUpdate = true;
    sideTex.repeat.set(3, 3.2);
    sideNetMat.map = sideTex;
    const leftMesh = new THREE.Mesh(sideNetGeo, sideNetMat);
    leftMesh.rotation.y = Math.PI / 2;
    leftMesh.position.set(-halfGW, gH * 0.5, outDir * gD * 0.5);
    goalGroup.add(leftMesh);

    const rightMesh = new THREE.Mesh(sideNetGeo, sideNetMat);
    rightMesh.rotation.y = Math.PI / 2;
    rightMesh.position.set(halfGW, gH * 0.5, outDir * gD * 0.5);
    goalGroup.add(rightMesh);
    disposables.push(sideNetGeo, sideNetMat, sideTex);

    group.add(goalGroup);

    const rig: GoalNetRig = {
      side,
      backMesh,
      topMesh,
      leftMesh,
      rightMesh,
      impactStrength: 0,
      impactX: 0,
      impactY: 1.2,
      update(dt: number) {
        if (this.impactStrength > 0.002) {
          this.impactStrength *= Math.exp(-3.4 * dt);
          const p = backNetGeo.attributes.position as THREE.BufferAttribute;
          const t = performance.now() * 0.022;
          for (let i = 0; i < p.count; i++) {
            const vx = p.getX(i);
            const vy = p.getY(i) + gH * 0.5;
            const d = Math.hypot(vx - this.impactX, vy - this.impactY);
            const falloff = Math.exp(-d * 0.45);
            const wave = Math.sin(t - d * 1.8) * 0.35 + 0.65;
            // Pin outer edges flush to frame
            const edgeX = Math.max(0, 1 - Math.pow(Math.abs(vx) / halfGW, 6));
            const edgeY = Math.max(0, 1 - Math.pow((vy - gH * 0.5) / (gH * 0.5), 6));
            p.setZ(i, baseZ[i] + outDir * this.impactStrength * falloff * wave * edgeX * edgeY * 0.62);
          }
          p.needsUpdate = true;
        }
      },
    };
    goals.push(rig);
  }

  // 3. Corner flags (animated cloth sway)
  const flagPoleGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.45, 6);
  const flagClothGeo = new THREE.PlaneGeometry(0.45, 0.3, 3, 1);
  flagClothGeo.translate(0.225, 0, 0);
  const flagPoleMat = new THREE.MeshStandardMaterial({ color: '#facc15', roughness: 0.4 });
  const flagClothMat = new THREE.MeshStandardMaterial({
    color: '#ef4444',
    roughness: 0.85,
    side: THREE.DoubleSide,
  });
  disposables.push(flagPoleGeo, flagClothGeo, flagPoleMat, flagClothMat);

  const cornerFlags: THREE.Mesh[] = [];
  for (const cx of [-PITCH.halfWidth, PITCH.halfWidth]) {
    for (const cz of [-PITCH.halfLength, PITCH.halfLength]) {
      const pole = new THREE.Mesh(flagPoleGeo, flagPoleMat);
      pole.position.set(cx, 0.72, cz);
      group.add(pole);

      const cloth = new THREE.Mesh(flagClothGeo, flagClothMat);
      cloth.position.set(cx, 1.32, cz);
      group.add(cloth);
      cornerFlags.push(cloth);
    }
  }

  // 4. Perimeter LED Advertising Boards
  const adTex = createAdBoardTexture(renderer);
  disposables.push(adTex);
  const adMat = new THREE.MeshStandardMaterial({
    map: adTex,
    roughness: 0.5,
    metalness: 0.15,
    emissive: '#0e281d',
    emissiveIntensity: 0.35,
  });
  disposables.push(adMat);

  const adOffsetX = PITCH.halfWidth + 4.4;
  const adOffsetZ = PITCH.halfLength + 4.8;
  const longAdGeo = new THREE.BoxGeometry(0.4, 1.05, adOffsetZ * 2);
  const shortAdGeo = new THREE.BoxGeometry(adOffsetX * 2, 1.05, 0.4);
  disposables.push(longAdGeo, shortAdGeo);

  const leftAd = new THREE.Mesh(longAdGeo, adMat);
  leftAd.position.set(-adOffsetX, 0.52, 0);
  group.add(leftAd);

  const rightAd = new THREE.Mesh(longAdGeo, adMat);
  rightAd.position.set(adOffsetX, 0.52, 0);
  group.add(rightAd);

  const farAd = new THREE.Mesh(shortAdGeo, adMat);
  farAd.position.set(0, 0.52, adOffsetZ);
  group.add(farAd);

  const nearAd = new THREE.Mesh(shortAdGeo, adMat);
  nearAd.position.set(0, 0.52, -adOffsetZ);
  group.add(nearAd);

  // 5. Team Dugouts along west touchline
  const dugoutRoofMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.35, metalness: 0.6 });
  const dugoutBenchMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.7 });
  const dugoutGeo = new THREE.BoxGeometry(1.6, 0.12, 6.2);
  const dugoutPostGeo = new THREE.BoxGeometry(0.12, 1.9, 6.2);
  const dugoutSeatGeo = new THREE.BoxGeometry(0.55, 0.45, 5.4);
  disposables.push(dugoutRoofMat, dugoutBenchMat, dugoutGeo, dugoutPostGeo, dugoutSeatGeo);

  for (const dz of [-10, 10]) {
    const roof = new THREE.Mesh(dugoutGeo, dugoutRoofMat);
    roof.position.set(-adOffsetX - 1.5, 1.92, dz);
    group.add(roof);
    const back = new THREE.Mesh(dugoutPostGeo, dugoutRoofMat);
    back.position.set(-adOffsetX - 2.25, 0.95, dz);
    group.add(back);
    const bench = new THREE.Mesh(dugoutSeatGeo, dugoutBenchMat);
    bench.position.set(-adOffsetX - 1.85, 0.25, dz);
    group.add(bench);
  }

  // 6. Tiered Stadium Stands & Roof Canopy
  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#2d3740',
    roughness: 0.9,
    metalness: 0.05,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#1b242c',
    roughness: 0.55,
    metalness: 0.4,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#10b981',
    roughness: 0.45,
    metalness: 0.25,
  });
  disposables.push(concreteMat, roofMat, trimMat);

  const crowdSeats: CrowdSeat[] = [];
  const rows = 9;

  const buildStandSide = (
    length: number,
    dist: number,
    axis: 'x' | 'z',
    sign: -1 | 1
  ) => {
    for (let r = 0; r < rows; r++) {
      const stepDist = dist + r * 1.45;
      const stepY = 0.7 + r * 0.95;
      const geo =
        axis === 'x'
          ? new THREE.BoxGeometry(1.5, 0.95, length + r * 1.2)
          : new THREE.BoxGeometry(length + r * 1.2, 0.95, 1.5);
      const step = new THREE.Mesh(geo, concreteMat);
      if (axis === 'x') step.position.set(sign * stepDist, stepY, 0);
      else step.position.set(0, stepY, sign * stepDist);
      group.add(step);
      disposables.push(geo);

      // Populate spectator positions along row
      const span = length * 0.94;
      const count = Math.floor(span / 2.25);
      for (let i = 0; i < count; i++) {
        // Leave occasional realistic aisle gaps
        if (i % 14 === 6) continue;
        const along = -span * 0.5 + (i + 0.5) * (span / count);
        const jitter = Math.sin(i * 12.9 + r * 7.3) * 0.32;
        if (axis === 'x') {
          crowdSeats.push({
            x: sign * stepDist + jitter * 0.4,
            y: stepY + 0.95,
            z: along + jitter,
            rotY: sign === -1 ? Math.PI / 2 : -Math.PI / 2,
            phase: (i * 0.73 + r * 1.1) % (Math.PI * 2),
            scaleY: 0.88 + ((i * 37 + r * 17) % 10) * 0.028,
          });
        } else {
          crowdSeats.push({
            x: along + jitter,
            y: stepY + 0.95,
            z: sign * stepDist + jitter * 0.4,
            rotY: sign === -1 ? 0 : Math.PI,
            phase: (i * 0.59 + r * 1.3) % (Math.PI * 2),
            scaleY: 0.88 + ((i * 29 + r * 23) % 10) * 0.028,
          });
        }
      }
    }

    // Upper canopy roof
    const roofDist = dist + rows * 1.45 - 2.4;
    const roofY = 0.7 + rows * 0.95 + 5.6;
    const roofGeo =
      axis === 'x'
        ? new THREE.BoxGeometry(10.5, 0.55, length + 14)
        : new THREE.BoxGeometry(length + 14, 0.55, 10.5);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    if (axis === 'x') roof.position.set(sign * roofDist, roofY, 0);
    else roof.position.set(0, roofY, sign * roofDist);
    group.add(roof);
    disposables.push(roofGeo);

    // Subtle stadium accent fascia trim
    const trimGeo =
      axis === 'x'
        ? new THREE.BoxGeometry(0.35, 0.65, length + 12)
        : new THREE.BoxGeometry(length + 12, 0.65, 0.35);
    const trim = new THREE.Mesh(trimGeo, trimMat);
    if (axis === 'x') trim.position.set(sign * (roofDist - 5.1), roofY - 0.12, 0);
    else trim.position.set(0, roofY - 0.12, sign * (roofDist - 5.1));
    group.add(trim);
    disposables.push(trimGeo);
  };

  buildStandSide(PITCH.length + 12, adOffsetX + 4.4, 'x', -1);
  buildStandSide(PITCH.length + 12, adOffsetX + 4.4, 'x', 1);
  buildStandSide(PITCH.width + 10, adOffsetZ + 4.4, 'z', -1);
  buildStandSide(PITCH.width + 10, adOffsetZ + 4.4, 'z', 1);

  // 7. InstancedMesh Crowd Spectators (single draw call!)
  const spectatorGeo = new THREE.BoxGeometry(0.62, 0.95, 0.44);
  const spectatorMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.95,
    metalness: 0.0,
  });
  const crowdMesh = new THREE.InstancedMesh(spectatorGeo, spectatorMat, crowdSeats.length);
  const crowdPalette = [
    new THREE.Color('#2563eb'),
    new THREE.Color('#1d4ed8'),
    new THREE.Color('#e2e8f0'),
    new THREE.Color('#dc2626'),
    new THREE.Color('#b91c1c'),
    new THREE.Color('#0f172a'),
    new THREE.Color('#16a34a'),
    new THREE.Color('#f59e0b'),
    new THREE.Color('#475569'),
  ];
  const dummy = new THREE.Object3D();
  crowdSeats.forEach((s, idx) => {
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, s.rotY, 0);
    dummy.scale.set(1, s.scaleY, 1);
    dummy.updateMatrix();
    crowdMesh.setMatrixAt(idx, dummy.matrix);
    crowdMesh.setColorAt(idx, crowdPalette[(idx * 7) % crowdPalette.length]);
  });
  crowdMesh.instanceMatrix.needsUpdate = true;
  if (crowdMesh.instanceColor) crowdMesh.instanceColor.needsUpdate = true;
  crowdMesh.computeBoundingSphere();
  crowdMesh.frustumCulled = false;
  group.add(crowdMesh);
  disposables.push(spectatorGeo, spectatorMat);

  // 8. Corner Floodlight Towers
  const towerMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.45, metalness: 0.7 });
  const bankMat = new THREE.MeshBasicMaterial({ color: '#fff7e0' });
  const towerGeo = new THREE.CylinderGeometry(0.45, 0.85, 29, 8);
  const bankGeo = new THREE.BoxGeometry(6.2, 3.0, 0.6);
  const floodGlowMeshes: THREE.Mesh[] = [];
  disposables.push(towerMat, bankMat, towerGeo, bankGeo);

  for (const fx of [-adOffsetX - 18, adOffsetX + 18]) {
    for (const fz of [-adOffsetZ - 16, adOffsetZ + 16]) {
      const mast = new THREE.Mesh(towerGeo, towerMat);
      mast.position.set(fx, 14.5, fz);
      group.add(mast);

      const bank = new THREE.Mesh(bankGeo, bankMat);
      bank.position.set(fx, 29.5, fz);
      bank.lookAt(0, 0, 0);
      group.add(bank);
      floodGlowMeshes.push(bank);
    }
  }

  // 9. Sky Dome
  const skyGeo = new THREE.SphereGeometry(220, 24, 16);
  const daySkyTex = createSkyDomeTexture(false);
  const nightSkyTex = createSkyDomeTexture(true);
  const skyMat = new THREE.MeshBasicMaterial({
    map: daySkyTex,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  group.add(skyDome);
  disposables.push(skyGeo, skyMat, daySkyTex, nightSkyTex);

  // 10. Balanced HDR Three-Point Stadium Lighting Rig (≤ 1 dynamic shadow caster)
  const keyLight = new THREE.DirectionalLight('#fff5e0', 2.4);
  keyLight.position.set(28, 46, 24);
  keyLight.castShadow = !isSoftwareGl;
  if (!isSoftwareGl) {
    const shadowSize = isMobile ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 140;
    keyLight.shadow.camera.left = -36;
    keyLight.shadow.camera.right = 36;
    keyLight.shadow.camera.top = 38;
    keyLight.shadow.camera.bottom = -38;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.028;
  }
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#a8d4ff', '#2a4d2c', 0.92);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#b7dcff', 0.9);
  rimLight.position.set(-28, 26, -34);
  scene.add(rimLight);

  // Procedural HDR environment textures for day & night
  const dayEnvTex = buildHdrStadiumEnv(renderer, false);
  const nightEnvTex = buildHdrStadiumEnv(renderer, true);
  disposables.push(dayEnvTex, nightEnvTex);

  scene.add(group);

  let currMode: TimeOfDay = 'day';

  const applyTimeOfDay = (mode: TimeOfDay, s: THREE.Scene) => {
    currMode = mode;
    if (mode === 'night') {
      skyMat.map = nightSkyTex;
      skyMat.needsUpdate = true;
      s.environment = nightEnvTex;
      s.environmentIntensity = 0.55;
      s.background = new THREE.Color('#081324');
      s.fog = new THREE.FogExp2('#0c1b30', 0.0044);
      keyLight.color.set('#ffffff');
      keyLight.intensity = 1.75;
      keyLight.position.set(26, 40, 22);
      hemiLight.color.set('#dbeafe');
      hemiLight.groundColor.set('#64748b');
      hemiLight.intensity = 0.85;
      rimLight.color.set('#f1f5f9');
      rimLight.intensity = 0.72;
      renderer.toneMappingExposure = 1.04;
      adMat.emissiveIntensity = 0.92;
      bankMat.color.set('#fffbe8');
    } else {
      skyMat.map = daySkyTex;
      skyMat.needsUpdate = true;
      s.environment = dayEnvTex;
      s.environmentIntensity = 0.55;
      s.background = new THREE.Color('#7db8eb');
      s.fog = new THREE.FogExp2('#9cc9eb', 0.0033);
      keyLight.color.set('#fffbf2');
      keyLight.intensity = 1.85;
      keyLight.position.set(36, 46, 24);
      hemiLight.color.set('#eef6ff');
      hemiLight.groundColor.set('#809480');
      hemiLight.intensity = 0.90;
      rimLight.color.set('#f1f5f9');
      rimLight.intensity = 0.62;
      renderer.toneMappingExposure = 1.04;
      adMat.emissiveIntensity = 0.28;
      bankMat.color.set('#dbeafe');
    }
  };

  let crowdAnimTimer = 0;

  const update = (
    dt: number,
    elapsed: number,
    goalCelebrationBoost: number,
    focusX = 0,
    focusZ = 0
  ) => {
    for (const g of goals) g.update(dt);

    // Subtle dynamic lighting angle drift + follow active play for ultra-sharp shadows
    if (!isSoftwareGl) {
      const fx = THREE.MathUtils.clamp(focusX, -14, 14);
      const fz = THREE.MathUtils.clamp(focusZ, -20, 20);
      keyLight.target.position.set(fx, 0, fz);
      keyLight.target.updateMatrixWorld();
      const swayX = Math.sin(elapsed * 0.14) * 3.5;
      const swayZ = Math.cos(elapsed * 0.11) * 2.5;
      if (currMode === 'night') {
        keyLight.position.set(fx + 26 + swayX, 40, fz + 22 + swayZ);
      } else {
        keyLight.position.set(fx + 36 + swayX, 46, fz + 24 + swayZ);
      }
    }

    // Subtle wind sway on corner flags
    for (let i = 0; i < cornerFlags.length; i++) {
      cornerFlags[i].rotation.y = Math.sin(elapsed * 3.4 + i * 1.4) * 0.28 + 0.35;
    }

    // Throttle crowd bounce updates to ~24 Hz for peak mobile performance
    crowdAnimTimer += dt;
    if (crowdAnimTimer >= 0.045 || goalCelebrationBoost > 0.05) {
      crowdAnimTimer = 0;
      const amp = 0.03 + goalCelebrationBoost * 0.36;
      const freq = 2.0 + goalCelebrationBoost * 7.5;
      for (let i = 0; i < crowdSeats.length; i++) {
        const s = crowdSeats[i];
        const hop = Math.abs(Math.sin(elapsed * freq + s.phase)) * amp;
        dummy.position.set(s.x, s.y + hop, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(1, s.scaleY, 1);
        dummy.updateMatrix();
        crowdMesh.setMatrixAt(i, dummy.matrix);
      }
      crowdMesh.instanceMatrix.needsUpdate = true;
    }
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
    scene.remove(group);
    scene.remove(keyLight);
    scene.remove(keyLight.target);
    scene.remove(hemiLight);
    scene.remove(rimLight);
  };

  return {
    group,
    goals,
    crowdMesh,
    cornerFlags,
    skyDome,
    keyLight,
    hemiLight,
    rimLight,
    floodGlowMeshes,
    applyTimeOfDay,
    update,
    dispose,
  };
}
