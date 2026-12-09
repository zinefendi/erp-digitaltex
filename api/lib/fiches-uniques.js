'use strict';
// Lot 0.18.0 — données, génération et INDEX des fiches techniques uniques (VC / FC / FF) + parcours des visuels.
// Toutes les générations de fiches passent par ici (envoi du visuel, aperçu, validation, lancement d'OF, modification
// après OF) : même gabarit (pdf-fiche-unique.js), mêmes données. 0.21.0 : indexation dans techniques.documents
// (FC/FF) ; l'ancien index fiches.documents est en LECTURE SEULE (plus aucune écriture).
// 0.21.0 : PDF sans orphelins — écrits dans un fichier temporaire, renommés après la validation de la transaction,
// supprimés si elle est annulée (rangerPdf).
// Droits de lecture d'un visuel :  VC → prix OU prix_produits ;  FC → prix ;  FF → fiches / commandes / OF (lecture).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool, apresValidation, siAnnulation } = require('./db');
const S = require('./securite');
const D = require('./droits');
const U = require('./pdf-fiche-unique');

const r3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const prixNet = (l) => r3((+l.pu || 0) * (1 - (+l.remise || 0) / 100));
const NATURE = { VC: 'visuel_client', FC: 'fiche_commerciale', FF: 'fiche_technique' };
const LIBELLE = { VC: 'Proposition client', FC: 'Fiche commerciale', FF: 'Fiche de fabrication' };

/** Ce qu'un compte peut voir par type. */
function typesLisibles(eff) {
  const out = [];
  if ((D.voit(eff, 'prix') || D.voit(eff, 'prix_produits')) && (D.peut(eff, 'commercial.commandes', 'lire') || D.peut(eff, 'infographie.fiches', 'lire'))) out.push('VC');
  if (D.voit(eff, 'prix') && (D.peut(eff, 'commercial.commandes', 'lire') || D.peut(eff, 'infographie.fiches', 'lire'))) out.push('FC');
  if (D.peut(eff, 'commercial.commandes', 'lire') || D.peut(eff, 'infographie.fiches', 'lire') || D.peut(eff, 'production.of', 'lire')) out.push('FF');
  return out;
}

async function societe(db) {
  return (await db.query('select nom, web, telephone, logo from parametres.societe where id = 1')).rows[0] || {};
}

/** Tissu principal (1re matière de famille « Tissu » de la BOM active) : nom + composition en fibres %. */
async function tissuDe(db, produitId, bomId) {
  try {
    const PR = require('./prod');
    const bom = await PR.bomActive(db, produitId, bomId || null);
    for (const l of (bom && bom.lignes) || []) {
      if (!l.article_id) continue;
      const a = (await db.query('select donnees from registres.fiches where id = $1', [l.article_id])).rows[0];
      if (!a || !/tissu/i.test(String(a.donnees.famille || ''))) continue;
      let composition = '';
      if (Array.isArray(a.donnees.fibres) && a.donnees.fibres.length) {
        const dico = Object.fromEntries((await db.query('select code, fr from parametres.fibres')).rows.map((x) => [x.code, x.fr]));
        composition = a.donnees.fibres.map((f) => `${String(f.pct).replace('.', ',')} % ${dico[f.fibre] || f.fibre}`).join(' · ');
      }
      return { nom: a.donnees.designation || a.donnees.code || '', composition };
    }
  } catch (_) { /* tissu indisponible : « — » sur la fiche */ }
  return { nom: '', composition: '' };
}

/** Codes-barres existants d'un produit pour une couleur : { taille: {code, type} } (aucun code créé ici). */
async function codesDe(db, produitId, couleur) {
  const r = (await db.query(`select taille, couleur, code, type from pf.codes_barres where produit_id = $1 and conditionnement = 1 and actif and couleur = any($2)
    order by (couleur = '')`, [produitId, [couleur || '', '']])).rows;
  const out = {};
  for (const x of r) if (!out[x.taille || 'TU']) out[x.taille || 'TU'] = { code: x.code, type: x.type };
  return out;
}

/** 1er logo image du Studio (config_studio.layers) — sinon vide. */
function logoDe(config) {
  const L = (config && config.layers) || [];
  const im = L.find((x) => x && x.type === 'image' && typeof x.src === 'string' && /^data:image\/(png|jpe?g);base64,/.test(x.src) && x.src.length < 3e6);
  return im ? im.src : '';
}

