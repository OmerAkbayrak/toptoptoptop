import * as THREE from 'three';
import {
  createContactShadowTexture,
  createJerseyTexture,
  createShadowDiscTexture,
  createShortsNumberTexture,
  createSockStripeTexture,
} from './textures';
import {
  DEFAULT_APPEARANCE,
  HairStyle,
  HeadAccessory,
  PlayerAppearance,
  TeamId,
} from './types';

export interface ArticulatedPlayerRig {
  root: THREE.Group;
  bodyRoot: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  headGroup: THREE.Group;
  hairSwayPivot: THREE.Group;
  hairMat: THREE.MeshPhysicalMaterial;
  accessoryMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  hairGroups: Record<HairStyle, THREE.Group>;
  hairCrownGroups: Partial<Record<HairStyle, THREE.Group>>;
  hairBackGroups: Partial<Record<HairStyle, THREE.Group>>;
  accessoryGroups: Record<HeadAccessory, THREE.Group>;
  headbandRing: THREE.Mesh | null;
  dizzyRing: THREE.Group;
  leftShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightShoulder: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  leftKnee: THREE.Group;
  leftAnkle: THREE.Group;
  rightHip: THREE.Group;
  rightKnee: THREE.Group;
  rightAnkle: THREE.Group;
  shadowDisc: THREE.Mesh;
  leftFootShadow: THREE.Mesh;
  rightFootShadow: THREE.Mesh;
  selectRing: THREE.Group;
  selectArrow: THREE.Mesh;
  targetRing: THREE.Mesh;
  disposables: { dispose: () => void }[];
  appearance: PlayerAppearance;
}

const SKIN_TONES = ['#e6a473', '#d99564', '#f0b88c', '#c37f50', '#9f633b', '#f2c39d'];
const BOT_HAIR_COLORS = ['#3b2820', '#1a120d', '#5d3a24', '#8c5828', '#221c18', '#462c1c', '#b88644'];
const BOT_HAIR_STYLES: HairStyle[] = ['short', 'ronaldinho', 'curly', 'ponytail', 'bald'];

// Exact heroic stylized head proportions matching the attached faceted reference sheet
const HEAD_CENTER_Y = 0.215;
const HEAD_RX = 0.120;
const HEAD_RY = 0.142;
const HEAD_RZ = 0.124;

let sharedShadowTex: THREE.CanvasTexture | null = null;
let sharedContactTex: THREE.CanvasTexture | null = null;
const _sheenTmp = new THREE.Color();

function getSharedShadowTex(): THREE.CanvasTexture {
  if (!sharedShadowTex) sharedShadowTex = createShadowDiscTexture();
  return sharedShadowTex;
}

function getSharedContactTex(): THREE.CanvasTexture {
  if (!sharedContactTex) sharedContactTex = createContactShadowTexture();
  return sharedContactTex;
}

function superellipseCoord(angle: number, halfW: number, halfD: number, exp = 2.6): [number, number] {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const p = 2 / exp;
  const x = Math.sign(s) * Math.pow(Math.abs(s), p) * halfW;
  const z = Math.sign(c) * Math.pow(Math.abs(c), p) * halfD;
  return [x, z];
}

/**
 * Faceted low-poly athletic V-taper jersey torso matching the reference wireframe.
 * Properly oriented UVs so numbers read LEFT-TO-RIGHT on BOTH front (+Z) and back (-Z)!
 *   - Front (+Z): u=0 (+X, viewer's left) -> u=1 (-X, viewer's right)
 *   - Back  (-Z): u=0 (-X, viewer's left from rear) -> u=1 (+X, viewer's right from rear)
 */
