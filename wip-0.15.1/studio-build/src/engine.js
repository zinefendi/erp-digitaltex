// Patron Studio — 3D scene, compositing and export engine
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GARMENTS, buildGarment, disposeGarment } from './garments.js';
import { ARTICLES, LEGACY_IDS, loadGLB, projectedGarment, proceduralSource } from './articles.js';
import { digitize, threadOverlay, EMB_RES } from './embroidery.js';

export const FONTS = [
  'Anton', 'Bebas Neue', 'Archivo Black', 'Bricolage Grotesque', 'Space Grotesk', 'Rubik Mono One',
  'Bungee', 'Permanent Marker', 'Pacifico', 'Playfair Display', 'UnifrakturMaguntia', 'Monoton', 'Caveat',
];
export function loadWebFonts() {
  if (document.getElementById('ps-fonts')) return;
  const l = document.createElement('link');
  l.id = 'ps-fonts'; l.rel = 'stylesheet';
  const fam = [...FONTS, 'Instrument Sans:wght@400;500;600', 'JetBrains Mono:wght@400;600']
    .map((f) => 'family=' + f.replace(/ /g, '+') + (f.includes(':') ? '' : f === 'Bricolage Grotesque' ? ':opsz,wght@12..96,400;12..96,700;12..96,800' : ''))
    .join('&');
  l.href = window.PS_LOCAL_FONTS || ('https://fonts.googleapis.com/css2?' + fam + '&display=swap'); // v3 : polices embarquées (hors ligne)
  document.head.appendChild(l);
}

const uid = () => Math.random().toString(36).slice(2, 10);
export function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