/** Lignes enrichies d'une commande en cours (brouillon) pour le gabarit. prix=false → prix retirés. */
async function lignesBrouillon(db, b, { prix }) {
  const vues = Object.fromEntries((await db.query('select fiche_id, donnees from fiches.lignes_vues where brouillon_id = $1', [b.id])).rows.map((r) => [Number(r.fiche_id), r.donnees]));
  const out = [];
  for (const l of b.lignes || []) {
    const v = vues[l.fiche_id] || {};
    const p = (await db.query('select id, reference, designation, sexe, taillant, collection from pf.produits where id = $1', [l.produit_id])).rows[0] || {};
    const ver = l.fiche_version_id ? (await db.query('select config_studio from fiches.versions where id = $1', [l.fiche_version_id])).rows[0] : null;
    const tissu = await tissuDe(db, l.produit_id);
    const couleurs = [...new Set([...(v.couleurs || []).map((c) => c.nom), ...(l.detail || []).map((x) => x.couleur)])];
    const codes = {};
    for (const c of couleurs.length ? couleurs : ['']) codes[c] = await codesDe(db, l.produit_id, c);
    out.push({
      fiche_id: l.fiche_id, version: l.version, produit_id: l.produit_id, reference: l.reference || p.reference, designation: l.designation || p.designation || '',
      collection: p.collection || '', sexe: p.sexe, taillant: l.taillant || p.taillant || [], staff: l.staff || '', detail: l.detail || [],
      vues: v.vues || {}, marquages: v.marquages || {}, couleurs: v.couleurs || [], vignette: v.vignette || '', logo: logoDe(ver && ver.config_studio),
      tissu, codesParCouleur: codes, ...(prix ? { pu_net: prixNet(l) } : {}),
    });
  }
  return out;
}

/* ---------------------------------------------------------------- 0.21.0 : rangement des PDF sans orphelins
 * Même dossier, même table (commercial.fichiers) et même audit que routes-fichiers.enregistrerFichier, mais le fichier est
 * d'abord écrit sous un nom temporaire « <chemin>.tmp-<hasard> » : renommé à son nom définitif APRÈS le COMMIT de la
 * transaction `c` (lib/db.js apresValidation), supprimé si elle est annulée. Hors transaction gérée : renommé tout de suite.
 * Panne entre le COMMIT et le renommage : reparerTemporaires() (au démarrage) termine le renommage ou efface le reste. */