function createFacetedJerseyTorsoGeometry(): THREE.BufferGeometry {
  const rings: [number, number, number][] = [
    [0.0, 0.150, 0.112],
    [0.085, 0.156, 0.118],
    [0.195, 0.178, 0.130],
    [0.310, 0.205, 0.142],
    [0.392, 0.214, 0.138],
    [0.436, 0.184, 0.116],
    [0.456, 0.104, 0.088],
  ];

  const halfCols = 6; // crisp low-poly planes matching the reference wireframe
  const totalRows = rings.length - 1;
  const maxY = rings[rings.length - 1][0];

  const positions: number[] = [];
  const uvs: number[] = [];
  const frontIndices: number[] = [];
  const backIndices: number[] = [];
  const capIndices: number[] = [];

  const addGrid = (isBack: boolean, targetIndices: number[]) => {
    const baseVertex = positions.length / 3;
    const cols = halfCols + 1;
    for (let r = 0; r < rings.length; r++) {
      const [y, hw, hd] = rings[r];
      const v = y / maxY;
      for (let c = 0; c <= halfCols; c++) {
        const u = c / halfCols;
        // Correctly un-mirrored angular traversal!
        const theta = isBack
          ? Math.PI * 1.5 - u * Math.PI // -X (left) -> -Z (center) -> +X (right)
          : Math.PI * 0.5 - u * Math.PI; // +X (left) -> +Z (center) -> -X (right)
        const [x, z] = superellipseCoord(theta, hw, hd, 2.7);
        positions.push(x, y, z);
        uvs.push(u, v);
      }
    }
    for (let r = 0; r < totalRows; r++) {
      for (let c = 0; c < halfCols; c++) {
        const a = baseVertex + r * cols + c;
        const b = a + 1;
        const d = baseVertex + (r + 1) * cols + c;
        const e = d + 1;
        // Outward-facing CCW winding
        targetIndices.push(a, d, e, a, e, b);
      }
    }
  };

  addGrid(false, frontIndices);
  addGrid(true, backIndices);

  const addCap = (y: number, hw: number, hd: number, flipDown: boolean) => {
    const centerIdx = positions.length / 3;
    positions.push(0, y, 0);
    uvs.push(0.5, 0.5);
    const segs = halfCols * 2;
    const rimStart = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      const [x, z] = superellipseCoord(theta, hw, hd, 2.7);
      positions.push(x, y, z);
      uvs.push(0.5, 0.5);
    }
    for (let i = 0; i < segs; i++) {
      if (flipDown) capIndices.push(centerIdx, rimStart + i + 1, rimStart + i);
      else capIndices.push(centerIdx, rimStart + i, rimStart + i + 1);
    }
  };

  addCap(rings[0][0], rings[0][1], rings[0][2], true);
  addCap(rings[rings.length - 1][0], rings[rings.length - 1][1], rings[rings.length - 1][2], false);

  const allIndices = [...frontIndices, ...backIndices, ...capIndices];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(allIndices);
  geo.addGroup(0, frontIndices.length, 0);
  geo.addGroup(frontIndices.length, backIndices.length, 1);
  geo.addGroup(frontIndices.length + backIndices.length, capIndices.length, 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Crisp faceted pelvis shorts matching reference silhouette.
 */
function createShortsPelvisGeometry(): THREE.BufferGeometry {
  const rings: [number, number, number][] = [
    [-0.088, 0.174, 0.126],
    [-0.025, 0.176, 0.128],
    [0.030, 0.165, 0.122],
    [0.078, 0.152, 0.114],
  ];
  const segs = 12;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < rings.length; r++) {
    const [y, hw, hd] = rings[r];
    for (let i = 0; i <= segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      const [x, z] = superellipseCoord(theta, hw, hd, 2.7);
      positions.push(x, y, z);
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < segs; i++) {
      const a = r * stride + i;
      const b = a + 1;
      const d = (r + 1) * stride + i;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }
  const bCenter = positions.length / 3;
  positions.push(0, rings[0][0], 0);
  for (let i = 0; i < segs; i++) indices.push(bCenter, i + 1, i);
  const tCenter = positions.length / 3;
  const tRing = (rings.length - 1) * stride;
  positions.push(0, rings[rings.length - 1][0], 0);
  for (let i = 0; i < segs; i++) indices.push(tCenter, tRing + i, tRing + i + 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createFacetedLimbGeo(
  points: [number, number][],
  radialSegments = 8
): THREE.LatheGeometry {
  const vecs = points.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  const geo = new THREE.LatheGeometry(vecs, radialSegments);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Faceted UV-mapped sock geometry so the twin crisp horizontal white rings wrap cleanly!
 */
function createFacetedSockGeo(points: [number, number][], radialSegments = 8): THREE.LatheGeometry {
  const vecs = points.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  const geo = new THREE.LatheGeometry(vecs, radialSegments);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const topY = points[0][1];
  const botY = points[points.length - 1][1];
  const span = Math.max(0.001, topY - botY);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    // v = 1 at top cuff (maps to top of canvas), v = 0 at ankle
    uv.setY(i, THREE.MathUtils.clamp((y - botY) / span, 0, 1));
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted low-poly anime-athletic faceted head matching the front/side/back turnaround sheet:
 * wide crisp cheekbones, flat angular front face planes, strong tapered chin & sharp jawline.
 */
function createFacetedHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 10, 8);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i) * HEAD_RX;
    let y = pos.getY(i) * HEAD_RY;
    let z = pos.getZ(i) * HEAD_RZ;

    // Slight crisp boxy athletic cranium flattening at sides/front
    if (y > -0.02 && y < 0.08) {
      x *= 1.03;
    }
    // Strong stylized anime/low-poly jawline taper into pointed chin
    if (y < -0.015) {
      const f = Math.min(1, (-y - 0.015) / (HEAD_RY - 0.015));
      x *= 1 - f * 0.44;
      if (z > 0) {
        z += f * 0.022; // sharp forward chin
      } else {
        z *= 1 - f * 0.28;
      }
    }
    // Slightly flatten front forehead/face plane so angled eyes & brows sit cleanly
    if (z > HEAD_RZ * 0.65 && y > -0.06 && y < 0.08) {
      z = THREE.MathUtils.lerp(z, HEAD_RZ * 0.88, 0.32);
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sleek faceted angular soccer cleat matching the reference sheet's white cleats
 * with dark diagonal heel accent and dark charcoal studded outsole.
 * Ankle pivot at (0, 0, 0); stud bottom flush at y = -0.060 (exact turf y = 0).
 */
function createBootUpperGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.074, -0.040);
  s.lineTo(0.172, -0.040);
  s.lineTo(0.214, -0.026);
  s.lineTo(0.184, -0.002);
  s.lineTo(0.062, 0.036);
  s.lineTo(0.008, 0.050);
  s.lineTo(-0.058, 0.048);
  s.lineTo(-0.082, 0.012);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.092,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.004,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -0.046);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createBootSoleGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.078, -0.052);
  s.lineTo(0.216, -0.052);
  s.lineTo(0.218, -0.040);
  s.lineTo(-0.078, -0.040);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.096,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.002,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -0.048);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Chunky stylized low-poly clenched fist (matching the reference sheet's expressive hands!).
 */
function createFacetedFistGeometry(isGK: boolean): THREE.BufferGeometry {
  const s = isGK ? 1.38 : 1.0;
  const geo = new THREE.DodecahedronGeometry(0.046 * s, 0);
  geo.scale(0.84, 1.05, 0.94);
  geo.translate(0, -0.036 * s, 0.005);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Airtight concentric faceted scalp cap clearing the sculpted angular head everywhere
 * so zero skin ever pokes through under hair or hats.
 */
function createConcentricHairCapGeo(
  clearance: number,
  frontCutoffY: number,
  sideCutoffY: number,
  backCutoffY: number,
  crownLift = 0
): THREE.BufferGeometry {
  const ry = HEAD_RY + clearance;
  const uSegs = 14;
  const vSegs = 8;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iv = 0; iv <= vSegs; iv++) {
    const v = iv / vSegs;
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = iu / uSegs;
      const phi = u * Math.PI * 2;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      let cutoffY: number;
      if (cosPhi >= 0) {
        cutoffY = THREE.MathUtils.lerp(sideCutoffY, frontCutoffY, Math.pow(cosPhi, 0.85));
      } else {
        cutoffY = THREE.MathUtils.lerp(sideCutoffY, backCutoffY, Math.pow(-cosPhi, 0.75));
      }
      const maxTheta = Math.acos(THREE.MathUtils.clamp(cutoffY / ry, -0.92, 0.92));
      const theta = v * maxTheta;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      const rimTuck = v > 0.88 ? THREE.MathUtils.lerp(1, 0.14, (v - 0.88) / 0.12) : 1;
      const cr = clearance * rimTuck;
      const px = sinT * sinPhi * (HEAD_RX + cr) * 1.03;
      const pz = sinT * cosPhi * (HEAD_RZ + cr);
      let py = cosT * (HEAD_RY + cr);

      if (crownLift > 0 && cosT > 0.25 && cosPhi > -0.3) {
        py += crownLift * Math.pow(cosT, 1.3) * Math.max(0, cosPhi * 0.75 + 0.3);
      }

      positions.push(px, py, pz);
      uvs.push(u, 1 - v);
    }
  }

  const stride = uSegs + 1;
  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a = iv * stride + iu;
      const b = a + 1;
      const c = (iv + 1) * stride + iu;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Applies hairstyle, hair color, headgear, and accessory color with zero clipping:
 * - Cap & Bandana cleanly hide upper hair crown so hair never pokes through.
 * - Headband hugs outer hair silhouette cleanly.
 * - Hanging back locks remain visible underneath caps/bandanas.
 */
export function applyPlayerAppearance(rig: ArticulatedPlayerRig, next: PlayerAppearance) {
  rig.appearance = { ...next };
  rig.hairMat.color.set(next.hairColor);
  _sheenTmp.set(next.hairColor).offsetHSL(0, 0, 0.08);
  rig.hairMat.sheenColor.copy(_sheenTmp);
  rig.accessoryMat.color.set(next.accessoryColor);
  if (next.skinColor) {
    rig.skinMat.color.set(next.skinColor);
  }

  const coveredCrown = next.accessory === 'cap' || next.accessory === 'bandana';

  (Object.keys(rig.hairGroups) as HairStyle[]).forEach((k) => {
    const active = k === next.hairStyle;
    rig.hairGroups[k].visible = active;

    const crown = rig.hairCrownGroups[k];
    if (crown) crown.visible = active && !coveredCrown;

    const back = rig.hairBackGroups[k];
    if (back) back.visible = active;
  });

  (Object.keys(rig.accessoryGroups) as HeadAccessory[]).forEach((k) => {
    rig.accessoryGroups[k].visible = k === next.accessory;
  });

  if (rig.headbandRing) {
    const bandScale =
      next.hairStyle === 'curly'
        ? 1.13
        : next.hairStyle === 'bald'
          ? 0.99
          : 1.06;
    rig.headbandRing.scale.set(bandScale, bandScale, 1.0);
  }
}

/**
 * Builds crisp faceted low-poly hairstyles matching the reference hero model!
 * Default 'short' recreates the exact swept angular espresso-brown hair from the sheet.
 */
function buildHairModules(
  headGroup: THREE.Group,
  hairSwayPivot: THREE.Group,
  hairMat: THREE.MeshPhysicalMaterial,
  enableShadow: boolean,
  disposables: { dispose: () => void }[]
): {
  hairGroups: Record<HairStyle, THREE.Group>;
  hairCrownGroups: Partial<Record<HairStyle, THREE.Group>>;
  hairBackGroups: Partial<Record<HairStyle, THREE.Group>>;
} {
  hairMat.side = THREE.DoubleSide;

  const makeGroup = () => {
    const g = new THREE.Group();
    g.visible = false;
    return g;
  };

  const shortG = makeGroup();
  const ronaldinhoG = makeGroup();
  const curlyG = makeGroup();
  const baldG = makeGroup();
  const ponytailG = makeGroup();

  const hairCrownGroups: Partial<Record<HairStyle, THREE.Group>> = {};
  const hairBackGroups: Partial<Record<HairStyle, THREE.Group>> = {};

  // ---- 1) SHORT — EXACT SIGNATURE SWEPT FACETED HAIR FROM REFERENCE SHEET ----
  const shortCrown = makeGroup();
  const sCapGeo = createConcentricHairCapGeo(0.016, 0.048, 0.018, -0.058, 0.022);
  const sCap = new THREE.Mesh(sCapGeo, hairMat);
  sCap.position.set(0, HEAD_CENTER_Y + 0.002, 0);
  sCap.castShadow = enableShadow;
  shortCrown.add(sCap);

  // Sculpted angular faceted volume tufts matching front/side/back views in reference image
  const tuftGeo = new THREE.ConeGeometry(0.068, 0.145, 5);
  const tufts: { pos: [number, number, number]; rot: [number, number, number]; scale: [number, number, number] }[] = [
    // Swept right-to-left layered front fringe / quiff
    { pos: [0.042, HEAD_CENTER_Y + 0.128, 0.095], rot: [0.85, 0.25, -0.62], scale: [1.18, 1.05, 0.72] },
    { pos: [-0.036, HEAD_CENTER_Y + 0.132, 0.088], rot: [0.95, -0.18, 0.54], scale: [1.05, 0.96, 0.68] },
    { pos: [0.004, HEAD_CENTER_Y + 0.145, 0.062], rot: [1.12, 0.08, -0.22], scale: [1.28, 1.0, 0.78] },
    // Broad sculpted side/temple sweeps clearing ears cleanly
    { pos: [0.106, HEAD_CENTER_Y + 0.095, 0.022], rot: [0.22, 0.15, -1.05], scale: [0.88, 0.85, 1.15] },
    { pos: [-0.106, HEAD_CENTER_Y + 0.095, 0.022], rot: [0.22, -0.15, 1.05], scale: [0.88, 0.85, 1.15] },
    // Iconic angled crown silhouette peaks (matches side & front views!)
    { pos: [0.055, HEAD_CENTER_Y + 0.150, -0.028], rot: [-0.62, 0.3, -0.26], scale: [1.15, 0.98, 1.12] },
    { pos: [-0.055, HEAD_CENTER_Y + 0.148, -0.030], rot: [-0.62, -0.3, 0.26], scale: [1.12, 0.94, 1.10] },
    { pos: [0, HEAD_CENTER_Y + 0.136, -0.088], rot: [-1.18, 0, 0], scale: [1.42, 1.02, 0.92] },
  ];
  for (const t of tufts) {
    const m = new THREE.Mesh(tuftGeo, hairMat);
    m.position.set(...t.pos);
    m.rotation.set(...t.rot);
    m.scale.set(...t.scale);
    m.castShadow = enableShadow;
    shortCrown.add(m);
  }
  shortG.add(shortCrown);
  hairCrownGroups.short = shortCrown;
  disposables.push(sCapGeo, tuftGeo);

  // Subtle tapered nape strip below cap line (visible beneath hats too)
  const shortBack = makeGroup();
  const napeGeo = createConcentricHairCapGeo(0.011, 0.096, 0.054, -0.068, 0);
  const nape = new THREE.Mesh(napeGeo, hairMat);
  nape.position.set(0, HEAD_CENTER_Y, 0);
  shortBack.add(nape);
  shortG.add(shortBack);
  hairBackGroups.short = shortBack;
  disposables.push(napeGeo);

  // ---- 2) RONALDINHO (Faceted braided crown + flowing back locks) ----
  const ronaCrown = makeGroup();
  const rBaseGeo = createConcentricHairCapGeo(0.015, 0.052, 0.018, -0.064, 0.008);
  const rBase = new THREE.Mesh(rBaseGeo, hairMat);
  rBase.position.set(0, HEAD_CENTER_Y, 0);
  rBase.castShadow = enableShadow;
  ronaCrown.add(rBase);

  for (let i = -2; i <= 2; i++) {
    const phiSpread = i * 0.24;
    const pts: THREE.Vector3[] = [];
    for (let s = 0; s <= 5; s++) {
      const f = s / 5;
      const theta = THREE.MathUtils.lerp(-0.98, 1.38, f);
      const lat = Math.sin(phiSpread) * (0.72 + f * 0.25);
      const cLat = Math.sqrt(Math.max(0.15, 1 - lat * lat));
      pts.push(
        new THREE.Vector3(
          lat * (HEAD_RX + 0.020),
          HEAD_CENTER_Y + Math.cos(theta) * cLat * (HEAD_RY + 0.020),
          -Math.sin(theta) * cLat * (HEAD_RZ + 0.020)
        )
      );
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = new THREE.TubeGeometry(curve, 8, 0.013, 5, false);
    ronaCrown.add(new THREE.Mesh(tubeGeo, hairMat));
    disposables.push(tubeGeo);
  }
  ronaldinhoG.add(ronaCrown);
  hairCrownGroups.ronaldinho = ronaCrown;
  disposables.push(rBaseGeo);

  const ronaBack = makeGroup();
  const strandGeo = createFacetedLimbGeo(
    [
      [0.018, 0.0],
      [0.024, -0.072],
      [0.018, -0.158],
      [0.007, -0.232],
    ],
    6
  );
  for (let i = -3; i <= 3; i++) {
    const lock = new THREE.Mesh(strandGeo, hairMat);
    lock.position.set(i * 0.030, -0.002, -0.006 + Math.abs(i) * 0.008);
    lock.scale.set(1.0, 1.0 - Math.abs(i) * 0.06, 1.0);
    lock.rotation.x = 0.26 + (Math.abs(i) % 2) * 0.06;
    lock.rotation.z = i * 0.08;
    lock.castShadow = enableShadow;
    ronaBack.add(lock);
  }
  hairSwayPivot.add(ronaBack);
  hairBackGroups.ronaldinho = ronaBack;
  disposables.push(strandGeo);

  // ---- 3) CURLY (Crisp faceted low-poly afro/curly crown puffs) ----
  const curlyCrown = makeGroup();
  const curlBaseGeo = createConcentricHairCapGeo(0.022, 0.050, 0.016, -0.062, 0.022);
  const curlShell = new THREE.Mesh(curlBaseGeo, hairMat);
  curlShell.position.set(0, HEAD_CENTER_Y, 0);
  curlShell.castShadow = enableShadow;
  curlyCrown.add(curlShell);

  const curlGeo = new THREE.IcosahedronGeometry(0.036, 0);
  const puffRings: [number, number][] = [
    [0.44, 7],
    [0.84, 11],
    [1.18, 12],
  ];
  for (const [theta, count] of puffRings) {
    for (let i = 0; i < count; i++) {
      const phi = (i / count) * Math.PI * 2;
      const cosP = Math.cos(phi);
      if (theta > 0.95 && cosP > 0.42) continue;
      if (theta > 0.68 && cosP > 0.72) continue;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const c = new THREE.Mesh(curlGeo, hairMat);
      c.position.set(
        sinT * Math.sin(phi) * (HEAD_RX + 0.028),
        HEAD_CENTER_Y + cosT * (HEAD_RY + 0.030),
        sinT * cosP * (HEAD_RZ + 0.028)
      );
      c.scale.setScalar(0.92 + ((i * 5) % 3) * 0.09);
      curlyCrown.add(c);
    }
  }
  const topCurl = new THREE.Mesh(curlGeo, hairMat);
  topCurl.position.set(0, HEAD_CENTER_Y + HEAD_RY + 0.038, 0);
  topCurl.scale.setScalar(1.1);
  curlyCrown.add(topCurl);
  curlyG.add(curlyCrown);
  hairCrownGroups.curly = curlyCrown;
  disposables.push(curlBaseGeo, curlGeo);

  // ---- 4) BALD (Clean sculpted faceted head) ----

  // ---- 5) PONYTAIL (Sleek faceted crown + tie + angled tapered tail) ----
  const ponyCrown = makeGroup();
  const pCapGeo = createConcentricHairCapGeo(0.014, 0.056, 0.020, -0.056, 0.004);
  const pCap = new THREE.Mesh(pCapGeo, hairMat);
  pCap.position.set(0, HEAD_CENTER_Y, 0);
  pCap.castShadow = enableShadow;
  ponyCrown.add(pCap);
  ponytailG.add(ponyCrown);
  hairCrownGroups.ponytail = ponyCrown;
  disposables.push(pCapGeo);

  const ponyBack = makeGroup();
  const tieGeo = new THREE.TorusGeometry(0.028, 0.009, 5, 8);
  const tie = new THREE.Mesh(tieGeo, hairMat);
  tie.position.set(0, 0.012, 0.0);
  tie.rotation.x = Math.PI * 0.34;
  ponyBack.add(tie);

  const tailCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.010, -0.005),
    new THREE.Vector3(0, -0.055, -0.072),
    new THREE.Vector3(0, -0.155, -0.098),
    new THREE.Vector3(0, -0.255, -0.108),
  ]);
  const tailGeo = new THREE.TubeGeometry(tailCurve, 8, 0.027, 6, false);
  const tPos = tailGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const py = tPos.getY(i);
    const f = THREE.MathUtils.clamp((0.01 - py) / 0.27, 0, 1);
    const s = THREE.MathUtils.lerp(1.08, 0.34, f);
    tPos.setX(i, tPos.getX(i) * s);
  }
  tailGeo.computeVertexNormals();
  const tailMesh = new THREE.Mesh(tailGeo, hairMat);
  tailMesh.castShadow = enableShadow;
  ponyBack.add(tailMesh);
  hairSwayPivot.add(ponyBack);
  hairBackGroups.ponytail = ponyBack;
  disposables.push(tieGeo, tailGeo);

  headGroup.add(shortG, ronaldinhoG, curlyG, baldG, ponytailG);

  return {
    hairGroups: {
      short: shortG,
      ronaldinho: ronaldinhoG,
      curly: curlyG,
      bald: baldG,
      ponytail: ponytailG,
    },
    hairCrownGroups,
    hairBackGroups,
  };
}

