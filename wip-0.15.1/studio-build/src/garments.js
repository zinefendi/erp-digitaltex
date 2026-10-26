// Patron Studio — procedural 3D garment library
import * as THREE from 'three';

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (t) => t * t * (3 - 2 * t);
const IN = 0.0254; // 1 scene unit = 1 metre

/* ---------- arc-length parametrisation of an ellipse ---------- */
const arcCache = new Map();
function arcTable(ratio) {
  const key = Math.round(clamp(ratio, 0.05, 4) * 200);
  if (arcCache.has(key)) return arcCache.get(key);
  const N = 512, r = key / 200;
  const ang = new Float32Array(N + 1), len = new Float32Array(N + 1);
  let L = 0, px = -1, pz = 0;
  ang[0] = -Math.PI / 2;
  for (let i = 1; i <= N; i++) {
    const a = -Math.PI / 2 + (TAU * i) / N;
    const x = Math.sin(a), z = r * Math.cos(a);
    L += Math.hypot(x - px, z - pz); px = x; pz = z;
    ang[i] = a; len[i] = L;
  }
  for (let i = 0; i <= N; i++) len[i] /= L;
  const t = { ang, len, N, L };
  arcCache.set(key, t);
  return t;
}
// u in [0,1]: 0 = left side seam, .25 = front centre, .5 = right seam, .75 = back centre
function angleAt(u, ratio) {
  const t = arcTable(ratio);
  const whole = Math.floor(u);
  let f = u - whole;
  let lo = 0, hi = t.N;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t.len[m] < f) lo = m; else hi = m; }
  const k = (f - t.len[lo]) / ((t.len[hi] - t.len[lo]) || 1);
  return lerp(t.ang[lo], t.ang[hi], k) + whole * TAU;
}
function ellipseCirc(a, b) { return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))); }