/* ---------- text rendering to bitmap ---------- */
export async function renderTextBitmap(L) {
  const font = L.font || 'Anton';
  try { await document.fonts.load(`200px "${font}"`, L.text); } catch (e) { /* offline */ }
  const fs = 220, pad = 40;
  const c = document.createElement('canvas'), x = c.getContext('2d');
  const fontStr = `${L.italic ? 'italic ' : ''}${L.weight || 400} ${fs}px "${font}", Impact, sans-serif`;
  x.font = fontStr;
  const lines = String(L.text || ' ').split('\n');
  const ls = (L.spacing || 0) * fs * 0.01;
  const measure = (s) => x.measureText(s).width + Math.max(0, s.length - 1) * ls;
  const lineH = fs * (L.lineHeight || 1.05);
  const arc = L.arc || 0; // degrees, -180..180
  if (Math.abs(arc) < 1) {
    const w = Math.max(...lines.map(measure)) + pad * 2 + (L.stroke ? L.strokeW * 2 : 0);
    const h = lineH * lines.length + pad * 2;
    c.width = Math.ceil(w); c.height = Math.ceil(h);
    x.font = fontStr; x.textBaseline = 'middle'; x.lineJoin = 'round';
    lines.forEach((ln, i) => {
      const lw = measure(ln);
      let cx = L.align === 'left' ? pad : L.align === 'right' ? c.width - pad - lw : (c.width - lw) / 2;
      const cy = pad + lineH * (i + 0.5);
      for (const ch of ln) {
        if (L.stroke) { x.strokeStyle = L.strokeColor || '#000'; x.lineWidth = L.strokeW * 2; x.strokeText(ch, cx, cy); }
        x.fillStyle = L.color || '#111'; x.fillText(ch, cx, cy);
        cx += x.measureText(ch).width + ls;
      }
    });
  } else {
    const txt = lines.join(' ');
    const total = measure(txt);
    const ang = (Math.abs(arc) * Math.PI) / 180;
    const R = total / ang;
    const size = Math.ceil(2 * (R + fs) + pad * 2);
    c.width = size; c.height = size;
    x.font = fontStr; x.textBaseline = 'middle'; x.textAlign = 'center';
    const cx = size / 2, cy = size / 2, dir = arc > 0 ? 1 : -1;
    let a = -ang / 2;
    for (const ch of txt) {
      const cw = x.measureText(ch).width;
      const mid = a + (cw / 2) / R;
      x.save();
      x.translate(cx + Math.sin(mid) * R, cy - dir * Math.cos(mid) * R);
      x.rotate(dir * mid);
      if (L.stroke) { x.strokeStyle = L.strokeColor || '#000'; x.lineWidth = L.strokeW * 2; x.strokeText(ch, 0, 0); }
      x.fillStyle = L.color || '#111'; x.fillText(ch, 0, 0);
      x.restore();
      a += (cw + ls) / R;
    }
    return trimCanvas(c);
  }
  return trimCanvas(c);
}
function trimCanvas(c) {
  const x = c.getContext('2d'); const { width: w, height: h } = c;
  const d = x.getImageData(0, 0, w, h).data;
  let t = h, l = w, r = 0, b = 0;
  for (let j = 0; j < h; j += 2) for (let i = 0; i < w; i += 2) if (d[(j * w + i) * 4 + 3] > 8) { if (i < l) l = i; if (i > r) r = i; if (j < t) t = j; if (j > b) b = j; }
  if (r <= l || b <= t) return c;
  const p = 6, o = document.createElement('canvas');
  o.width = r - l + p * 2; o.height = b - t + p * 2;
  o.getContext('2d').drawImage(c, l - p, t - p, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}

/* ---------- one-tap background removal (edge flood fill + soft matte) ---------- */
export function removeBackground(img, tolerance = 38) {
  const c = document.createElement('canvas'); c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const W = c.width, H = c.height, id = x.getImageData(0, 0, W, H), d = id.data;
  const seen = new Uint8Array(W * H), stack = [];
  const samples = [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [W >> 1, 0], [W >> 1, H - 1], [0, H >> 1], [W - 1, H >> 1]];
  const refs = samples.map(([i, j]) => { const k = (j * W + i) * 4; return [d[k], d[k + 1], d[k + 2]]; });
  const dist = (k) => Math.min(...refs.map((r) => Math.abs(d[k] - r[0]) + Math.abs(d[k + 1] - r[1]) + Math.abs(d[k + 2] - r[2])));
  const tol = tolerance * 3;
  for (let i = 0; i < W; i++) { stack.push(i, (H - 1) * W + i); }
  for (let j = 0; j < H; j++) { stack.push(j * W, j * W + W - 1); }
  while (stack.length) {
    const p = stack.pop(); if (seen[p]) continue;
    const k = p * 4; if (d[k + 3] < 10) { seen[p] = 1; } else if (dist(k) > tol) continue;
    seen[p] = 1;
    const i = p % W, j = (p / W) | 0;
    if (i > 0) stack.push(p - 1); if (i < W - 1) stack.push(p + 1); if (j > 0) stack.push(p - W); if (j < H - 1) stack.push(p + W);
  }
  for (let p = 0; p < W * H; p++) {
    if (seen[p]) { d[p * 4 + 3] = 0; continue; }
    const i = p % W, j = (p / W) | 0;
    const edge = (i > 0 && seen[p - 1]) || (i < W - 1 && seen[p + 1]) || (j > 0 && seen[p - W]) || (j < H - 1 && seen[p + W]);
    if (edge) { const k = p * 4; d[k + 3] = Math.min(d[k + 3], Math.round(255 * Math.min(1, dist(k) / (tol * 2)))); }
  }
  x.putImageData(id, 0, 0);
  return c;
}

/* ---------- PNG helpers: crc, pHYs for 300 DPI, zip ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf, crc = 0xffffffff) { for (let i = 0; i < buf.length; i++) crc = CRC[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
export async function pngWithDpi(blob, dpi) {
  const src = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21); const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(src.length + 21);
  out.set(src.subarray(0, 33)); out.set(chunk, 33); out.set(src.subarray(33), 54);
  return new Blob([out], { type: 'image/png' });
}
export async function makeZip(files) { // [{name, blob}] — stored (no compression)
  const parts = [], central = []; let offset = 0;
  const enc = new TextEncoder();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crc32(data);
    const h = new Uint8Array(30 + name.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(8, 0, true); v.setUint32(14, crc, true);
    v.setUint32(18, data.length, true); v.setUint32(22, data.length, true); v.setUint16(26, name.length, true); h.set(name, 30);
    const c = new Uint8Array(46 + name.length), cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); c.set(name, 46);
    parts.push(h, data); central.push(c); offset += h.length + data.length;
  }
  const cs = central.reduce((a, c) => a + c.length, 0);
  const e = new Uint8Array(22), ev = new DataView(e.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, cs, true); ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}

/* ---------- Engine ---------- */
export class Engine {
  constructor(container, opts = {}) {
    this.opts = opts;
    this.container = container;
    this.layers = [];
    this.bitmaps = new Map(); // layer id -> canvas/img
    this.side = 'front';
    this.color = '#f4f2ee';
    this.material = 'jersey';
    this.garmentId = (opts.startGarment && ARTICLES[opts.startGarment]) ? opts.startGarment : (ARTICLES.tee_h ? 'tee_h' : Object.keys(ARTICLES)[0]); this._gtok = 0;
    if (opts.startColor) this.color = opts.startColor;
    this.bg = { type: 'studio', color: '#dcdad5' };
    this.showGuide = true;
    this.marking = { front: 'print', back: 'print', left: 'print', right: 'print' }; // print | embroidery, per face (v3.3 : + manches)
    this.trims = {}; // v3.3 : { collar: '#hex', cuffs: '#hex', cuffCm }
    this.selected = null;
    this.listeners = {};
    this.watermark = !!opts.watermark;
    this.wmView = !!opts.wmView; this._rk = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(r.domElement);
    r.domElement.style.touchAction = 'none';
    this._wmEl = document.createElement('div'); this._wmEl.className = 'ps-wm'; this._wmEl.setAttribute('aria-hidden', 'true');
    container.appendChild(this._wmEl); this._paintWmEl();

    this.scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.75;
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
    this.camera.position.set(0, 0.05, 2.6);
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(1.4, 2.2, 2.2); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); key.shadow.camera.left = key.shadow.camera.bottom = -1; key.shadow.camera.right = key.shadow.camera.top = 1; key.shadow.bias = -0.0005; key.shadow.radius = 6;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xfff4e8, 0.7); rim.position.set(-2, 1, -2); this.scene.add(rim);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8478, 0.35));
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShadowMaterial({ opacity: 0.16 }));
    this.floor.rotation.x = -Math.PI / 2; this.floor.receiveShadow = true; this.scene.add(this.floor);

    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.08; this.controls.enablePan = false;
    this.controls.minPolarAngle = 0.25; this.controls.maxPolarAngle = 1.75;
    this.controls.rotateSpeed = 0.8;

    this.pivot = new THREE.Group(); this.scene.add(this.pivot);
    this.raycaster = new THREE.Raycaster();
    this.tween = null; this.autoRotate = false;
    this._bindPointer();
    this._install(this.garmentId, this._fallback(this.garmentId));
    if (this.modelInfo(this.garmentId) && !opts.deferGLB) this.setGarment(this.garmentId);
    const ro = new ResizeObserver(() => this.resize()); ro.observe(container); this._ro = ro; this.resize();
    if (document.fonts) document.fonts.addEventListener('loadingdone', async () => { let ch = false; for (const L of this.layers) if (L.type === 'text') { await this._refreshText(L); ch = true; } if (ch) this.redraw(); });
    const loop = () => { this._raf = requestAnimationFrame(loop); this._tick(); };
    loop();
  }
  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev, d) { (this.listeners[ev] || []).forEach((f) => f(d)); }

  setFitPad(k) { if (this.fitPad === k) return; this.fitPad = k; this.resize(); }
  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px'; this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    const old = this.baseDist;
    this._fitDistance();
    if (old && this.baseDist && !this._exporting) {
      const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(this.baseDist / old);
      this.camera.position.copy(this.controls.target).add(off);
      if (this.tween) { this.tween.toP.sub(this.tween.toT).multiplyScalar(this.baseDist / old).add(this.tween.toT); }
    }
  }
  _fitDistance() {
    if (!this.g) return;
    const fov = (this.camera.fov * Math.PI) / 180;
    const S = this.g.def.sleeve; const span = this.g.span ? Math.max(this.g.span, 0.3) : this.g.isCap ? 0.36 : (this.g.def.chest * 2 + 2 * (S ? Math.cos(S.angle) * S.len + S.root : 0.2));
    const hNeed = this.g.height * (this.g.isProjected ? 1.5 : 1.32), wNeed = span * 1.22;
    const dH = hNeed / 2 / Math.tan(fov / 2), dW = wNeed / 2 / Math.tan(fov / 2) / this.camera.aspect;
    this.baseDist = Math.max(dH, dW) * (this.fitPad || 1);
    this.controls.minDistance = this.baseDist * 0.28; this.controls.maxDistance = this.baseDist * 2.2;
  }

  _fallback(id) {
    const art = ARTICLES[id];
    if (art.fallback.startsWith('proc:')) return projectedGarment(id, art, proceduralSource(art.fallback.slice(5), this.color), this.color, this.material, {});
    const base = GARMENTS[art.fallback];
    const g = buildGarment(art.fallback, this.color, this.material, { ...base, print: art.procPrint || base.print });
    g.def = { ...g.def, name: art.name }; g.sides = ['front', 'back'];
    // v3.3 : forme simplifiée avec zones manches / côtés → même projection que les modèles GLB
    if (art.print && (art.print.left || art.print.right)) {
      try { g.group.traverse((o) => { if (o.isMesh) { const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const m of ms) { m.map = null; m.name = m === g.materials.ribMat ? 'rib' : 'fabric'; } } }); const P = projectedGarment(id, art, g.group, this.color, this.material, { normalize: false }); disposeGarment(g); return P; } catch (e) { /* on garde la forme simple */ }
    }
    return g;
  }
  _install(id, g) {
    if (this.g) { this.pivot.remove(this.g.group); if (this.g.dispose) this.g.dispose(); else disposeGarment(this.g); }
    this.garmentId = id; this.g = g; this._rulerPts = null;
    if (!g.printAreas[this.side]) this.side = g.printAreas.front ? 'front' : (Object.keys(g.printAreas)[0] || 'front');
    this.pivot.add(g.group);
    g.group.position.y = 0;
    const box = new THREE.Box3().setFromObject(g.group);
    const cy = (box.min.y + box.max.y) / 2;
    g.group.position.y = -cy;
    this.floor.position.y = box.min.y - cy - (g.isCap ? 0.002 : 0.12);
    this.controls.target.set(0, 0, 0);
    this._fitDistance();
    this.setView(this.views()[this.side] ? this.side : 'front', false);
    if (g.setTrims) g.setTrims(this.trims); else this._procTrims();
    this.redraw();
    this.emit('garment', id); this.emit('side', this.side);
  }
  modelInfo(id = this.garmentId) { return (this.opts.models || {})[id]; }
  /** v3.1 : arrête le rendu et libère la carte graphique (back-office : aperçu recréé à la demande). */
  destroy() { cancelAnimationFrame(this._raf); try { this._ro && this._ro.disconnect(); } catch (e) { /* */ } try { this.renderer.dispose(); this.renderer.forceContextLoss && this.renderer.forceContextLoss(); } catch (e) { /* */ } try { this.renderer.domElement.remove(); } catch (e) { /* */ } }
  async setGarment(id) {
    if (!ARTICLES[id]) id = ARTICLES[LEGACY_IDS[id]] ? LEGACY_IDS[id] : Object.keys(ARTICLES)[0];
    const tok = ++this._gtok, art = ARTICLES[id], M = this.modelInfo(id);
    if (M && M.url) {
      if (!this.g) this._install(id, this._fallback(id));
      this.emit('loading', { on: true, name: art.name });
      try {
        const gltf = await loadGLB(M.url, (p) => this.emit('loading', { on: true, name: art.name, p }));
        if (tok !== this._gtok) return;
        const g = projectedGarment(id, art, gltf.scene, this.color, this.material, { ...M, isGLB: true, originalColors: !!M.originalColors });
        this._install(id, g);
        this.emit('loading', { on: false });
        return;
      } catch (e) {
        this.emit('loading', { on: false });
        this.emit('error', `Modèle 3D « ${art.name} » illisible : version simplifiée affichée.`);
        if (tok !== this._gtok) return;
      }
    }
    this._install(id, this._fallback(id));
  }
  setColor(hex) {
    this.color = hex;
    if (this.g.setColor) this.g.setColor(hex);
    else { const m = this.g.materials; m.plainMat.color.set(hex); if (m.ribMat) m.ribMat.color.set(hex).offsetHSL(0, 0, -0.03); this._procTrims(); }
    this.redraw(); this.emit('change');
  }
  /** v3.3 : couleur du col et des poignets ({ collar, cuffs, cuffCm } ; vide = couleur du tissu) */
  setTrims(T) { this.trims = { ...(T || {}) }; if (this.g.setTrims) this.g.setTrims(this.trims); else this._procTrims(); this.emit('change'); }
  trimsAvailable() { return this.g && this.g.trims ? { ...this.g.trims } : { collar: !!(this.g && this.g.materials && this.g.materials.ribMat), cuffs: false }; }
  _procTrims() { const m = this.g && this.g.materials; if (m && m.ribMat) { if (this.trims.collar) m.ribMat.color.set(this.trims.collar); else m.ribMat.color.set(this.color).offsetHSL(0, 0, -0.03); } }
  setMaterial(id) { this.material = id; if (this.g.setFabric) this.g.setFabric(id); else this.setGarment(this.garmentId); this.emit('change'); }
  setBackground(bg) {
    this.bg = bg;
    const el = this.container;
    if (bg.type === 'transparent') el.style.background = 'repeating-conic-gradient(#d7d7d7 0 25%, #f2f2f2 0 50%) 0 0/22px 22px';
    else if (bg.type === 'gradient') el.style.background = `radial-gradient(120% 90% at 50% 30%, ${bg.color} 0%, ${bg.color2 || '#888'} 100%)`;
    else el.style.background = `radial-gradient(110% 80% at 50% 35%, #ffffff55 0%, transparent 60%), ${bg.color}`;
    this.emit('change');
  }

  /* camera presets */
  views() {
    return {
      front: { theta: 0, phi: 1.5, d: 1 }, back: { theta: Math.PI, phi: 1.5, d: 1 },
      left: { theta: Math.PI / 2, phi: 1.45, d: 0.85 }, right: { theta: -Math.PI / 2, phi: 1.45, d: 0.85 },
      threequarter: { theta: 0.62, phi: 1.38, d: 1 }, side: { theta: Math.PI / 2, phi: 1.5, d: 1 },
      high: { theta: 0.35, phi: 0.95, d: 1.05 }, detail: { theta: 0.15, phi: 1.42, d: 0.48, focus: true },
      hero: { theta: -0.5, phi: 1.62, d: 0.9 },
    };
  }
  setView(name, animate = true) {
    const v = this.views()[name]; if (!v) return;
    const target = new THREE.Vector3(0, 0, 0);
    if (v.focus && this.g) {
      const A = this.g.printAreas[this.side];
      target.copy(this._canvasToWorld(A.x + A.w / 2, A.y + A.h / 2) || target);
    }
    const theta = name === 'detail' ? ({ back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 }[this.side] || 0) + v.theta : v.theta;
    const d = this.baseDist * v.d;
    const to = new THREE.Vector3(Math.sin(theta) * Math.sin(v.phi) * d, Math.cos(v.phi) * d, Math.cos(theta) * Math.sin(v.phi) * d).add(target);
    if (!animate) { this.camera.position.copy(to); this.controls.target.copy(target); this.controls.update(); return; }
    this.tween = { t: 0, fromP: this.camera.position.clone(), toP: to, fromT: this.controls.target.clone(), toT: target };
  }
  /** Ruler: on-screen CSS px per cm along the print zone height, and screen y (client) of the zone top. */
  rulerInfo() {
    if (!this.g) return null; const A = this.g.printAreas[this.side]; if (!A || !A.hIn) return null;
    const key = this.garmentId + ':' + this.side;
    if (!this._rulerPts || this._rulerPts.key !== key) {
      const a = this._canvasToWorld(A.x + A.w / 2, A.y), b = this._canvasToWorld(A.x + A.w / 2, A.y + A.h);
      if (!a || !b) return null;
      this.g.group.updateMatrixWorld(true);
      this._rulerPts = { key, a: this.g.group.worldToLocal(a.clone()), b: this.g.group.worldToLocal(b.clone()) };
    }
    const r = this.renderer.domElement.getBoundingClientRect(); if (!r.height) return null;
    const pr = (v) => { const p = this.g.group.localToWorld(v.clone()).project(this.camera); return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height }; };
    const pa = pr(this._rulerPts.a), pb = pr(this._rulerPts.b);
    const d = Math.hypot(pb.x - pa.x, pb.y - pa.y); if (!(d > 4)) return null;
    return { ppc: d / (A.hIn * 2.54), y0: pa.y, hCm: A.hIn * 2.54 };
  }
  _canvasToWorld(px, py) {
    if (this.g.canvasToWorld) return this.g.canvasToWorld(px, py, this.side);
    const mesh = this.g.group.children.find((c) => c.userData.printable);
    const uv = mesh.geometry.attributes.uv, pos = mesh.geometry.attributes.position;
    const tu = px / this.g.TW, tv = 1 - py / this.g.TH; let best = 1e9, bi = 0;
    for (let i = 0; i < uv.count; i++) { const du = uv.getX(i) - tu, dv = uv.getY(i) - tv; const dd = du * du + dv * dv; if (dd < best) { best = dd; bi = i; } }
    const p = new THREE.Vector3().fromBufferAttribute(pos, bi); mesh.localToWorld(p); return p;
  }

  _tick() {
    if (this.tween) {
      const tw = this.tween; tw.t = Math.min(1, tw.t + 0.045); const k = 1 - Math.pow(1 - tw.t, 3);
      // spherical interpolation around target
      const a = tw.fromP.clone().sub(tw.fromT), b = tw.toP.clone().sub(tw.toT);
      const sa = new THREE.Spherical().setFromVector3(a), sb = new THREE.Spherical().setFromVector3(b);
      let dth = sb.theta - sa.theta; if (dth > Math.PI) dth -= 2 * Math.PI; if (dth < -Math.PI) dth += 2 * Math.PI;
      const s = new THREE.Spherical(sa.radius + (sb.radius - sa.radius) * k, sa.phi + (sb.phi - sa.phi) * k, sa.theta + dth * k);
      const tgt = tw.fromT.clone().lerp(tw.toT, k);
      this.camera.position.setFromSpherical(s).add(tgt); this.controls.target.copy(tgt);
      if (tw.t >= 1) this.tween = null;
    }
    if (this.autoRotate && !this.dragging) this.pivot.rotation.y += 0.006;
    this.controls.update();
    // auto side switch: face the camera
    const dir = this.camera.position.clone().sub(this.controls.target); dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.pivot.rotation.y);
    let facing = dir.z >= 0 || !this.g.printAreas.back ? 'front' : 'back';
    if (Math.abs(dir.x) > Math.abs(dir.z) * 1.15) { const sd = dir.x > 0 ? 'left' : 'right'; if (this.g.printAreas[sd]) facing = sd; }
    if (!this.g.printAreas[facing]) facing = Object.keys(this.g.printAreas)[0] || 'front';
    if (facing !== this.facing) { this.facing = facing; this.emit('facing', facing); }
    this.renderer.render(this.scene, this.camera);
    if (this.listeners.ruler && !this._exporting) { const k = ++this._rk; if (k % 3 === 0) { const ri = this.rulerInfo(); const sig = ri ? Math.round(ri.ppc * 10) + ':' + Math.round(ri.y0) : 'x'; if (sig !== this._rsig) { this._rsig = sig; this.emit('ruler', ri); } } }
  }

  /* ---------- layers ---------- */
  area(side = this.side) { return this.g.printAreas[side]; }
  pxPerIn(side = this.side) { const A = this.area(side); return A.w / A.wIn; }
  async addImageLayer(src, opts = {}) {
    const img = src instanceof HTMLCanvasElement ? src : await loadImage(src);
    const side = opts.side && this.g.printAreas[opts.side] ? opts.side : this.side;
    const A = this.area(side);
    const ar = (img.height || img.naturalHeight) / (img.width || img.naturalWidth);
    let w = A.wIn * 0.8; if (w * ar > A.hIn * 0.8) w = (A.hIn * 0.8) / ar;
    const L = { id: uid(), type: 'image', side, name: opts.name || 'Image', src: img instanceof HTMLCanvasElement ? img.toDataURL('image/png') : src,
      x: A.wIn / 2, y: Math.min(A.hIn / 2, (w * ar) / 2 + A.hIn * 0.08), w, ar, rot: 0, opacity: 1, visible: true, flip: false, natW: img.width || img.naturalWidth };
    this.bitmaps.set(L.id, img);
    this.pushHistory(); this.layers.push(L); this.select(L.id); this.redraw(); this.emit('layers'); return L;
  }
  async addTextLayer(props = {}) {
    const A = this.area();
    const L = { id: uid(), type: 'text', side: this.side, name: 'Texte', text: props.text || 'PATRON', font: props.font || 'Anton', color: props.color || (this._dark() ? '#f4f2ee' : '#141414'),
      weight: 400, spacing: 4, arc: 0, align: 'center', stroke: false, strokeColor: '#000000', strokeW: 6, x: A.wIn / 2, y: A.hIn * 0.22, w: A.wIn * 0.7, rot: 0, opacity: 1, visible: true };
    await this._refreshText(L);
    this.pushHistory(); this.layers.push(L); this.select(L.id); this.redraw(); this.emit('layers'); return L;
  }
  _dark() { const c = new THREE.Color(this.color); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45; }
  async _refreshText(L) { const bm = await renderTextBitmap(L); this.bitmaps.set(L.id, bm); L.ar = bm.height / bm.width; L.natW = bm.width; }
  async updateLayer(id, patch, history = false) {
    const L = this.layers.find((l) => l.id === id); if (!L) return;
    if (history) this.pushHistory();
    Object.assign(L, patch);
    if (L.type === 'text' && ['text', 'font', 'color', 'spacing', 'arc', 'stroke', 'strokeColor', 'strokeW', 'align', 'weight', 'italic'].some((k) => k in patch)) await this._refreshText(L);
    this.redraw(); this.emit('layer', L);
  }
  removeLayer(id) { this.pushHistory(); this.layers = this.layers.filter((l) => l.id !== id); this.bitmaps.delete(id); if (this.selected === id) this.selected = null; this.redraw(); this.emit('layers'); }
  duplicateLayer(id) { const L = this.layers.find((l) => l.id === id); if (!L) return; this.pushHistory(); const C = { ...L, id: uid(), x: L.x + 0.6, y: L.y + 0.6 }; this.bitmaps.set(C.id, this.bitmaps.get(L.id)); this.layers.push(C); this.select(C.id); this.redraw(); this.emit('layers'); }
  moveLayer(id, dir) { const i = this.layers.findIndex((l) => l.id === id), j = i + dir; if (i < 0 || j < 0 || j >= this.layers.length) return; this.pushHistory(); [this.layers[i], this.layers[j]] = [this.layers[j], this.layers[i]]; this.redraw(); this.emit('layers'); }
  select(id) { this.selected = id; const L = this.layers.find((l) => l.id === id); if (L && L.side !== this.side) this.setSide(L.side); this.redraw(); this.emit('select', id); }
  setSide(side) { if (this.side === side || !this.g.printAreas[side]) return; this.side = side; this.redraw(); this.emit('side', side); }
  layerDpi(L) { return L.type === 'image' ? Math.round((L.natW || 0) / L.w) : 300; }

  /* history */
  snapshot() { return JSON.stringify(this.layers); }
  pushHistory() { (this.undoStack ||= []).push(this.snapshot()); if (this.undoStack.length > 60) this.undoStack.shift(); this.redoStack = []; this.emit('history'); }
  async undo() { if (!this.undoStack?.length) return; this.redoStack.push(this.snapshot()); await this._restore(this.undoStack.pop()); }
  async redo() { if (!this.redoStack?.length) return; this.undoStack.push(this.snapshot()); await this._restore(this.redoStack.pop()); }
  async _restore(json) { this.layers = JSON.parse(json); await this._ensureBitmaps(); this.redraw(); this.emit('layers'); this.emit('history'); }
  async _ensureBitmaps() { for (const L of this.layers) if (!this.bitmaps.has(L.id)) { if (L.type === 'text') await this._refreshText(L); else this.bitmaps.set(L.id, await loadImage(L.src)); } }

  /* ---------- compositing ---------- */
  _drawLayer(ctx, L, ox, oy, ppi) {
    const bm = this.bitmaps.get(L.id); if (!bm || !L.visible) return;
    const w = L.w * ppi, h = L.w * L.ar * ppi;
    ctx.save(); ctx.globalAlpha = L.opacity ?? 1;
    ctx.translate(ox + L.x * ppi, oy + L.y * ppi); ctx.rotate(((L.rot || 0) * Math.PI) / 180);
    if (L.flip) ctx.scale(-1, 1);
    ctx.drawImage(bm, -w / 2, -h / 2, w, h); ctx.restore();
  }
  redraw() {
    if (!this.g) return;
    const { canvas, tex } = this.g, ctx = canvas.getContext('2d');
    if (this.g.transparentCanvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
    else { ctx.fillStyle = this.color; ctx.fillRect(0, 0, canvas.width, canvas.height); this.g.decorate(ctx, this.color); }
    for (const side of Object.keys(this.g.printAreas)) {
      const A = this.g.printAreas[side], ppi = A.w / A.wIn;
      if (this.marking[side] === 'embroidery' && this.layers.some((l) => l.side === side && l.visible)) {
        const fc = this._faceCanvas || (this._faceCanvas = document.createElement('canvas'));
        fc.width = Math.ceil(A.w); fc.height = Math.ceil(A.h); const fx = fc.getContext('2d');
        for (const L of this.layers) if (L.side === side) this._drawLayer(fx, L, 0, 0, ppi);
        threadOverlay(fx, fc, ppi);
        ctx.drawImage(fc, A.x, A.y);
      } else {
        ctx.save(); ctx.beginPath(); ctx.rect(A.x, A.y, A.w, A.h); ctx.clip();
        for (const L of this.layers) if (L.side === side) this._drawLayer(ctx, L, A.x, A.y, ppi);
        ctx.restore();
      }
      if (this.showGuide && (side === this.side || this.opts.allGuides) && !this._exporting) {
        ctx.save(); ctx.setLineDash([14, 10]); ctx.lineWidth = this.opts.allGuides ? 6 : 3;
        ctx.strokeStyle = this.opts.allGuides ? 'rgba(214,40,40,.9)' : this._dark() ? 'rgba(255,255,255,.55)' : 'rgba(20,20,20,.38)';
        if (this.opts.allGuides) { ctx.fillStyle = 'rgba(214,40,40,.10)'; ctx.fillRect(A.x, A.y, A.w, A.h); }
        ctx.strokeRect(A.x, A.y, A.w, A.h); ctx.restore();
      }
      const S = this.layers.find((l) => l.id === this.selected && l.side === side);
      if (S && !this._exporting) {
        const w = S.w * ppi, h = S.w * S.ar * ppi;
        ctx.save(); ctx.translate(A.x + S.x * ppi, A.y + S.y * ppi); ctx.rotate(((S.rot || 0) * Math.PI) / 180);
        const H = this._handles(S, A), r = H.r * ppi, lw = Math.max(3, r * 0.22);
        ctx.lineWidth = lw * 2; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.lineWidth = lw; ctx.strokeStyle = '#29669d'; ctx.strokeRect(-w / 2, -h / 2, w, h);
        // rotation handle: stem + round knob with a curved arrow
        const [rx, ry] = H.rot; ctx.lineWidth = lw; ctx.strokeStyle = '#29669d'; if (H.stem) { ctx.beginPath(); ctx.moveTo(H.stem[0] * ppi, H.stem[1] * ppi); ctx.lineTo(rx * ppi, ry * ppi); ctx.stroke(); }
        ctx.beginPath(); ctx.arc(rx * ppi, ry * ppi, r * 1.15, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = lw; ctx.strokeStyle = '#29669d'; ctx.stroke();
        ctx.beginPath(); ctx.arc(rx * ppi, ry * ppi, r * 0.6, -Math.PI * 0.9, Math.PI * 0.55); ctx.lineWidth = Math.max(2, lw * 0.9); ctx.stroke();
        const ax = rx * ppi + Math.cos(Math.PI * 0.55) * r * 0.6, ay = ry * ppi + Math.sin(Math.PI * 0.55) * r * 0.6;
        ctx.beginPath(); ctx.moveTo(ax - r * 0.42, ay - r * 0.05); ctx.lineTo(ax, ay); ctx.lineTo(ax + r * 0.08, ay - r * 0.45); ctx.stroke();
        // corner handles: scale
        for (const [cx, cy] of H.corners) { ctx.fillStyle = '#fff'; ctx.fillRect(cx * ppi - r, cy * ppi - r, r * 2, r * 2); ctx.fillStyle = '#29669d'; ctx.fillRect(cx * ppi - r * 0.68, cy * ppi - r * 0.68, r * 1.36, r * 1.36); }
        ctx.restore();
      }
    }
    tex.needsUpdate = true;
  }

  /* ---------- pointer: drag / pinch artwork directly on the 3D garment ---------- */
  _hitUV(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(p, this.camera);
    if (this.g.hit) return this.g.hit(this.raycaster);
    const meshes = this.g.group.children.filter((c) => c.material === this.g.materials.designMat);
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    if (!hit || !hit.uv) return null;
    return { x: hit.uv.x * this.g.TW, y: (1 - hit.uv.y) * this.g.TH, side: hit.uv.x < 0.5 ? 'front' : 'back' };
  }
  _layerAt(pt) {
    const A = this.g.printAreas[pt.side]; if (!A) return null; const ppi = A.w / A.wIn;
    const ix = (pt.x - A.x) / ppi, iy = (pt.y - A.y) / ppi;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i]; if (L.side !== pt.side || !L.visible) continue;
      const a = (-(L.rot || 0) * Math.PI) / 180, dx = ix - L.x, dy = iy - L.y;
      const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= L.w / 2 + 0.3 && Math.abs(ly) <= (L.w * L.ar) / 2 + 0.3) return { L, ix, iy };
    }
    return null;
  }
  /* selection handles (inches, in the layer's local frame) */
  _handles(L, A = this.g.printAreas[L.side]) {
    const w = L.w, h = L.w * L.ar;
    const r = Math.max(0.16, Math.min(0.34, Math.min(w, h) * 0.17));
    const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [-w / 2, h / 2], [w / 2, h / 2]];
    const a = ((L.rot || 0) * Math.PI) / 180, off = r * 3.2;
    const toArea = (lx, ly) => [L.x + lx * Math.cos(a) - ly * Math.sin(a), L.y + lx * Math.sin(a) + ly * Math.cos(a)];
    // rotation knob outside the frame: above, else below, else right / left — it must stay inside the print zone to be visible
    const cand = [[0, -h / 2 - off, 0, -h / 2], [0, h / 2 + off, 0, h / 2], [w / 2 + off, 0, w / 2, 0], [-w / 2 - off, 0, -w / 2, 0]];
    for (const [cx, cy, ex, ey] of cand) { const [ox, oy] = toArea(cx, cy); if (A && ox > r * 1.2 && ox < A.wIn - r * 1.2 && oy > r * 1.2 && oy < A.hIn - r * 1.2) return { r, corners, rot: [cx, cy], stem: [ex, ey], out: true }; }
    return { r, corners, rot: [0, Math.min(0, -h / 2 + r * 2.6)], stem: null, out: false };
  }
  _local(L, ix, iy) { const a = (-(L.rot || 0) * Math.PI) / 180, dx = ix - L.x, dy = iy - L.y; return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)]; }
  _handleAt(pt) {
    const L = this.layers.find((l) => l.id === this.selected); if (!L || L.side !== pt.side || !L.visible) return null;
    const A = this.g.printAreas[pt.side]; if (!A) return null; const ppi = A.w / A.wIn;
    const ix = (pt.x - A.x) / ppi, iy = (pt.y - A.y) / ppi, [lx, ly] = this._local(L, ix, iy), H = this._handles(L, A), tol = H.r * 1.7;
    if (Math.hypot(lx - H.rot[0], ly - H.rot[1]) <= tol) return { L, mode: 'rot', ix, iy };
    if (H.corners.some(([cx, cy]) => Math.hypot(lx - cx, ly - cy) <= tol)) return { L, mode: 'scale', ix, iy };
    return null;
  }
  maxW(L) { const A = this.area(L.side); return Math.max(A.wIn, A.hIn) * 1.3; }
  scaleSelected(k) { const L = this.layers.find((l) => l.id === this.selected); if (!L) return; this.pushHistory(); L.w = Math.max(0.4, Math.min(this.maxW(L), L.w * k)); this.redraw(); this.emit('layer', L); }
  rotateSelected(deg) { const L = this.layers.find((l) => l.id === this.selected); if (!L) return; this.pushHistory(); let r = Math.round((L.rot || 0) + deg); r = ((r + 540) % 360) - 180; L.rot = r; this.redraw(); this.emit('layer', L); }
  _bindPointer() {
    const el = this.renderer.domElement; const pts = new Map();
    let drag = null, pinch = null, downAt = null;
    el.addEventListener('pointerdown', (e) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (pts.size === 2 && drag) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), w: drag.L.w, rot: drag.L.rot || 0 };
        return;
      }
      const pt = this._hitUV(e); if (!pt) return;
      const hh = this._handleAt(pt);
      if (hh) {
        const L = hh.L; this.controls.enabled = false; this.dragging = true;
        drag = { L, mode: hh.mode, side: pt.side, started: false, w0: L.w, rot0: L.rot || 0, d0: Math.max(0.05, Math.hypot(hh.ix - L.x, hh.iy - L.y)), a0: Math.atan2(hh.iy - L.y, hh.ix - L.x) };
        el.setPointerCapture(e.pointerId); return;
      }
      const h = this._layerAt(pt);
      if (h) {
        this.controls.enabled = false; this.dragging = true;
        drag = { L: h.L, ox: h.L.x - h.ix, oy: h.L.y - h.iy, side: pt.side, started: false };
        if (this.selected !== h.L.id) this.select(h.L.id);
        el.setPointerCapture(e.pointerId);
      }
    });
    let hoverT = 0;
    el.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) {
        if (e.pointerType !== 'mouse' || !this.layers.length) return;
        const now = performance.now(); if (now - hoverT < 50) return; hoverT = now;
        const pt = this._hitUV(e); let c = '';
        if (pt) { const hh = this._handleAt(pt); c = hh ? (hh.mode === 'scale' ? 'nwse-resize' : 'grab') : this._layerAt(pt) ? 'move' : ''; }
        el.style.cursor = c; return;
      } pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && drag && pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
        drag.L.w = Math.max(0.4, pinch.w * (d / pinch.d)); drag.L.rot = Math.round(pinch.rot + ((ang - pinch.ang) * 180) / Math.PI);
        this.redraw(); this.emit('layer', drag.L); return;
      }
      if (!drag) return;
      const pt = this._hitUV(e); if (!pt || pt.side !== drag.side) return;
      if (!drag.started) { this.pushHistory(); drag.started = true; }
      const A = this.g.printAreas[pt.side]; if (!A) return; const ppi = A.w / A.wIn;
      if (drag.mode) {
        const ix = (pt.x - A.x) / ppi, iy = (pt.y - A.y) / ppi, L = drag.L;
        if (drag.mode === 'scale') L.w = Math.max(0.4, Math.min(this.maxW(L), drag.w0 * (Math.hypot(ix - L.x, iy - L.y) / drag.d0)));
        else { let r = drag.rot0 + ((Math.atan2(iy - L.y, ix - L.x) - drag.a0) * 180) / Math.PI; r = ((r + 540) % 360) - 180; const sn = Math.round(r / 45) * 45; if (Math.abs(r - sn) < 4) r = sn; L.rot = Math.round(r); }
        this.redraw(); this.emit('layer', L); return;
      }
      let nx = (pt.x - A.x) / ppi + drag.ox, ny = (pt.y - A.y) / ppi + drag.oy;
      if (Math.abs(nx - A.wIn / 2) < 0.18) nx = A.wIn / 2; // snap to centre line
      drag.L.x = nx; drag.L.y = ny; this.redraw(); this.emit('layer', drag.L);
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size === 0) {
        if (!drag && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6 && performance.now() - downAt.t < 350 && this.selected) { this.select(null); }
        drag = null; this.controls.enabled = true; this.dragging = false;
      }
    };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      const L = this.layers.find((l) => l.id === this.selected);
      if (L && (e.shiftKey || e.altKey)) { e.preventDefault(); e.stopPropagation(); if (e.altKey) L.rot = (L.rot || 0) + Math.sign(e.deltaY) * 3; else L.w = Math.max(0.4, L.w * (1 - Math.sign(e.deltaY) * 0.05)); this.redraw(); this.emit('layer', L); }
    }, { passive: false, capture: true });
  }

  /* ---------- export ---------- */
  async _renderStill(size = 2048, opts = {}) {
    const r = this.renderer, oldPR = r.getPixelRatio(), w = this.container.clientWidth, h = this.container.clientHeight;
    this._exporting = true; this.redraw();
    const aspect = opts.square ? 1 : w / h;
    const W = Math.round(aspect >= 1 ? size : size * aspect), H = Math.round(aspect >= 1 ? size / aspect : size);
    r.setPixelRatio(1); r.setSize(W, H, false); this.camera.aspect = W / H; this.camera.updateProjectionMatrix();
    r.render(this.scene, this.camera);
    const out = document.createElement('canvas'); out.width = W; out.height = H; const x = out.getContext('2d');
    if (opts.background !== false && this.bg.type !== 'transparent') {
      if (this.bg.type === 'gradient') { const g = x.createRadialGradient(W / 2, H * 0.3, 0, W / 2, H * 0.3, Math.max(W, H)); g.addColorStop(0, this.bg.color); g.addColorStop(1, this.bg.color2 || '#888'); x.fillStyle = g; }
      else x.fillStyle = this.bg.color;
      x.fillRect(0, 0, W, H);
    }
    x.drawImage(r.domElement, 0, 0);
    if (this.watermark && !opts.clean) this._stampWatermark(x, W, H);
    r.setPixelRatio(oldPR); this._exporting = false; this.resize(); this.redraw();
    return out;
  }
  /** Grey diagonal « VETHYPRO » watermark (non-Pro exports). */
  _stampWatermark(x, W, H) {
    const t = this.opts.watermarkText || 'VETHYPRO', M = Math.max(W, H), fs = Math.max(14, Math.round(M / 22));
    x.save(); x.font = `800 ${fs}px "Jost", "Helvetica Neue", Arial, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.translate(W / 2, H / 2); x.rotate(-0.42);
    const sx = x.measureText(t).width + fs * 2.2, sy = fs * 3.4, n = Math.ceil(M / sy) + 2, m = Math.ceil(M / sx) + 2;
    for (let j = -n; j <= n; j++) for (let i = -m; i <= m; i++) {
      const px = i * sx + (j % 2 ? sx / 2 : 0), py = j * sy;
      x.globalAlpha = 0.34; x.fillStyle = '#ffffff'; x.fillText(t, px + 1, py + 1);
      x.globalAlpha = 0.30; x.fillStyle = '#7d8590'; x.fillText(t, px, py);
    }
    x.restore();
  }
  _paintWmEl() {
    const e = this._wmEl; if (!e) return;
    const on = this.watermark && this.wmView; e.style.display = on ? '' : 'none'; if (!on) return;
    const t = String(this.opts.watermarkText || 'VETHYPRO').replace(/[<&>"]/g, '');
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='300' height='170'><g transform='rotate(-24 150 85)' font-family='Jost,Arial,sans-serif' font-weight='800' font-size='30' text-anchor='middle' letter-spacing='3'><text x='151' y='96' fill='%23ffffff' fill-opacity='.30'>${t}</text><text x='150' y='95' fill='%237d8590' fill-opacity='.30'>${t}</text></g></svg>`;
    e.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:2;background-image:url("data:image/svg+xml;utf8,${svg.replace(/#/g, '%23').replace(/"/g, "'")}");background-size:300px 170px`;
  }
  /** Turn the watermark on/off (Pro licence activated in the session). */
  setWatermark(on, view = this.wmView, text) { this.watermark = !!on; this.wmView = !!view; if (text) this.opts.watermarkText = text; this._paintWmEl(); this.redraw(); }
  async exportMockup(size = 2048, opts = {}) { const c = await this._renderStill(size, opts); return new Promise((r) => c.toBlob(r, 'image/png')); }
  async exportColorSet(colors, size = 1400) {
    const keep = this.color, files = [];
    for (const c of colors) { this.setColor(c.hex); await new Promise((r) => requestAnimationFrame(r)); const cv = await this._renderStill(size); files.push({ name: `${this.garmentId}-${c.name.replace(/\W+/g, '-').toLowerCase()}.png`, blob: await new Promise((r) => cv.toBlob(r, 'image/png')) }); }
    this.setColor(keep); return makeZip(files);
  }
  async exportPrintFile(side, dpiWanted = 300, opts = {}) {
    const A = this.area(side);
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const maxPx = isIOS ? 16.7e6 : 64e6;
    const dpi = Math.min(dpiWanted, Math.floor(Math.sqrt(maxPx / (A.wIn * A.hIn))));
    const c = document.createElement('canvas'); c.width = Math.round(A.wIn * dpi); c.height = Math.round(A.hIn * dpi);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    for (const L of this.layers) if (L.side === side) this._drawLayer(x, L, 0, 0, dpi);
    if (this.watermark && !opts.clean) this._stampWatermark(x, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return { blob: await pngWithDpi(blob, dpi), dpi, w: c.width, h: c.height };
  }
  setMarking(side, mode) { this.marking[side] = mode === 'embroidery' ? 'embroidery' : 'print'; this.redraw(); this.emit('marking', { side, mode: this.marking[side] }); }
  /** Face artwork rendered at embroidery resolution (px per mm). */
  faceCanvas(side, pxPerMm = EMB_RES) {
    const A = this.area(side); const ppi = pxPerMm * 25.4;
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(A.wIn * ppi)); c.height = Math.max(1, Math.round(A.hIn * ppi));
    const x = c.getContext('2d', { willReadFrequently: true });
    for (const L of this.layers) if (L.side === side) this._drawLayer(x, L, 0, 0, ppi);
    return c;
  }
  digitizeSide(side) { return digitize(this.faceCanvas(side), EMB_RES); }
  async recordTurntable(seconds = 6, onProgress) {
    const el = this.renderer.domElement;
    const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!mime) throw new Error('Enregistrement vidéo non pris en charge par ce navigateur.');
    this._exporting = true; this.redraw();
    // Every frame is copied into a 2D canvas (background + 3D + watermark): the recorded file carries the watermark for non-Pro users.
    const cv = document.createElement('canvas'); cv.width = el.width - (el.width % 2); cv.height = el.height - (el.height % 2);
    const cx = cv.getContext('2d'); const bgFill = this.bg.type === 'transparent' ? '#ffffff' : this.bg.color;
    const paint = () => { cx.fillStyle = bgFill; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(el, 0, 0, cv.width, cv.height); if (this.watermark) this._stampWatermark(cx, cv.width, cv.height); };
    paint();
    const stream = cv.captureStream(30); const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
    const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const startRot = this.pivot.rotation.y, wasAuto = this.autoRotate; this.autoRotate = false;
    const bgWas = this.renderer.getClearAlpha();
    const bgc = this.bg.type === 'transparent' ? '#ffffff' : this.bg.color; this.renderer.setClearColor(bgc, 1);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(200); const t0 = performance.now();
    await new Promise((res) => { const step = () => { const k = (performance.now() - t0) / (seconds * 1000); this.pivot.rotation.y = startRot + Math.min(k, 1) * Math.PI * 2; this.renderer.render(this.scene, this.camera); paint(); onProgress && onProgress(Math.min(k, 1)); if (k < 1) requestAnimationFrame(step); else res(); }; step(); });
    rec.stop(); await done;
    this.pivot.rotation.y = startRot; this.autoRotate = wasAuto; this.renderer.setClearColor(0x000000, bgWas); this._exporting = false; this.redraw();
    return { blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.includes('mp4') ? 'mp4' : 'webm' };
  }
  async thumbnail() { const c = await this._renderStill(420, { square: true }); return c.toDataURL('image/jpeg', 0.8); }

  /* ---------- project (de)serialisation ---------- */
  serialize() { return { v: 1, garment: this.garmentId, color: this.color, material: this.material, bg: this.bg, marking: { ...this.marking }, trims: { ...this.trims }, layers: JSON.parse(JSON.stringify(this.layers)) }; }
  async load(p) {
    this.layers = p.layers || []; this.bitmaps.clear(); this.selected = null;
    this.color = p.color || this.color; this.material = p.material || 'jersey';
    this.marking = { front: 'print', back: 'print', left: 'print', right: 'print', ...(p.marking || {}) }; this.trims = { ...(p.trims || {}) };
    await this._ensureBitmaps();
    await this.setGarment(p.garment || 'tee_h');
    if (p.bg) this.setBackground(p.bg);
    this.undoStack = []; this.redoStack = []; this.emit('layers'); this.emit('history');
  }
  reset() { this.layers = []; this.bitmaps.clear(); this.selected = null; this.marking = { front: 'print', back: 'print', left: 'print', right: 'print' }; this.trims = {}; if (this.g && this.g.setTrims) this.g.setTrims({}); this.undoStack = []; this.redoStack = []; this.redraw(); this.emit('layers'); this.emit('history'); }
}
