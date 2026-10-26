// Uniform Studio 3D — embroidery: photo detection, stitch generation (satin / tatami fill),
// stitch count for pricing and Tajima DST export. Units: millimetres, Y down.

const ROW = 0.4;        // row spacing (density) in mm
const SATIN_MAX = 7;    // a run up to 7 mm is sewn as one satin stitch
const FILL_LEN = 3.5;   // tatami stitch length for wider runs
const MIN_RUN = 0.5;    // ignore slivers thinner than this
const MAX_STITCH = 12;  // DST limit is 12.1 mm per record
const RES = 4;          // analysis resolution: px per mm

/* ---------- photo / gradient detection ---------- */
// Returns { photo, colors, opaque } for an image or canvas. A logo with flat colours
// needs few colours to cover 90 % of its pixels; a photo or a gradient needs many.
export function analyzeImage(img) {
  const W0 = img.width || img.naturalWidth, H0 = img.height || img.naturalHeight;
  const k = Math.min(1, 180 / Math.max(W0, H0));
  const w = Math.max(1, Math.round(W0 * k)), h = Math.max(1, Math.round(H0 * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const hist = new Map(); let n = 0, transparent = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) { transparent++; continue; }
    const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    hist.set(key, (hist.get(key) || 0) + 1); n++;
  }
  if (!n) return { photo: false, colors: 0, opaque: false };
  const counts = [...hist.values()].sort((a, b) => b - a);
  let acc = 0, need = 0;
  for (const v of counts) { acc += v; need++; if (acc >= n * 0.9) break; }
  return { photo: need > 28, colors: need, opaque: transparent < (w * h) * 0.02 };
}

/* ---------- colour quantisation ---------- */
function palette(data, maxColors = 9) {
  const hist = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    hist.set(key, (hist.get(key) || 0) + 1);
  }
  const tot = [...hist.values()].reduce((a, b) => a + b, 0);
  const cand = [...hist.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ r: ((k >> 8) & 15) * 17, g: ((k >> 4) & 15) * 17, b: (k & 15) * 17, v }));
  const out = [];
  for (const c of cand) {
    if (c.v < tot * 0.004) break;
    if (out.some((o) => (o.r - c.r) ** 2 + (o.g - c.g) ** 2 + (o.b - c.b) ** 2 < 48 * 48)) continue;
    out.push(c); if (out.length >= maxColors) break;
  }
  return out;
}