/* ---------- generic parametric surface ---------- */
function surface(fn, o = {}) {
  const { u0 = 0, u1 = 1, v0 = 0, v1 = 1, cols = 96, rows = 64, offset = 0, uvFn = null, flip = false } = o;
  const pos = [], uv = [], idx = [];
  const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3();
  for (let j = 0; j <= rows; j++) {
    const v = lerp(v0, v1, j / rows);
    for (let i = 0; i <= cols; i++) {
      const u = lerp(u0, u1, i / cols);
      fn(u, v, p);
      if (offset) {
        const e = 1e-3;
        fn(u + e, v, a); a.sub(p);
        const vv = v + e <= 1 ? v + e : v - e;
        fn(u, vv, b); b.sub(p); if (vv < v) b.negate();
        n.crossVectors(a, b).normalize();
        p.addScaledVector(n, offset);
      }
      pos.push(p.x, p.y, p.z);
      if (uvFn) { const t = uvFn(u, v); uv.push(t[0], t[1]); } else uv.push(u, v);
    }
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const A = j * (cols + 1) + i, B = A + 1, C = A + cols + 1, D = C + 1;
    if (flip) idx.push(A, D, B, A, C, D); else idx.push(A, B, D, A, D, C);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* ---------- ring-based loft (ring(v) -> {y,rx,rz,cx,cz,dy(a)}) ---------- */
function loftFn(ring, fold = 0, foldZone = 0.8) {
  const R = {};
  return (u, v, out) => {
    const r = ring(v, R);
    const a = angleAt(u, r.rz / r.rx);
    let k = 1;
    if (fold) {
      const w = Math.max(0, 1 - v / foldZone);
      k += fold * w * (Math.sin(a * 6 + v * 9) * 0.6 + Math.sin(a * 11 - v * 23) * 0.4);
    }
    out.set((r.cx || 0) + Math.sin(a) * r.rx * k, r.y + (r.dy ? r.dy(a) : 0), (r.cz || 0) + Math.cos(a) * r.rz * k);
    return out;
  };
}

/* ---------- body / top ---------- */
function topRing(o) {
  const y0 = -o.H / 2, y1 = o.H / 2;
  return (v, R) => {
    if (v <= o.ys) {
      const t = v / o.ys;
      R.y = lerp(y0, y1, t);
      const waist = Math.sin(t * Math.PI) * o.waist;
      R.rx = lerp(o.hem, o.chest, smooth(clamp(t * 1.25, 0, 1))) - waist;
      R.rz = lerp(o.depthHem, o.depth, smooth(t));
      R.dy = null;
    } else {
      const t = (v - o.ys) / (1 - o.ys);
      R.y = y1 + o.rise * Math.sin((t * Math.PI) / 2);
      R.rx = lerp(o.chest, o.neck, smooth(t));
      R.rz = lerp(o.depth, o.neckZ, Math.pow(t, 0.8));
      const f = t * t * t;
      R.dy = (a) => { const c = Math.cos(a); return c > 0 ? -o.neckDrop * f * c * c : -0.006 * f * c * c; };
    }
    R.cx = 0; R.cz = 0;
    return R;
  };
}
function sleeveRing(s) {
  return (v, R) => {
    R.y = -v * s.len;
    R.rx = lerp(s.root, s.end, smooth(Math.pow(v, 0.8)));
    if (s.cuff && v > 1 - s.cuff) R.rx = s.end * 0.82;
    R.rz = R.rx * 0.86;
    R.cx = 0; R.cz = 0; R.dy = null;
    return R;
  };
}

/* ---------- canvas helpers ---------- */
function stitchLine(ctx, x0, y0, x1, y1, color, dash = 7) {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([dash, dash * 0.8]);
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
}
export function shade(hex, f) {
  const c = new THREE.Color(hex);
  if (f < 0) c.lerp(new THREE.Color(0, 0, 0), -f); else c.lerp(new THREE.Color(1, 1, 1), f);
  return '#' + c.getHexString();
}
function lum(hex) { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; }
export function stitchColor(hex) { return lum(hex) > 0.5 ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.13)'; }

/* ---------- catalogue ---------- */
const TOPS = {
  tee: { name: 'T-shirt classique', group: 'Hauts', H: 0.72, ys: 0.9, rise: 0.065, chest: 0.262, hem: 0.262, waist: 0.004, depth: 0.125, depthHem: 0.13, neck: 0.1, neckZ: 0.085, neckDrop: 0.07,
    sleeve: { len: 0.2, root: 0.115, end: 0.085, angle: 0.62 }, collar: 0.018, fold: 0.012,
    print: { front: { wIn: 12, hIn: 16, topIn: 3.2 }, back: { wIn: 12, hIn: 16, topIn: 2.2 } } },
  tee_f: { name: 'T-shirt femme', group: 'Hauts', H: 0.64, ys: 0.9, rise: 0.06, chest: 0.235, hem: 0.24, waist: 0.018, depth: 0.115, depthHem: 0.118, neck: 0.098, neckZ: 0.083, neckDrop: 0.075,
    sleeve: { len: 0.15, root: 0.105, end: 0.08, angle: 0.62 }, collar: 0.015, fold: 0.01,
    print: { front: { wIn: 10, hIn: 13, topIn: 3 }, back: { wIn: 10, hIn: 14, topIn: 2 } } },
  oversized: { name: 'T-shirt oversize', group: 'Hauts', H: 0.78, ys: 0.91, rise: 0.05, chest: 0.31, hem: 0.31, waist: 0, depth: 0.15, depthHem: 0.155, neck: 0.105, neckZ: 0.09, neckDrop: 0.065,
    sleeve: { len: 0.27, root: 0.13, end: 0.11, angle: 0.92, drop: 0.05 }, collar: 0.024, fold: 0.016,
    print: { front: { wIn: 14, hIn: 16, topIn: 3.2 }, back: { wIn: 14, hIn: 16, topIn: 2.4 } } },
  boxy: { name: 'T-shirt boxy', group: 'Hauts', H: 0.66, ys: 0.9, rise: 0.05, chest: 0.3, hem: 0.3, waist: 0, depth: 0.14, depthHem: 0.145, neck: 0.1, neckZ: 0.086, neckDrop: 0.06,
    sleeve: { len: 0.24, root: 0.125, end: 0.108, angle: 0.85, drop: 0.035 }, collar: 0.022, fold: 0.012,
    print: { front: { wIn: 13, hIn: 14, topIn: 3 }, back: { wIn: 13, hIn: 15, topIn: 2.2 } } },
  crop: { name: 'Crop top', group: 'Hauts', H: 0.46, ys: 0.86, rise: 0.06, chest: 0.24, hem: 0.235, waist: 0.004, depth: 0.115, depthHem: 0.115, neck: 0.096, neckZ: 0.082, neckDrop: 0.075,
    sleeve: { len: 0.16, root: 0.108, end: 0.084, angle: 0.62 }, collar: 0.016, fold: 0.008,
    print: { front: { wIn: 10, hIn: 8, topIn: 3 }, back: { wIn: 10, hIn: 9, topIn: 2.2 } } },
  longsleeve: { name: 'Manches longues', group: 'Hauts', H: 0.72, ys: 0.9, rise: 0.065, chest: 0.262, hem: 0.258, waist: 0.004, depth: 0.125, depthHem: 0.128, neck: 0.1, neckZ: 0.085, neckDrop: 0.07,
    sleeve: { len: 0.6, root: 0.115, end: 0.05, angle: 1.1, cuff: 0.08 }, collar: 0.018, fold: 0.012,
    print: { front: { wIn: 12, hIn: 16, topIn: 3.2 }, back: { wIn: 12, hIn: 16, topIn: 2.2 } } },
  sweatshirt: { name: 'Sweat col rond', group: 'Sweats', H: 0.7, ys: 0.9, rise: 0.06, chest: 0.285, hem: 0.27, waist: 0, depth: 0.145, depthHem: 0.14, neck: 0.105, neckZ: 0.09, neckDrop: 0.06,
    sleeve: { len: 0.62, root: 0.13, end: 0.055, angle: 1.1, cuff: 0.1 }, collar: 0.03, band: 0.06, fold: 0.014,
    print: { front: { wIn: 12, hIn: 12, topIn: 3.2 }, back: { wIn: 12, hIn: 15, topIn: 2.6 } } },
  hoodie: { name: 'Hoodie', group: 'Sweats', H: 0.72, ys: 0.9, rise: 0.06, chest: 0.29, hem: 0.275, waist: 0, depth: 0.15, depthHem: 0.145, neck: 0.11, neckZ: 0.095, neckDrop: 0.035,
    sleeve: { len: 0.62, root: 0.135, end: 0.056, angle: 1.1, cuff: 0.1 }, band: 0.065, fold: 0.014, hood: true, pocket: true, strings: true,
    print: { front: { wIn: 12, hIn: 9, topIn: 3.8 }, back: { wIn: 12, hIn: 12, topIn: 7.6 } } },
  ziphoodie: { name: 'Hoodie zippé', group: 'Sweats', H: 0.72, ys: 0.9, rise: 0.06, chest: 0.29, hem: 0.275, waist: 0, depth: 0.15, depthHem: 0.145, neck: 0.11, neckZ: 0.095, neckDrop: 0.035,
    sleeve: { len: 0.62, root: 0.135, end: 0.056, angle: 1.1, cuff: 0.1 }, band: 0.065, fold: 0.014, hood: true, zip: true, strings: true,
    print: { front: { wIn: 4, hIn: 4, topIn: 3.6, offsetIn: 4.2 }, back: { wIn: 12, hIn: 12, topIn: 7.6 } } },
};

export const GARMENTS = {
  ...TOPS,
  cap: { name: 'Casquette 6 panneaux', group: 'Accessoires', cap: true, panels: 6,
    print: { front: { wIn: 4.5, hIn: 2, topIn: 0 }, back: { wIn: 3, hIn: 1.2, topIn: 0 } } },
  cap5: { name: 'Casquette 5 panneaux', group: 'Accessoires', cap: true, panels: 5,
    print: { front: { wIn: 5.5, hIn: 2.4, topIn: 0 }, back: { wIn: 3, hIn: 1.2, topIn: 0 } } },
};

export const MATERIALS = {
  jersey: { name: 'Jersey coton', rough: 0.86, sheen: 0.35, bump: 0.6, weave: 'jersey' },
  heavy: { name: 'Coton épais 240 g', rough: 0.92, sheen: 0.25, bump: 1.0, weave: 'jersey' },
  terry: { name: 'Molleton bouclette', rough: 0.95, sheen: 0.5, bump: 1.4, weave: 'terry' },
  fleece: { name: 'Polaire brossée', rough: 1, sheen: 0.8, bump: 0.5, weave: 'fleece' },
  pique: { name: 'Piqué', rough: 0.88, sheen: 0.3, bump: 1.6, weave: 'pique' },
  poly: { name: 'Polyester sport', rough: 0.55, sheen: 0.15, bump: 0.4, weave: 'mesh' },
};

/* ---------- fabric micro-texture (bump) ---------- */
const weaveCache = {};
export function weaveTexture(kind) {
  if (weaveCache[kind]) return weaveCache[kind];
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d'); x.fillStyle = '#808080'; x.fillRect(0, 0, S, S);
  const img = x.getImageData(0, 0, S, S), d = img.data;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    let v = 128 + (Math.random() - 0.5) * 40;
    if (kind === 'jersey') v += Math.sin(i * 0.8) * 22 + Math.sin(j * 0.4 + Math.sin(i * 0.8) * 1.5) * 14;
    else if (kind === 'terry') v += (Math.random() - 0.5) * 90;
    else if (kind === 'pique') v += (Math.sin(i * 0.5) * Math.sin(j * 0.5)) * 60;
    else if (kind === 'mesh') v += ((i % 6 < 2 && j % 6 < 2) ? -60 : 10);
    else v += (Math.random() - 0.5) * 20;
    const k = (j * S + i) * 4; d[k] = d[k + 1] = d[k + 2] = clamp(v, 0, 255);
  }
  x.putImageData(img, 0, 0);
  if (kind === 'fleece') { x.filter = 'blur(1.5px)'; x.drawImage(c, 0, 0); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  weaveCache[kind] = t;
  return t;
}
function ribTexture() {
  if (weaveCache.rib) return weaveCache.rib;
  const c = document.createElement('canvas'); c.width = 128; c.height = 8;
  const x = c.getContext('2d');
  for (let i = 0; i < 128; i++) { const v = 128 + Math.sin(i * 0.8) * 90; x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(i, 0, 1, 8); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(10, 1);
  weaveCache.rib = t; return t;
}

/* ---------- builder ---------- */
export function buildGarment(id, colorHex, materialId, defOverride) {
  const G = defOverride || GARMENTS[id];
  return G.cap ? buildCap(id, G, colorHex, materialId) : buildTop(id, G, colorHex, materialId);
}

function fabricMaterial(colorHex, materialId, map) {
  const M = MATERIALS[materialId] || MATERIALS.jersey;
  const bump = weaveTexture(M.weave).clone(); bump.needsUpdate = true; bump.repeat.set(26, 26);
  const mat = new THREE.MeshPhysicalMaterial({
    color: map ? 0xffffff : new THREE.Color(colorHex), map: map || null, roughness: M.rough,
    sheen: M.sheen, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xffffff),
    bumpMap: bump, bumpScale: M.bump, side: THREE.DoubleSide,
  });
  return mat;
}

function buildTop(id, G, colorHex, materialId) {
  const group = new THREE.Group();
  const ring = topRing(G);
  const bodyFn = loftFn(ring, G.fold, 0.85);
  const circ = ellipseCirc(G.chest, G.depth);
  const TW = 2048;
  const ppm = TW / circ;
  const bodyLen = G.H; // linear zone: y from -H/2..H/2 over v in [0, ys]
  const TH = Math.round((ppm * bodyLen) / G.ys);
  const vOfY = (y) => { // inverse for straight zone
    const v = ((y + G.H / 2) / G.H) * G.ys;
    return v;
  };
  const yTop = G.H / 2 + G.rise;
  const frontNeckY = yTop - G.neckDrop;
  const backNeckY = yTop - 0.006;

  // design canvas (front+back on one map)
  const canvas = document.createElement('canvas'); canvas.width = TW; canvas.height = TH;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;

  const printAreas = {};
  for (const side of ['front', 'back']) {
    const P = G.print[side] || { wIn: 0.01, hIn: 0.01, topIn: 0, offsetIn: 0 };
    const neckY = side === 'front' ? frontNeckY : backNeckY;
    const top = Math.min(neckY - P.topIn * IN - (G.hood && side === 'back' ? 0 : 0), G.H / 2 - 0.005);
    const w = P.wIn * IN * ppm, h = P.hIn * IN * ppm;
    const cxU = side === 'front' ? 0.25 : 0.75;
    const cx = cxU * TW + (P.offsetIn ? P.offsetIn * IN * ppm : 0);
    const y = (1 - vOfY(top)) * TH;
    printAreas[side] = { x: cx - w / 2, y, w, h, wIn: P.wIn, hIn: P.hIn };
  }

  const designMat = fabricMaterial(colorHex, materialId, tex);
  const plainMat = fabricMaterial(colorHex, materialId, null);
  const top1 = {};
  const ribMat = fabricMaterial(shade(colorHex, -0.06), materialId, null);
  ribMat.bumpMap = ribTexture(); ribMat.bumpScale = 2.2;

  const body = new THREE.Mesh(surface(bodyFn, { cols: 160, rows: 110 }), designMat);
  body.userData.printable = true; body.castShadow = true;
  group.add(body);

  // neck rib / collar
  if (G.collar) {
    const collarFn = loftFn((v, R) => { ring(1, R); const base = { ...R }; R.y = base.y + v * G.collar; R.rx = base.rx * (1 - v * 0.04); R.rz = base.rz * (1 - v * 0.04); R.dy = base.dy; return R; });
    const collar = new THREE.Mesh(surface(collarFn, { cols: 96, rows: 4 }), ribMat);
    group.add(collar);
  }
  // hem band (sweats)
  if (G.band) {
    const bandFn = loftFn((v, R) => { ring(0, R); R.y = R.y - G.band * (1 - v); const t = 1 - v; R.rx -= 0.012 * t; R.rz -= 0.008 * t; return R; });
    group.add(new THREE.Mesh(surface(bandFn, { cols: 120, rows: 4 }), ribMat));
  }

  // sleeves
  const S = G.sleeve;
  const sFn = loftFn(sleeveRing(S));
  const shoulderY = G.H / 2 + 0.01 - (S.drop || 0);
  for (const sign of [1, -1]) {
    const sl = new THREE.Mesh(surface(sFn, { cols: 64, rows: 40 }), plainMat);
    // direction: outward and down by S.angle below horizontal
    const dir = new THREE.Vector3(sign * Math.cos(S.angle), -Math.sin(S.angle), 0);
    sl.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
    sl.position.set(sign * (G.chest - S.root * 0.55), shoulderY - S.root * 0.55, 0);
    sl.castShadow = true;
    group.add(sl);
  }

  // hood (lying down on the back) + rolled rim around the neck
  if (G.hood) {
    const p0 = new THREE.Vector3(), pu = new THREE.Vector3(), pv = new THREE.Vector3(), nn = new THREE.Vector3();
    const circM = ellipseCirc(G.chest, G.depth);
    const hoodFn = (s, t, out) => {
      const half = (0.17 * Math.sqrt(Math.max(1 - Math.pow(t, 2.2), 0)) + 0.01) / circM;
      const u = 0.75 + (s * 2 - 1) * half;
      const vb = lerp(0.993, 0.765, t);
      bodyFn(u, vb, p0); bodyFn(u + 1e-3, vb, pu); bodyFn(u, vb - 1e-3, pv);
      pu.sub(p0); pv.sub(p0); nn.crossVectors(pv, pu).normalize();
      if (nn.z > 0) nn.negate();
      const ss = s * 2 - 1;
      const puff = 0.008 + 0.034 * Math.sin(Math.PI * Math.min(t * 1.15, 1)) * (1 - ss * ss * 0.85) + 0.02 * (1 - t);
      out.copy(p0).addScaledVector(nn, puff);
      out.y += 0.03 * (1 - t) * (1 - t);
      return out;
    };
    const hood = new THREE.Mesh(surface(hoodFn, { cols: 48, rows: 40 }), plainMat);
    hood.castShadow = true; group.add(hood);
    const pts = []; const q = new THREE.Vector3();
    for (let i = 0; i <= 64; i++) {
      const u = lerp(0.115, 1.135, i / 64);
      ring(1, top1); const a = angleAt(u, top1.rz / top1.rx);
      q.set(Math.sin(a) * (top1.rx + 0.018), top1.y + top1.dy(a) + 0.012, Math.cos(a) * (top1.rz + 0.018));
      pts.push(q.clone());
    }
    const rim = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, 0.022, 14, false), plainMat);
    rim.castShadow = true; group.add(rim);
  }
  // kangaroo pocket — shares body UV so prints continue onto it
  if (G.pocket) {
    const pocketFn = (u, v, out) => bodyFn(u, v, out);
    const pg = surface(pocketFn, { u0: 0.25 - 0.105, u1: 0.25 + 0.105, v0: 0.075, v1: 0.31, cols: 40, rows: 20, offset: 0.006 });
    group.add(new THREE.Mesh(pg, designMat));
  }
  // zipper
  if (G.zip) {
    const zp = surface((u, v, out) => bodyFn(u, v, out), { u0: 0.25 - 0.0025, u1: 0.25 + 0.0025, v0: 0, v1: 1, cols: 2, rows: 60, offset: 0.004 });
    const zmat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.8, roughness: 0.35 });
    group.add(new THREE.Mesh(zp, zmat));
  }
  // drawstrings
  if (G.strings) {
    const smat = new THREE.MeshStandardMaterial({ color: new THREE.Color(shade(colorHex, -0.12)), roughness: 0.8 });
    for (const sign of [1, -1]) {
      const p = new THREE.Vector3(); bodyFn(0.25 + sign * 0.03, 0.985, p);
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.2, 8), smat);
      c.position.set(p.x, p.y - 0.11, p.z + 0.01); c.rotation.z = sign * 0.05;
      group.add(c);
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.025, 8), new THREE.MeshStandardMaterial({ color: 0x777b80, metalness: 0.7, roughness: 0.3 }));
      tip.position.set(p.x + sign * 0.005, p.y - 0.22, p.z + 0.01); group.add(tip);
    }
  }

  // decoration painted onto the base fabric (stitches)
  const decorate = (ctx, color) => {
    const sc = stitchColor(color);
    const hemY = TH - 0.022 * ppm;
    if (!G.band) { stitchLine(ctx, 0, hemY, TW, hemY, sc); stitchLine(ctx, 0, hemY - 6, TW, hemY - 6, sc); }
    // side seams
    for (const u of [0, 0.5, 1]) { ctx.fillStyle = sc; ctx.fillRect(u * TW - 1, 0, 2, TH); }
    if (G.pocket) {
      // pocket outline painted on body under the patch (visible edge)
    }
  };

  const decorateSleeve = () => {};
  void decorateSleeve;

  return {
    id, def: G, group, canvas, tex, printAreas, TW, TH, ppm,
    materials: { designMat, plainMat, ribMat }, decorate,
    height: G.H + G.rise + (G.hood ? 0.3 : 0), centerY: G.hood ? 0.08 : 0.02,
  };
}