function buildAccessoryModules(
  headGroup: THREE.Group,
  accessoryMat: THREE.MeshStandardMaterial,
  enableShadow: boolean,
  disposables: { dispose: () => void }[]
): {
  accessoryGroups: Record<HeadAccessory, THREE.Group>;
  headbandRing: THREE.Mesh;
} {
  accessoryMat.side = THREE.DoubleSide;

  const makeGroup = () => {
    const g = new THREE.Group();
    g.visible = false;
    return g;
  };

  const noneG = makeGroup();
  const headbandG = makeGroup();
  const capG = makeGroup();
  const bandanaG = makeGroup();

  // 1) Sport Headband (faceted angular band clearing forehead cleanly)
  const bandGeo = new THREE.TorusGeometry(HEAD_RX + 0.015, 0.016, 5, 16);
  bandGeo.scale(1.02, (HEAD_RZ + 0.017) / (HEAD_RX + 0.015), 1.0);
  const headbandRing = new THREE.Mesh(bandGeo, accessoryMat);
  headbandRing.rotation.x = Math.PI * 0.5;
  headbandRing.position.set(0, HEAD_CENTER_Y + 0.056, 0);
  headbandRing.castShadow = enableShadow;
  headbandG.add(headbandRing);
  disposables.push(bandGeo);

  // 2) Crisp Faceted Athletic Cap (replaces upper hair crown cleanly!)
  const capDomeGeo = createConcentricHairCapGeo(0.022, 0.044, 0.024, -0.028, 0.016);
  const capDome = new THREE.Mesh(capDomeGeo, accessoryMat);
  capDome.position.set(0, HEAD_CENTER_Y, 0);
  capDome.castShadow = enableShadow;

  const brimShape = new THREE.Shape();
  brimShape.moveTo(-0.118, 0);
  brimShape.lineTo(-0.088, 0.118);
  brimShape.lineTo(0, 0.145);
  brimShape.lineTo(0.088, 0.118);
  brimShape.lineTo(0.118, 0);
  brimShape.lineTo(0, 0.022);
  brimShape.closePath();
  const brimGeo = new THREE.ExtrudeGeometry(brimShape, {
    depth: 0.011,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.002,
    bevelSegments: 1,
  });
  brimGeo.rotateX(Math.PI / 2);
  brimGeo.computeVertexNormals();
  const brim = new THREE.Mesh(brimGeo, accessoryMat);
  brim.position.set(0, HEAD_CENTER_Y + 0.052, HEAD_RZ - 0.010);
  brim.rotation.x = 0.09;
  brim.castShadow = enableShadow;

  const btnGeo = new THREE.OctahedronGeometry(0.015, 0);
  const btn = new THREE.Mesh(btnGeo, accessoryMat);
  btn.position.set(0, HEAD_CENTER_Y + HEAD_RY + 0.036, 0);
  capG.add(capDome, brim, btn);
  disposables.push(capDomeGeo, brimGeo, btnGeo);

  // 3) Faceted Bandana / Durag with rear knot & angular tails
  const bWrapGeo = createConcentricHairCapGeo(0.020, 0.048, 0.022, -0.038, 0);
  const bWrap = new THREE.Mesh(bWrapGeo, accessoryMat);
  bWrap.position.set(0, HEAD_CENTER_Y, 0);
  bWrap.castShadow = enableShadow;

  const knotGeo = new THREE.OctahedronGeometry(0.024, 0);
  const knot = new THREE.Mesh(knotGeo, accessoryMat);
  knot.position.set(0, HEAD_CENTER_Y + 0.002, -(HEAD_RZ + 0.024));

  const tailGeo = new THREE.ConeGeometry(0.016, 0.098, 5);
  const tailL = new THREE.Mesh(tailGeo, accessoryMat);
  tailL.position.set(-0.022, HEAD_CENTER_Y - 0.048, -(HEAD_RZ + 0.050));
  tailL.rotation.set(Math.PI - 0.44, 0, -0.24);
  const tailR = new THREE.Mesh(tailGeo, accessoryMat);
  tailR.position.set(0.022, HEAD_CENTER_Y - 0.048, -(HEAD_RZ + 0.050));
  tailR.rotation.set(Math.PI - 0.44, 0, 0.24);
  bandanaG.add(bWrap, knot, tailL, tailR);
  disposables.push(bWrapGeo, knotGeo, tailGeo);

  headGroup.add(noneG, headbandG, capG, bandanaG);
  return {
    accessoryGroups: { none: noneG, headband: headbandG, cap: capG, bandana: bandanaG },
    headbandRing,
  };
}