const dossierFichiers = () => process.env.ERP_FICHIERS_DIR || '/data/fichiers';
const TEMP = /\.tmp-[0-9a-f]{8}$/;
async function rangerPdf(c, u, { nature, cible_type, cible_id, nom, octets }) {
  const DIR = dossierFichiers();
  const emp = crypto.createHash('sha256').update(octets).digest('hex');
  const sous = new Date().toISOString().slice(0, 7);
  const fichier = `${sous}/${nature}-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.pdf`;
  const final = path.join(DIR, fichier);
  const temp = `${final}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(path.join(DIR, sous), { recursive: true });
  fs.writeFileSync(temp, octets, { flag: 'wx' });
  const effacer = () => { try { fs.unlinkSync(temp); } catch (_) { /* déjà absent */ } };
  const renommer = () => fs.renameSync(temp, final);
  let r;
  try {
    const propre = String(nom).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 160);
    r = (await c.query(`insert into commercial.fichiers (nature, cible_type, cible_id, nom, mime, taille, empreinte, chemin, cree_par)
      values ($1,$2,$3,$4,'application/pdf',$5,$6,$7,$8) returning id`, [nature, cible_type, String(cible_id), propre, octets.length, emp, fichier, u.id])).rows[0];
    await c.query(`insert into noyau.audit (utilisateur_id, identifiant, action, entite, entite_id, details) values ($1,$2,'fichier_ajoute',$3,$4,$5)`,
      [u.id, u.identifiant || null, nature, String(r.id), { cible: cible_type, cible_id: String(cible_id), nom: propre, taille: octets.length, empreinte: emp, origine: 'serveur' }]);
    r = { id: Number(r.id), nom: propre };
  } catch (e) { effacer(); throw e; }
  if (apresValidation(c, renommer)) siAnnulation(c, effacer);
  else renommer();
  return r;
}

/** Démarrage : temporaires laissés par une panne (plus de 10 min) → renommés si leur fichier est enregistré, sinon effacés. */
async function reparerTemporaires(db = pool, { ageMin = 10 * 60 * 1000 } = {}) {
  const DIR = dossierFichiers();
  const out = { renommes: 0, effaces: 0 };
  let sous = [];
  try { sous = fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (_) { return out; }
  for (const d of sous) {
    for (const f of fs.readdirSync(path.join(DIR, d))) {
      if (!TEMP.test(f)) continue;
      const plein = path.join(DIR, d, f);
      if (Date.now() - fs.statSync(plein).mtimeMs < ageMin) continue;   // peut-être une transaction en cours
      const chemin = `${d}/${f.replace(TEMP, '')}`;
      const connu = (await db.query('select 1 from commercial.fichiers where chemin = $1', [chemin])).rowCount > 0;
      if (connu && !fs.existsSync(path.join(DIR, chemin))) { fs.renameSync(plein, path.join(DIR, chemin)); out.renommes++; } else { fs.unlinkSync(plein); out.effaces++; }
    }
  }
  return out;
}

/** Génère, range et indexe un document (ancien gabarit d'OF 0.18 : FF d'un OF sans version technique).
 *  0.21.0 : indexé dans techniques.documents (version_id null) — plus aucune écriture dans fiches.documents.
 *  Seul le type FF/FC est indexé (le VC passe par produireVC). Retourne { fichier, pages, octets }. */
async function produire(c, req, type, { entete, lignes, nom, cible_type, cible_id, index }) {
  // codes-barres par couleur : le gabarit attend l.codes pour la couleur de la page → on éclate ici
  const L = [];
  for (const l of lignes) {
    const couleurs = [...new Set([...(l.couleurs || []).map((x) => x.nom), ...(l.detail || []).map((x) => x.couleur)])];
    if (couleurs.length <= 1) L.push({ ...l, codes: (l.codesParCouleur || {})[couleurs[0] ?? ''] || {} });
    else for (const k of couleurs) L.push({ ...l, couleurs: (l.couleurs || []).filter((x) => x.nom === k).concat((l.couleurs || []).some((x) => x.nom === k) ? [] : [{ nom: k }]),
      detail: (l.detail || []).filter((x) => x.couleur === k), codes: (l.codesParCouleur || {})[k] || {} });
  }
  if (type !== 'FC' && type !== 'FF') throw new Error('produire : type ' + type + ' non indexé (le VC passe par produireVC)');
  const propres = type === 'FF' ? L.map(({ pu_net, pu, remise, prix_net, ...x }) => x) : L;   // FF : aucun prix, par construction
  const r = await U.genererFiches(type, { ...entete, societe: entete.societe || await societe(c) }, propres);
  const fic = await rangerPdf(c, req.utilisateur, { nature: NATURE[type], cible_type, cible_id: String(cible_id), nom, octets: Buffer.from(r.octets) });
  for (const p of r.pages) {
    await c.query(`insert into techniques.documents (type, code, version_id, fichier_id, page, commande_id, commande_numero, client_id, client_nom, saison_code,
        produit_id, reference, designation, couleur, of_id, of_numero, origine, vignette, cree_par)
      values ($1,$2,null,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [type, String(p.code).slice(0, 80), fic.id, p.page, index.commande_id || '', index.commande_numero || '', index.client_id || '', index.client_nom || '', index.saison_code || '',
      p.produit_id || null, p.reference || '', p.designation || '', p.couleur || '', index.of_id || null, index.of_numero || '', index.origine || '',
      String(p.vignette || '').slice(0, 400000), req.utilisateur.id]);
  }
  await S.auditer(c, req, 'fiche_unique_generee', { entite: 'fiche_' + type, entiteId: r.pages[0]?.code || type, details: { type, pages: r.pages.length, fichier: fic.id, origine: index.origine, base: 'techniques', ancienne_fiche: true } });
  return { fichier: fic, pages: r.pages, octets: r.octets };
}

/* ================================================================ 0.20.0 : fiches techniques de commande (base Gestion)
 * Lignes « techniques » : une par techniques.versions (commande × produit × couleur), composition figée dans la version.
 * item = { fiche_id, version_id, numero, produit_id, reference, designation, couleur, detail:[{couleur,taille,qte}], pu, remise,
 *          composition:{config, vues, marquages, couleurs, vignette, commentaire}, saison_code }
 */
