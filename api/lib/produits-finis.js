'use strict';
// Produits finis — calcul du prix de revient et de vente (spec v2 § 3, lot 0.8.0).
// Matières = Σ (quantité BOM × prix unitaire CMUP) · Industrialisation = minutes de gamme × coût minute
// · Marquages = tarifs Paramètres · PRI = (matières + industrialisation + marquages) × (1 + perte)
// · Prix de vente HT = PRI × (1 + marge). Toutes les valeurs des Paramètres sont datées :
// on prend la dernière valeur en vigueur (en_vigueur_le <= aujourd'hui).
const { r3 } = require('./calculs');

async function lireCouts(db) {
  const r = await db.query(`select distinct on (code) code, valeur::float8 as valeur
    from parametres.couts where en_vigueur_le <= current_date order by code, en_vigueur_le desc`);
  return Object.fromEntries(r.rows.map((x) => [x.code, x.valeur]));
}

async function lireTarifsMarquages(db) {
  const r = await db.query(`select distinct on (code) code, libelle, unite, prix::float8 as prix
    from parametres.tarifs_marquages where en_vigueur_le <= current_date order by code, en_vigueur_le desc`);
  return Object.fromEntries(r.rows.map((x) => [x.code, x]));
}

/** Unité d'un tarif : celle saisie dans Paramètres (les anciens codes gardent leur unité connue). */
function uniteTarif(t) {
  return t.unite || (t.code === 'impression_face' ? 'par_face'
    : t.code === 'broderie_1000' ? 'par_1000_points' : 'par_piece');
}

/** Montant d'une ligne de marquage d'après le tarif en vigueur.
 *  0.21.20 : le multiplicateur suit l'UNITÉ du tarif (par face / par 1 000 points / par pièce),
 *  et non plus le nom du code — un tarif nommé « Impression 1 couleur » était compté 1 × prix. */
function montantMarquage(m, tarifs) {
  const t = tarifs[m.type];
  if (!t) return null; // tarif non configuré : erreur, jamais un prix inventé
  const u = uniteTarif(t);
  const n = u === 'par_face' ? (+m.faces || 0)
    : u === 'par_1000_points' ? ((+m.points || 0) / 1000)
    : 1; // par pièce
  return r3(n * t.prix);
}

/** Arrondit proprement les listes saisies (BOM, gamme, marquages) — retour {lignes, erreurs}. */
function nettoyerBom(bom) {
  const L = [], e = [];
  for (const x of Array.isArray(bom) ? bom : []) {
    const designation = String(x.designation || '').trim().slice(0, 200);
    const qte = +x.qte || 0, pu = +x.pu || 0;
    if (!designation) { e.push('Une ligne de BOM n’a pas de désignation.'); continue; }
    if (qte <= 0) { e.push(`BOM « ${designation} » : la quantité doit être supérieure à 0.`); continue; }
    if (pu < 0) { e.push(`BOM « ${designation} » : le prix unitaire ne peut pas être négatif.`); continue; }
    L.push({ matiere: String(x.matiere || '').trim().slice(0, 60), designation, qte: r3(qte), pu: r3(pu), total: r3(qte * pu) });
  }
  return { lignes: L, erreurs: e };
}
function nettoyerGamme(gamme) {
  const L = [], e = [];
  for (const x of Array.isArray(gamme) ? gamme : []) {
    const operation = String(x.operation || '').trim().slice(0, 120);
    const temps = +x.temps_min || 0;
    if (!operation) { e.push('Une opération de gamme n’a pas de nom.'); continue; }
    if (temps < 0) { e.push(`Gamme « ${operation} » : le temps ne peut pas être négatif.`); continue; }
    L.push({ operation, temps_min: r3(temps) });
  }
  return { lignes: L, erreurs: e };
}
function nettoyerMarquages(marquages, tarifs) {
  const L = [], e = [];
  for (const x of Array.isArray(marquages) ? marquages : []) {
    const type = String(x.type || '').trim();
    if (!tarifs[type]) { e.push('Marquage : choisissez un tarif existant dans Paramètres.'); continue; }
    const faces = +x.faces || 0, points = +x.points || 0;
    const u = uniteTarif(tarifs[type]);
    if (u === 'par_face' && faces <= 0) { e.push(`Marquage « ${tarifs[type].libelle} » : indiquez le nombre de faces (au moins 1).`); continue; }
    if (u === 'par_1000_points' && points <= 0) { e.push(`Marquage « ${tarifs[type].libelle} » : indiquez le nombre de points (au moins 1).`); continue; }
    const montant = montantMarquage({ type, faces, points }, tarifs);
    L.push({ type, libelle: String(x.libelle || '').trim().slice(0, 120) || tarifs[type].libelle,
      faces: u === 'par_face' ? Math.round(faces) : undefined,
      points: u === 'par_1000_points' ? Math.round(points) : undefined, montant });
  }
  return { lignes: L, erreurs: e };
}

/** Calcul complet d'après les listes nettoyées. Retourne aussi prix_source recalculé. */
function calculer({ bom, gamme, marquages }, marge, couts, tarifs) {
  const matieres = r3(bom.reduce((s, l) => s + l.total, 0));
  const minutes = r3(gamme.reduce((s, l) => s + l.temps_min, 0));
  const industrialisation = r3(minutes * (couts.cout_minute ?? 0));
  const marq = r3(marquages.reduce((s, l) => s + (l.montant || 0), 0));
  const perte = couts.perte_matiere ?? 0;
  const pri = r3((matieres + industrialisation + marq) * (1 + perte / 100));
  const margeF = marge ?? couts.marge_defaut ?? 0;
  const prix = r3(pri * (1 + margeF / 100));
  return { cout_matieres: matieres, cout_industrialisation: industrialisation, cout_marquages: marq,
    minutes_gamme: minutes, pri, marge: r3(margeF), prix_ht: prix };
}

module.exports = { lireCouts, lireTarifsMarquages, montantMarquage, nettoyerBom, nettoyerGamme, nettoyerMarquages, calculer };
/** 0.19.1 — Règle UNIQUE de saisie des tailles (partout : module 02, Produits 3D, fiches, Studio 3D).
 *  Les tailles sont séparées par un ESPACE (« S M L XL XXL », « 36 38 40 42 »). Virgules et points-virgules
 *  sont acceptés et convertis (anciennes habitudes), tout en majuscules (xl → XL), doublons retirés, 20 caractères
 *  par taille, 30 tailles au plus. Accepte une chaîne ou un tableau (dont les éléments peuvent contenir des espaces). */
function normaliserTaillant(v) {
  const brut = Array.isArray(v) ? v : [v];
  const out = [], vu = new Set();
  for (const x of brut) for (const t of String(x ?? '').split(/[\s,;]+/)) {
    const z = t.trim().slice(0, 20).toUpperCase(); // xl → XL, 2a → 2A (tailles toujours en majuscules)
    if (!z || vu.has(z)) continue;
    vu.add(z); out.push(z);
    if (out.length >= 30) return out;
  }
  return out;
}
module.exports.normaliserTaillant = normaliserTaillant;
