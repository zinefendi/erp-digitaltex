// Uniform Studio 3D — fiches techniques (modèle Digital-Tex) dans UN SEUL PDF.
// Une page par produit et par couleur, à la suite, dans l'ordre de la commande.
// Mise en page identique aux fiches envoyées par le site (même modèle, mêmes positions en points PDF).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const W = 841.89, H = 595.276; // A4 paysage
const RGB = (h) => { h = String(h || '#000').replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255); };
const INK = rgb(20 / 255, 30 / 255, 45 / 255), BLUE = rgb(41 / 255, 102 / 255, 157 / 255), MUTE = rgb(110 / 255, 120 / 255, 130 / 255);
const SD = { front: ['devant', 'Devant', 'VUE DEVANT'], back: ['dos', 'Dos', 'VUE DOS'], left: ['manche gauche', 'Manche G.', 'MANCHE GAUCHE'], right: ['manche droite', 'Manche D.', 'MANCHE DROITE'] }; // v3.3
const cm = (v) => String(Math.round((+v || 0) * 10) / 10).replace('.', ',');

// Les polices standard PDF ne couvrent que le jeu Windows-1252 : on remplace le reste.
const WIN = /[^\u0020-\u007e\u00a0-\u00ff\u20ac\u2018\u2019\u201c\u201d\u2022\u2026\u2013\u2014\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u02c6\u02dc\u2030\u2039\u203a\u2122]/g;
const T = (s) => String(s ?? '').replace(/د\.ت/g, 'DT').replace(/[\u202f\u00a0]/g, ' ').replace(/·/g, '·').replace(WIN, '?');

async function dataUrlBytes(u) {
  if (!u) return null;
  if (u instanceof Uint8Array) return u;
  if (u instanceof Blob) return new Uint8Array(await u.arrayBuffer());
  const r = await fetch(u); return new Uint8Array(await r.arrayBuffer());
}
async function embedImage(pdf, src) {
  const b = await dataUrlBytes(src); if (!b || b.length < 8) return null;
  const png = b[0] === 0x89 && b[1] === 0x50;
  try { return png ? await pdf.embedPng(b) : await pdf.embedJpg(b); } catch (e) { return null; }
}
function drawFit(page, img, x, yTop, w, h) {
  if (!img) return;
  const k = Math.min(w / img.width, h / img.height), iw = img.width * k, ih = img.height * k;
  page.drawImage(img, { x: x + (w - iw) / 2, y: H - yTop - h + (h - ih) / 2, width: iw, height: ih });
}
// texte avec coordonnées « depuis le haut » (comme la fiche serveur)
function txt(page, f, s, x, yBase, size, color = INK) { page.drawText(T(s), { x, y: H - yBase, size, font: f, color }); }
function fitText(page, f, s, x, yBase, w, size = 8, min = 5, color = INK) {
  s = T(s); while (size > min && f.widthOfTextAtSize(s, size) > w) size -= 0.5;
  while (s.length > 3 && f.widthOfTextAtSize(s, size) > w) s = s.slice(0, -2) + '.';
  txt(page, f, s, x, yBase, size, color);
}
function center(page, f, s, x, yBase, w, size) {
  s = T(s); while (size > 4.5 && f.widthOfTextAtSize(s, size) > w - 2) size -= 0.5;
  txt(page, f, s, x + (w - f.widthOfTextAtSize(s, size)) / 2, yBase, size);
}
function cellValue(page, f, s, x, y0, w, y1, size = 8.5, lines = 2) {
  s = T(s).trim(); if (!s) return;
  const words = s.split(/\s+/), rows = [''];
  for (const wd of words) {
    const tr = rows[rows.length - 1] ? rows[rows.length - 1] + ' ' + wd : wd;
    if (f.widthOfTextAtSize(tr, size) <= w) rows[rows.length - 1] = tr; else if (rows.length < lines) rows.push(wd); else { rows[rows.length - 1] = tr; break; }
  }
  const lh = size * 1.15; let y = y0 + ((y1 - y0) - lh * rows.length) / 2 + size * 0.85;
  for (let r of rows) { while (r.length > 3 && f.widthOfTextAtSize(r, size) > w) r = r.slice(0, -2) + '.'; txt(page, f, r, x, y, size); y += lh; }
}
const rect = (page, x, yTop, w, h, o) => page.drawRectangle({ x, y: H - yTop - h, width: w, height: h, ...o });
const line = (page, x1, y1, x2, y2, t, c) => page.drawLine({ start: { x: x1, y: H - y1 }, end: { x: x2, y: H - y2 }, thickness: t, color: c });

