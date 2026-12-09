'use strict';
// Lot 0.18.0 — FICHE TECHNIQUE UNIQUE, A4 paysage (format validé par l'utilisateur le 27/10/2026).
// Un seul gabarit ; trois déclinaisons selon la position du document (codification VC / FC / FF) :
//   VC  Proposition client   : prix unitaire net HT, AUCUNE quantité, ni QR ni code-barres, « Bon pour accord client ».
//   FC  Fiche commerciale    : quantités + codes par taille, PU net + montant, QR fiche (QR OF après lancement).
//   FF  Fiche de fabrication : quantités + codes par taille, AUCUN prix (le générateur ne reçoit pas les prix), QR OF si lancé.
// Code document : [VC|FC|FF]-[référence]-[couleur 3 lettres]-v[n]. Une page par produit × couleur.
// Aucune donnée inventée : un champ inconnu s'imprime « — ».
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const E = require('./etiquetage');

const POLICE = path.join(__dirname, '..', 'assets', 'DejaVuSans.ttf');
const POLICE_G = path.join(__dirname, '..', 'assets', 'DejaVuSans-Bold.ttf');
const URL_BASE = process.env.ERP_URL_PUBLIQUE || 'https://app.vethypro.com';
const MM = 72 / 25.4;
const W = 297 * MM, H = 210 * MM;
const hex = (h) => { const n = parseInt(h.slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const C = {
  encre: hex('#161a21'), mut: hex('#6b7380'), lb: hex('#858d99'), filet: hex('#cfd5de'), cadre: hex('#2a2f38'), doux: hex('#f3f5f8'),
  rouge: hex('#b7202e'), marine: hex('#22304a'), blanc: rgb(1, 1, 1), gris: hex('#9aa2ad'), hachure: hex('#e9ecf0'),
};
const TYPES = {
  VC: { nom: 'PROPOSITION CLIENT', en: 'CLIENT PROPOSAL', c: hex('#1f5fae'), t: hex('#e9f1fb') },
  FC: { nom: 'FICHE COMMERCIALE', en: 'SALES SHEET', c: hex('#b06d12'), t: hex('#fdf3e4') },
  FF: { nom: 'FICHE DE FABRICATION', en: 'PRODUCTION SHEET', c: hex('#237a4b'), t: hex('#e7f4ec') },
};
const FACES = [['front', 'DEVANT', 'FRONT'], ['back', 'DOS', 'BACK'], ['left', 'CÔTÉ GAUCHE', 'LEFT'], ['right', 'CÔTÉ DROIT', 'RIGHT']];
const TECH = [['serigraphie', 'SÉRIGRAPHIE / SCREEN PRINTING'], ['flex', 'FLEX / FLEX PRINTING'], ['sublimation', 'SUBLIMATION'], ['broderie', 'BRODERIE / EMBROIDERY']];
const TAILLES_STD = ['XXS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'];
const SEXES = { B: 'Bébé', E: 'Enfant', F: 'Femme', H: 'Homme', U: 'Unisexe' };
const fr = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const tiret = (v) => { const s = String(v ?? '').trim(); return s || '—'; };

/** Code couleur 3 lettres, stable (« Bleu marine » → BLE ; « » → UNI). */
function codeCouleur(nom) {
  const s = String(nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (s.slice(0, 3) || 'UNI').padEnd(3, 'X');
}
const codeDocument = (type, reference, couleur, version) => `${type}-${reference}-${codeCouleur(couleur)}-v${version || 1}`;

/** Technique d'une face d'après la saisie du Studio (mode print/embroidery + précision éventuelle). */
function techniqueFace(m) {
  if (!m) return null;
  const t = String(m.technique || m.procede || '').toLowerCase();
  if (/flex/.test(t)) return 'flex';
  if (/subli/.test(t)) return 'sublimation';
  if (/brod|embro/.test(t) || m.mode === 'embroidery') return 'broderie';
  return 'serigraphie';
}

async function polices(doc) {
  doc.registerFontkit(fontkit);
  return { r: await doc.embedFont(fs.readFileSync(POLICE), { subset: true }), g: await doc.embedFont(fs.readFileSync(POLICE_G), { subset: true }) };
}
async function image(doc, url) {
  if (!url || typeof url !== 'string' || !/^data:image\/(png|jpe?g);base64,/.test(url)) return null;
  try { const b = Buffer.from(url.split(',')[1], 'base64'); return /png/.test(url.slice(0, 20)) ? await doc.embedPng(b) : await doc.embedJpg(b); } catch (_) { return null; }
}

/* ------------------------------------------------------------------ primitives (repère : mm, origine en HAUT à gauche) */
function outils(page, P) {
  const Y = (y) => H - y * MM;
  const o = {
    rect(x, y, w, h, { fond, bord, ep = 0.26, ray } = {}) {
      page.drawRectangle({ x: x * MM, y: Y(y + h), width: w * MM, height: h * MM, color: fond, borderColor: bord, borderWidth: bord ? ep * MM : 0 });
    },
    ligne(x1, y1, x2, y2, coul = C.filet, ep = 0.2) { page.drawLine({ start: { x: x1 * MM, y: Y(y1) }, end: { x: x2 * MM, y: Y(y2) }, thickness: ep * MM, color: coul }); },
    largeur(t, taille, gras) { return (gras ? P.g : P.r).widthOfTextAtSize(String(t), taille) / MM; },
    /** texte : y = ligne de base (mm depuis le haut) ; ajuste en coupant avec « … » si max (mm) donné */
    texte(t, x, y, taille, { gras, coul = C.encre, max, align = 'g', esp = 0 } = {}) {
      let s = String(t ?? '');
      const f = gras ? P.g : P.r;
      const larg = (u) => f.widthOfTextAtSize(u, taille) / MM + esp * Math.max(0, u.length - 1) * taille / MM / 72 * 25.4 * 0;
      if (max) while (s.length > 1 && larg(s) > max) s = s.slice(0, -2) + '…';
      let xx = x;
      if (align === 'c') xx = x - larg(s) / 2; else if (align === 'd') xx = x - larg(s);
      page.drawText(s, { x: xx * MM, y: Y(y), size: taille, font: f, color: coul, ...(esp ? { characterSpacing: esp } : {}) });
      return larg(s);
    },
    libelle(t, x, y, max) { o.texte(String(t).toUpperCase(), x, y, 4.9, { gras: true, coul: C.lb, max }); },
    titreZone(t, x, y) { o.rect(x, y - 1.55, 1.6, 1.6, { fond: C.rouge }); o.texte(String(t).toUpperCase(), x + 2.6, y, 5.6, { gras: true, coul: hex('#525a66') }); },
    panneau(x, y, w, h) { o.rect(x, y, w, h, { fond: C.blanc, bord: C.cadre, ep: 0.26 }); },
    hachures(x, y, w, h) {
      o.rect(x, y, w, h, { fond: hex('#fafbfc') });
      for (let k = -h; k < w; k += 2.8) {
        const x1 = Math.max(x, x + k), y1 = x + k < x ? y + (x - (x + k)) : y;
        const x2 = Math.min(x + w, x + k + h), y2 = x + k + h > x + w ? y + h - (x + k + h - (x + w)) : y + h;
        o.ligne(x1, y1, x2, y2, C.hachure, 0.5);
      }
    },
    pastille(t, cx, cy) {
      const lw = o.largeur(t, 5.6, true) + 5.2;
      o.rect(cx - lw / 2, cy - 2.4, lw, 4.8, { fond: C.blanc, bord: hex('#c4cad3'), ep: 0.25 });
      o.texte(t, cx, cy + 0.95, 5.6, { gras: true, coul: C.mut, align: 'c' });
    },
    image(img, x, y, w, h) {
      const s = Math.min((w * MM) / img.width, (h * MM) / img.height);
      const ww = img.width * s, hh = img.height * s;
      page.drawImage(img, { x: x * MM + (w * MM - ww) / 2, y: Y(y + h) + (h * MM - hh) / 2, width: ww, height: hh });
    },
    qr(texte, x, y, taille) {
      const m = E.matriceQR(texte), n = m.length, c = taille / (n + 2);
      o.rect(x, y, taille, taille, { fond: C.blanc });
      for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (m[r][k]) o.rect(x + (k + 1) * c, y + (r + 1) * c, c + 0.02, c + 0.02, { fond: C.encre });
    },
    barres(type, code, x, y, w, h) {
      let mods; try { mods = E.modulesCode(type, code); } catch (_) { return false; }
      const u = w / mods.length;
      let i = 0;
      while (i < mods.length) { if (mods[i] === '1') { let j = i; while (j < mods.length && mods[j] === '1') j++; o.rect(x + i * u, y, (j - i) * u, h, { fond: C.encre }); i = j; } else i++; }
      return true;
    },
  };
  return o;
}

/* ------------------------------------------------------------------ une page */
/**
 * @param d  { type:'VC'|'FC'|'FF', societe:{nom,web,telephone,logo}, client, bc_client, commande, of_numero, of_statut,
 *            date_creation, livraison, valide:{par,le}|null, accord:{le,mode}|null, statut_txt }
 * @param l  ligne produit : { fiche_id, version, reference, designation, collection, sexe, taillant, staff, couleur,
 *            couleur_hex, vues:{front,back,left,right}, marquages:{side:{mode,layers}}, logo, detail:[{couleur,taille,qte}],
 *            codes:{taille:{code,type}}, tissu:{nom, composition}, pu_net (VC/FC), devise }
 */
async function dessinerPage(doc, P, d, l) {
  const T = TYPES[d.type];
  const page = doc.addPage([W, H]);
  const o = outils(page, P);
  const code = codeDocument(d.type, l.reference, l.couleur, l.version);
  const X0 = 6.5, X1 = 297 - 6.5, LARG = X1 - X0;

  // liseré gauche
  o.rect(0, 0, 2.2, 210, { fond: T.c });
  // bandeau de position
  let y = 4.2;
  o.rect(X0, y, LARG, 5.2, { fond: T.c });
  o.texte(T.nom, X0 + 3, y + 3.75, 8, { gras: true, coul: C.blanc, esp: 1.9 });
  o.texte(T.en, X1 - 3, y + 3.6, 5.8, { gras: true, coul: C.blanc, align: 'd', esp: 1.6 });
  y += 5.2 + 1.5;

  // en-tête : société / titre / code document
  const hH = 13;
  const logo = await image(doc, d.societe?.logo);
  if (logo) o.image(logo, X0, y + 1.2, 10.5, 10.5);
  else { o.rect(X0, y + 1.2, 10.5, 10.5, { fond: C.rouge }); o.texte('DT', X0 + 5.25, y + 8.3, 11, { gras: true, coul: C.blanc, align: 'c' }); }
  o.texte(tiret(d.societe?.nom || 'DIGITAL-TEX S.A.'), X0 + 12.7, y + 5.2, 9.2, { gras: true, max: 80 });
  o.texte('Création, impression numérique sur textile', X0 + 12.7, y + 8.4, 5.2, { coul: C.mut });
  o.texte([d.societe?.web, d.societe?.telephone ? 'Phone : ' + d.societe.telephone : ''].filter(Boolean).join(' · ') || '—', X0 + 12.7, y + 10.9, 5.2, { coul: C.mut, max: 85 });
  o.texte('FICHE TECHNIQUE', 148.5, y + 6.2, 14, { gras: true, align: 'c', esp: 2.4 });
  o.texte('TECHNICAL SHEET', 148.5, y + 9.6, 5.6, { gras: true, coul: C.mut, align: 'c', esp: 2.1 });
  const ch = 11, cx = X1 - 66;
  o.rect(cx, y + 1, ch, ch, { fond: T.t, bord: T.c, ep: 0.4 });
  o.texte(d.type, cx + ch / 2, y + 8.6, 11, { gras: true, coul: T.c, align: 'c' });
  o.libelle('Code document', cx + 13.2, y + 3.4);
  o.texte(code, cx + 13.2, y + 7.6, 9.4, { gras: true, max: 52 });
  const sub = d.type === 'FF' && d.of_numero ? `Fiche v${l.version} · OF ${d.of_numero}` : d.type === 'VC' ? `Fiche v${l.version}${d.indice ? ' · Visuel V' + d.indice : ''}` : `Fiche v${l.version} · ${d.commande || 'Commande en cours'}`;
  o.texte(`${sub} · Page ${l.page}/${l.pages}`, cx + 13.2, y + 10.6, 5.4, { coul: C.mut, max: 52 });
  y += hH + 1.5;

  // champs d'identification : 6 × 2
  const fH = 14.4, cw = LARG / 6;
  o.panneau(X0, y, LARG, fH);
  const sexe = SEXES[l.sexe] || '';
  const fit = [sexe, (l.taillant || []).length ? (l.taillant || []).join(' ') : ''].filter(Boolean).join(' · ');
  const ofTxt = d.of_numero || (d.type === 'VC' ? 'Après validation' : 'Non lancé');
  const champs = [
    ['Client', d.client], ['Nom du style / Style name', l.designation], ['Réf. patronnage / Pattern ref.', l.reference], ['Collection', l.collection],
    ['Couleur / Color', l.couleur || 'Uni'], ['Service / Staff', l.staff],
    ['Habillement / Fitting', fit], ['Confectionneur / Producer', d.societe?.nom || 'DIGITAL-TEX S.A.'],
    [d.type === 'VC' ? 'N° BC client / Client PO' : 'N° commande / Order N°', d.type === 'VC' ? d.bc_client : (d.commande || (d.bc_client ? 'BC ' + d.bc_client : ''))],
    ['Ordre de fabrication N°', ofTxt], ['Date de création / File date', fr(d.date_creation)], ['Date de livraison / Delivery', fr(d.livraison)],
  ];
  champs.forEach(([k, v], i) => {
    const col = i % 6, lig = Math.floor(i / 6), x = X0 + col * cw, yy = y + lig * (fH / 2);
    if (col) o.ligne(x, yy, x, yy + fH / 2);
    if (lig) o.ligne(x, yy, x + cw, yy);
    o.libelle(k, x + 2.2, yy + 3.1, cw - 4);
    const muet = i === 9 && !d.of_numero;
    o.texte(tiret(v), x + 2.2, yy + 6.3, muet ? 7.2 : 8.1, { gras: !muet, coul: muet ? C.gris : (i === 9 ? T.c : C.encre), max: cw - 4 });
  });
  y += fH + 1.5;

  // zone principale : 4 vues | colonne droite (tissu, marquages, logo)
  const bas = 210 - 3.4 - 2.6 - 1.5 - 22.5 - 1.5 - 27 - 1.5; // pied, étiquettes, production
  const mH = bas - y, colW = 84, vW = LARG - colW - 1.5;
  o.panneau(X0, y, vW, mH);
  o.titreZone('Illustration — 4 vues (2 × 2) / 4 views', X0 + 2.2, y + 3.6);
  o.texte('Rendu Studio 3D · couleurs et positions indicatives', X0 + vW - 2.2, y + 3.4, 4.8, { coul: hex('#a1a8b3'), align: 'd' });
  // 0.21.14 : 2 vues par ligne (2 × 2) au lieu de 4 en une seule ligne — chaque vue est environ deux fois plus grande.
  const gx = X0 + 2.2, gy = y + 5.4, gw = vW - 4.4, gapX = 1.6, gapY = 6.6;   // gapY = écart vertical + place du libellé
  const cellW = (gw - gapX) / 2, cellH = (mH - 5.4 - 5.6 - gapY) / 2;
  const vues = l.vues || {};
  for (const [i, [k, f1, f2]] of FACES.entries()) {
    const x = gx + (i % 2) * (cellW + gapX), yy = gy + Math.floor(i / 2) * (cellH + gapY);
    o.rect(x, yy, cellW, cellH, { fond: C.doux });
    const img = await image(doc, vues[k]);
    if (img) o.image(img, x + 1.2, yy + 1.2, cellW - 2.4, cellH - 2.4);
    else o.texte('Vue non capturée', x + cellW / 2, yy + cellH / 2, 6, { coul: C.gris, align: 'c' });
    const lw1 = o.largeur(f1, 6.6, true), lw2 = o.largeur(f2, 6.6, false);
    const x0 = x + cellW / 2 - (lw1 + 1.5 + lw2) / 2;
    o.texte(f1, x0, yy + cellH + 3.8, 6.6, { gras: true });
    o.texte(f2, x0 + lw1 + 1.5, yy + cellH + 3.8, 6.6, { coul: C.gris });
  }
  // colonne droite
  const rx = X0 + vW + 1.5;
  let ry = y;
  // tissu + composition
  const tH = 21;
  o.panneau(rx, ry, colW, tH);
  if (l.couleur_hex && /^#[0-9a-f]{6}$/i.test(l.couleur_hex)) o.rect(rx + 2.4, ry + 1.8, 8.5, 8.5, { fond: hex(l.couleur_hex), bord: C.filet, ep: 0.2 });
  else o.rect(rx + 2.4, ry + 1.8, 8.5, 8.5, { fond: C.doux, bord: C.filet, ep: 0.2 });
  o.libelle('Tissu / Fabric', rx + 13.2, ry + 4.6);
  o.texte(tiret(l.tissu?.nom), rx + 13.2, ry + 8.4, 8.1, { gras: true, max: colW - 15 });
  o.ligne(rx, ry + 12, rx + colW, ry + 12);
  o.libelle('Composition', rx + 2.4, ry + 15.3);
  o.texte(tiret(l.tissu?.composition), rx + 2.4, ry + 19.2, 8.1, { gras: true, max: colW - 4.8 });
  ry += tH + 1.5;
  // marquages : matrice technique × face + légende
  const calques = [];
  const matrice = {};
  for (const [k] of FACES) {
    const m = (l.marquages || {})[k];
    if (!m || !(m.layers || []).length) continue;
    const tech = techniqueFace(m);
    for (const c of m.layers) { calques.push({ face: k, tech, c, pts: m.stitches }); }
    matrice[tech + '|' + k] = calques.filter((x) => x.face === k).map((_, j, a) => calques.indexOf(a[0]) + 1)[0];
  }
  const legende = calques.slice(0, 4);
  const kH = 34 + Math.max(1, legende.length) * 3.4;
  o.panneau(rx, ry, colW, kH);
  o.titreZone('Marquages / Markings', rx + 2.4, ry + 3.8);
  const colsX = [rx + 46, rx + 55.5, rx + 65, rx + 74.5];
  ['DEVANT', 'DOS', 'GAUCHE', 'DROITE'].forEach((t, i) => o.texte(t, colsX[i] + 1.65, ry + 7.6, 4.8, { gras: true, coul: C.lb, align: 'c' }));
  TECH.forEach(([tk, lib], r) => {
    const yy = ry + 9 + r * 5;
    o.ligne(rx + 2.4, yy, rx + colW - 2.4, yy, hex('#e4e8ee'), 0.15);
    o.texte(lib, rx + 2.4, yy + 3.4, 5.9, { gras: true, max: 42 });
    FACES.forEach(([fk], i) => {
      const n = matrice[tk + '|' + fk];
      o.rect(colsX[i], yy + 0.8, 3.3, 3.3, n ? { fond: C.rouge } : { bord: C.gris, ep: 0.25 });
      if (n) o.texte(String(n), colsX[i] + 1.65, yy + 3.3, 5, { gras: true, coul: C.blanc, align: 'c' });
    });
  });
  let ly = ry + 32.5;
  if (!legende.length) o.texte('Produit uni, sans marquage', rx + 2.4, ly + 1.6, 5.6, { coul: C.mut });
  legende.forEach((x, i) => {
    o.rect(rx + 2.4, ly - 0.6, 3, 3, { fond: C.rouge });
    o.texte(String(i + 1), rx + 3.9, ly + 1.65, 4.6, { gras: true, coul: C.blanc, align: 'c' });
    const nomC = x.c.type === 'text' ? '« ' + (x.c.label || '') + ' »' : (x.c.label || 'Logo');
    const face = { front: 'devant', back: 'dos', left: 'gauche', right: 'droite' }[x.face];
    o.texte(`${nomC} · ${face} · ${x.c.w ?? '?'} × ${x.c.h ?? '?'} cm${x.tech === 'broderie' && x.pts ? ' · ' + x.pts + ' pts' : ''}`, rx + 6.6, ly + 1.7, 5.4, { coul: hex('#3d4550'), max: colW - 9 });
    ly += 3.4;
  });
  if (calques.length > 4) o.texte(`+ ${calques.length - 4} autre(s) marquage(s)`, rx + 6.6, ly + 1.7, 5, { coul: C.mut });
  ry += kH + 1.5;
  // logo
  const gH = y + mH - ry;
  o.panneau(rx, ry, colW, gH);
  o.titreZone('Logo', rx + 2.4, ry + 3.6);
  const imgL = await image(doc, l.logo);
  const fx = rx + 2.4, fy = ry + 5.4, fw = colW - 4.8, fh = gH - 7;
  for (let k = 0; k < fw; k += 2.2) { o.ligne(fx + k, fy, Math.min(fx + k + 1.2, fx + fw), fy, hex('#b6bdc8'), 0.25); o.ligne(fx + k, fy + fh, Math.min(fx + k + 1.2, fx + fw), fy + fh, hex('#b6bdc8'), 0.25); }
  for (let k = 0; k < fh; k += 2.2) { o.ligne(fx, fy + k, fx, Math.min(fy + k + 1.2, fy + fh), hex('#b6bdc8'), 0.25); o.ligne(fx + fw, fy + k, fx + fw, Math.min(fy + k + 1.2, fy + fh), hex('#b6bdc8'), 0.25); }
  if (imgL) o.image(imgL, fx + 2, fy + 2, fw - 4, fh - 4);
  else o.texte('Logo client', fx + fw / 2, fy + fh / 2 + 1, 6, { coul: C.gris, align: 'c' });
  y = bas + 1.5;

  // bande production : quantités | QR | code-barres | prix
  const pH = 27;
  const qrW = 27, bcW = 52, pxW = 47, qW = LARG - qrW - bcW - pxW - 4.5;
  // quantités
  o.panneau(X0, y, qW, pH);
  o.titreZone('Quantité par taille / Quantity per size', X0 + 2.4, y + 3.6);
  const tailles = (l.taillant || []).length ? (l.taillant || []).map(String).slice(0, 12) : TAILLES_STD;
  const qte = (t) => (l.detail || []).filter((x) => (x.couleur || '') === (l.couleur || '') && String(x.taille || '') === t).reduce((s, x) => s + (+x.qte || 0), 0);
  const tx = X0 + 2.4 + 8, tw = qW - 4.8 - 8, ncol = tailles.length + 1, uw = tw / ncol, ty = y + 5.6, rh = [4.2, 5.4, 5.4];
  const montrer = true;   // 0.21.10 : le VC montre aussi les quantités (bon de commande client)
  const ligneT = (yy, h, cells, opts = {}) => cells.forEach((v, i) => {
    const x = tx + i * uw, tot = i === ncol - 1;
    o.rect(x, yy, uw, h, { fond: opts.entete ? (tot ? T.t : C.doux) : (tot ? T.t : C.blanc), bord: C.filet, ep: 0.2 });
    if (v !== null && v !== undefined) o.texte(v, x + uw / 2, yy + h / 2 + (opts.petit ? 0.6 : 1.1), opts.petit ? 4.1 : opts.entete ? 6 : 8, { gras: opts.entete || tot, coul: opts.vide ? hex('#c0c6cf') : (tot && !opts.entete ? T.c : (opts.petit ? hex('#4a525d') : C.encre)), align: 'c', max: uw - 0.6 });
  });
  ligneT(ty, rh[0], [...tailles, 'TOTAL'], { entete: true });
  o.texte('QTÉ', X0 + 2.6, ty + rh[0] + 3.4, 4.8, { gras: true, coul: C.lb });
  o.texte('CODE', X0 + 2.6, ty + rh[0] + rh[1] + 3.4, 4.8, { gras: true, coul: C.lb });
  if (montrer) {
    const qs = tailles.map(qte), tot = qs.reduce((s, n) => s + n, 0);
    ligneT(ty + rh[0], rh[1], [...qs.map((n) => (n ? String(n) : '—')), String(tot)]);
    ligneT(ty + rh[0] + rh[1], rh[2], [...tailles.map((t) => (l.codes && l.codes[t] ? l.codes[t].code : '—')), ''], { petit: true });
  }
  // QR
  let x = X0 + qW + 1.5;
  o.panneau(x, y, qrW, pH);
  o.titreZone('Production QR', x + 2.4, y + 3.6);
  if (d.type === 'VC') { o.hachures(x + 2.4, y + 5.6, qrW - 4.8, pH - 7.6); o.pastille('Usage interne', x + qrW / 2, y + 5.6 + (pH - 7.6) / 2); }
  else {
    const ofLance = !!d.of_numero;
    o.qr(ofLance && d.of_id ? `${URL_BASE}/o/${d.of_id}` : `${URL_BASE}/f/${l.fiche_id}`, x + (qrW - 15.5) / 2, y + 5.3, 15.5);
    o.texte(ofLance ? `QR OF · ${d.of_numero}` : 'QR fiche · QR OF après lancement', x + qrW / 2, y + 24.2, 4.2, { coul: C.mut, align: 'c', max: qrW - 2 });
  }
  // code-barres
  x += qrW + 1.5;
  o.panneau(x, y, bcW, pH);
  o.titreZone('Product barcode', x + 2.4, y + 3.6);
  const premier = tailles.map((t) => l.codes && l.codes[t]).find(Boolean);
  if (d.type === 'VC') { o.hachures(x + 2.4, y + 5.6, bcW - 4.8, pH - 7.6); o.pastille('Usage interne', x + bcW / 2, y + 5.6 + (pH - 7.6) / 2); }
  else if (premier && o.barres(premier.type, premier.code, x + 2.4, y + 6.4, bcW - 4.8, 9.5)) {
    o.texte(premier.code, x + bcW / 2, y + 19.6, 7, { gras: true, align: 'c', esp: 1.1 });
    o.texte(`${premier.type === 'EAN13' ? 'EAN-13' : 'Code 128'} · 1 code par taille (voir la grille)`, x + 2.4, y + 23.6, 4.4, { coul: C.mut, max: bcW - 4.8 });
  } else o.texte('Codes-barres créés au lancement de l’OF', x + bcW / 2, y + 15, 5.4, { coul: C.gris, align: 'c', max: bcW - 4 });
  // prix
  x += bcW + 1.5;
  o.panneau(x, y, pxW, pH);
  o.titreZone('Prix H. Taxe / Price excl. VAT', x + 2.4, y + 3.6);
  if (d.type === 'FF' || l.pu_net === undefined || l.pu_net === null) {
    o.hachures(x + 2.4, y + 5.6, pxW - 4.8, pH - 7.6);
    o.pastille(d.type === 'FF' ? 'Aucun prix — fabrication' : 'Prix non renseigné', x + pxW / 2, y + 5.6 + (pH - 7.6) / 2);
  } else {
    const dv = l.devise === 'EUR' || l.devise === 'USD' ? 2 : 3;
    const sym = l.devise === 'EUR' ? '€' : l.devise === 'USD' ? 'USD' : 'DT';
    const nb = (v) => (Math.round((+v || 0) * 10 ** dv) / 10 ** dv).toFixed(dv).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    const w1 = o.texte(nb(l.pu_net), x + 2.4, y + 13.2, 15, { gras: true });
    o.texte(sym, x + 3.6 + w1, y + 13.2, 8, { gras: true, coul: C.mut });
    if (d.type === 'FC') {
      const n = (l.detail || []).filter((q) => (q.couleur || '') === (l.couleur || '')).reduce((s, q) => s + (+q.qte || 0), 0);
      o.texte(`PU net HT · Montant : ${nb(n * l.pu_net)} ${sym} (${n} pcs)`, x + 2.4, y + 17.6, 4.9, { coul: C.mut, max: pxW - 4.8 });
    } else o.texte('Prix unitaire net hors taxes', x + 2.4, y + 17.6, 4.9, { coul: C.mut });
  }
  y += pH + 1.5;

  // bas : étiquettes + cartouche
  const eH = 22.5, sW = 47, eW = LARG - sW - 1.5;
  o.panneau(X0, y, eW, eH);
  const parts = [['Étiquette cartonnée · Recto / Verso', 2.05], ['Étiquette de composition', 1.2], ['Étiquette de taille', 1.05], ['Étiquette de marque', 0.62]];
  const tot = parts.reduce((s, p) => s + p[1], 0);
  let ex = X0;
  parts.forEach(([t, f], i) => {
    const w = eW * f / tot;
    if (i) o.ligne(ex, y, ex, y + eH);
    o.texte(t.toUpperCase(), ex + w / 2, y + 3.4, 5, { gras: true, coul: C.rouge, align: 'c', max: w - 2 });
    const cy = y + 5.5, chh = eH - 7.2;
    if (i === 0) {
      const cw2 = Math.min(27, (w - 8) / 2);
      o.rect(ex + w / 2 - cw2 - 1.2, cy, cw2, chh, { fond: C.blanc, bord: hex('#b8bfca'), ep: 0.24 });
      o.texte(tiret(d.client), ex + w / 2 - cw2 / 2 - 1.2, cy + chh / 2 + 1, 6.4, { gras: true, coul: C.marine, align: 'c', max: cw2 - 2 });
      o.rect(ex + w / 2 + 1.2, cy, cw2, chh, { fond: C.blanc, bord: hex('#b8bfca'), ep: 0.24 });
      [['Article', l.reference], ['Couleur', l.couleur || 'Uni'], ['Prix', '—']].forEach(([k, v], j) => {
        const yy = cy + 3.2 + j * 3.3;
        o.texte(k, ex + w / 2 + 2.6, yy, 4.3, { coul: C.mut });
        o.texte(v, ex + w / 2 + cw2, yy, 4.3, { gras: true, align: 'd', max: cw2 - 10 });
      });
      o.texte('MADE IN TUNISIA', ex + w / 2 + 1.2 + cw2 / 2, cy + chh - 1.4, 3.8, { gras: true, coul: C.marine, align: 'c' });
    } else if (i === 1) {
      const cw2 = Math.min(34, w - 6);
      o.rect(ex + (w - cw2) / 2, cy, cw2, chh, { fond: C.blanc, bord: hex('#b8bfca'), ep: 0.24 });
      o.texte('MADE IN TUNISIA', ex + w / 2, cy + 3.4, 4.6, { gras: true, align: 'c' });
      o.texte(tiret(l.tissu?.composition), ex + w / 2, cy + 7.4, 4.6, { coul: hex('#4a525d'), align: 'c', max: cw2 - 2 });
      o.texte(tiret(d.societe?.nom || 'DIGITAL-TEX S.A.'), ex + w / 2, cy + chh - 1.6, 3.6, { gras: true, coul: C.gris, align: 'c', max: cw2 - 2 });
    } else if (i === 2) {
      const cw2 = Math.min(25, w - 6);
      o.rect(ex + (w - cw2) / 2, cy + 1, cw2, chh - 2, { fond: hex('#e9ebee'), bord: hex('#a9b0ba'), ep: 0.24 });
      o.texte('Taille', ex + w / 2, cy + 5.2, 5.2, { gras: true, coul: hex('#3a4350'), align: 'c' });
      o.texte(tailles.join(' · '), ex + w / 2, cy + 9.6, 5.4, { gras: true, align: 'c', max: cw2 - 2 });
    } else {
      o.rect(ex + w / 2 - 3.75, cy + 2.6, 7.5, 9, { fond: C.blanc, bord: hex('#b8bfca'), ep: 0.24 });
      o.texte('—', ex + w / 2, cy + 8.4, 7, { gras: true, align: 'c' });
    }
    ex += w;
  });
  // cartouche
  const sx = X0 + eW + 1.5;
  o.rect(sx, y, sW, eH, { fond: T.t, bord: T.c, ep: 0.45 });
  if (d.type === 'VC') {
    o.texte('BON POUR ACCORD CLIENT', sx + 2.6, y + 5, 5.4, { gras: true, coul: T.c });
    if (d.accord) o.texte(`Accord le ${fr(d.accord.le)}${d.accord.mode ? ' (' + d.accord.mode + ')' : ''}`, sx + 2.6, y + 10, 6.3, { gras: true, max: sW - 5 });
    else for (let k = 0; k < sW - 5.2; k += 1.4) o.ligne(sx + 2.6 + k, y + 13.2, sx + 2.6 + k + 0.5, y + 13.2, T.c, 0.25);
    o.texte('Date, nom et signature :', sx + 2.6, y + 18, 6.3, { gras: true });
  } else if (d.valide) {
    o.texte(d.type === 'FF' ? `FICHE V${l.version} VALIDÉE${d.of_numero ? ' — EN PRODUCTION' : ''}` : 'VALIDÉE PAR', sx + 2.6, y + 6.4, 5.4, { gras: true, coul: T.c, max: sW - 5 });
    // 0.20.0 : tampon « Validée par X le JJ/MM/AAAA »
    o.texte(`Validée par ${d.valide.par || '—'} le ${fr(d.valide.le)}`, sx + 2.6, y + 12, 6.3, { gras: true, max: sW - 5 });
    if (d.commande) o.texte(`Commande ${d.commande}`, sx + 2.6, y + 17, 5.4, { coul: C.mut, max: sW - 5 });
  } else {
    o.texte('À VALIDER PAR LE COMMERCIAL', sx + 2.6, y + 6.4, 5.4, { gras: true, coul: T.c, max: sW - 5 });
    o.texte(tiret(d.statut_txt), sx + 2.6, y + 12, 6, { gras: true, max: sW - 5 });
  }
  y += eH + 2.6;
  // pied
  o.texte(`Document ${code} · généré par l'ERP ${d.societe?.nom || 'DIGITAL-TEX'} le ${fr(new Date().toISOString())}`, X0, y, 4.7, { coul: C.gris, max: 160 });
  let px = X1;
  for (const k of ['FF', 'FC', 'VC']) {
    const t = { VC: 'VC proposition client', FC: 'FC commerciale', FF: 'FF fabrication' }[k];
    const w = o.largeur(t, 4.7, false);
    o.texte(t, px, y, 4.7, { coul: C.gris, align: 'd' });
    o.rect(px - w - 3, y - 2, 2.2, 2.2, { fond: TYPES[k].c });
    px -= w + 6;
  }
  return code;
}

/**
 * Génère le PDF d'un type pour une liste de lignes produit (une page par produit × couleur).
 * Retourne { octets, pages:[{code, page, fiche_id, version, reference, designation, collection, couleur, vignette}] }.
 * FF : les prix sont retirés ICI quelle que soit la donnée reçue (garantie par construction).
 */
async function genererFiches(type, entete, lignes) {
  if (!TYPES[type]) throw new Error('type de fiche inconnu : ' + type);
  const doc = await PDFDocument.create();
  const P = await polices(doc);
  const pages = [];
  for (const l of lignes) {
    const couleurs = [...new Set([...(l.couleurs || []).map((c) => c.nom), ...(l.detail || []).map((x) => x.couleur)].filter((c) => c !== undefined && c !== null))];
    if (!couleurs.length) couleurs.push('');
    for (const c of couleurs) {
      const hexC = (l.couleurs || []).find((x) => x.nom === c)?.hex || '';
      const v = (l.vues && (l.vues[c] || Object.values(l.vues)[0])) || {};
      pages.push({ l: { ...l, couleur: c, couleur_hex: hexC, vues: v, ...(type === 'FF' ? { pu_net: undefined, pu: undefined, remise: undefined, prix_net: undefined } : {}) } });
    }
  }
  const out = [];
  for (const [i, p] of pages.entries()) {
    const l = { ...p.l, page: i + 1, pages: pages.length };
    const code = await dessinerPage(doc, P, { ...entete, type }, l);
    out.push({ code, page: i + 1, fiche_id: l.fiche_id || null, version: l.version || 1, reference: l.reference, designation: l.designation || '', collection: l.collection || '',
      couleur: l.couleur || '', produit_id: l.produit_id || null, vignette: (l.vues && (l.vues.front || l.vues.back)) || l.vignette || '' });
  }
  if (!pages.length) doc.addPage([W, H]);
  const ids = [...new Set(lignes.filter((l) => l.fiche_id).map((l) => `DTX-FICHE:${l.fiche_id}:v${l.version}`))];
  doc.setTitle(`${TYPES[type].nom} — ${entete.commande || entete.client || ''}`.trim());
  doc.setSubject(type === 'VC' && entete.brouillon_id ? `DTX-VISUEL:${entete.brouillon_id}:V${entete.indice}` : (ids[0] || `DTX-DOC:${type}`));
  doc.setKeywords([...ids, ...out.map((x) => 'DTX-DOC:' + x.code)]);
  doc.setProducer('ERP DIGITAL-TEX'); doc.setCreator('ERP DIGITAL-TEX — fiche technique unique 0.18.0');
  return { octets: await doc.save(), pages: out };
}

/** Extrait la page n (1-based) d'un PDF (parcours des visuels : un visuel = une page). */
async function extrairePage(octets, n) {
  const src = await PDFDocument.load(octets, { ignoreEncryption: true });
  const k = Math.max(0, Math.min(src.getPageCount() - 1, (n || 1) - 1));
  const doc = await PDFDocument.create();
  const [p] = await doc.copyPages(src, [k]);
  doc.addPage(p);
  doc.setTitle(src.getTitle() || ''); doc.setSubject(src.getSubject() || ''); doc.setProducer('ERP DIGITAL-TEX');
  return doc.save();
}

module.exports = { genererFiches, extrairePage, codeDocument, codeCouleur, techniqueFace, TYPES, W, H };