/**
 * Faceted Low-Poly Hero Footballer Rig — faithful 1:1 port of the attached reference sheet:
 *  - Clean flat-shaded crisp facets across skin, jersey, shorts, socks, cleats, fists & hair
 *  - Properly un-mirrored front/back jersey numbers + white triangle crest + V-neck collar
 *  - White faceted shorts with team-colored number on left thigh (front & side)
 *  - Wide white sleeve cuffs, chunky angular fists, twin-striped royal blue socks
 *  - Sleek white angular cleats with dark diagonal heel accent & dark charcoal studded outsole
 *  - Expressive stylized head with bold angled dark eyebrows, sharp eyes & chiseled jaw
 *  - Fully customizable faceted hair styles, hair colors & hats/headgear with zero clipping
 */
export function createPlayerRig(
  renderer: THREE.WebGLRenderer,
  team: TeamId,
  number: number,
  isGK: boolean,
  isSoftwareGl: boolean,
  appearanceOverride?: PlayerAppearance
): ArticulatedPlayerRig {
  const disposables: { dispose: () => void }[] = [];

  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  if (isGK) {
    bodyRoot.scale.set(1.05, 1.09, 1.05);
  }

  // Exact vivid royal blue #1847b8 kit for home matching the reference image!
  const primary = isGK
    ? team === 'home'
      ? '#eab308'
      : '#10b981'
    : team === 'home'
      ? '#1847b8'
      : '#cc2929';
  const secondary = isGK ? '#1e293b' : team === 'home' ? '#60a5fa' : '#fca5a5';
  const accent = isGK ? '#0f172a' : team === 'home' ? '#f8fafc' : '#fef08a';
  const shortColor = isGK ? '#0f172a' : team === 'home' ? '#f1f5f9' : '#18181b';
  const shortNumColor = isGK ? '#f8fafc' : team === 'home' ? '#1847b8' : '#fef08a';
  const sockColor = isGK ? primary : team === 'home' ? '#1b47b3' : '#b91c1c';
  const sockStripeColor = isGK ? '#0f172a' : accent;
  const cuffColor = isGK ? '#0f172a' : '#f8fafc';

  const skinColor = appearanceOverride?.skinColor
    ? appearanceOverride.skinColor
    : appearanceOverride
      ? SKIN_TONES[0]
      : SKIN_TONES[(number * 3 + (team === 'away' ? 2 : 0)) % SKIN_TONES.length];

  const defaultBotAppearance: PlayerAppearance = appearanceOverride
    ? { ...appearanceOverride, skinColor }
    : {
        hairStyle: BOT_HAIR_STYLES[(number + (team === 'away' ? 2 : 0)) % BOT_HAIR_STYLES.length],
        hairColor: BOT_HAIR_COLORS[(number * 5 + (team === 'away' ? 1 : 3)) % BOT_HAIR_COLORS.length],
        accessory: 'none',
        accessoryColor: team === 'home' ? '#0ea5e9' : '#facc15',
        skinColor,
      };

  const jerseyBackTex = createJerseyTexture(renderer, primary, secondary, accent, number, false);
  const jerseyFrontTex = createJerseyTexture(renderer, primary, secondary, accent, number, true);
  const shortsNumTex = createShortsNumberTexture(renderer, shortNumColor, number);
  const sockTex = createSockStripeTexture(renderer, sockColor, sockStripeColor);
  disposables.push(jerseyBackTex, jerseyFrontTex, shortsNumTex, sockTex);

  const flatMat = (color: string, roughness = 0.88, metalness = 0.0, envMapIntensity = 0.16) => {
    const m = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      envMapIntensity,
      flatShading: true,
    });
    disposables.push(m);
    return m;
  };

  // True-color calibrated faceted materials: crisp 3D shading with minimal IBL/light color drift!
  const jerseyFrontMat = new THREE.MeshPhysicalMaterial({
    map: jerseyFrontTex,
    roughness: 0.86,
    metalness: 0.0,
    envMapIntensity: 0.18,
    sheen: 0.08,
    sheenRoughness: 0.82,
    sheenColor: new THREE.Color('#ffffff'),
    flatShading: true,
  });
  const jerseyBackMat = new THREE.MeshPhysicalMaterial({
    map: jerseyBackTex,
    roughness: 0.86,
    metalness: 0.0,
    envMapIntensity: 0.18,
    sheen: 0.08,
    sheenRoughness: 0.82,
    sheenColor: new THREE.Color('#ffffff'),
    flatShading: true,
  });
  const kitMat = flatMat(primary, 0.86, 0.0, 0.18);
  const cuffMat = flatMat(cuffColor, 0.88, 0.0, 0.16);
  const shortMat = flatMat(shortColor, 0.88, 0.0, 0.16);
  const shortNumMat = new THREE.MeshBasicMaterial({
    map: shortsNumTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const sockMat = new THREE.MeshStandardMaterial({
    map: sockTex,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.16,
    flatShading: true,
  });
  const skinMat = flatMat(skinColor, 0.90, 0.0, 0.12);

  _sheenTmp.set(defaultBotAppearance.hairColor).offsetHSL(0, 0, 0.08);
  const hairMat = new THREE.MeshPhysicalMaterial({
    color: defaultBotAppearance.hairColor,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.12,
    sheen: 0.06,
    sheenRoughness: 0.85,
    sheenColor: _sheenTmp.clone(),
    flatShading: true,
    side: THREE.DoubleSide,
  });

  const accessoryMat = flatMat(defaultBotAppearance.accessoryColor, 0.88, 0.0, 0.14);

  // Iconic sleek white faceted cleats with crisp controlled sheen
  const bootMat = new THREE.MeshPhysicalMaterial({
    color: '#f1f5f9',
    roughness: 0.42,
    metalness: 0.05,
    envMapIntensity: 0.35,
    clearcoat: 0.18,
    clearcoatRoughness: 0.38,
    flatShading: true,
  });
  const bootAccentMat = flatMat('#1e293b', 0.45, 0.2);
  const soleMat = flatMat('#111827', 0.62, 0.22);
  const studMat = flatMat('#1e293b', 0.38, 0.45);
  const gloveMat = flatMat('#f8fafc', 0.58, 0.04);
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#111827' });
  const eyeWhiteMat = new THREE.MeshBasicMaterial({ color: '#f8fafc' });
  const browMat = new THREE.MeshBasicMaterial({ color: '#1b1411' });
  const mouthMat = new THREE.MeshBasicMaterial({ color: '#8f5238' });

  disposables.push(
    jerseyFrontMat,
    jerseyBackMat,
    shortNumMat,
    sockMat,
    hairMat,
    bootMat,
    eyeMat,
    eyeWhiteMat,
    browMat,
    mouthMat
  );

  const enableShadow = !isSoftwareGl;

  // ---------------- HIPS / PELVIS (world y = 0.925) ----------------
  const hips = new THREE.Group();
  hips.position.set(0, 0.925, 0);
  bodyRoot.add(hips);

  const pelvisGeo = createShortsPelvisGeometry();
  const pelvisMesh = new THREE.Mesh(pelvisGeo, shortMat);
  pelvisMesh.castShadow = enableShadow;
  hips.add(pelvisMesh);
  disposables.push(pelvisGeo);

  // ---------------- TORSO (Faceted V-Taper Jersey) ----------------
  const torso = new THREE.Group();
  torso.position.set(0, 0.072, 0);
  hips.add(torso);

  const torsoGeo = createFacetedJerseyTorsoGeometry();
  const torsoMesh = new THREE.Mesh(torsoGeo, [jerseyFrontMat, jerseyBackMat, kitMat]);
  torsoMesh.castShadow = enableShadow;
  torso.add(torsoMesh);
  disposables.push(torsoGeo);

  // Crisp low-poly white collar ring seated flush atop jersey opening
  const collarGeo = new THREE.TorusGeometry(0.088, 0.015, 5, 10);
  collarGeo.scale(1.06, 0.92, 1.0);
  const collarMesh = new THREE.Mesh(collarGeo, cuffMat);
  collarMesh.rotation.x = Math.PI / 2;
  collarMesh.position.set(0, 0.456, 0);
  torso.add(collarMesh);
  disposables.push(collarGeo);

  // ---------------- HEAD, EXPRESSIVE FACE, CUSTOM HAIR & HATS ----------------
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.460, 0);
  torso.add(headGroup);

  const neckGeo = createFacetedLimbGeo(
    [
      [0.062, -0.012],
      [0.056, 0.048],
      [0.058, 0.106],
    ],
    8
  );
  headGroup.add(new THREE.Mesh(neckGeo, skinMat));
  disposables.push(neckGeo);

  const headGeo = createFacetedHeadGeometry();
  const head = new THREE.Mesh(headGeo, skinMat);
  head.position.set(0, HEAD_CENTER_Y, 0);
  head.castShadow = enableShadow;
  headGroup.add(head);
  disposables.push(headGeo);

  // Clean sculpted faceted ears matching front & side views
  const earGeo = new THREE.DodecahedronGeometry(0.030, 0);
  earGeo.scale(0.45, 1.15, 0.68);
  const earL = new THREE.Mesh(earGeo, skinMat);
  earL.position.set(-(HEAD_RX + 0.004), HEAD_CENTER_Y - 0.006, -0.008);
  const earR = new THREE.Mesh(earGeo, skinMat);
  earR.position.set(HEAD_RX + 0.004, HEAD_CENTER_Y - 0.006, -0.008);
  headGroup.add(earL, earR);
  disposables.push(earGeo);

  // Sharp angular nose bridge matching front & profile views
  const noseGeo = new THREE.ConeGeometry(0.018, 0.048, 4);
  const nose = new THREE.Mesh(noseGeo, skinMat);
  nose.rotation.x = Math.PI * 0.44;
  nose.rotation.y = Math.PI * 0.25;
  nose.position.set(0, HEAD_CENTER_Y - 0.022, HEAD_RZ + 0.002);
  headGroup.add(nose);

  // Determined subtle mouth line
  const mouthGeo = new THREE.BoxGeometry(0.042, 0.006, 0.004);
  const mouth = new THREE.Mesh(mouthGeo, mouthMat);
  mouth.position.set(0, HEAD_CENTER_Y - 0.072, HEAD_RZ - 0.004);
  headGroup.add(mouth);

  // Expressive anime/low-poly eyes & BOLD thick angled dark eyebrows!
  const scleraGeo = new THREE.BoxGeometry(0.038, 0.022, 0.006);
  const pupilGeo = new THREE.BoxGeometry(0.019, 0.020, 0.008);
  const browGeo = new THREE.BoxGeometry(0.056, 0.016, 0.014);

  const eyeYaw = 0.24;
  for (const side of [-1, 1] as const) {
    const eyePivot = new THREE.Group();
    eyePivot.position.set(side * 0.046, HEAD_CENTER_Y + 0.004, HEAD_RZ - 0.012);
    eyePivot.rotation.y = side * eyeYaw;

    const sclera = new THREE.Mesh(scleraGeo, eyeWhiteMat);
    const pupil = new THREE.Mesh(pupilGeo, eyeMat);
    pupil.position.set(-side * 0.003, 0, 0.002);

    // Bold determined slanted eyebrow matching the hero sheet!
    const brow = new THREE.Mesh(browGeo, browMat);
    brow.position.set(0, 0.028, 0.006);
    brow.rotation.z = side * 0.14;

    eyePivot.add(sclera, pupil, brow);
    headGroup.add(eyePivot);
  }
  disposables.push(noseGeo, mouthGeo, scleraGeo, pupilGeo, browGeo);

  // Dynamic hair sway pivot behind back skull
  const hairSwayPivot = new THREE.Group();
  hairSwayPivot.position.set(0, HEAD_CENTER_Y + 0.004, -(HEAD_RZ + 0.012));
  headGroup.add(hairSwayPivot);

  const { hairGroups, hairCrownGroups, hairBackGroups } = buildHairModules(
    headGroup,
    hairSwayPivot,
    hairMat,
    enableShadow,
    disposables
  );
  const { accessoryGroups, headbandRing } = buildAccessoryModules(
    headGroup,
    accessoryMat,
    enableShadow,
    disposables
  );

  // Overhead dizzy stun star ring
  const dizzyRing = new THREE.Group();
  dizzyRing.position.set(0, HEAD_CENTER_Y + HEAD_RY + 0.11, 0);
  dizzyRing.visible = false;
  const starGeo = new THREE.OctahedronGeometry(0.032, 0);
  const starMat = new THREE.MeshBasicMaterial({ color: '#facc15' });
  disposables.push(starGeo, starMat);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const star = new THREE.Mesh(starGeo, starMat);
    star.position.set(Math.cos(a) * 0.21, 0, Math.sin(a) * 0.21);
    dizzyRing.add(star);
  }
  headGroup.add(dizzyRing);

  // ---------------- ARMS (Faceted Low-Poly Sleeves, White Cuffs & Chunky Fists!) ----------------
  const shoulderCapGeo = new THREE.DodecahedronGeometry(0.064, 0);
  const upperArmGeo = createFacetedLimbGeo(
    [
      [0.062, -0.006],
      [0.060, -0.088],
      [0.054, -0.175],
    ],
    8
  );
  const sleeveCuffGeo = new THREE.CylinderGeometry(0.056, 0.058, 0.044, 8);
  const elbowCapGeo = new THREE.DodecahedronGeometry(0.044, 0);
  const forearmGeo = createFacetedLimbGeo(
    [
      [0.046, 0.008],
      [0.048, -0.068],
      [0.039, -0.155],
      [0.036, -0.214],
    ],
    8
  );
  const fistGeo = createFacetedFistGeometry(isGK);
  disposables.push(shoulderCapGeo, upperArmGeo, sleeveCuffGeo, elbowCapGeo, forearmGeo, fistGeo);

  const buildArm = (side: -1 | 1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.236, 0.398, 0);
    torso.add(shoulder);

    const cap = new THREE.Mesh(shoulderCapGeo, kitMat);
    cap.castShadow = enableShadow;
    shoulder.add(cap);

    const upper = new THREE.Mesh(upperArmGeo, kitMat);
    upper.castShadow = enableShadow;
    shoulder.add(upper);

    // Prominent crisp wide white sleeve cuff matching reference sheet!
    const cuff = new THREE.Mesh(sleeveCuffGeo, cuffMat);
    cuff.position.set(0, -0.194, 0);
    shoulder.add(cuff);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.228, 0);
    shoulder.add(elbow);

    const eCap = new THREE.Mesh(elbowCapGeo, isGK ? kitMat : skinMat);
    elbow.add(eCap);

    const fore = new THREE.Mesh(forearmGeo, isGK ? kitMat : skinMat);
    fore.castShadow = enableShadow;
    elbow.add(fore);

    const hand = new THREE.Mesh(fistGeo, isGK ? gloveMat : skinMat);
    hand.position.set(0, -0.216, 0);
    hand.castShadow = enableShadow;
    elbow.add(hand);

    return { shoulder, elbow };
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);

  // ---------------- LEGS (Faceted Shorts w/ Left-Thigh Number, Twin-Striped Socks & White Cleats!) ----------------
  const hipSocketGeo = new THREE.DodecahedronGeometry(0.072, 0);
  const thighShortGeo = createFacetedLimbGeo(
    [
      [0.084, -0.005],
      [0.094, -0.105],
      [0.090, -0.215],
    ],
    8
  );
  const thighSkinGeo = createFacetedLimbGeo(
    [
      [0.072, -0.205],
      [0.070, -0.295],
      [0.056, -0.395],
    ],
    8
  );
  const kneeCapGeo = new THREE.DodecahedronGeometry(0.054, 0);
  const shinSockGeo = createFacetedSockGeo(
    [
      [0.060, -0.055], // sock cuff top below knee
      [0.066, -0.158], // sculpted calf contour
      [0.052, -0.275],
      [0.044, -0.365],
    ],
    8
  );
  const bootGeo = createBootUpperGeometry();
  const bootStripeGeo = new THREE.BoxGeometry(0.103, 0.018, 0.092);
  const soleGeo = createBootSoleGeometry();
  const studGeo = new THREE.CylinderGeometry(0.011, 0.008, 0.008, 6);
  const shortNumPlaneGeo = new THREE.PlaneGeometry(0.090, 0.090);

  disposables.push(
    hipSocketGeo,
    thighShortGeo,
    thighSkinGeo,
    kneeCapGeo,
    shinSockGeo,
    bootGeo,
    bootStripeGeo,
    soleGeo,
    studGeo,
    shortNumPlaneGeo
  );

  const buildLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.102, -0.055, 0);
    hips.add(hip);

    hip.add(new THREE.Mesh(hipSocketGeo, shortMat));

    const shortLeg = new THREE.Mesh(thighShortGeo, shortMat);
    shortLeg.castShadow = enableShadow;
    hip.add(shortLeg);

    // Crisp blue "10" on PLAYER'S LEFT thigh (-X, viewer's right in front view — matches sheet exactly!)
    if (side === -1) {
      const frontNum = new THREE.Mesh(shortNumPlaneGeo, shortNumMat);
      frontNum.position.set(-0.006, -0.135, 0.096);
      hip.add(frontNum);

      const sideNum = new THREE.Mesh(shortNumPlaneGeo, shortNumMat);
      sideNum.position.set(-0.096, -0.135, 0.006);
      sideNum.rotation.y = -Math.PI / 2;
      hip.add(sideNum);
    }

    const bareThigh = new THREE.Mesh(thighSkinGeo, skinMat);
    bareThigh.castShadow = enableShadow;
    hip.add(bareThigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.405, 0);
    hip.add(knee);

    knee.add(new THREE.Mesh(kneeCapGeo, skinMat));

    const sock = new THREE.Mesh(shinSockGeo, sockMat);
    sock.castShadow = enableShadow;
    knee.add(sock);

    const ankle = new THREE.Group();
    ankle.position.set(0, -0.405, 0);
    knee.add(ankle);

    const boot = new THREE.Mesh(bootGeo, bootMat);
    boot.castShadow = enableShadow;
    ankle.add(boot);

    // Crisp dark diagonal side/heel accent stripe matching reference white cleats!
    const stripe = new THREE.Mesh(bootStripeGeo, bootAccentMat);
    stripe.position.set(0, -0.012, 0.025);
    stripe.rotation.x = 0.26;
    ankle.add(stripe);

    const sole = new THREE.Mesh(soleGeo, soleMat);
    ankle.add(sole);

    // Dark studs flush to exact y = -0.060 (world y = 0)
    for (const sx of [-0.032, 0.032]) {
      for (const sz of [-0.048, 0.130]) {
        const stud = new THREE.Mesh(studGeo, studMat);
        stud.position.set(sx, -0.056, sz);
        ankle.add(stud);
      }
    }

    return { hip, knee, ankle };
  };

  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  // Soft radial AO body shadow + tight dual-foot Contact Shadows beneath cleats
  const shadowGeo = new THREE.PlaneGeometry(isGK ? 1.44 : 1.24, isGK ? 1.44 : 1.24);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getSharedShadowTex(),
    transparent: true,
    depthWrite: false,
    opacity: 0.62,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.018;
  root.add(shadowDisc);

  const footShadowGeo = new THREE.PlaneGeometry(0.30, 0.44);
  const leftFootShadowMat = new THREE.MeshBasicMaterial({
    map: getSharedContactTex(),
    transparent: true,
    depthWrite: false,
    opacity: 0.86,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const rightFootShadowMat = new THREE.MeshBasicMaterial({
    map: getSharedContactTex(),
    transparent: true,
    depthWrite: false,
    opacity: 0.86,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const leftFootShadow = new THREE.Mesh(footShadowGeo, leftFootShadowMat);
  leftFootShadow.rotation.x = -Math.PI / 2;
  leftFootShadow.position.set(-0.102, 0.022, 0.03);
  const rightFootShadow = new THREE.Mesh(footShadowGeo, rightFootShadowMat);
  rightFootShadow.rotation.x = -Math.PI / 2;
  rightFootShadow.position.set(0.102, 0.022, 0.03);
  root.add(leftFootShadow, rightFootShadow);
  disposables.push(shadowGeo, shadowMat, footShadowGeo, leftFootShadowMat, rightFootShadowMat);

  // Controlled locked player turf ring
  const selectRing = new THREE.Group();
  const ringGeo = new THREE.RingGeometry(0.54, 0.68, 28);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.032;
  selectRing.add(ringMesh);

  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0, 0.25);
  arrowShape.lineTo(-0.145, 0);
  arrowShape.lineTo(0.145, 0);
  arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  const arrowMat = new THREE.MeshBasicMaterial({
    color: '#facc15',
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const selectArrow = new THREE.Mesh(arrowGeo, arrowMat);
  selectArrow.rotation.x = Math.PI / 2;
  selectArrow.position.set(0, 0.036, 0.74);
  selectRing.add(selectArrow);
  selectRing.visible = false;
  root.add(selectRing);
  disposables.push(ringGeo, ringMat, arrowGeo, arrowMat);

  const targetRingGeo = new THREE.RingGeometry(0.48, 0.62, 24);
  const targetRingMat = new THREE.MeshBasicMaterial({
    color: '#60a5fa',
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const targetRing = new THREE.Mesh(targetRingGeo, targetRingMat);
  targetRing.rotation.x = -Math.PI / 2;
  targetRing.position.y = 0.032;
  targetRing.visible = false;
  root.add(targetRing);
  disposables.push(targetRingGeo, targetRingMat);

  const rig: ArticulatedPlayerRig = {
    root,
    bodyRoot,
    hips,
    torso,
    headGroup,
    hairSwayPivot,
    hairMat,
    accessoryMat,
    skinMat,
    hairGroups,
    hairCrownGroups,
    hairBackGroups,
    accessoryGroups,
    headbandRing,
    dizzyRing,
    leftShoulder: leftArm.shoulder,
    leftElbow: leftArm.elbow,
    rightShoulder: rightArm.shoulder,
    rightElbow: rightArm.elbow,
    leftHip: leftLeg.hip,
    leftKnee: leftLeg.knee,
    leftAnkle: leftLeg.ankle,
    rightHip: rightLeg.hip,
    rightKnee: rightLeg.knee,
    rightAnkle: rightLeg.ankle,
    shadowDisc,
    leftFootShadow,
    rightFootShadow,
    selectRing,
    selectArrow,
    targetRing,
    disposables,
    appearance: { ...DEFAULT_APPEARANCE },
  };

  applyPlayerAppearance(rig, defaultBotAppearance);
  return rig;
}
