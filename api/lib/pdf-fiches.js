'use strict';
// Outils PDF partagés des fiches (lot 0.15.0), réduits en 0.20.0 à ce qui est encore appelé :
//  * polices DejaVu (texte accentué / arabe) et dessin d'un QR — utilisés par les étiquettes (routes-etiquettes.js) ;
//  * lecture de l'identifiant caché « DTX-FICHE:<fiche>:v<n> » d'un ancien PDF de fiche (« Ouvrir un PDF… », historique).
// Les PDF de proposition, de visuel client et de fiches de commande sont produits par lib/fiches-uniques.js
// (gabarit unique pdf-fiche-unique.js) ; les anciens générateurs 0.15–0.17 ont été retirés (plus aucun appel).
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const E = require('./etiquetage');

const POLICE = path.join(__dirname, '..', 'assets', 'DejaVuSans.ttf');
const POLICE_G = path.join(__dirname, '..', 'assets', 'DejaVuSans-Bold.ttf');
const MM = 72 / 25.4;

async function polices(doc) {
  doc.registerFontkit(fontkit);
  return { r: await doc.embedFont(fs.readFileSync(POLICE), { subset: true }), g: await doc.embedFont(fs.readFileSync(POLICE_G), { subset: true }) };
}
function dessinerQR(page, texte, x, y, taille) {
  const m = E.matriceQR(texte), n = m.length, c = taille / (n + 2);
  page.drawRectangle({ x, y, width: taille, height: taille, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (m[r][k]) page.drawRectangle({ x: x + (k + 1) * c, y: y + taille - (r + 2) * c, width: c, height: c, color: rgb(0, 0, 0) });
}

/** Lit l'identifiant caché d'un PDF de fiche : { fiche, version } ou null. */
async function lireIdentifiant(octets) {
  try {
    const doc = await PDFDocument.load(octets, { updateMetadata: false, ignoreEncryption: true });
    const k = String(doc.getKeywords() || '') + ' ' + String(doc.getSubject() || '');
    const m = k.match(/DTX-FICHE:(\d+):v(\d+)/);
    return m ? { fiche: Number(m[1]), version: Number(m[2]) } : null;
  } catch (_) { return null; }
}

module.exports = { lireIdentifiant, dessinerQR, polices, MM, StandardFonts };
