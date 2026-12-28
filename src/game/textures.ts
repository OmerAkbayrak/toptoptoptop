import * as THREE from 'three';
import { PITCH } from './types';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function makeTexture(
  canvas: HTMLCanvasElement,
  renderer: THREE.WebGLRenderer,
  isColor: boolean,
  aniso = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = Math.min(aniso, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

export interface PitchTextureSet {
  colorMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export function createPitchTextures(renderer: THREE.WebGLRenderer): PitchTextureSet {
  const W = 2048;
  const H = 1360;
  const [cCanvas, ctx] = createCanvas(W, H);
  const [rCanvas, rctx] = createCanvas(1024, 680);
  const [bCanvas, bctx] = createCanvas(1024, 680);

  const padX = Math.round(W * 0.08);
  const padY = Math.round(H * 0.08);
  const fieldW = W - padX * 2;
  const fieldH = H - padY * 2;

  // Deep realistic surround stadium turf apron
  ctx.fillStyle = '#1b3f1e';
  ctx.fillRect(0, 0, W, H);
  rctx.fillStyle = '#d4d4d4';
  rctx.fillRect(0, 0, rCanvas.width, rCanvas.height);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, bCanvas.width, bCanvas.height);

  // Subtle artificial track/border frame around playable grass
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 10;
  ctx.strokeRect(padX - 18, padY - 18, fieldW + 36, fieldH + 36);

  // Rich high-definition mowed grass stripes
  const stripes = 18;
  const stripeW = fieldW / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#318231' : '#256c26';
    ctx.fillRect(padX + i * stripeW, padY, stripeW + 1, fieldH);

    // Subtle directional sheen gradient inside each stripe
    const grad = ctx.createLinearGradient(padX + i * stripeW, 0, padX + (i + 1) * stripeW, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0.04)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.05)');
    ctx.fillStyle = grad;
    ctx.fillRect(padX + i * stripeW, padY, stripeW + 1, fieldH);

    const rx = (padX + i * stripeW) * 0.5;
    const ry = padY * 0.5;
    const rw = (stripeW + 1) * 0.5;
    const rh = fieldH * 0.5;
    rctx.fillStyle = i % 2 === 0 ? '#a9a9a9' : '#d2d2d2';
    rctx.fillRect(rx, ry, rw, rh);
    bctx.fillStyle = i % 2 === 0 ? '#8c8c8c' : '#747474';
    bctx.fillRect(rx, ry, rw, rh);
  }

  // Authentic diamond/checker cross-mow pattern
  const crossStripes = 12;
  const crossH = fieldH / crossStripes;
  for (let j = 0; j < crossStripes; j++) {
    if (j % 2 === 0) {
      ctx.fillStyle = 'rgba(215,245,190,0.045)';
      ctx.fillRect(padX, padY + j * crossH, fieldW, crossH);
    }
  }

  // Micro grass blade grain & bump texture
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 42000; i++) {
    const gx = rand() * W;
    const gy = rand() * H;
    const a = 0.03 + rand() * 0.075;
    const bright = rand() > 0.48;
    ctx.fillStyle = bright ? `rgba(176,238,132,${a})` : `rgba(12,38,14,${a})`;
    ctx.fillRect(gx, gy, 1.8 + rand() * 2.2, 1.2 + rand() * 2.2);

    if (i % 2 === 0) {
      bctx.fillStyle = bright ? 'rgba(215,215,215,0.22)' : 'rgba(65,65,65,0.22)';
      bctx.fillRect(gx * 0.5, gy * 0.5, 1.5, 1.5);
    }
  }

  // Realistic subtle wear spots around penalty spots, goalmouths & center
  const wearSpots = [
    { x: padX + fieldW * 0.036, y: padY + fieldH * 0.5, rx: 48, ry: 90, alpha: 0.25 },
    { x: padX + fieldW * 0.964, y: padY + fieldH * 0.5, rx: 48, ry: 90, alpha: 0.25 },
    { x: padX + fieldW * 0.5, y: padY + fieldH * 0.5, rx: 44, ry: 44, alpha: 0.14 },
  ];
  for (const s of wearSpots) {
    const grad = ctx.createRadialGradient(s.x, s.y, 4, s.x, s.y, Math.max(s.rx, s.ry));
    grad.addColorStop(0, `rgba(98,84,48,${s.alpha})`);
    grad.addColorStop(0.55, `rgba(74,80,38,${s.alpha * 0.4})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx, s.ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp regulation FIFA chalk pitch markings
  const sx = fieldW / PITCH.length;
  const sy = fieldH / PITCH.width;
  const cx = padX + fieldW * 0.5;
  const cy = padY + fieldH * 0.5;

  ctx.strokeStyle = 'rgba(248,252,248,0.95)';
  ctx.lineWidth = 5.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.strokeRect(padX, padY, fieldW, fieldH);

  ctx.beginPath();
  ctx.moveTo(cx, padY);
  ctx.lineTo(cx, padY + fieldH);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, PITCH.centerCircleRadius * ((sx + sy) * 0.5), 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#f8fcf8';
  ctx.beginPath();
  ctx.arc(cx, cy, 6.2, 0, Math.PI * 2);
  ctx.fill();

  const drawEndMarkings = (side: -1 | 1) => {
    const goalLineX = side === -1 ? padX : padX + fieldW;
    const inward = -side;

    const penL = PITCH.penaltyLength * sx;
    const penW = PITCH.penaltyWidth * sy;
    ctx.strokeRect(side === -1 ? goalLineX : goalLineX - penL, cy - penW * 0.5, penL, penW);

    const sixL = PITCH.sixYardLength * sx;
    const sixW = PITCH.sixYardWidth * sy;
    ctx.strokeRect(side === -1 ? goalLineX : goalLineX - sixL, cy - sixW * 0.5, sixL, sixW);

    const spotDist = 8.8 * sx;
    const spotX = goalLineX + inward * spotDist;
    ctx.beginPath();
    ctx.arc(spotX, cy, 5.5, 0, Math.PI * 2);
    ctx.fill();

    const arcR = 6.9 * ((sx + sy) * 0.5);
    const dx = Math.abs(spotX - (goalLineX + inward * penL));
    if (dx < arcR) {
      const a = Math.acos(dx / arcR);
      ctx.beginPath();
      if (side === -1) ctx.arc(spotX, cy, arcR, -a, a);
      else ctx.arc(spotX, cy, arcR, Math.PI - a, Math.PI + a);
      ctx.stroke();
    }
  };

  drawEndMarkings(-1);
  drawEndMarkings(1);

  // Corner arcs
  const cornerR = 1.2 * sx;
  const corners = [
    { x: padX, y: padY, s: 0, e: Math.PI * 0.5 },
    { x: padX + fieldW, y: padY, s: Math.PI * 0.5, e: Math.PI },
    { x: padX + fieldW, y: padY + fieldH, s: Math.PI, e: Math.PI * 1.5 },
    { x: padX, y: padY + fieldH, s: Math.PI * 1.5, e: Math.PI * 2 },
  ];
  for (const c of corners) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, cornerR, c.s, c.e);
    ctx.stroke();
  }

  return {
    colorMap: makeTexture(cCanvas, renderer, true, 16),
    roughnessMap: makeTexture(rCanvas, renderer, false, 8),
    bumpMap: makeTexture(bCanvas, renderer, false, 8),
  };
}

export function createBallTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(1024, 512);
  ctx.fillStyle = '#f6f8fa';
  ctx.fillRect(0, 0, 1024, 512);

  // Subtle stitched micro-grain
  ctx.strokeStyle = 'rgba(20,25,30,0.08)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 80; i++) {
    ctx.beginPath();
    ctx.arc(Math.random() * 1024, Math.random() * 512, 10 + Math.random() * 24, 0, Math.PI * 2);
    ctx.stroke();
  }

  const drawPanel = (x: number, y: number, r: number, sides: number, color: string, accent: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#111827';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, r * 0.44, 0, Math.PI * 2);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  };

  for (let i = 0; i < 6; i++) {
    const x = (i + 0.5) * (1024 / 6);
    drawPanel(x, 256, 52, 5, '#0f172a', '#10b981');
    drawPanel(x + 85, 118, 44, 5, '#1e293b', '#38bdf8');
    drawPanel(x + 85, 394, 44, 5, '#1e293b', '#f59e0b');
  }

  ctx.strokeStyle = 'rgba(15,23,42,0.72)';
  ctx.lineWidth = 3.5;
  for (let y = 64; y < 512; y += 128) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(256, y + 36, 768, y - 36, 1024, y);
    ctx.stroke();
  }

  return makeTexture(canvas, renderer, true, 8);
}

export function createNetTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(244,248,250,0.88)';
  ctx.lineWidth = 5.5;
  const step = 32;
  for (let x = 0; x <= 256; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  for (let y = 0; y <= 256; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  const tex = makeTexture(canvas, renderer, true, 4);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function createShadowDiscTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 128);
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  grad.addColorStop(0, 'rgba(5, 14, 7, 0.62)');
  grad.addColorStop(0.55, 'rgba(5, 14, 7, 0.28)');
  grad.addColorStop(1, 'rgba(5, 14, 7, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createJerseyTexture(
  renderer: THREE.WebGLRenderer,
  primary: string,
  _secondary: string,
  accent: string,
  number: number,
  isFront = false
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 512);
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 512, 512);

  // Clean subtle stylized tonal vignette matching the faceted reference kit
  const shade = ctx.createLinearGradient(0, 0, 0, 512);
  shade.addColorStop(0, 'rgba(255,255,255,0.08)');
  shade.addColorStop(0.55, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 512, 512);

  // Crisp narrow white hem accent at waist bottom only
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 492, 512, 20);

  if (isFront) {
    // Crisp sharp V-neck white collar cutout matching reference image exactly
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(188, 0);
    ctx.lineTo(324, 0);
    ctx.lineTo(256, 76);
    ctx.closePath();
    ctx.fill();

    // Inner neck shadow notch (skin peek / dark depth)
    ctx.fillStyle = '#0f172a';
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.moveTo(214, 0);
    ctx.lineTo(298, 0);
    ctx.lineTo(256, 48);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // Small crisp downward white triangle crest on viewer's LEFT chest (player's right chest)
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(136, 134);
    ctx.lineTo(188, 134);
    ctx.lineTo(162, 178);
    ctx.closePath();
    ctx.fill();

    // Bold angular centered chest number (e.g. "10")
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 132px "Barlow Condensed", "Impact", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 256, 250);
  } else {
    // Crisp clean huge back number matching reference back view exactly
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 250px "Barlow Condensed", "Impact", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 256, 260);
  }

  return makeTexture(canvas, renderer, true, 8);
}

export function createShortsNumberTexture(
  renderer: THREE.WebGLRenderer,
  color: string,
  number: number
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  ctx.fillStyle = color;
  ctx.font = '800 84px "Barlow Condensed", "Impact", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), 64, 66);
  const tex = makeTexture(canvas, renderer, true, 4);
  return tex;
}

export function createSockStripeTexture(
  renderer: THREE.WebGLRenderer,
  sockColor: string,
  stripeColor: string
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(64, 256);
  ctx.fillStyle = sockColor;
  ctx.fillRect(0, 0, 64, 256);
  // Crisp twin horizontal rings matching the reference sheet's royal blue socks
  ctx.fillStyle = stripeColor;
  ctx.fillRect(0, 16, 64, 24);
  ctx.fillRect(0, 52, 64, 10);
  const tex = makeTexture(canvas, renderer, true, 4);
  return tex;
}

export function createAdBoardTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(1024, 128);
  const panels = [
    { bg: '#091c14', fg: '#34d399', text: 'SAHA PRO' },
    { bg: '#0d223d', fg: '#f8fafc', text: 'ANADOLU ARENA' },
    { bg: '#1a1c24', fg: '#f59e0b', text: 'TEMPUS SPORT' },
    { bg: '#0c2c1d', fg: '#ffffff', text: 'TOTAL FOOTBALL' },
  ];
  const pw = 1024 / panels.length;
  panels.forEach((p, idx) => {
    ctx.fillStyle = p.bg;
    ctx.fillRect(idx * pw, 0, pw, 128);
    ctx.fillStyle = p.fg;
    ctx.fillRect(idx * pw, 0, pw, 8);
    ctx.fillRect(idx * pw, 120, pw, 8);
    ctx.font = '800 42px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.text, idx * pw + pw * 0.5, 66);
  });

  const tex = makeTexture(canvas, renderer, true, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(4, 1);
  return tex;
}

export function createSkyDomeTexture(night: boolean): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 512);
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  if (night) {
    grad.addColorStop(0, '#060d1b');
    grad.addColorStop(0.45, '#10203a');
    grad.addColorStop(0.75, '#1c324e');
    grad.addColorStop(1, '#0c161b');
  } else {
    grad.addColorStop(0, '#225fb0');
    grad.addColorStop(0.36, '#569be0');
    grad.addColorStop(0.68, '#b9daf4');
    grad.addColorStop(0.84, '#f3dcc0');
    grad.addColorStop(1, '#43694a');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  if (night) {
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 120; i++) {
      const sx = Math.random() * 512;
      const sy = Math.random() * 230;
      const r = 0.6 + Math.random() * 1.4;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    for (let i = 0; i < 20; i++) {
      const cx = Math.random() * 512;
      const cy = 110 + Math.random() * 175;
      const rx = 40 + Math.random() * 88;
      const ry = 10 + Math.random() * 22;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, rx);
      g.addColorStop(0, 'rgba(255,252,245,0.36)');
      g.addColorStop(1, 'rgba(255,252,245,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Procedural directional hair-strand map for Kajiya-Kay-like anisotropic highlights
 * and subtle longitudinal bump/roughness variation on MeshPhysicalMaterial hair.
 */
export function createHairAnisotropyMap(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 256);
  let seed = 9187;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 420; i++) {
    const x = rand() * 256;
    const w = 0.7 + rand() * 1.8;
    const shade = Math.round(92 + rand() * 128);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(x, 0, w, 256);
  }
  const tex = makeTexture(canvas, renderer, false, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

/**
 * Subtle breathable athletic micro-weave bump/sheen pattern for jerseys, shorts, and socks.
 */
export function createFabricWeaveMap(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 128);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? '#989898' : '#6c6c6c';
    ctx.fillRect(0, y, 128, 2);
  }
  for (let x = 0; x < 128; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)';
    ctx.fillRect(x, 0, 2, 128);
  }
  const tex = makeTexture(canvas, renderer, false, 4);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  return tex;
}

/**
 * Tight-core ambient-occlusion contact shadow decal specifically for cleats/feet grounding.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  ctx.save();
  ctx.translate(64, 64);
  ctx.scale(0.68, 1.0);
  const grad = ctx.createRadialGradient(0, 0, 4, 0, 0, 56);
  grad.addColorStop(0, 'rgba(3, 10, 5, 0.82)');
  grad.addColorStop(0.42, 'rgba(4, 12, 6, 0.48)');
  grad.addColorStop(0.78, 'rgba(5, 14, 7, 0.14)');
  grad.addColorStop(1, 'rgba(5, 14, 7, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 56, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