function buildCap(id, G, colorHex, materialId) {
  const group = new THREE.Group();
  const R = 0.095, Hc = 0.115;
  const crownRing = (v, o) => {
    const e = (v * Math.PI) / 2;
    const r = R * Math.pow(Math.cos(e), 0.75) + 0.0004;
    o.y = Hc * Math.sin(e); o.rx = r; o.rz = r * 1.12; o.cx = 0; o.cz = -0.008 * v; o.dy = null; return o;
  };
  const crownFn = loftFn(crownRing);
  const circ = ellipseCirc(R, R * 1.12);
  const TW = 2048, ppm = TW / circ;
  // meridian length
  let mer = 0; { const a = new THREE.Vector3(), b = new THREE.Vector3(); crownFn(0.25, 0, a); for (let i = 1; i <= 50; i++) { crownFn(0.25, i / 50, b); mer += a.distanceTo(b); a.copy(b); } }
  const TH = Math.round(ppm * mer);
  const canvas = document.createElement('canvas'); canvas.width = TW; canvas.height = TH;
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const printAreas = {};
  for (const side of ['front', 'back']) {
    const P = G.print[side] || { wIn: 0.01, hIn: 0.01, topIn: 0, offsetIn: 0 };
    const w = P.wIn * IN * ppm, h = P.hIn * IN * ppm;
    const cx = (side === 'front' ? 0.25 : 0.75) * TW;
    const bottom = side === 'front' ? TH - 0.012 * ppm : TH - 0.03 * ppm;
    printAreas[side] = { x: cx - w / 2, y: bottom - h, w, h, wIn: P.wIn, hIn: P.hIn };
  }
  // map v -> uniform arc length for crown uv (approx with v)
  const designMat = fabricMaterial(colorHex, materialId, tex);
  const plainMat = fabricMaterial(colorHex, materialId, null);
  const crown = new THREE.Mesh(surface(crownFn, { cols: 140, rows: 60 }), designMat);
  crown.userData.printable = true; crown.castShadow = true;
  group.add(crown);
  // brim
  const brimFn = (u, v, out) => {
    const a = lerp(-Math.PI / 2 * 0.92, Math.PI / 2 * 0.92, u);
    const ext = 0.072 * Math.pow(Math.max(Math.cos(a), 0), 0.9);
    out.set(Math.sin(a) * (R + v * ext * 0.35), -v * 0.016 - v * v * 0.02 * Math.pow(Math.sin(a), 2) + 0.003, Math.cos(a) * (R * 1.12 + v * ext));
    return out;
  };
  const brimG = surface(brimFn, { cols: 80, rows: 16 });
  const brim = new THREE.Mesh(brimG, plainMat); brim.castShadow = true; group.add(brim);
  const brim2 = new THREE.Mesh(surface(brimFn, { cols: 80, rows: 16, offset: -0.004 }), plainMat); group.add(brim2);
  // button
  const btn = new THREE.Mesh(new THREE.SphereGeometry(0.011, 20, 12), plainMat); btn.position.set(0, Hc - 0.001, -0.008); btn.scale.y = 0.55; group.add(btn);
  // adjustable strap hint on back (darker small patch)
  const decorate = (ctx, color) => {
    const sc = stitchColor(color);
    const n = G.panels;
    const seams = [];
    if (n === 6) for (let k = 0; k < 6; k++) seams.push(0.25 + k / 6);
    else { seams.push(0.25 - 0.13, 0.25 + 0.13); for (let k = 1; k <= 3; k++) seams.push(0.25 + 0.13 + (k * (1 - 0.26)) / 4); }
    for (const u0 of seams) {
      const u = ((u0 % 1) + 1) % 1;
      ctx.fillStyle = sc; ctx.fillRect(u * TW - 1.5, 0, 3, TH);
      stitchLine(ctx, u * TW - 9, 0, u * TW - 9, TH, sc, 6); stitchLine(ctx, u * TW + 9, 0, u * TW + 9, TH, sc, 6);
    }
    // eyelets
    for (let k = 0; k < n; k++) {
      const u = n === 6 ? 0.25 + (k + 0.5) / 6 : 0.25 + 0.13 + ((k + 0.5) * (1 - 0.26)) / 4;
      if (n === 5 && k > 3) break;
      const x = (((u % 1) + 1) % 1) * TW;
      ctx.beginPath(); ctx.arc(x, TH * 0.22, 9, 0, TAU); ctx.fillStyle = shade(color, -0.25); ctx.fill();
    }
    // back opening
    ctx.fillStyle = shade(color, -0.35); ctx.beginPath(); ctx.ellipse(0.75 * TW, TH, 110, 70, 0, Math.PI, TAU); ctx.fill();
    stitchLine(ctx, 0, TH - 10, TW, TH - 10, sc);
  };
  return { id, def: G, group, canvas, tex, printAreas, TW, TH, ppm, materials: { designMat, plainMat }, decorate, height: 0.2, centerY: 0.04, isCap: true };
}

export function disposeGarment(g) {
  if (!g) return;
  g.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  for (const m of Object.values(g.materials)) { if (m.bumpMap && m.bumpMap !== weaveCache.rib) m.bumpMap.dispose(); m.dispose(); }
  g.tex.dispose();
}
