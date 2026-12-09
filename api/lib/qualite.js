'use strict';
/**
 * ERP DIGITAL-TEX — Module QUALITÉ ISO 9001
 * lib/qualite.js — codification, versionnement, empreinte, cartouche.
 *
 * Règle : la version n'est JAMAIS saisie à la main. Elle est calculée ici
 * (et en base par qualite.publier_version) puis injectée dans le document.
 */
const crypto = require('crypto');

const TYPES = {
  MAN: 'Manuel', POL: 'Politique', PRO: 'Procédure', INS: 'Instruction',
  FOR: 'Formulaire', ENR: 'Enregistrement',
};
const DOMAINES = {
  QUA: 'Qualité', PRO: 'Production', COM: 'Commercial',
  ACH: 'Achats / fournisseurs', RH: 'Ressources humaines', SI: 'Système d\'information',
};

/** Empreinte SHA-256 normalisée (fin de ligne unifiées, espaces de fin retirés). */
function empreinte(contenu) {
  const normalise = String(contenu == null ? '' : contenu)
    .replace(/\r\n?/g, '\n')
    .split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
  return crypto.createHash('sha256').update(normalise, 'utf8').digest('hex');
}

/** Version suivante. niveau : 'forme' (mineure) | 'fond' (majeure, mineure remise à 0). */
function versionSuivante(v, niveau) {
  const maj = Number(v && v.majeure) || 0;
  const min = Number(v && v.mineure) || 0;
  if (!maj && !min) return { majeure: 1, mineure: 0 };
  if (niveau === 'fond') return { majeure: maj + 1, mineure: 0 };
  return { majeure: maj, mineure: min + 1 };
}

/** v1.0 */
function versionTxt(v) {
  if (!v) return 'v0.0';
  return 'v' + (v.majeure || 0) + '.' + (v.mineure || 0);
}

/** JJ/MM/AAAA HH:MM — heure locale du serveur (Africa/Tunis). */
function horodatage(d) {
  const t = d instanceof Date ? d : new Date(d || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(t.getDate())}/${p(t.getMonth() + 1)}/${t.getFullYear()} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

/**
 * Cartouche de pied de page — identique sur TOUTES les pages.
 * Exemple : AUD-QUA-0004 · v1.0 · 08/12/2026 22:45 · page 3/15 · 9f2c1ab4d7e0
 */
function cartouche(doc, page, total) {
  const v = { majeure: doc.version_majeure, mineure: doc.version_mineure };
  const quand = doc.approuve_le || doc.emis_le;
  const parts = [
    doc.code, versionTxt(v), horodatage(quand),
  ];
  if (page) parts.push('page ' + page + (total ? '/' + total : ''));
  if (doc.empreinte) parts.push(String(doc.empreinte).slice(0, 12));
  return parts.join(' · ');
}

/**
 * Bloc d'en-tête (première page) : code, version, statut, dates, clauses,
 * émetteur, approbateur. À insérer en haut du document généré.
 */
function entete(doc) {
  const lignes = [
    ['Code', doc.code],
    ['Version', versionTxt({ majeure: doc.version_majeure, mineure: doc.version_mineure })],
    ['Statut', doc.statut],
    ['Émis le', horodatage(doc.emis_le)],
    ['Approuvé le', doc.approuve_le ? horodatage(doc.approuve_le) : '— non approuvé —'],
    ['Approbateur', doc.approbateur || '— à désigner —'],
    ['Rédacteur', doc.redacteur || '—'],
    ['Clauses ISO', (doc.clauses_iso || []).join(', ') || '—'],
    ['Empreinte', doc.empreinte || '—'],
  ];
  return lignes.map(([k, v]) => `${k.padEnd(13)}: ${v}`).join('\n');
}

/** Contrôle de forme du code : TYPE-DOMAINE-NNN */
function codeValide(code) {
  return /^(MAN|POL|PRO|INS|FOR|ENR)-(QUA|PRO|COM|ACH|RH|SI)-\d{3}$/.test(String(code || ''));
}

/** Prochain code libre pour un couple type/domaine — proposé à l'UI, attribué par la base. */
function codePropose(type, domaine, dernier) {
  const n = (Number(dernier) || 0) + 1;
  return `${type}-${domaine}-${String(n).padStart(3, '0')}`;
}

module.exports = {
  TYPES, DOMAINES,
  empreinte, versionSuivante, versionTxt, horodatage,
  cartouche, entete, codeValide, codePropose,
};