/**
 * @param {ArrayBuffer} templateBytes  fiche vierge Digital-Tex (PDF)
 * @param {object} order   { number, client, date (jj/mm/aaaa), delivery, printBox: 'flex'|'serigraphie'|'sublimation'|'none' }
 * @param {Array} products [{ article, garment, name, fit, collection, sizes[], comment, tissu, compo, marks{side:{mode,stitches}},
 *                            art{side:{img,wCm,hCm,mode}}, spec{side:{mode,stitches,layers[]}}, colors:[{name,hex,q{size:n},views{front,back}}] }]
 * @returns {Promise<Uint8Array>}
 */
export async function buildSheetsPDF(templateBytes, order, products, onStep = () => {}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(T(`Fiches techniques - commande ${order.number || ''}`)); pdf.setCreator('Uniform Studio 3D'); pdf.setProducer('Uniform Studio 3D');
  const [tpl] = await pdf.embedPdf(templateBytes, [0]);
  const B = await pdf.embedFont(StandardFonts.HelveticaBold), R = await pdf.embedFont(StandardFonts.Helvetica), I = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const pages = products.reduce((n, p) => n + p.colors.length, 0); let pg = 0;

  for (const [pi, P] of products.entries()) {
    const artImgs = {};
    for (const sd of ['front', 'back', 'left', 'right']) if (P.art && P.art[sd] && P.art[sd].img) artImgs[sd] = await embedImage(pdf, P.art[sd].img);
    for (const C of P.colors) {
      pg++; onStep(`Fiche ${pg}/${pages} : ${P.garment} · ${C.name}`);
      const page = pdf.addPage([W, H]);
      page.drawPage(tpl, { x: 0, y: 0, width: W, height: H });
      const of = `${order.number || 'CMD'}-${pi + 1}`;

      /* en-tête */
      cellValue(page, B, order.client || '', 22, 23, 93, 49, 8);
      cellValue(page, B, P.name || P.garment, 121, 23, 94, 55, 8.5);
      cellValue(page, B, P.staff || order.service || '', 221, 23, 94, 55, 8.5); // v3.2 : staff du produit (équipe du client)
      cellValue(page, B, `${String(P.article || '').toUpperCase()} · Réf. ${of}`, 321, 23, 94, 55, 8);
      cellValue(page, B, P.fit || P.garment, 421, 23, 94, 55, 8);
      cellValue(page, B, P.collection || P.garment, 521, 23, 94, 55, 8);
      rect(page, 623, 31, 15, 15, { color: RGB(C.hex), borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.6 });
      cellValue(page, B, C.name, 642, 23, 73, 49, 8);
      txt(page, R, String(C.hex).toUpperCase(), 642, 53, 6.5);

      /* colonne droite */
      cellValue(page, B, P.tissu || '-', 724, 66, 92, 112, 8, 3);
      cellValue(page, B, P.compo || '-', 724, 124, 92, 170, 8, 3);
      cellValue(page, B, order.date || '', 724, 182, 92, 228, 10);
      cellValue(page, B, order.delivery || 'À confirmer', 724, 242, 92, 286, 8, 2);
      center(page, B, of, 724, 321, 92, 11.5);
      if (order.clientPO) fitText(page, B, 'BC client : ' + order.clientPO, 726, 341, 88, 7.5, 5, BLUE);

      /* fournitures */
      const f = [];
      const sn = (sd) => (P.sideNames === 'cotes' ? { left: 'côté gauche', right: 'côté droit' }[sd] : null) || (SD[sd] || [sd])[0];
      for (const [sd, m] of Object.entries(P.marks || {})) { const face = sn(sd); f.push(m.mode === 'embroidery' ? `Broderie ${face} : fichier DST` : `Impression ${face} : PNG 300 DPI`); }
      if (!f.length) f.push('Produit uni, sans marquage');
      for (const t of P.trims || []) f.push(`${t.label} : ${t.name} (${String(t.hex).toUpperCase()})`); // v3.3 : col / poignets
      let y = 96; for (const l of f) { txt(page, R, '• ' + l, 26, y, 7.2); y += 10; }
      if (P.comment) {
        txt(page, B, 'Remarque :', 24, y + 2, 7);
        const words = T(P.comment).slice(0, 300).split(/\s+/); let row = '', yy = y + 12;
        for (const wd of words) { const tr = row ? row + ' ' + wd : wd; if (R.widthOfTextAtSize(tr, 7) > 150) { txt(page, R, row, 24, yy, 7); yy += 8.2; row = wd; if (yy > 180) break; } else row = tr; }
        if (row && yy <= 180) txt(page, R, row, 24, yy, 7);
      }

      /* vues devant / dos + cotes */
      const hasB = !!(C.views && C.views.back);
      const sl = ['left', 'right'].filter((sd) => C.views && C.views[sd]); // v3.3 : vues des manches marquées
      const cols = sl.length ? (hasB ? [['front', 190, 182], ['back', 374, 182]] : [['front', 220, 250]]) : hasB ? [['front', 190, 260], ['back', 455, 260]] : [['front', 300, 320]];
      const sx = sl.length ? (hasB ? 558 : 490) : 0, sw = sl.length ? 715 - sx : 0, sh = sl.length > 1 ? 92 : 190;
      for (const [k, sd] of sl.entries()) {
        const y0 = 70 + k * (sh + 30);
        txt(page, B, P.sideNames === 'cotes' ? (sd === 'left' ? 'CÔTÉ GAUCHE' : 'CÔTÉ DROIT') : SD[sd][2], sx + 4, y0, 7.5, BLUE);
        drawFit(page, await embedImage(pdf, C.views[sd]), sx, y0 + 3, sw, sh);
        const S = P.spec && P.spec[sd];
        if (S && S.layers && S.layers.length) {
          const L0 = S.layers[0], one = S.layers.length === 1 && P.art && P.art[sd] && P.art[sd].wCm, L = one ? { ...L0, w: P.art[sd].wCm, h: P.art[sd].hCm } : L0;
          fitText(page, B, `${S.mode === 'embroidery' ? 'Broderie' : 'Impression'}${S.stitches ? ' · env. ' + S.stitches.toLocaleString('fr-FR') + ' pts' : ''} · ${cm(L.w)} × ${cm(L.h)} cm`, sx + 4, y0 + sh + 12, sw - 8, 6.6, 5);
          fitText(page, R, `${L.type === 'text' ? '« ' + L.label + ' »' : L.label} · haut à ${cm(Math.max(0, L.top))} cm du haut de la zone${S.layers.length > 1 ? ' · ' + S.layers.length + ' éléments' : ''}`, sx + 4, y0 + sh + 21, sw - 8, 6.2, 4.5);
        }
      }
      for (const [sd, bx, bw] of cols) {
        txt(page, B, sd === 'front' ? 'VUE DEVANT' : 'VUE DOS', bx + 4, 70, 8, BLUE);
        drawFit(page, await embedImage(pdf, C.views && C.views[sd]), bx, 74, bw, 214);
        const S = P.spec && P.spec[sd]; let yy = 300;
        if (S && S.layers && S.layers.length) {
          txt(page, B, `${S.mode === 'embroidery' ? 'Broderie' : 'Impression'} ${SD[sd][0]}${S.stitches ? ' · env. ' + S.stitches.toLocaleString('fr-FR') + ' points' : ''}`, bx + 4, yy, 7.4);
          const one = S.layers.length === 1 && P.art && P.art[sd] && P.art[sd].wCm;
          for (const L0 of S.layers.slice(0, 4)) {
            const L = one ? { ...L0, w: P.art[sd].wCm, h: P.art[sd].hCm } : L0; yy += 9.5;
            const pos = Math.abs(L.dx) < 0.3 ? 'centré' : L.dx < 0 ? `${cm(-L.dx)} cm à gauche du centre` : `${cm(L.dx)} cm à droite du centre`;
            const lab = L.type === 'text' ? `« ${L.label} »${L.font ? ' (' + L.font + ')' : ''}` : L.label;
            fitText(page, R, `${lab} : ${cm(L.w)} × ${cm(L.h)} cm · ${pos} · haut à ${cm(Math.max(0, L.top))} cm du haut de la zone${L.rot ? ' · rotation ' + L.rot + '°' : ''}`, bx + 4, yy, bw - 8, 6.8, 5);
          }
        } else txt(page, I, 'Aucun marquage sur cette face', bx + 4, yy, 7, MUTE);
      }

      /* quantités par taille */
      const ordered = Object.keys(C.q);
      let sizes = [...new Set([...(P.sizes || []).map(String), ...ordered])]; if (sizes.length > 12) sizes = ordered;
      const x0 = 140, x1 = 401, n = Math.max(1, sizes.length), cw = Math.min((x1 - x0 - 47) / 9, (x1 - x0 - 47) / n);
      rect(page, x0 - 0.6, 352.4, x1 - x0 + 1.8, 38.6, { color: rgb(1, 1, 1) });
      let x = x0, tot = 0;
      for (const z of sizes) {
        const q = +C.q[z] || 0; tot += q;
        rect(page, x, 353, cw, 18.5, { borderColor: rgb(0, 0, 0), borderWidth: 0.9 }); rect(page, x, 371.5, cw, 18.5, { borderColor: rgb(0, 0, 0), borderWidth: 0.9 });
        center(page, B, z, x, 365.5, cw, 7.5); if (q) center(page, B, String(q), x, 384.5, cw, 10); x += cw;
      }
      rect(page, x, 353, x1 - x, 18.5, { borderColor: rgb(0, 0, 0), borderWidth: 0.9 }); rect(page, x, 371.5, x1 - x, 18.5, { borderColor: rgb(0, 0, 0), borderWidth: 0.9 });
      center(page, B, 'TOTAL', x, 365.5, x1 - x, 7.5); center(page, B, String(tot), x, 384.5, x1 - x, 11);

      /* cases de marquage */
      const BOX = { serigraphie: 364, flex: 380, sublimation: 396, broderie: 414 }, on = new Set();
      for (const m of Object.values(P.marks || {})) on.add(m.mode === 'embroidery' ? 'broderie' : (order.printBox || 'flex'));
      on.delete('none');
      for (const k of on) { const yb = BOX[k]; if (yb === undefined) continue; line(page, 429.2, yb + 6.3, 432.3, yb + 9.6, 1.6, rgb(0.12, 0.12, 0.12)); line(page, 432.3, yb + 9.6, 437.6, yb + 2.2, 1.6, rgb(0.12, 0.12, 0.12)); }

      /* logos */
      const sides = ['front', 'back', 'left', 'right'].filter((sd) => P.marks && P.marks[sd]);
      if (sides.length) {
        let ax = 612; const w1 = 203 / sides.length;
        for (const sd of sides) {
          rect(page, ax + 3, 355, w1 - 6, 76, { color: rgb(243 / 255, 245 / 255, 247 / 255) });
          drawFit(page, artImgs[sd], ax + 7, 358, w1 - 14, 70);
          const a = (P.art && P.art[sd]) || {};
          const nm = P.sideNames === 'cotes' && SD[sd] && sd.length > 4 ? (sd === 'left' ? 'Côté G.' : 'Côté D.') : (SD[sd] || [sd, sd])[1];
          center(page, B, `${nm}${a.wCm ? ' · ' + cm(a.wCm) + ' × ' + cm(a.hCm) + ' cm' : ''}`, ax, 441, w1, 7);
          center(page, R, P.marks[sd].mode === 'embroidery' ? 'Broderie' : 'Impression', ax, 450, w1, 6);
          ax += w1;
        }
      } else txt(page, I, 'Produit uni, sans marquage', 620, 400, 8);

      if (order.advance) {
        const s = `Avance reçue : ${order.advance.paid} · Total commande : ${order.advance.total} · Reste à payer : ${order.advance.rest}`;
        fitText(page, B, s, 24, 590, 400, 6.8, 5, BLUE);
      }
      txt(page, R, `Commande ${order.number || ''}${order.clientPO ? ' (BC ' + order.clientPO + ')' : ''} · produit ${pi + 1}/${products.length} · ${P.garment} · ${C.name} · page ${pg}/${pages} · Uniform Studio 3D`, 430, 590, 6.5, MUTE);
    }
  }
  onStep('Enregistrement du PDF…');
  return pdf.save({ useObjectStreams: true });
}