function vuesParCouleur(vues, couleur) {
  if (!vues || typeof vues !== 'object') return {};
  const faces = ['front', 'back', 'left', 'right'];
  if (Object.keys(vues).some((k) => faces.includes(k))) return { [couleur || '']: vues };   // vues d'une seule couleur
  return vues;                                                                                // { couleur: { front, back… } }
}
async function lignesTechniques(db, items, { prix }) {
  const out = [];
  for (const it of items) {
    const p = (await db.query('select id, reference, designation, sexe, taillant, collection from pf.produits where id = $1', [it.produit_id])).rows[0] || {};
    const k = it.composition || {};
    const couleur = it.couleur || '';
    const detail = (it.detail || it.quantites || []).filter((x) => +x.qte > 0).map((x) => ({ couleur: x.couleur ?? couleur, taille: String(x.taille || ''), qte: +x.qte }));
    const couleurs = (Array.isArray(k.couleurs) ? k.couleurs : []).map((x) => (typeof x === 'string' ? { nom: x } : x)).filter((x) => x && (x.nom ?? '') === couleur);
    out.push({
      // « T<id> » : ne se confond jamais avec un identifiant de l'ancien schéma fiches (QR /f/T<id>, DTX-FICHE:T<id>)
      fiche_id: 'T' + it.fiche_id, version_id: it.version_id, version: it.numero || 1, produit_id: Number(it.produit_id),
      reference: it.reference || p.reference, designation: it.designation || p.designation || '', collection: it.saison_code || p.collection || '', saison_code: it.saison_code || '',
      sexe: p.sexe, taillant: p.taillant || [], staff: '', detail, vues: vuesParCouleur(k.vues, couleur), marquages: k.marquages || {},
      couleurs: couleurs.length ? couleurs : [{ nom: couleur }], vignette: k.vignette || '', logo: logoDe(k.config),
      tissu: await tissuDe(db, it.produit_id), codesParCouleur: { [couleur]: await codesDe(db, it.produit_id, couleur) },
      ...(prix ? { pu_net: prixNet(it) } : {}),
    });
  }
  return out;
}

/** Éclate les lignes par couleur (codes-barres de la couleur de la page) ; FF : prix retirés. */
function preparer(type, lignes) {
  const L = [];
  for (const l of lignes) {
    const couleurs = [...new Set([...(l.couleurs || []).map((x) => x.nom), ...(l.detail || []).map((x) => x.couleur)])];
    if (couleurs.length <= 1) L.push({ ...l, codes: (l.codesParCouleur || {})[couleurs[0] ?? ''] || {} });
    else for (const k of couleurs) L.push({ ...l, couleurs: (l.couleurs || []).filter((x) => x.nom === k).concat((l.couleurs || []).some((x) => x.nom === k) ? [] : [{ nom: k }]),
      detail: (l.detail || []).filter((x) => x.couleur === k), codes: (l.codesParCouleur || {})[k] || {} });
  }
  return type === 'FF' ? L.map(({ pu_net, pu, remise, prix_net, ...x }) => x) : L;
}

/**
 * FC / FF d'une commande : génère, range (commercial.fichiers) et indexe dans techniques.documents (ajout seul).
 * index = { commande_id, commande_numero, client_id, client_nom, saison_code, of_id, of_numero, origine }. Retourne { fichier, pages, octets }.
 */