/* ---------- stitch generation ---------- */
// canvas: the face artwork (transparent background) drawn at `pxPerMm`.
// Returns { blocks:[{ color:'#rrggbb', pts:[[x,y,flag]...] }], stitches, widthMm, heightMm }
// flag: 0 = stitch, 1 = jump.
export function digitize(canvas, pxPerMm = RES) {
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, W, H).data;
  const pal = palette(data);
  if (!pal.length) return { blocks: [], stitches: 0, widthMm: 0, heightMm: 0, colors: 0 };
  // label map
  const lab = new Uint8Array(W * H);
  for (let p = 0, i = 0; p < W * H; p++, i += 4) {
    if (data[i + 3] < 128) continue;
    let best = 0, bd = 1e9;
    for (let j = 0; j < pal.length; j++) { const c = pal[j]; const dd = (c.r - data[i]) ** 2 + (c.g - data[i + 1]) ** 2 + (c.b - data[i + 2]) ** 2; if (dd < bd) { bd = dd; best = j; } }
    lab[p] = best + 1;
  }
  const mm = (px) => px / pxPerMm;
  const rowsN = Math.floor(mm(H) / ROW);
  const blocks = [];
  let stitches = 0, minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('');
  for (let ci = 0; ci < pal.length; ci++) {
    const L = ci + 1;
    // runs per row
    const rows = [];
    for (let r = 0; r < rowsN; r++) {
      const yMm = (r + 0.5) * ROW, py = Math.min(H - 1, Math.floor(yMm * pxPerMm));
      const runs = []; let s = -1;
      for (let px = 0; px <= W; px++) {
        const on = px < W && lab[py * W + px] === L;
        if (on && s < 0) s = px;
        else if (!on && s >= 0) { if (mm(px - s) >= MIN_RUN) runs.push({ a: mm(s), b: mm(px), y: yMm, used: false }); s = -1; }
      }
      rows.push(runs);
    }
    // chains: follow overlapping runs down the rows (one letter stem / one shape at a time)
    const pts = [];
    for (let r = 0; r < rowsN; r++) {
      for (const run of rows[r]) {
        if (run.used) continue;
        const chain = [run]; run.used = true;
        let cur = run, rr = r + 1;
        while (rr < rowsN) {
          const nx = rows[rr].find((q) => !q.used && q.a < cur.b && q.b > cur.a);
          if (!nx) break;
          nx.used = true; chain.push(nx); cur = nx; rr++;
        }
        if (chain.length < 2 && chain[0].b - chain[0].a < 1.2) continue; // dust
        // underlay: walk down the centres (every 4th row), then fill back up
        const und = [];
        for (let i = 0; i < chain.length; i += 4) und.push([(chain[i].a + chain[i].b) / 2, chain[i].y]);
        const last = chain[chain.length - 1]; und.push([(last.a + last.b) / 2, last.y]);
        const fill = [];
        for (let i = chain.length - 1, k = 0; i >= 0; i--, k++) {
          const q = chain[i]; const ltr = k % 2 === 0;
          const xa = ltr ? q.a : q.b, xb = ltr ? q.b : q.a, len = q.b - q.a;
          fill.push([xa, q.y]);
          if (len > SATIN_MAX) {
            const n = Math.ceil(len / FILL_LEN), step = (xb - xa) / n, ph = ((i % 3) / 3) * step;
            for (let j = 1; j < n; j++) fill.push([xa + j * step + ph * (j < n - 1 ? 1 : 0), q.y]);
          }
          fill.push([xb, q.y]);
        }
        // travel to the chain start
        const start = und[0];
        if (pts.length) {
          const p = pts[pts.length - 1];
          const dd = Math.hypot(start[0] - p[0], start[1] - p[1]);
          pts.push([start[0], start[1], dd > 2.5 ? 1 : 0]);
        } else pts.push([start[0], start[1], 1]);
        let prev = start;
        for (const seg of [und.slice(1), fill]) for (const q of seg) {
          const dd = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
          if (dd < 0.15) continue;
          const parts = Math.ceil(dd / (seg === fill ? MAX_STITCH : 3));
          for (let j = 1; j <= parts; j++) pts.push([prev[0] + ((q[0] - prev[0]) * j) / parts, prev[1] + ((q[1] - prev[1]) * j) / parts, 0]);
          prev = q;
        }
      }
    }
    if (!pts.length) continue;
    for (const p of pts) { if (!p[2]) stitches++; minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    blocks.push({ color: hex(pal[ci]), pts });
  }
  return { blocks, stitches, colors: blocks.length, widthMm: blocks.length ? maxX - minX : 0, heightMm: blocks.length ? maxY - minY : 0, bbox: [minX, minY, maxX, maxY] };
}

/* ---------- text legibility ---------- */
// Height in mm of the inked part of one line of a text bitmap shown `widthMm` wide.
export function textLineHeightMm(bitmap, widthMm, lines = 1) {
  const w = bitmap.width, h = bitmap.height;
  const x = bitmap.getContext ? bitmap.getContext('2d', { willReadFrequently: true }) : null;
  if (!x) return 99;
  const d = x.getImageData(0, 0, w, h).data;
  let top = -1, bot = -1;
  for (let y = 0; y < h && top < 0; y++) for (let i = y * w * 4 + 3; i < (y + 1) * w * 4; i += 4) if (d[i] > 100) { top = y; break; }
  for (let y = h - 1; y >= 0 && bot < 0; y--) for (let i = y * w * 4 + 3; i < (y + 1) * w * 4; i += 4) if (d[i] > 100) { bot = y; break; }
  if (top < 0) return 99;
  return (((bot - top + 1) / Math.max(1, lines)) * widthMm) / w;
}