async function produireTechnique(c, req, type, { entete, lignes, nom, cible_type, cible_id, index }) {
  if (type !== 'FC' && type !== 'FF') throw new Error('type de fiche technique inconnu : ' + type);
  const r = await U.genererFiches(type, { ...entete, societe: entete.societe || await societe(c) }, preparer(type, lignes));
  const fic = await rangerPdf(c, req.utilisateur, { nature: NATURE[type], cible_type, cible_id: String(cible_id), nom, octets: Buffer.from(r.octets) });
  const versionDe = new Map(lignes.map((l) => [String(l.fiche_id), l.version_id || null]));
  const saisonDe = new Map(lignes.map((l) => [String(l.fiche_id), l.saison_code || '']));   // index : saison choisie seulement (jamais la collection brute)
  for (const p of r.pages) {
    await c.query(`insert into techniques.documents (type, code, version_id, fichier_id, page, commande_id, commande_numero, client_id, client_nom, saison_code,
        produit_id, reference, designation, couleur, of_id, of_numero, origine, vignette, cree_par)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [type, p.code, versionDe.get(String(p.fiche_id)) || null, fic.id, p.page, index.commande_id || '', index.commande_numero || '', index.client_id || '', index.client_nom || '',
      saisonDe.get(String(p.fiche_id)) || index.saison_code || '', p.produit_id || null, p.reference || '', p.designation || '', p.couleur || '', index.of_id || null, index.of_numero || '',
      index.origine || '', String(p.vignette || '').slice(0, 400000), req.utilisateur.id]);
  }
  await S.auditer(c, req, 'fiche_unique_generee', { entite: 'fiche_' + type, entiteId: r.pages[0]?.code || type, details: { type, pages: r.pages.length, fichier: fic.id, origine: index.origine, base: 'techniques' } });
  return { fichier: fic, pages: r.pages, octets: r.octets };
}

/**
 * VC (proposition client) pour le Studio : génère et RANGE le PDF (commercial.fichiers, nature visuel_client) SANS l'indexer
 * (l'appelant l'indexe dans studio.documents_vc). 0.21.10 : quantités affichées. Lignes au format gabarit, ou items
 * « techniques » (avec composition) convertis. Retourne { fichier, pages }.
 */
async function produireVC(c, req, { entete, lignes, nom, cible_type = 'commande_en_cours', cible_id }) {
  const brutes = lignes.some((l) => l && l.composition) ? await lignesTechniques(c, lignes, { prix: true }) : lignes;
  const sansQte = brutes;   // 0.21.10 : les quantités SONT affichées sur le VC (elles viennent du bon de commande client)
  const r = await U.genererFiches('VC', { ...entete, societe: entete.societe || await societe(c) }, preparer('VC', sansQte));
  const fic = await rangerPdf(c, req.utilisateur, { nature: NATURE.VC, cible_type, cible_id: String(cible_id ?? ''), nom, octets: Buffer.from(r.octets) });
  return { fichier: fic, pages: r.pages };
}

/** Génération sans rangement (aperçu à la volée : FF d'une commande en cours, FF d'un OF). */
async function apercu(db, type, entete, lignes) {
  const L = [];
  for (const l of lignes) {
    const couleurs = [...new Set([...(l.couleurs || []).map((x) => x.nom), ...(l.detail || []).map((x) => x.couleur)])];
    if (couleurs.length <= 1) L.push({ ...l, codes: (l.codesParCouleur || {})[couleurs[0] ?? ''] || {} });
    else for (const k of couleurs) L.push({ ...l, couleurs: (l.couleurs || []).filter((x) => x.nom === k).concat((l.couleurs || []).some((x) => x.nom === k) ? [] : [{ nom: k }]),
      detail: (l.detail || []).filter((x) => x.couleur === k), codes: (l.codesParCouleur || {})[k] || {} });
  }
  const propres = type === 'FF' ? L.map(({ pu_net, pu, remise, prix_net, ...x }) => x) : L;
  return U.genererFiches(type, { ...entete, societe: entete.societe || await societe(db) }, propres);
}

/** Lignes d'un OF (FF) : vues/marquages repris de la commande d'origine si elle vient du Studio. */
async function lignesOF(db, of) {
  const p = (await db.query('select id, reference, designation, sexe, taillant, collection from pf.produits where id = $1', [of.produit_id])).rows[0] || {};
  let fiche = null, vues = {}, config = null;
  if (of.fiche_version_id) {
    fiche = (await db.query(`select v.id, v.numero, v.fiche_id, v.config_studio, v.brouillon_id, v.valide_par_nom, v.valide_le from fiches.versions v where v.id = $1`, [of.fiche_version_id])).rows[0];
    config = fiche && fiche.config_studio;
    const lv = fiche ? (await db.query('select donnees from fiches.lignes_vues where fiche_id = $1 order by (brouillon_id = $2) desc, maj_le desc limit 1', [fiche.fiche_id, fiche.brouillon_id || 0])).rows[0] : null;
    vues = (lv && lv.donnees) || {};
  }
  const detail = (of.tailles_couleurs || []).map((x) => ({ couleur: x.couleur || '', taille: x.taille || '', qte: +x.qte || 0 }));
  const couleurs = [...new Set(detail.map((x) => x.couleur))];
  const codes = {};
  for (const k of couleurs.length ? couleurs : ['']) codes[k] = await codesDe(db, of.produit_id, k);
  return { fiche, ligne: {
    fiche_id: fiche ? Number(fiche.fiche_id) : null, version: fiche ? fiche.numero : 1, produit_id: Number(of.produit_id), reference: p.reference, designation: p.designation || of.fiche?.article || '',
    collection: p.collection || '', sexe: p.sexe, taillant: p.taillant || [], staff: '', detail, vues: vues.vues || {}, marquages: vues.marquages || {},
    couleurs: vues.couleurs || [], vignette: vues.vignette || of.fiche?.illustration || '', logo: logoDe(config), tissu: await tissuDe(db, of.produit_id, of.bom_version_id), codesParCouleur: codes,
  } };
}

/* ================================================================ routes : parcours des visuels
 * 0.20.0 : trois sources réunies — techniques.documents (FC/FF des commandes, base Gestion, id « g-<n> »),
 * studio.documents_vc (VC, base Studio via poolStudio, id « s-<n> ») et l'ancien fiches.documents (lecture seule,
 * id « a-<n> » ou entier). Filtre « saison » = « collection » (les deux sont acceptés). Droits par type inchangés. */
const { poolStudio } = require('./db');
const ID_VISUEL = /^(?:([gsa])-)?(\d{1,15})$/;
async function existe(db, table) { return !!(await db.query('select to_regclass($1) t', [table])).rows[0].t; }

/** Lignes uniformes des trois sources pour une liste de filtres. */
async function chercherVisuels(types, q) {
  const out = [];
  const saison = q.saison || q.collection || '';
  const motif = q.q ? '%' + q.q + '%' : null;
  // ancien index 0.18 (lecture seule)
  if (await existe(pool, 'fiches.documents')) {
    const w = ['d.type = any($1)'], p = [types];
    const add = (sql, v) => { p.push(v); w.push(sql.replace(/\$\?/g, '$' + p.length)); };
    if (q.client) add('d.client_id = $?', q.client);
    if (saison) add('d.collection = $?', saison);
    if (q.brouillon) add('d.brouillon_id = $?', q.brouillon);
    if (q.commande) add('(d.commande_id = $? or d.commande_numero = $?)', q.commande);
    // 0.21.9 : une fiche générée avant le lancement de l'OF n'a pas de of_id : on rattache aussi les visuels
    // de la même commande et du même produit, sinon un OF à deux produits n'en montrait qu'un.
    if (q.of) add(`(d.of_id = $? or (d.commande_id = (select commande_id from prod.of where id = ${Number(q.of)})
      and d.produit_id = (select produit_id from prod.of where id = ${Number(q.of)})))`, q.of);
    if (q.produit) add('d.produit_id = $?', q.produit);
    if (motif) add('(d.code ilike $? or d.reference ilike $? or d.designation ilike $? or d.client_nom ilike $? or d.couleur ilike $? or d.commande_numero ilike $? or d.of_numero ilike $?)', motif);
    const r = await pool.query(`select 'a-' || d.id id, d.type, d.code, d.fichier_id::int, d.page, d.client_id, d.client_nom, d.collection, d.produit_id::int, d.reference, d.designation,
        d.couleur, d.fiche_id::int, d.version, d.brouillon_id::int, d.commande_id, d.commande_numero, d.of_id::int, d.of_numero, d.origine, d.vignette, d.cree_le cree_ts,
        coalesce(u.nom_complet, u.identifiant) cree_par_nom
      from fiches.documents d left join noyau.utilisateurs u on u.id = d.cree_par where ${w.join(' and ')} order by d.cree_le desc limit 2000`, p);
    out.push(...r.rows.map((x) => ({ ...x, source: 'ancien' })));
  }
  // FC / FF des commandes (base Gestion)
  const tt = types.filter((t) => t !== 'VC');
  if (tt.length && !q.brouillon) {
    const w = ['d.type = any($1)'], p = [tt];
    const add = (sql, v) => { p.push(v); w.push(sql.replace(/\$\?/g, '$' + p.length)); };
    if (q.client) add('d.client_id = $?', q.client);
    if (saison) add('d.saison_code = $?', saison);
    if (q.commande) add('(d.commande_id = $? or d.commande_numero = $?)', q.commande);
    // 0.21.9 : une fiche générée avant le lancement de l'OF n'a pas de of_id : on rattache aussi les visuels
    // de la même commande et du même produit, sinon un OF à deux produits n'en montrait qu'un.
    if (q.of) add(`(d.of_id = $? or (d.commande_id = (select commande_id from prod.of where id = ${Number(q.of)})
      and d.produit_id = (select produit_id from prod.of where id = ${Number(q.of)})))`, q.of);
    if (q.produit) add('d.produit_id = $?', q.produit);
    if (motif) add('(d.code ilike $? or d.reference ilike $? or d.designation ilike $? or d.client_nom ilike $? or d.couleur ilike $? or d.commande_numero ilike $? or d.of_numero ilike $?)', motif);
    const r = await pool.query(`select 'g-' || d.id id, d.type, d.code, d.fichier_id::int, d.page, d.client_id, d.client_nom, d.saison_code collection, d.produit_id::int, d.reference, d.designation,
        d.couleur, f.id::int fiche_id, coalesce(v.numero, 1) version, null::int brouillon_id, d.commande_id, d.commande_numero, d.of_id::int, d.of_numero, d.origine, d.vignette, d.cree_le cree_ts,
        coalesce(u.nom_complet, u.identifiant) cree_par_nom, d.version_id::int version_id
      from techniques.documents d left join techniques.versions v on v.id = d.version_id left join techniques.fiches f on f.id = v.fiche_id
      left join noyau.utilisateurs u on u.id = d.cree_par where ${w.join(' and ')} order by d.cree_le desc limit 2000`, p);
    out.push(...r.rows.map((x) => ({ ...x, source: 'techniques' })));
  }
  // VC du Studio (base Studio) — filtres OF / produit sans objet (le VC n'a ni OF ni identifiant produit)
  if (types.includes('VC') && !q.of && !q.produit) {
    try {
      const w = ['true'], p = [];
      const add = (sql, v) => { p.push(v); w.push(sql.replace(/\$\?/g, '$' + p.length)); };
      if (q.client) add('d.client_id = $?', q.client);
      if (saison) add('d.saison_code = $?', saison);
      if (q.brouillon) add('d.commande_id = $?', q.brouillon);
      if (q.commande) add('(d.numero_cmd = $? or exists (select 1 from studio.commandes c where c.id = d.commande_id and c.commande_id = $?))', q.commande);
      if (motif) add('(d.code ilike $? or d.reference ilike $? or d.client_nom ilike $? or d.couleur ilike $? or d.numero_cmd ilike $?)', motif);
      const r = await poolStudio.query(`select 's-' || d.id id, 'VC' type, d.code, d.fichier_id::int, d.page, d.client_id, d.client_nom, d.saison_code collection, null::int produit_id,
          d.reference, '' designation, d.couleur, null::int fiche_id, coalesce(v.numero, 1) version, d.commande_id::int brouillon_id, coalesce(c.commande_id, '') commande_id,
          d.numero_cmd commande_numero, null::int of_id, '' of_numero, 'studio' origine, d.vignette, d.cree_le cree_ts, d.cree_par
        from studio.documents_vc d left join studio.versions v on v.id = d.version_id left join studio.commandes c on c.id = d.commande_id
        where ${w.join(' and ')} order by d.cree_le desc limit 2000`, p);
      const noms = r.rows.length ? Object.fromEntries((await pool.query('select id, coalesce(nom_complet, identifiant) n from noyau.utilisateurs where id = any($1::int[])',
        [[...new Set(r.rows.map((x) => x.cree_par).filter(Boolean))]])).rows.map((x) => [x.id, x.n])) : {};
      out.push(...r.rows.map(({ cree_par, ...x }) => ({ ...x, cree_par_nom: noms[cree_par] || null, source: 'studio' })));
    } catch (e) { if (process.env.ERP_DEBUG_ERR) console.error('visuels : base Studio', e.message); }   // base Studio injoignable : les autres sources restent lisibles
  }
  return out;
}

/** Document d'un visuel (pour son PDF) : { type, code, page, chemin, nom } ou null. */
async function documentVisuel(idBrut) {
  const m = String(idBrut).match(ID_VISUEL);
  if (!m) return null;
  const [, src = 'a', n] = m;
  if (src === 's') {
    const d = (await poolStudio.query('select code, page, fichier_id from studio.documents_vc where id = $1', [n])).rows[0];
    if (!d) return null;
    const f = (await pool.query('select chemin, nom from commercial.fichiers where id = $1 and not annule', [d.fichier_id])).rows[0];
    return f ? { type: 'VC', code: d.code, page: d.page, chemin: f.chemin, nom: f.nom } : null;
  }
  const table = src === 'g' ? 'techniques.documents' : 'fiches.documents';
  if (src === 'a' && !(await existe(pool, table))) return null;
  return (await pool.query(`select d.type, d.code, d.page, f.chemin, f.nom from ${table} d join commercial.fichiers f on f.id = d.fichier_id where d.id = $1 and not f.annule`, [n])).rows[0] || null;
}

async function routes(app) {
  const lecture = async (req, reply) => { const r = await S.exigerConnexion()(req, reply); if (reply.sent) return r;
    if (!typesLisibles(req.droits).length) return reply.code(403).send({ erreur: 'interdit', message: 'Vos droits ne permettent pas de consulter les fiches.' }); };

  // Listes des filtres (clients, saisons/collections) — limitées aux types lisibles
  app.get('/api/visuels/filtres', { preHandler: lecture }, async (req) => {
    const t = typesLisibles(req.droits);
    const L = await chercherVisuels(t, {});
    const cl = new Map(), co = new Map();
    for (const x of L) {
      if (x.client_id) { const c = cl.get(x.client_id) || { id: x.client_id, nom: x.client_nom, n: 0 }; c.n++; if (!c.nom) c.nom = x.client_nom; cl.set(x.client_id, c); }
      if (x.collection) co.set(x.collection, (co.get(x.collection) || 0) + 1);
    }
    const sais = [...co.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([code, n]) => ({ code, n }));
    return { types: t.map((k) => ({ code: k, libelle: LIBELLE[k] })), clients: [...cl.values()].sort((a, b) => String(a.nom).localeCompare(String(b.nom))),
      collections: sais, saisons: sais };
  });

  // Liste filtrée : client × saison (ou collection) × type (+ recherche, commande, OF, produit) ; dernière version par défaut
  app.get('/api/visuels', { preHandler: lecture, schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    client: { type: 'string', maxLength: 40 }, collection: { type: 'string', maxLength: 60 }, saison: { type: 'string', maxLength: 60 }, type: { type: 'string', enum: ['VC', 'FC', 'FF'] },
    q: { type: 'string', maxLength: 80 }, brouillon: { type: 'integer' }, commande: { type: 'string', maxLength: 60 }, of: { type: 'integer' },
    produit: { type: 'integer' }, historique: { type: 'boolean' }, limite: { type: 'integer', minimum: 1, maximum: 500 } } } } }, async (req) => {
    const q = req.query, t = typesLisibles(req.droits);
    const types = q.type ? t.filter((k) => k === q.type) : t;
    if (!types.length) return { visuels: [], total: 0 };
    let rows = (await chercherVisuels(types, q)).sort((a, b) => (b.cree_ts - a.cree_ts) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
    // par défaut : la DERNIÈRE génération de chaque code (le parcours ne montre pas les doublons d'aperçu)
    if (!q.historique) {
      const vus = new Set();
      rows = rows.filter((r) => { const k = [r.code, r.of_id || 0, r.commande_numero].join('|'); if (vus.has(k)) return false; vus.add(k); return true; });
    }
    const pad = (n) => String(n).padStart(2, '0');
    const ts = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`; };
    const visuels = rows.slice(0, q.limite || 300).map(({ cree_ts, ...r }) => ({ ...r, saison: r.collection, cree_le: ts(cree_ts), libelle_type: LIBELLE[r.type] }));
    return { visuels, total: visuels.length };
  });

  // PDF d'un visuel : la page seule (?entier=true : le document complet). id : « g-<n> », « s-<n> », « a-<n> » ou entier (ancien).
  app.get('/api/visuels/:id/pdf', { preHandler: lecture, schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 20 } } },
    querystring: { type: 'object', additionalProperties: false, properties: { entier: { type: 'boolean' } } } } }, async (req, reply) => {
    if (!ID_VISUEL.test(req.params.id)) return reply.code(400).send({ erreur: 'requete_invalide', message: 'Identifiant de visuel invalide.' });
    const d = await documentVisuel(req.params.id);
    if (!d) return reply.code(404).send({ erreur: 'introuvable', message: 'Visuel introuvable.' });
    if (!typesLisibles(req.droits).includes(d.type)) return reply.code(403).send({ erreur: 'interdit', message: d.type === 'FC' ? 'La fiche commerciale est chiffrée : elle demande de voir les prix.' : 'Vos droits ne permettent pas d’ouvrir ce visuel.' });
    const octets = require('./routes-fichiers').lireOctets(d.chemin);
    const out = req.query.entier ? octets : Buffer.from(await U.extrairePage(octets, d.page));
    reply.header('content-type', 'application/pdf').header('Cache-Control', 'private, max-age=600')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent((req.query.entier ? d.nom : d.code + '.pdf'))}`);
    return reply.send(out);
  });
}

module.exports = { typesLisibles, lignesBrouillon, lignesOF, produire, apercu, societe, prixNet, routes, NATURE, LIBELLE,
  lignesTechniques, produireTechnique, produireVC, preparer, rangerPdf, reparerTemporaires };