/* ---------- Tajima DST ---------- */
const bit = (n) => 1 << n;
function rec(dx, dy, kind) {
  // dx, dy in 0.1 mm, |d| <= 121 ; DST Y axis points up
  let x = dx, y = -dy, b0 = 0, b1 = 0, b2 = 0b00000011;
  if (kind === 'jump') b2 |= bit(7);
  if (kind === 'color') b2 |= bit(7) | bit(6);
  if (x > 40) { b2 |= bit(2); x -= 81; } if (x < -40) { b2 |= bit(3); x += 81; }
  if (x > 13) { b1 |= bit(2); x -= 27; } if (x < -13) { b1 |= bit(3); x += 27; }
  if (x > 4) { b0 |= bit(2); x -= 9; } if (x < -4) { b0 |= bit(3); x += 9; }
  if (x > 1) { b1 |= bit(0); x -= 3; } if (x < -1) { b1 |= bit(1); x += 3; }
  if (x > 0) { b0 |= bit(0); x -= 1; } if (x < 0) { b0 |= bit(1); x += 1; }
  if (y > 40) { b2 |= bit(5); y -= 81; } if (y < -40) { b2 |= bit(4); y += 81; }
  if (y > 13) { b1 |= bit(5); y -= 27; } if (y < -13) { b1 |= bit(4); y += 27; }
  if (y > 4) { b0 |= bit(5); y -= 9; } if (y < -4) { b0 |= bit(4); y += 9; }
  if (y > 1) { b1 |= bit(7); y -= 3; } if (y < -1) { b1 |= bit(6); y += 3; }
  if (y > 0) { b0 |= bit(7); y -= 1; } if (y < 0) { b0 |= bit(6); y += 1; }
  return [b0, b1, b2];
}
export function toDST(design, label = 'UNIFORM') {
  const out = [];
  const [x0, y0, x1, y1] = design.bbox || [0, 0, 0, 0];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let px = 0, py = 0, stitches = 0, colors = 0, ext = { px: 0, nx: 0, py: 0, ny: 0 };
  const moveTo = (tx, ty, kind) => {
    // split long moves into several records
    let dx = Math.round(tx) - px, dy = Math.round(ty) - py;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 121));
    for (let i = 1; i <= n; i++) {
      const sx = Math.round((dx * i) / n) - Math.round((dx * (i - 1)) / n), sy = Math.round((dy * i) / n) - Math.round((dy * (i - 1)) / n);
      out.push(...rec(sx, sy, n > 1 || kind === 'jump' ? 'jump' : 'stitch'));
      px += sx; py += sy; if (kind !== 'jump' && n === 1) stitches++;
    }
    ext.px = Math.max(ext.px, px); ext.nx = Math.max(ext.nx, -px); ext.py = Math.max(ext.py, -py); ext.ny = Math.max(ext.ny, py);
  };
  design.blocks.forEach((b, bi) => {
    if (bi > 0) { out.push(...rec(0, 0, 'color')); colors++; }
    b.pts.forEach((p, i) => {
      const tx = (p[0] - cx) * 10, ty = (p[1] - cy) * 10;
      if (p[2]) { moveTo(tx, ty, 'jump'); out.push(...rec(0, 0, 'jump')); }   // two jumps = trim on most machines
      else moveTo(tx, ty, 'stitch');
      void i;
    });
  });
  out.push(0, 0, 0xf3);
  const pad = (v, n) => String(Math.round(v)).padStart(n, ' ');
  let head = `LA:${label.slice(0, 16).padEnd(16, ' ')}\r` + `ST:${pad(stitches, 7)}\r` + `CO:${pad(colors, 3)}\r` +
    `+X:${pad(ext.px, 5)}\r-X:${pad(ext.nx, 5)}\r+Y:${pad(ext.py, 5)}\r-Y:${pad(ext.ny, 5)}\r` +
    'AX:+    0\rAY:+    0\rMX:+    0\rMY:+    0\rPD:******\r\x1a';
  const bytes = new Uint8Array(512 + out.length);
  bytes.fill(0x20, 0, 512);
  for (let i = 0; i < head.length; i++) bytes[i] = head.charCodeAt(i) & 0xff;
  bytes.set(out, 512);
  return bytes;
}

/* ---------- preview of the stitches ---------- */
export function stitchPreview(design, size = 700) {
  const [x0, y0, x1, y1] = design.bbox || [0, 0, 1, 1];
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), k = (size - 40) / Math.max(w, h);
  const c = document.createElement('canvas'); c.width = Math.round(w * k + 40); c.height = Math.round(h * k + 40);
  const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height);
  x.lineWidth = Math.max(0.6, k * 0.32); x.lineCap = 'round';
  for (const b of design.blocks) {
    x.strokeStyle = b.color; x.beginPath(); let on = false;
    for (const p of b.pts) { const X = 20 + (p[0] - x0) * k, Y = 20 + (p[1] - y0) * k; if (p[2] || !on) { x.moveTo(X, Y); on = true; } else x.lineTo(X, Y); }
    x.stroke();
  }
  return c;
}

/* ---------- 3D look: thread sheen over embroidered artwork ---------- */
let threadPat = null;
export function threadOverlay(ctx, canvas, ppi) {
  // ctx already holds the artwork of one face (transparent elsewhere)
  if (!threadPat) {
    const t = document.createElement('canvas'); t.width = t.height = 8; const q = t.getContext('2d');
    q.fillStyle = 'rgba(255,255,255,.20)'; q.fillRect(0, 0, 8, 2); q.fillStyle = 'rgba(0,0,0,.20)'; q.fillRect(0, 4, 8, 2);
    threadPat = t;
  }
  const p = ctx.createPattern(threadPat, 'repeat');
  const m = new DOMMatrix().scaleSelf(Math.max(0.5, ppi / 110)).rotateSelf(-38);
  if (p.setTransform) p.setTransform(m);
  ctx.save(); ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = p; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore();
}
export const EMB_RES = RES;
