'use strict';
// Module 1 (catalogue + modèles 3D du studio), module 2 (gestion commerciale 3.3.0 en réseau),
// registres simples (fournisseurs, articles matières), suivi des sauvegardes.
// Règle CDC § 5.2 : un montant non autorisé n'est jamais envoyé → D.masquer() sur chaque réponse.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool, transaction } = require('./db');
const S = require('./securite');
const D = require('./droits');
const P = require('./prix-studio');
const V = require('./ventes');
const C = require('./calculs');
const ST = require('./stocks');

const GLB_DIR = process.env.ERP_GLB_DIR || '/data/glb';
const FACTORY = process.env.ERP_CATALOGUE_USINE || '/data/catalogue-usine.json';
const SAUVEGARDES = process.env.ERP_SAUVEGARDES || '/data/sauvegardes';
const erreur = (reply, code, err, message) => reply.code(code).send({ erreur: err, message });
const exige = (f, a) => S.exigerConnexion({ droit: [f, a] });

// ------------------------------------------------------------------ catalogue
// Champs de prix du catalogue (tarifs du studio) retirés sans le droit « prix ».
function catalogueMasque(eff, c) {
  if (!c || D.voit(eff, 'prix')) return c;
  return require('./catalogue-3d').masquerTarifs(c);
}

// 0.20.0 (contrat v2) : les réglages 3D sont dans la base STUDIO (reglages3d.catalogue) — lib/catalogue-3d.js.
// L'argument (ancien client Gestion) est ignoré : la lecture passe toujours par la base Studio.
async function lireCatalogue(_db) {
  return require('./catalogue-3d').lire();
}

// Une seule source de vérité : la société, la TVA, le timbre et les préfixes viennent des Paramètres ERP
// (module 10), pas du catalogue. Le studio et la Gestion 3.3.0 les lisent ici sans modification.
async function avecParametres(db, donnees) {
  const c = structuredClone(donnees);
  const s = (await db.query('select nom, adresse, ville, telephone, email, web, mf, rc, banque, rib, logo, mentions from parametres.societe where id = 1')).rows[0];
  if (s) c.company = { name: s.nom, address: s.adresse, city: s.ville, phone: s.telephone, email: s.email, web: s.web, mf: s.mf, rc: s.rc, bank: s.banque, rib: s.rib, logo: s.logo, mentions: s.mentions };
  const f = (await db.query(`select distinct on (code) code, valeur::float8 as v from parametres.fiscalite
      where en_vigueur_le <= current_date order by code, en_vigueur_le desc`)).rows;
  const fv = Object.fromEntries(f.map((x) => [x.code, x.v]));
  const n = Object.fromEntries((await db.query('select type, prefixe from parametres.numerotation')).rows.map((x) => [x.type, x.prefixe]));
  c.gestion = { ...(c.gestion || {}) };
  if (fv.tva_normale !== undefined) c.gestion.tva = fv.tva_normale;
  if (fv.timbre_fiscal !== undefined) c.gestion.timbre = fv.timbre_fiscal;
  c.gestion.fodec = fv.fodec || 0; // 0.9.1 : FODEC des ventes locales (Paramètres › Fiscalité)
  c.gestion.multiBL = ((await db.query(`select valeur from parametres.options where code = 'facturation_multi_bl'`)).rows[0]?.valeur ?? 'oui') === 'oui'; // 0.13.0
  for (const [k, t] of [['orderPrefix', 'commande'], ['blPrefix', 'bl'], ['invoicePrefix', 'facture'], ['receiptPrefix', 'recu']]) if (n[t]) c.gestion[k] = n[t];
  return c;
}

// ------------------------------------------------------------------ commercial
const COLS = ['clients', 'orders', 'bls', 'invoices'];
const DROIT_COL = { clients: 'commercial.clients', orders: 'commercial.commandes', bls: 'commercial.bl', invoices: 'commercial.factures' };
const rid = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex').slice(0, 5);
const KIND = { order: 'commande', bl: 'bl', invoice: 'facture', receipt: 'recu' };

async function lireGestion(eff) {
  const r = await pool.query('select collection, donnees from commercial.documents order by cree_le, id');
  const out = { version: 1, counters: {}, clients: [], orders: [], bls: [], invoices: [] };
  for (const x of r.rows) if (D.peut(eff, DROIT_COL[x.collection], 'lire')) out[x.collection].push(x.donnees);
  const c = await pool.query('select type, annee, dernier from parametres.compteurs');
  const inv = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [v, k]));
  for (const x of c.rows) if (inv[x.type]) out.counters[`${inv[x.type]}:${x.annee}`] = x.dernier;
  out.revision = Number((await pool.query('select n from commercial.revision')).rows[0].n);
  // sans le droit « prix » : lignes, avances, règlements, totaux retirés ; factures entièrement masquées
  if (!D.voit(eff, 'prix')) { out.invoices = []; for (const k of ['orders', 'bls']) out[k] = D.masquer(eff, out[k]); }
  return out;
}

// ------------------------------------------------------------------ 0.9.1 : modification des lignes (facture, BL)
// Une facture émise reste modifiable tant qu'elle n'est pas réglée (décision de l'utilisateur du 22/10/2026) :
// ni règlement, ni avoir, ni encaissement comptable, ni référence El Fatoora (TTN). Le numéro ne change pas,
// chaque modification est tracée dans l'audit (lignes avant / après). Sinon : avoir.
const r3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const signLignes = (L) => JSON.stringify((L || []).map((l) => [String(l.designation || ''), r3(l.qty), r3(l.pu), +l.remise || 0, l.article || '', !!l.service, l.lineIds || [], l.qtyBy || {}]));
const signBL = (L) => JSON.stringify((L || []).map((l) => [l.lineId, +l.qty || 0]));
const resumeLignes = (L) => (L || []).map((l) => ({ designation: l.designation, qte: +l.qty || 0, pu: l.pu, remise: +l.remise || 0 }));
const leveM = (code, message) => Object.assign(new Error(message), { statusCode: 400, code });

async function autresDocs(c, col, orderId, sauf) {
  return (await c.query(`select donnees from commercial.documents where collection = $1 and donnees->>'orderId' = $2 and id <> $3`, [col, orderId, sauf])).rows.map((x) => x.donnees);
}
// 0.13.0 : commandes d'une facture (multi-BL : orderIds ; ancienne facture : orderId)
const idsCommandes = (f) => (Array.isArray(f?.orderIds) && f.orderIds.length ? f.orderIds : f?.orderId ? [f.orderId] : []);
const cmdLigne = (f, l) => l.orderId || (idsCommandes(f).length === 1 ? idsCommandes(f)[0] : f.orderId || '');
/** Quantités déjà facturées par ligne de commande (factures non annulées, sauf `sauf`), multi-BL compris. */
async function dejaFacture(c, orderId, sauf) {
  const r = await c.query(`select donnees from commercial.documents where collection = 'invoices' and id <> $2 and donnees->>'status' <> 'annulee'
    and (donnees->>'orderId' = $1 or donnees->'orderIds' ? $1)`, [orderId, sauf || '']);
  const deja = {};
  for (const { donnees: f } of r.rows) for (const l of f.lines || []) { if (cmdLigne(f, l) !== orderId) continue; for (const id of l.lineIds || []) deja[id] = (deja[id] || 0) + (+(l.qtyBy || {})[id] || 0); }
  return deja;
}
/** Lignes rattachées à un BL (blId) : quantité par ligne de commande ≤ quantité livrée par ce BL (prestations exclues). */
async function controlerQtesBL(c, rec) {
  const parBL = {};
  for (const l of rec.lines || []) if (l.blId) for (const id of l.lineIds || []) ((parBL[l.blId] ||= {})[id] = (parBL[l.blId][id] || 0) + (+(l.qtyBy || {})[id] || 0));
  for (const [blId, q] of Object.entries(parBL)) {
    if (!idsBL(rec).includes(blId)) throw leveM('bl_hors_facture', 'Une ligne est rattachée à un BL qui ne fait pas partie de la facture.');
    const b = (await c.query(`select donnees from commercial.documents where collection = 'bls' and id = $1`, [blId])).rows[0]?.donnees;
    if (!b) throw leveM('bl_introuvable', 'BL introuvable.');
    const livre = {}; for (const x of b.lines || []) livre[x.lineId] = (livre[x.lineId] || 0) + (+x.qty || 0);
    const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [b.orderId])).rows[0]?.donnees;
    const serv = new Set(((o && o.lines) || []).filter((x) => x.service || x.artType === 'prestation').map((x) => x.id));
    for (const [id, n] of Object.entries(q)) {
      if (serv.has(id)) continue;
      if (livre[id] === undefined) throw leveM('ligne_hors_bl', `Une ligne de la facture ne figure pas sur le BL ${b.number}.`);
      if (n > livre[id] + 0.0005) throw leveM('trop_facture', `BL ${b.number} : ${livre[id]} pièce(s) livrée(s) au plus pour cette ligne (facturé : ${n}).`);
    }
  }
}
const idsBL = (f) => (Array.isArray(f?.blIds) ? f.blIds : []);
/**
 * 0.13.0 : création d'une facture rattachée à un ou plusieurs BL.
 * BL existants, non annulés, d'un même client, jamais déjà facturés (verrou par BL : deux postes ne facturent pas le même BL).
 * Les commandes de la facture (orderIds) sont exactement celles des BL (+ éventuelle commande d'une facture « reste »).
 */
async function controlerFactureBL(c, rec) {
  const ids = idsBL(rec);
  if (!ids.length) return;
  if (new Set(ids).size !== ids.length) throw leveM('bl_double', 'Un même BL figure deux fois dans la facture.');
  if (ids.length > 200) throw leveM('bl_trop', 'Trop de BL dans une seule facture (200 au plus).');
  for (const id of ids.slice().sort()) await c.query('select pg_advisory_xact_lock(727013, hashtext($1))', [id]);
  const bls = [];
  for (const id of ids) {
    const b = (await c.query(`select donnees from commercial.documents where collection = 'bls' and id = $1 for update`, [id])).rows[0]?.donnees;
    if (!b) throw leveM('bl_introuvable', 'Un des BL sélectionnés est introuvable.');
    if (b.status === 'annule') throw leveM('bl_annule', `Le BL ${b.number} est annulé : il ne se facture pas.`);
    const fac = (await c.query(`select donnees->>'number' n from commercial.documents where collection = 'invoices' and id <> $2 and donnees->>'status' <> 'annulee' and donnees->'blIds' ? $1 limit 1`, [id, rec.id || ''])).rows[0];
    if (fac) throw leveM('bl_deja_facture', `Le BL ${b.number} est déjà facturé (${fac.n}).`);
    bls.push(b);
  }
  const cli = new Set(bls.map((b) => b.client?.id || b.client?.name || ''));
  if (cli.size > 1) throw leveM('bl_clients_differents', 'Les BL sélectionnés appartiennent à des clients différents : une facture ne regroupe que les BL d’un même client.');
  if ((rec.client?.id || rec.client?.name || '') !== [...cli][0]) throw leveM('bl_client_facture', 'Le client de la facture doit être celui des BL.');
  const cmds = new Set(bls.map((b) => b.orderId).filter(Boolean));
  for (const oid of idsCommandes(rec)) if (!cmds.has(oid)) throw leveM('commande_hors_bl', 'La facture cite une commande qui ne correspond à aucun des BL sélectionnés.');
  for (const l of rec.lines || []) if (l.orderId && !cmds.has(l.orderId)) throw leveM('commande_hors_bl', 'Une ligne de la facture vient d’une commande qui ne correspond à aucun des BL sélectionnés.');
}

async function controlerLignesFacture(c, rec, avant) {
  if (avant.ttnRef) throw leveM('facture_ttn', `La facture ${avant.number} a une référence El Fatoora (TTN) : elle ne se modifie plus. Établissez un avoir.`);
  if ((rec.payments || []).length || (avant.payments || []).length) throw leveM('facture_reglee', `La facture ${avant.number} a déjà un règlement : ses lignes ne se modifient plus. Établissez un avoir (Commercial › Avoirs).`);
  const av = (await c.query(`select string_agg(numero, ', ') n from ventes.documents where type = 'avoir' and facture_id = $1 and statut = 'emis'`, [avant.id])).rows[0].n;
  if (av) throw leveM('facture_avec_avoir', `La facture ${avant.number} a un avoir (${av}) : ses lignes ne se modifient plus.`);
  for (const k of ['date', 'currency', 'export', 'pricesTTC']) if (JSON.stringify(rec[k] ?? null) !== JSON.stringify(avant[k] ?? null)) throw leveM('champ_fige', 'La date, la devise et le mode de prix d’une facture émise ne changent pas.');
  for (const k of ['tva', 'timbre', 'fodec']) if (r3(rec[k]) !== r3(avant[k])) throw leveM('champ_fige', 'Les taux de TVA, FODEC et le timbre d’une facture émise ne changent pas.');
  if ((rec.client?.id || '') !== (avant.client?.id || '')) throw leveM('champ_fige', 'Le client d’une facture émise ne change pas.');
  const L = rec.lines;
  if (!Array.isArray(L) || !L.length) throw leveM('lignes_absentes', 'Une facture garde au moins une ligne : pour tout retirer, annulez-la (ou établissez un avoir).');
  L.forEach((l, i) => {
    if (!String(l.designation || '').trim()) throw leveM('ligne_invalide', `Ligne ${i + 1} : la désignation est obligatoire.`);
    if (!(+l.qty > 0) || +l.qty > 1e7) throw leveM('ligne_invalide', `Ligne ${i + 1} : la quantité doit être supérieure à 0.`);
    if (!(+l.pu >= 0) || +l.pu > 1e8) throw leveM('ligne_invalide', `Ligne ${i + 1} : le prix unitaire doit être positif.`);
    if (!(+(l.remise || 0) >= 0 && +(l.remise || 0) <= 100)) throw leveM('ligne_invalide', `Ligne ${i + 1} : la remise est comprise entre 0 et 100 %.`);
    if (l.lineIds) {
      const ids = l.lineIds, qb = l.qtyBy || {};
      if (Object.keys(qb).some((k) => !ids.includes(k))) throw leveM('ligne_invalide', `Ligne ${i + 1} : quantités par taille incohérentes.`);
      if (r3(ids.reduce((s, id) => s + (+qb[id] || 0), 0)) !== r3(l.qty)) throw leveM('ligne_invalide', `Ligne ${i + 1} : la quantité doit être la somme des quantités par taille.`);
    }
  });
  // une ligne issue d'une commande ne dépasse jamais ce qui reste à facturer sur cette commande
  // 0.13.0 : facture multi-BL → plusieurs commandes ; chaque ligne porte son orderId (sinon la commande unique de la facture)
  const cmdDe = (l) => l.orderId || (idsCommandes(avant).length === 1 ? idsCommandes(avant)[0] : avant.orderId || '');
  for (const oid of [...new Set([...L, ...(avant.lines || [])].filter((l) => (l.lineIds || []).length).map(cmdDe).filter(Boolean))]) {
    const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [oid])).rows[0]?.donnees;
    if (!o) continue;
    const Lo = L.filter((l) => cmdDe(l) === oid), Ao = (avant.lines || []).filter((l) => cmdDe(l) === oid);
    // 0.10.1 : ligne issue d'une commande saisie en Infographie (Studio 3D) → seuls le prix et la remise se modifient
    const studio = new Set((o.lines || []).filter((x) => x.src === 'studio').map((x) => x.id));
    const sig = (l) => JSON.stringify([String(l.designation || '').trim(), Object.entries(l.qtyBy || {}).sort()]);
    const avantSig = new Map(Ao.filter((l) => (l.lineIds || []).some((id) => studio.has(id))).map((l) => [(l.lineIds || []).slice().sort().join(','), sig(l)]));
    for (const l of Lo) {
      if (!(l.lineIds || []).some((id) => studio.has(id))) continue;
      const k = (l.lineIds || []).slice().sort().join(',');
      if (!avantSig.has(k) || avantSig.get(k) !== sig(l)) throw leveM('ligne_infographie', `« ${l.designation} » vient d’une commande saisie en Infographie : seuls le prix et la remise se modifient (pour retirer des pièces, établissez un avoir).`);
    }
    const deja = await dejaFacture(c, o.id, avant.id);
    const ici = {}, avantQ = {};
    for (const l of Lo) for (const id of l.lineIds || []) ici[id] = (ici[id] || 0) + (+(l.qtyBy || {})[id] || 0);
    for (const l of Ao) for (const id of l.lineIds || []) avantQ[id] = (avantQ[id] || 0) + (+(l.qtyBy || {})[id] || 0);
    for (const [id, q] of Object.entries(ici)) {
      const ol = (o.lines || []).find((x) => x.id === id);
      if (!ol) { // ligne retirée de la commande après facturation : on peut baisser, pas augmenter
        if (q > (avantQ[id] || 0) + 0.0005) throw leveM('trop_facture', 'Cette ligne n’existe plus dans la commande : sa quantité ne peut que baisser.');
        continue;
      }
      const max = r3((+ol.qty || 0) - (deja[id] || 0));
      if (q > max + 0.0005) throw leveM('trop_facture', `« ${ol.designation}${ol.size ? ' ' + ol.size : ''} » : ${max} au plus à facturer (commande ${o.number} : ${+ol.qty || 0}, déjà facturé ailleurs : ${deja[id] || 0}).`);
    }
  }
  // 0.13.0 : une ligne rattachée à un BL ne dépasse jamais la quantité livrée par ce BL
  await controlerQtesBL(c, rec);
  if (r3(C.totauxFacture(rec).net) < r3(rec.advance) - 0.0005) throw leveM('avance_superieure', 'Le net de la facture deviendrait inférieur à l’avance déjà déduite.');
}
async function controlerLignesBL(c, rec, avant) {
  if (avant.status === 'annule') throw leveM('bl_annule', 'Un BL annulé ne se modifie plus.');
  const fac = (await c.query(`select donnees->>'number' n from commercial.documents where collection = 'invoices' and donnees->>'status' <> 'annulee' and donnees->'blIds' ? $1 limit 1`, [avant.id])).rows[0];
  if (fac) throw leveM('bl_facture', `Ce BL est facturé (${fac.n}) : il ne se modifie plus. Corrigez par un avoir sur la facture, ou annulez d’abord la facture.`);
  for (const k of ['orderId', 'number', 'date']) if ((rec[k] ?? '') !== (avant[k] ?? '')) throw leveM('champ_fige', 'Le numéro, la date et la commande d’un BL ne changent pas.');
  const L = rec.lines;
  if (!Array.isArray(L) || !L.length) throw leveM('lignes_absentes', 'Un BL garde au moins une ligne : pour tout retirer, annulez-le.');
  const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [avant.orderId])).rows[0]?.donnees;
  if (!o) throw leveM('commande_introuvable', 'Commande du BL introuvable.');
  const deja = {};
  for (const b of await autresDocs(c, 'bls', o.id, avant.id)) if (b.status !== 'annule') for (const l of b.lines || []) deja[l.lineId] = (deja[l.lineId] || 0) + (+l.qty || 0);
  const vus = new Set();
  for (const l of L) {
    const ol = (o.lines || []).find((x) => x.id === l.lineId);
    if (!ol || vus.has(l.lineId)) throw leveM('ligne_invalide', 'Une ligne du BL ne correspond pas à la commande.');
    vus.add(l.lineId);
    if (!(Number.isInteger(+l.qty) && +l.qty > 0)) throw leveM('ligne_invalide', `« ${ol.designation} » : la quantité livrée est un nombre entier supérieur à 0 (pour retirer la ligne, supprimez-la).`);
    const max = (+ol.qty || 0) - (deja[l.lineId] || 0);
    if (+l.qty > max) throw leveM('trop_livre', `« ${ol.designation}${ol.size ? ' ' + ol.size : ''} » : ${max} au plus (commande ${o.number} : ${+ol.qty || 0}, déjà livré par d’autres BL : ${deja[l.lineId] || 0}).`);
  }
}

// ------------------------------------------------------------------ registres
const REGISTRES = {
  fournisseurs: { droit: 'compta_fournisseurs.fournisseurs', champs: ['code', 'nom', 'contact', 'telephone', 'email', 'adresse', 'ville', 'mf', 'categorie', 'conditions', 'note'], requis: ['nom'] },
  articles_mp: { droit: 'stock_mp.articles', champs: ['code', 'designation', 'famille', 'unite', 'couleur', 'fournisseur', 'fournisseur_id', 'stock_mini', 'emplacement', 'prix_achat', 'note'], requis: ['designation', 'unite'] },
};

module.exports = async function routesMetier(app) {
  await require('./routes-fournisseurs')(app);
  // ============ Infographie : catalogue ============
  app.get('/api/infographie/catalogue', { preHandler: exige('infographie.catalogue', 'lire') }, async (req, reply) => {
    const r = await lireCatalogue(pool);
    if (!r) return erreur(reply, 404, 'introuvable', 'Catalogue introuvable sur le serveur.');
    const c = await avecParametres(pool, r.donnees);
    return { catalogue: catalogueMasque(req.droits, c), version: r.version, maj_le: r.maj_le, prix_visibles: D.voit(req.droits, 'prix'), prix_produits: D.voit(req.droits, 'prix') || D.voit(req.droits, 'prix_produits') };
  });
  // Même catalogue, au format brut attendu par le studio (servi aussi sous /studio/catalogue.json par Nginx).
  app.get('/api/infographie/catalogue-brut', { preHandler: exige('infographie.catalogue', 'lire') }, async (req, reply) => {
    const r = await lireCatalogue(pool);
    if (!r) return erreur(reply, 404, 'introuvable', 'Catalogue introuvable sur le serveur.');
    return catalogueMasque(req.droits, await avecParametres(pool, r.donnees));
  });
  app.get('/api/infographie/catalogue-usine', { preHandler: exige('infographie.catalogue', 'modifier') }, async (req, reply) => {
    try { return catalogueMasque(req.droits, JSON.parse(fs.readFileSync(FACTORY, 'utf8'))); } catch (_) { return erreur(reply, 404, 'introuvable', 'Catalogue d’usine introuvable.'); }
  });
  app.put('/api/infographie/catalogue', {
    preHandler: exige('infographie.catalogue', 'modifier'), bodyLimit: 20 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['catalogue'], properties: { catalogue: { type: 'object' }, version: { type: 'integer' } } } },
  }, async (req, reply) => {
    const c = req.body.catalogue;
    const objet = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
    if (!Array.isArray(c.catalog) || !objet(c.shop) || !objet(c.models)
      || (c.gestion !== undefined && !objet(c.gestion))
      || (c.shop.articles !== undefined && (!objet(c.shop.articles) || !Object.values(c.shop.articles).every(objet)))) {
      return erreur(reply, 400, 'catalogue_invalide', 'Catalogue invalide.');
    }
    const K3 = require('./catalogue-3d');
    try {
      // 0.21.0 : modèle retiré du catalogue (écran ou « Réinitialiser ») → refus 409 modele_utilise s'il a servi (commande
      // Studio, VC) ; sinon ses liaisons aux références sont supprimées dans la même transaction Studio.
      const r = await K3.remplacerProtege(c, { utilisateurId: req.utilisateur.id, version: req.body.version,
        conserverTarifs: !D.voit(req.droits, 'prix') });
      const resume = (x) => ({ produits: (x?.catalog || []).length, modeles: Object.keys(x?.models || {}).length, couleurs: (x?.shop?.colors || []).length });
      // audit dans noyau (base Gestion), après l'écriture Studio
      await transaction(async (g) => {
        await S.auditer(g, req, 'catalogue_modifie', { entite: 'catalogue', entiteId: 1, avant: resume(r.avant), apres: resume(c),
          details: { base: 'studio', version: r.version, ...(r.retires.length ? { modeles_retires: r.retires } : {}) } });
        const ids = [...new Set(r.delies.map((x) => x.produit_id))];
        if (ids.length) {
          const reste = new Set((await K3.modelesReferences()).filter((x) => ids.includes(x.produit_id)).map((x) => x.produit_id));
          const sans = ids.filter((id) => !reste.has(id));
          if (sans.length) await g.query('update pf.produits set modele_3d = false where id = any($1::bigint[])', [sans]);
        }
        for (const l of r.delies) await S.auditer(g, req, 'produit_modele_delie', { entite: 'produit_fini', entiteId: l.produit_id,
          details: { reference: l.reference, modele: l.modele_id, motif: 'modele_supprime' } });
      });
      return { ok: true, version: r.version, ...(r.retires.length ? { modeles_retires: r.retires, liaisons_retirees: r.delies.length } : {}) };
    } catch (e) {
      if (e.reponse) { const [code, err, message, extra] = e.reponse; return reply.code(code).send({ erreur: err, message, ...extra }); }
      throw e;
    }
  });

  // Modèles GLB : envoi (contrôle de l'en-tête glTF) et lecture
  app.addContentTypeParser('model/gltf-binary', { parseAs: 'buffer', bodyLimit: 60 * 1024 * 1024 }, (req, body, done) => done(null, body));
  app.post('/api/infographie/modeles/:id', { preHandler: exige('infographie.catalogue', 'modifier'), bodyLimit: 60 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 20 || b.toString('latin1', 0, 4) !== 'glTF') return erreur(reply, 400, 'glb_invalide', 'Ce n’est pas un fichier .glb valide (CLO : Fichier ▸ Exporter ▸ glTF, format GLB).');
    const id = String(req.params.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 60) || 'modele';
    const nom = `${id}-${Date.now().toString(36)}.glb`;
    fs.mkdirSync(GLB_DIR, { recursive: true });
    fs.writeFileSync(path.join(GLB_DIR, nom), b);
    await S.auditer(pool, req, 'modele_3d_ajoute', { entite: 'modele_3d', entiteId: nom, details: { taille: b.length } });
    return { url: '/api/infographie/modeles/' + nom, size: b.length };
  });
  app.get('/api/infographie/modeles/:nom', { preHandler: exige('infographie.catalogue', 'lire') }, async (req, reply) => {
    const nom = path.basename(String(req.params.nom));
    if (!/^[a-z0-9_-]+\.glb$/i.test(nom)) return erreur(reply, 400, 'nom_invalide', 'Nom de fichier invalide.');
    const f = path.join(GLB_DIR, nom);
    if (!fs.existsSync(f)) return erreur(reply, 404, 'introuvable', 'Modèle 3D introuvable.');
    reply.header('Cache-Control', 'private, max-age=86400').type('model/gltf-binary');
    return reply.send(fs.createReadStream(f));
  });

  // ============ Commercial : gestion 3.3.0 ============
  app.get('/api/commercial/gestion', { preHandler: S.exigerConnexion() }, async (req) => lireGestion(req.droits));
  // ---------------------------------------------------------------- 0.21.25 : archives et désarchivage
  // Un client archivé garde TOUS ses documents archivés en bloc. On peut les consulter et les désarchiver
  // par sélection, après contrôle des doublons (client, numéros de commande / BL / facture / devis / proforma).
  const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  // ---------------------------------------------------------------- 0.21.39 : import de clients depuis le fichier XML de l'ancien logiciel
  // Le fichier (WINDEV_TABLE, ISO-8859-1 ou UTF-8) arrive en base64 depuis l'écran. Deux temps obligatoires :
  // apercu = true  -> ne RIEN écrire en base, seulement compter et montrer le résultat ;
  // apercu = false -> créer les fiches manquantes. Un client dont le nom existe déjà (fiche active) est ignoré.
  app.post('/api/clients/importer-xml', {
    preHandler: S.exigerConnexion(), bodyLimit: 40 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['fichier'], additionalProperties: false,
      properties: { fichier: { type: 'string' }, apercu: { type: 'boolean' } } } },
  }, async (req, reply) => {
    if (!D.peut(req.droits, 'commercial.clients', 'creer')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de créer un client.');
    let buf = null;
    try { buf = Buffer.from(String(req.body.fichier).replace(/^data:[^,]*,/, ''), 'base64'); } catch (e) { buf = null; }
    if (!buf || !buf.length) return erreur(reply, 400, 'fichier_vide', 'Le fichier XML n’a pas pu être lu.');
    const lus = require('./import-clients-xml').lireClients(buf);
    if (!lus.length) return erreur(reply, 400, 'aucun_client', 'Aucune fiche client reconnue : ce fichier ne semble pas être l’export XML de l’ancien logiciel.');
    const t = (v, n) => String(v ?? '').trim().slice(0, n || 200);
    const norm = (v) => t(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
    return transaction(async (c) => {
      const actifs = new Map((await c.query(`select id, donnees from commercial.documents where collection = 'clients'
        and donnees->'archive'->>'le' is null and coalesce(donnees->>'archived','false') <> 'true'`)).rows
        .map((x) => [norm(x.donnees.name), x.id]));
      const vus = new Map();       // doublons À L'INTÉRIEUR du fichier
      const crees = [], deja = [], invalides = [], doublons_xml = [], a_completer = [];
      const pays = new Map();
      for (const [i, l] of lus.entries()) {
        const nom = t(l.name, 120);
        if (!nom) { invalides.push({ ligne: i + 1, motif: 'Raison sociale vide.' }); continue; }
        const k = norm(nom);
        if (actifs.has(k)) { deja.push({ ligne: i + 1, nom, motif: 'Client déjà présent dans l’ERP.' }); continue; }
        if (vus.has(k)) { doublons_xml.push({ ligne: i + 1, nom, motif: 'Nom en double dans le fichier (n° ' + vus.get(k) + ').' }); continue; }
        vus.set(k, l.code_ancien || String(i + 1));
        pays.set(l.pays || 'Tunisie', (pays.get(l.pays || 'Tunisie') || 0) + 1);
        if (l.incomplet) a_completer.push(nom);
        if (!req.body.apercu) {
          const id = 'imp' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
          const doc = {
            id, name: nom, groupe: t(l.groupe, 120), type_client: l.type_client, devise: l.devise,
            mf: l.mf, rc: l.rc, fodec: l.fodec,
            contact: l.contact, phone: l.phone, contact2: '', gsm2: '',
            tel1: l.tel1, tel2: l.tel2, tel3: l.tel3, fax: l.fax,
            email: l.email, pays: l.pays || 'Tunisie', ville: l.ville, cp: l.cp,
            city: [l.cp, l.ville].filter(Boolean).join(' '),
            address: l.address, liv_address: '', liv_ville: '', liv_cp: '', liv_city: '',
            doc_facture: 'siege', doc_bl: 'livraison', code_ancien: l.code_ancien, cin: l.cin,
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          };
          await c.query(`insert into commercial.documents (collection, id, donnees, maj_par) values ('clients', $1, $2, $3)`,
            [id, doc, req.utilisateur.id]);
          actifs.set(k, id);
        }
        crees.push(nom);
      }
      const resume = {
        ok: true, apercu: !!req.body.apercu, total: lus.length,
        creables: crees.length, deja: deja.length, invalides: invalides.length, doublons_xml: doublons_xml.length,
        local: lus.filter((x) => x.type_client === 'local').length,
        export: lus.filter((x) => x.type_client === 'export').length,
        a_completer: a_completer.length,
        pays: [...pays.entries()].sort((a, b) => b[1] - a[1]).map(([p, n]) => ({ pays: p, n })),
        apercu_noms: crees.slice(0, 12),
        detail_deja: deja.slice(0, 50), detail_doublons: doublons_xml.slice(0, 50),
        detail_invalides: invalides.slice(0, 50), detail_a_completer: a_completer.slice(0, 50),
      };
      if (!req.body.apercu) {
        await S.auditer(c, req, 'clients_importes_xml', { entite: 'client', entiteId: 'import_xml',
          details: { crees: crees.length, deja: deja.length, doublons_xml: doublons_xml.length, invalides: invalides.length } });
      }
      return resume;
    });
  });

  // ---------------------------------------------------------------- 0.21.38 : import de clients (Excel / CSV)
  // Reçoit les lignes déjà lues par l'écran (une par client), les contrôle et crée les fiches manquantes.
  // Un client dont le NOM existe déjà parmi les clients ACTIFS est ignoré, jamais dupliqué.
  app.post('/api/commercial/clients/importer', {
    preHandler: S.exigerConnexion(),
    schema: { body: { type: 'object', required: ['lignes'], additionalProperties: false,
      properties: { lignes: { type: 'array', minItems: 1, maxItems: 5000, items: { type: 'object' } } } } },
  }, async (req, reply) => {
    if (!D.peut(req.droits, 'commercial.clients', 'creer')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de créer un client.');
    const t = (v, n = 200) => String(v ?? '').trim().slice(0, n);
    const norm = (v) => t(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
    return transaction(async (c) => {
      const actifs = new Map((await c.query(`select id, donnees from commercial.documents where collection = 'clients'
        and donnees->'archive'->>'le' is null and coalesce(donnees->>'archived','false') <> 'true'`)).rows
        .map((x) => [norm(x.donnees.name), x.id]));
      const crees = [], ignores = [], refuses = [];
      for (const [i, l] of req.body.lignes.entries()) {
        const nom = t(l.name, 120);
        if (!nom) { refuses.push({ ligne: i + 2, motif: 'Raison sociale vide.' }); continue; }
        if (actifs.has(norm(nom))) { ignores.push({ ligne: i + 2, nom, motif: 'Ce client existe déjà.' }); continue; }
        const type = String(l.type_client || '').toLowerCase() === 'export' ? 'export' : 'local';
        const devise = type === 'local' ? 'DT' : (['EUR', 'USD'].includes(String(l.devise || '').toUpperCase()) ? String(l.devise).toUpperCase() : 'EUR');
        const id = 'imp' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
        const doc = {
          id, name: nom, groupe: t(l.groupe, 120), type_client: type, devise,
          mf: t(l.mf, 40).toUpperCase(), rc: t(l.rc, 40), fodec: String(l.fodec || '').toLowerCase() === 'non' ? 'non' : 'oui',
          contact: t(l.contact, 120), phone: t(l.phone, 40), contact2: t(l.contact2, 120), gsm2: t(l.gsm2, 40),
          tel1: t(l.tel1, 40), tel2: t(l.tel2, 40), tel3: t(l.tel3, 40), fax: t(l.fax, 40),
          email: t(l.email, 160), pays: t(l.pays, 60) || 'Tunisie', ville: t(l.ville, 80), cp: t(l.cp, 20),
          city: [t(l.cp, 20), t(l.ville, 80)].filter(Boolean).join(' '),
          address: t(l.address, 300), liv_address: t(l.liv_address, 300), liv_ville: t(l.liv_ville, 80), liv_cp: t(l.liv_cp, 20),
          liv_city: [t(l.liv_cp, 20), t(l.liv_ville, 80)].filter(Boolean).join(' '),
          doc_facture: 'siege', doc_bl: 'livraison', code_ancien: t(l.code_ancien, 40),
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        await c.query(`insert into commercial.documents (collection, id, donnees, maj_par) values ('clients', $1, $2, $3)`,
          [id, doc, req.utilisateur.id]);
        actifs.set(norm(nom), id);
        crees.push({ ligne: i + 2, nom, id });
      }
      await S.auditer(c, req, 'clients_importes', { entite: 'client', entiteId: 'import',
        details: { crees: crees.length, ignores: ignores.length, refuses: refuses.length } });
      return { ok: true, crees: crees.length, ignores, refuses, total: req.body.lignes.length };
    });
  });

  app.get('/api/commercial/archives', { preHandler: S.exigerConnexion() }, async (req) => {
    if (!D.peut(req.droits, 'commercial.clients', 'lire')) return [];
    const cl = (await pool.query(`select id, donnees from commercial.documents
      where collection = 'clients' and (donnees->'archive'->>'le' is not null or donnees->>'archived' = 'true')
      order by lower(donnees->>'name')`)).rows;
    const compter = async (sql, id) => (await pool.query(sql, [id])).rows[0].n;
    return Promise.all(cl.map(async (x) => ({
      id: x.id, nom: x.donnees.name || '', groupe: x.donnees.groupe || '',
      type_client: x.donnees.type_client || 'local', devise: x.donnees.devise || 'DT',
      archive: x.donnees.archive || null,
      // 0.21.26 : liste des documents archivés (numéro, date, montant) pour consultation dans l'écran Archives
      lignes: [
        ...(await pool.query(`select 'commande' as genre, donnees->>'number' numero, donnees->>'date' date from commercial.documents
          where collection='orders' and donnees->'client'->>'id'=$1 order by donnees->>'date'`, [x.id])).rows,
        ...(await pool.query(`select 'bon de livraison' as genre, donnees->>'number' numero, donnees->>'date' date from commercial.documents
          where collection='bls' and donnees->'client'->>'id'=$1 order by donnees->>'date'`, [x.id])).rows,
        ...(await pool.query(`select 'facture' as genre, donnees->>'number' numero, donnees->>'date' date from commercial.documents
          where collection='invoices' and donnees->'client'->>'id'=$1 order by donnees->>'date'`, [x.id])).rows,
        ...(await pool.query(`select type genre, numero, to_char(date,'YYYY-MM-DD') date from ventes.documents
          where client_id=$1 order by date`, [x.id])).rows,
      ],
      documents: {
        commandes: await compter(`select count(*)::int n from commercial.documents where collection='orders' and donnees->'client'->>'id'=$1`, x.id),
        bons_livraison: await compter(`select count(*)::int n from commercial.documents where collection='bls' and donnees->'client'->>'id'=$1`, x.id),
        factures: await compter(`select count(*)::int n from commercial.documents where collection='invoices' and donnees->'client'->>'id'=$1`, x.id),
        devis_proformas: await compter(`select count(*)::int n from ventes.documents where client_id=$1 and type in ('devis','proforma')`, x.id),
        avoirs: await compter(`select count(*)::int n from ventes.documents where client_id=$1 and type='avoir'`, x.id),
        fiches_techniques: (await pool.query(`select to_regclass('fiches.fiches') is not null as ok`)).rows[0].ok
          ? await compter(`select count(*)::int n from fiches.fiches where client_id=$1`, x.id) : 0,
      },
    })));
  });

  app.post('/api/commercial/archives/desarchiver', {
    preHandler: S.exigerConnexion(),
    schema: { body: { type: 'object', required: ['clients'], additionalProperties: false,
      properties: { clients: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 500 } } } },
  }, async (req, reply) => {
    if (!D.peut(req.droits, 'commercial.clients', 'modifier')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de désarchiver un client.');
    const ids = [...new Set(req.body.clients.map((x) => String(x)))];
    if (!ids.length) return erreur(reply, 400, 'rien_selectionne', 'Sélectionnez au moins un client à désarchiver.');
    return transaction(async (c) => {
      const faits = [], refus = [];
      for (const id of ids) {
        const cl = (await c.query(`select donnees from commercial.documents where collection = 'clients' and id = $1 for update`, [id])).rows[0];
        if (!cl) { refus.push({ id, motif: 'Client introuvable.' }); continue; }
        const nom = cl.donnees.name || id;
        // Contrôle de doublon : un client actif porte-t-il déjà ce nom ?
        const jumeau = (await c.query(`select id from commercial.documents where collection = 'clients' and id <> $1
          and donnees->'archive'->>'le' is null and coalesce(donnees->>'archived','false') <> 'true'
          and lower(btrim(donnees->>'name')) = lower(btrim($2)) limit 1`, [id, nom])).rows[0];
        if (jumeau) { refus.push({ id, nom, motif: `Un client actif porte déjà ce nom (${jumeau.id}) : renommez l'un des deux avant de désarchiver.` }); continue; }
        // Contrôle de doublon sur les numéros de documents rattachés
        const dbl = (await c.query(`select number from (
            select donnees->>'number' number, collection from commercial.documents where collection in ('orders','bls','invoices') and donnees->'client'->>'id' = $1
          ) d join commercial.documents x on x.collection = d.collection and x.donnees->>'number' = d.number
            and (x.donnees->'archive'->>'le' is null) and x.donnees->'client'->>'id' <> $1 limit 1`, [id])).rows[0];
        if (dbl) { refus.push({ id, nom, motif: `Le document ${dbl.number} existe déjà en double : vérifiez avant de désarchiver.` }); continue; }
        const A = JSON.stringify({ le: new Date().toISOString(), par: req.utilisateur.id });
        await c.query(`update commercial.documents set donnees = (donnees - 'archive' - 'archived'), maj_le = now(), maj_par = $2
          where (collection = 'clients' and id = $1) or (collection in ('orders','bls','invoices') and donnees->'client'->>'id' = $1)`,
          [id, req.utilisateur.id]);
        await c.query(`update ventes.documents set archive = null, maj_le = now(), maj_par = $2 where client_id = $1`, [id, req.utilisateur.id]);
        if ((await c.query(`select to_regclass('fiches.fiches') is not null as ok`)).rows[0].ok) {
          await c.query(`update fiches.fiches set archive_le = null, archive_par = null, archive_motif = '' where client_id = $1`, [id]);
        }
        await S.auditer(c, req, 'client_desarchive', { entite: 'client', entiteId: id, details: { desarchive: A, nom } });
        faits.push({ id, nom });
      }
      reply.code(refus.length && !faits.length ? 409 : 200);
      return { ok: refus.length === 0, desarchives: faits, refuses: refus };
    });
  });

  app.get('/api/commercial/revision', { preHandler: S.exigerConnexion() }, async () => ({ revision: Number((await pool.query('select n from commercial.revision')).rows[0].n) }));

  app.put('/api/commercial/:col', {
    preHandler: S.exigerConnexion(), bodyLimit: 15 * 1024 * 1024,
    schema: { params: { type: 'object', properties: { col: { type: 'string', enum: COLS } } }, body: { type: 'object' } },
  }, async (req, reply) => {
    const col = req.params.col;
    const { confirmer_perte: confirmerPerte, ...corps } = req.body; // option de la requête, jamais enregistrée dans le document
    let rec = corps;
    // Sans le droit « prix » : clients autorisés ; commandes avec prix fixés par le serveur (lib/prix-studio.js) ;
    // BL et factures toujours refusés.
    const sansPrix = !D.voit(req.droits, 'prix');
    if (sansPrix && !['clients', 'orders'].includes(col)) return erreur(reply, 403, 'interdit', 'Enregistrer ce document demande de voir les prix.');
    if (rec.id && !/^[A-Za-z0-9_-]{1,40}$/.test(rec.id)) return erreur(reply, 400, 'id_invalide', 'Identifiant invalide.');
    return transaction(async (c) => {
      const avant = rec.id ? (await c.query('select donnees from commercial.documents where collection = $1 and id = $2 for update', [col, rec.id])).rows[0]?.donnees : null;
      let lignesModifiees = null;
      if (avant && col === 'invoices') rec = { ...rec, fodec: avant.fodec || 0 }; // 0.9.1 : le taux FODEC d'une facture émise ne change jamais
      const action = avant ? 'modifier' : 'creer';
      // 0.21.21 : fiche client — le TYPE DE CLIENT et la DEVISE se fixent UNE seule fois, à la création.
      // Une fiche existante garde son type et sa devise : un document ne change donc jamais de monnaie.
      if (col === 'clients') {
        const tx = (v) => String(v ?? '').trim();
        const type = avant ? (avant.type_client === 'export' ? 'export' : 'local')
          : (rec.type_client === 'export' ? 'export' : 'local');
        const devise = type === 'local' ? 'DT' : (['EUR', 'USD'].includes(rec.devise) ? rec.devise : 'EUR');
        rec = { ...rec, type_client: type, devise, groupe: tx(rec.groupe ?? avant?.groupe).slice(0, 120), mf: tx(rec.mf).toUpperCase().slice(0, 40) };
        // 0.21.34 : « patente » ne contient QUE le scan joint ({id, nom}). Un texte saisi par erreur ne doit pas
        // écraser le document : on conserve celui qui existe déjà.
        if (rec.patente !== undefined && (typeof rec.patente !== 'object' || rec.patente === null)) {
          if (avant && avant.patente && typeof avant.patente === 'object') rec.patente = avant.patente; else delete rec.patente;
        }
        // 0.21.29 : le type et la devise restent modifiables TANT QUE le client n'a aucun document (erreur de saisie
        // rattrapable). Dès qu'un document existe, ils sont verrouillés pour ne pas changer une monnaie après coup.
        if (avant) {
          const ancType = avant.type_client === 'export' ? 'export' : 'local';
          const ancDev = String(avant.devise || 'DT');
          if (type !== ancType || devise !== ancDev) {
            const n = (await c.query(`select (select count(*) from commercial.documents where collection in ('orders','bls','invoices') and donnees->'client'->>'id' = $1)
              + (select count(*) from ventes.documents where client_id = $1)::int as n`, [rec.id])).rows[0].n;
            if (n > 0) return erreur(reply, 409, 'type_verrouille',
              `Ce client a déjà ${n} document(s) : son type et sa devise ne changent plus, sinon les documents émis changeraient de monnaie. Créez un client « export » distinct.`);
          }
        }
      }
      // 0.21.21 : la devise d'une facture est celle du CLIENT, jamais un choix de l'écran.
      if (col === 'invoices' && !avant) {
        const tc = String(rec.client?.type_client || 'local');
        rec = { ...rec, currency: tc === 'local' ? 'DT' : (['EUR', 'USD'].includes(rec.client?.devise) ? rec.client.devise : 'EUR') };
      }
      if (!D.peut(req.droits, DROIT_COL[col], action)) return erreur(reply, 403, 'interdit', `Vos droits ne permettent pas de ${action === 'creer' ? 'créer' : 'modifier'} ce document.`);
      if (sansPrix && col === 'orders') {
        if (!avant) {
          // le numéro doit avoir été attribué par le serveur à ce même compte, et ne servir qu'une fois
          const n = String(rec.number || '').slice(0, 40);
          await c.query('select pg_advisory_xact_lock(727002, hashtext($1))', [n]); // deux postes, même numéro : l'un après l'autre
          const attribue = n && (await c.query(`select 1 from noyau.audit where action = 'numero_attribue' and entite_id = 'commande'
            and utilisateur_id = $1 and details->>'numero' = $2 limit 1`, [req.utilisateur.id, n])).rowCount;
          if (!attribue) return erreur(reply, 400, 'numero_absent', 'Une nouvelle commande doit avoir un numéro attribué par le serveur.');
          if ((await c.query(`select 1 from commercial.documents where collection = 'orders' and donnees->>'number' = $1`, [n])).rowCount) return erreur(reply, 400, 'numero_pris', 'Ce numéro de commande est déjà utilisé.');
        }
        const cat = await lireCatalogue(c);
        try { rec = P.fusionnerCommande(rec, avant, cat?.donnees); } catch (e) { if (e instanceof P.ErreurPrix) return erreur(reply, 400, e.code, e.message); throw e; }
      }
      // 0.7.0 : même contrôle de doublon pour le chemin commercial (avec prix) — un numéro de commande ne sert qu'une fois
      if (!sansPrix && col === 'orders' && rec.number && (!avant || avant.number !== rec.number)) {
        await c.query('select pg_advisory_xact_lock(727002, hashtext($1))', [String(rec.number)]);
        if ((await c.query(`select 1 from commercial.documents where collection = 'orders' and donnees->>'number' = $1 and id <> $2`, [String(rec.number), rec.id || ''])).rowCount) return erreur(reply, 400, 'numero_pris', 'Ce numéro de commande est déjà utilisé.');
      }
      if (sansPrix && col === 'clients' && avant) {
        // champs que ce compte ne voit pas (encours, montants) : ceux du serveur, jamais effacés
        rec = { ...rec };
        for (const [vis, champs] of Object.entries(D.CHAMPS_MASQUES)) if (!D.voit(req.droits, vis)) for (const k of champs) if (!k.includes('[]')) { if (avant[k] !== undefined) rec[k] = avant[k]; else delete rec[k]; }
      }
      // règles de la 3.3.0, maintenant contrôlées par le serveur
      if (avant && col === 'invoices') {
        if (avant.status === 'annulee') return erreur(reply, 400, 'facture_annulee', 'Une facture annulée ne se modifie plus.');
        // les règlements issus d'un encaissement de la comptabilité (lettrage) ne se modifient que depuis la comptabilité
        // 0.9.0 : idem pour les imputations d'avoirs (elles ne se modifient que par l'avoir lui-même)
        const deCompta = (avant.payments || []).filter((p) => p && (p.enc || p.avoir));
        rec = { ...rec, payments: [...(rec.payments || []).filter((p) => p && !p.enc && !p.avoir), ...deCompta] };
        if (rec.status === 'annulee' && avant.status !== 'annulee') {
          const av = (await c.query(`select string_agg(numero, ', ') n from ventes.documents where type = 'avoir' and facture_id = $1 and statut = 'emis'`, [avant.id])).rows[0].n;
          if (av) return erreur(reply, 400, 'facture_avec_avoir', `Cette facture a déjà un avoir (${av}) : elle ne s’annule plus, établissez un avoir pour le reste.`);
        }
        if (rec.status === 'annulee' && deCompta.some((p) => p.enc)) return erreur(reply, 400, 'facture_lettree', 'Cette facture a des encaissements enregistrés en comptabilité : annulez-les d’abord (Comptabilité clients › Encaissements).');
        if (rec.status === 'annulee' && !D.peut(req.droits, 'commercial.factures', 'annuler')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas d’annuler une facture.');
        if (avant.number && rec.number !== avant.number) return erreur(reply, 400, 'numero_fige', 'Le numéro d’une facture ne change pas.');
        // 0.9.1 : lignes modifiées (ou supprimées) → règles « tant qu'elle n'est pas réglée »
        if (rec.status !== 'annulee' && (signLignes(rec.lines) !== signLignes(avant.lines) || r3(rec.advance) !== r3(avant.advance) || ['tva', 'timbre', 'fodec'].some((k) => r3(rec[k]) !== r3(avant[k])) || ['date', 'currency', 'pricesTTC'].some((k) => JSON.stringify(rec[k] ?? null) !== JSON.stringify(avant[k] ?? null)))) {
          if (r3(rec.advance) > r3(avant.advance) + 0.0005) return erreur(reply, 400, 'avance_figee', 'L’avance déduite d’une facture émise ne peut pas augmenter.');
          try { await controlerLignesFacture(c, rec, avant); } catch (e) { if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message); throw e; }
          lignesModifiees = { avant: { lignes: resumeLignes(avant.lines), net: C.totauxFacture(avant).net }, apres: { lignes: resumeLignes(rec.lines), net: C.totauxFacture(rec).net } };
        }
      }
      if (avant && col === 'bls' && rec.status !== 'annule' && (signBL(rec.lines) !== signBL(avant.lines) || ['orderId', 'number', 'date'].some((k) => (rec[k] ?? '') !== (avant[k] ?? '')))) {
        try { await controlerLignesBL(c, rec, avant); } catch (e) { if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message); throw e; }
        lignesModifiees = { avant: { lignes: (avant.lines || []).map((l) => ({ designation: l.designation, taille: l.size || '', qte: l.qty })) }, apres: { lignes: (rec.lines || []).map((l) => ({ designation: l.designation, taille: l.size || '', qte: l.qty })) } };
      }
      if (avant && col === 'bls' && rec.status === 'annule' && avant.status !== 'annule') {
        const fac = (await c.query(`select donnees->>'number' n from commercial.documents where collection = 'invoices' and donnees->>'status' <> 'annulee' and donnees->'blIds' ? $1 limit 1`, [avant.id])).rows[0];
        if (fac) return erreur(reply, 400, 'bl_facture', `Ce BL est facturé (${fac.n}) : annulez d’abord la facture.`);
      }
      if (avant && col === 'orders' && rec.status === 'annulee' && avant.status !== 'annulee' && !D.peut(req.droits, 'commercial.commandes', 'annuler')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas d’annuler une commande.');
      // une commande archivée est en lecture seule : on la désarchive avant toute modification (données et liens intacts)
      if (avant && col === 'orders' && avant.archive && avant.archive.le) {
        rec = { ...rec, archive: avant.archive };
        const changement = JSON.stringify({ ...rec, archive: null, updatedAt: null }) !== JSON.stringify({ ...avant, archive: null, updatedAt: null });
        if (changement) return erreur(reply, 400, 'commande_archivee', `La commande ${avant.number} est archivée : désarchivez-la pour la modifier.`);
      }
      if (col === 'invoices' && !avant && !rec.number) return erreur(reply, 400, 'numero_absent', 'Une facture doit avoir un numéro officiel.');
      // 0.15.0 : « Basique » n'est jamais un client — commande, BL et facture ont toujours un client nommé
      if (['orders', 'bls', 'invoices'].includes(col) && rec.status !== 'annulee' && rec.status !== 'annule') {
        const nom = String(rec.client?.name || '').trim();
        if (!nom || /^basique$/i.test(nom)) return erreur(reply, 400, 'client_obligatoire', 'Choisissez le client réel du document : un document de vente a toujours un client nommé.');
      }
      // 0.20.0 : commande « En attente accord client » (terminée dans le Studio 3D) — seul POST /api/commandes/:id/valider-studio la
      // fait passer « en cours » ; ni BL ni facture tant qu'elle n'est pas validée ; les champs Studio ne sont pas modifiables ici.
      if (col === 'orders' && avant && avant.status === 'attente_accord' && rec.status !== 'attente_accord' && rec.status !== 'annulee')
        return erreur(reply, 409, 'attente_accord', `La commande ${avant.number} attend l’accord du client : validez-la avec « Valider la commande » (accord client reçu).`);
      if (col === 'orders' && avant && avant.status === 'attente_accord' && rec.status === 'attente_accord') {
        if (rec.version !== undefined && avant.version !== undefined && Number(rec.version) !== Number(avant.version))
          return erreur(reply, 409, 'conflit_version', `La commande ${avant.number} a été modifiée entre-temps (Studio 3D ou autre poste). Rechargez.`);
        const sig = (L) => JSON.stringify((L || []).map((l) => [l.article, l.color || '', l.size || '', +l.qty || 0, +l.pu || 0]));
        if (sig(rec.lines) !== sig(avant.lines))
          return erreur(reply, 409, 'attente_accord', `La commande ${avant.number} vient du Studio 3D : ses produits, quantités et prix se modifient dans le Studio (« Ouvrir dans Studio 3D »).`);
      }
      if (col === 'orders' && rec.status === 'attente_accord' && (!avant || avant.status !== 'attente_accord'))
        return erreur(reply, 409, 'attente_accord', 'Seule une commande terminée dans le Studio 3D peut être « En attente accord client ».');
      if (col === 'orders' && avant && (avant.studio_commande_id || avant.version !== undefined)) {
        rec = { ...rec, studio_commande_id: avant.studio_commande_id, origine: avant.origine, saison: avant.saison, src: avant.src, validation: avant.validation,
          version: (Number(avant.version) || 0) + 1 };
        for (const k of ['studio_commande_id', 'origine', 'saison', 'src', 'validation']) if (rec[k] === undefined) delete rec[k];
      }
      if ((col === 'bls' || col === 'invoices') && rec.status !== 'annulee' && rec.status !== 'annule') {
        const ids = col === 'bls' ? [rec.orderId].filter(Boolean) : [...new Set([...idsCommandes(rec), ...(rec.lines || []).map((l) => l && l.orderId).filter(Boolean)])];
        if (ids.length) {
          const att = (await c.query(`select donnees->>'number' n from commercial.documents where collection = 'orders' and id = any($1) and donnees->>'status' = 'attente_accord' limit 1`, [ids.map(String)])).rows[0];
          if (att) return erreur(reply, 409, 'attente_accord', `La commande ${att.n} attend l’accord du client : validez-la avant de faire un ${col === 'bls' ? 'BL' : 'facture'}.`);
        }
      }
      // 0.13.0 : facture de plusieurs BL (même client) — contrôles serveur à la création ; ensuite BL et commandes ne changent plus
      if (col === 'invoices' && !avant && (idsBL(rec).length || Array.isArray(rec.orderIds) || (rec.lines || []).some((l) => l.orderId || l.blId))) {
        try {
          for (const l of rec.lines || []) if (l.orderId && !idsCommandes(rec).includes(l.orderId)) throw leveM('commande_hors_facture', 'Une ligne vient d’une commande qui n’est pas citée par la facture.');
          // 0.13.0 : interrupteur de l'administrateur (Paramètres › Factures)
          if (idsBL(rec).length > 1 || idsCommandes(rec).length > 1) {
            const mb = (await c.query(`select valeur from parametres.options where code = 'facturation_multi_bl'`)).rows[0]?.valeur ?? 'oui';
            if (mb !== 'oui') throw leveM('multi_bl_desactive', 'La facturation multi-BL est désactivée (Paramètres › Factures) : une facture ne reprend qu’un seul BL.');
          }
          await controlerFactureBL(c, rec);
          await controlerQtesBL(c, rec);
          for (const oid of idsCommandes(rec)) {
            const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [oid])).rows[0]?.donnees;
            if (!o) throw leveM('commande_introuvable', 'Commande introuvable.');
            if (o.status === 'annulee') throw leveM('commande_annulee', `La commande ${o.number} est annulée.`);
            const deja = await dejaFacture(c, oid, rec.id || '');
            const ici = {}; for (const l of rec.lines || []) if (cmdLigne(rec, l) === oid) for (const id of l.lineIds || []) ici[id] = (ici[id] || 0) + (+(l.qtyBy || {})[id] || 0);
            for (const [id, q] of Object.entries(ici)) {
              const ol = (o.lines || []).find((x) => x.id === id);
              if (!ol) throw leveM('ligne_invalide', `Une ligne de la facture ne correspond pas à la commande ${o.number}.`);
              const max = r3((+ol.qty || 0) - (deja[id] || 0));
              if (q > max + 0.0005) throw leveM('trop_facture', `« ${ol.designation}${ol.size ? ' ' + ol.size : ''} » : ${max} au plus à facturer (commande ${o.number}).`);
            }
          }
        } catch (e) { if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message); throw e; }
      }
      if (col === 'invoices' && avant && avant.status !== 'annulee' && (JSON.stringify(idsBL(rec)) !== JSON.stringify(idsBL(avant)) || JSON.stringify(idsCommandes(rec)) !== JSON.stringify(idsCommandes(avant))))
        return erreur(reply, 400, 'champ_fige', 'Les BL et les commandes d’une facture émise ne changent pas (annulez-la puis refaites-la).');
      if (col === 'invoices' && !avant) rec = { ...rec, payments: (rec.payments || []).filter((p) => p && !p.enc && !p.avoir) };
      // 0.9.1 : FODEC fixé par le serveur à la création (taux en vigueur à la date de la facture) ; ventes locales en dinars seulement
      if (col === 'invoices' && !avant) {
        const local = !rec.export && !['EUR', 'USD'].includes(rec.currency);
        const f = local ? Number((await c.query("select coalesce(parametres.taux_a('fodec', $1::date), 0) v", [/^\d{4}-\d{2}-\d{2}$/.test(rec.date || '') ? rec.date : new Date().toISOString().slice(0, 10)])).rows[0].v) : 0;
        rec = { ...rec, fodec: f };
      }
      // 0.8.0 / 0.9.0 : contrôle vente à perte sur les lignes de produits finis (prix < PRI → confirmation obligatoire,
      // tracée dans l'audit). En devise : prix × taux de change mémorisé (sans taux, pas de comparaison possible).
      if (!sansPrix && (col === 'orders' || col === 'invoices') && Array.isArray(rec.lines)) {
        const dev = ['EUR', 'USD'].includes(rec.currency) ? rec.currency : 'DT';
        const tvaN = col === 'invoices' ? (+rec.tva || 0) : (dev === 'DT' ? Number((await c.query("select coalesce(parametres.taux_a('tva_normale', current_date), 19) v")).rows[0].v) : 0);
        const fodN = col === 'invoices' ? (+rec.fodec || 0) : (dev === 'DT' ? Number((await c.query("select coalesce(parametres.taux_a('fodec', current_date), 0) v")).rows[0].v) : 0);
        const enPerte = await V.lignesEnPerte(c, rec.lines.map((l) => ({ ...l, service: !!(l.service || l.artType === 'prestation') })), { ttc: rec.pricesTTC !== false && dev === 'DT', tva: tvaN, fodec: fodN, devise: dev, taux: +rec.taux_change || 0 }, (l) => l.article);
        if (enPerte.length && !confirmerPerte) {
          return erreur(reply, 409, 'vente_a_perte', `Attention : vente à perte sur ${[...new Set(enPerte.map((p) => p.ref))].join(', ')} (prix de vente inférieur au prix de revient). Cochez la confirmation pour enregistrer.`);
        }
        if (enPerte.length) await S.auditer(c, req, 'vente_a_perte_confirmee', { entite: col === 'orders' ? 'commande' : 'facture', entiteId: rec.id || '', details: { lignes: enPerte } });
      }
      rec.id ||= rid();
      rec.updatedAt = new Date().toISOString(); rec.createdAt ||= avant?.createdAt || rec.updatedAt;
      await c.query(`insert into commercial.documents (collection, id, donnees, maj_par) values ($1, $2, $3, $4)
        on conflict (collection, id) do update set donnees = excluded.donnees, maj_le = now(), maj_par = excluded.maj_par`, [col, rec.id, rec, req.utilisateur.id]);
      const resume = (x) => x && { numero: x.number || x.name || null, statut: x.status || null, client: x.client?.name || null, lignes: (x.lines || []).length };
      const act = { clients: 'client', orders: 'commande', bls: 'bl', invoices: 'facture' }[col];
      await S.auditer(c, req, avant ? `${act}_modifie` : `${act}_cree`, { entite: act, entiteId: rec.id, avant: resume(avant), apres: resume(rec), details: sansPrix && col === 'orders' ? { prix: 'calculés par le serveur' } : undefined });
      if (lignesModifiees) await S.auditer(c, req, `${act}_lignes_modifiees`, { entite: act, entiteId: rec.number || rec.id, avant: lignesModifiees.avant, apres: lignesModifiees.apres });
      // 0.10.0 : un BL (création, modification, annulation) met à jour le stock produits finis dans la même transaction.
      // Stock insuffisant : le BL passe quand même (décision utilisateur du 22/10/2026), l'alerte est tracée.
      if (col === 'bls') {
        const alertes = await ST.synchroniserBL(c, req.utilisateur, rec);
        if (alertes.length) {
          await S.auditer(c, req, 'stock_pf_negatif', { entite: 'bl', entiteId: rec.number || rec.id, details: { lignes: alertes } });
          return { ...rec, alertes_stock: alertes };
        }
      }
      return sansPrix ? D.masquer(req.droits, rec) : rec;
    });
  });

  app.delete('/api/commercial/:col/:id', {
    preHandler: S.exigerConnexion(),
    schema: { params: { type: 'object', properties: { col: { type: 'string', enum: COLS }, id: { type: 'string', maxLength: 40 } } } },
  }, async (req, reply) => {
    if (req.params.col !== 'clients') return erreur(reply, 400, 'suppression_interdite', 'Les commandes, BL et factures ne se suppriment pas : utilisez « Annuler ».');
    if (!D.peut(req.droits, 'commercial.clients', 'supprimer')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de supprimer un client.');
    // 0.21.24 : sans aucun document, le client est SUPPRIMÉ. Avec des documents, tout est ARCHIVÉ et RIEN n'est effacé :
    // commandes, BL, factures, devis, proformas, avoirs, fiches techniques et produits finis du client.
    return transaction(async (c) => {
      const id = String(req.params.id);
      const cl = (await c.query(`select donnees from commercial.documents where collection = 'clients' and id = $1 for update`, [id])).rows[0];
      if (!cl) return erreur(reply, 404, 'introuvable', 'Client introuvable.');
      const n = async (sql, params) => (await c.query(sql, params)).rows[0].n;
      const compte = {
        commandes: await n(`select count(*)::int n from commercial.documents where collection = 'orders' and donnees->'client'->>'id' = $1`, [id]),
        bons_livraison: await n(`select count(*)::int n from commercial.documents where collection = 'bls' and donnees->'client'->>'id' = $1`, [id]),
        factures: await n(`select count(*)::int n from commercial.documents where collection = 'invoices' and donnees->'client'->>'id' = $1`, [id]),
        devis_proformas: await n(`select count(*)::int n from ventes.documents where client_id = $1 and type in ('devis', 'proforma')`, [id]),
        avoirs: await n(`select count(*)::int n from ventes.documents where client_id = $1 and type = 'avoir'`, [id]),
        fiches_techniques: (await c.query(`select to_regclass('fiches.fiches') is not null as ok`)).rows[0].ok
          ? await n(`select count(*)::int n from fiches.fiches where client_id = $1`, [id]) : 0,
        produits_finis: await n(`select count(*)::int n from pf.produits where client_id = $1 and annule = false`, [id]),
      };
      const total = Object.values(compte).reduce((a, b) => a + b, 0);
      const nom = cl.donnees.name || id;
      if (!total) {
        await c.query(`delete from commercial.documents where collection = 'clients' and id = $1`, [id]);
        await S.auditer(c, req, 'client_supprime', { entite: 'client', entiteId: id, avant: { nom } });
        return { ok: true, supprime: true, nom, documents: compte };
      }
      const archive = { le: new Date().toISOString(), par: req.utilisateur.id, motif: String(req.body?.motif || 'Client archivé avec ses documents').slice(0, 300) };
      const A = JSON.stringify(archive);
      // 1) le client lui-même : marqué archivé, il sort des listes mais reste consultable dans l'historique
      await c.query(`update commercial.documents set donnees = donnees || jsonb_build_object('archive', $2::jsonb) || '{"archived": true}'::jsonb,
        maj_le = now(), maj_par = $3 where collection = 'clients' and id = $1`, [id, A, req.utilisateur.id]);
      // 2) ses commandes, BL et factures (le numéro et les montants ne changent pas ; la commande passe en lecture seule)
      for (const col of ['orders', 'bls', 'invoices']) {
        await c.query(`update commercial.documents set donnees = donnees || jsonb_build_object('archive', $2::jsonb), maj_le = now(), maj_par = $3
          where collection = $4 and donnees->'client'->>'id' = $1`, [id, A, req.utilisateur.id, col]);
      }
      // 3) devis, proformas et avoirs (ventes.documents) : archivés, statut inchangé (la comptabilité ne bouge pas)
      await c.query(`update ventes.documents set archive = $2::jsonb, maj_le = now(), maj_par = $3 where client_id = $1 and archive is null`,
        [id, A, req.utilisateur.id]);
      // 4) fiches techniques (fiches.fiches a ses propres colonnes d'archivage)
      if ((await c.query(`select to_regclass('fiches.fiches') is not null as ok`)).rows[0].ok) {
        await c.query(`update fiches.fiches set archive_le = now(), archive_par = $2, archive_motif = $3
          where client_id = $1 and archive_le is null`, [id, req.utilisateur.id, archive.motif]);
      }
      await S.auditer(c, req, 'client_archive', { entite: 'client', entiteId: id, avant: { nom }, details: { archive, documents: compte } });
      return { ok: true, archive: true, nom, documents: compte };
    });
  });

  // Archivage d'une commande (décision du 27/10/2026) : une commande validée ne se supprime JAMAIS (trigger
  // commercial.suppression_interdite) ; elle s'archive, en conservant données, historique et liens fiche / OF / BL / factures.
  app.post('/api/commercial/orders/:id/archiver', {
    preHandler: exige('commercial.commandes', 'modifier'),
    schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 40 } } },
      body: { type: 'object', additionalProperties: false, properties: { motif: { type: 'string', maxLength: 300 } } } },
  }, async (req, reply) => transaction(async (c) => {
    const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1 for update`, [req.params.id])).rows[0]?.donnees;
    if (!o) return erreur(reply, 404, 'introuvable', 'Commande introuvable.');
    if (o.archive && o.archive.le) return { ok: true, deja_archivee: true, numero: o.number };
    const qui = (await c.query('select coalesce(nom_complet, identifiant) n from noyau.utilisateurs where id = $1', [req.utilisateur.id])).rows[0]?.n || '';
    const archive = { le: new Date().toISOString(), par: qui, motif: String(req.body?.motif || '').trim().slice(0, 300) };
    await c.query(`update commercial.documents set donnees = donnees || jsonb_build_object('archive', $2::jsonb), maj_le = now(), maj_par = $3
      where collection = 'orders' and id = $1`, [req.params.id, JSON.stringify(archive), req.utilisateur.id]);
    await S.auditer(c, req, 'commande_archivee', { entite: 'commande', entiteId: o.number || req.params.id, details: archive });
    return { ok: true, numero: o.number, archive };
  }).catch((e) => { if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message); throw e; }));

  app.post('/api/commercial/orders/:id/desarchiver', {
    preHandler: exige('commercial.commandes', 'modifier'),
    schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 40 } } } },
  }, async (req, reply) => transaction(async (c) => {
    const o = (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1 for update`, [req.params.id])).rows[0]?.donnees;
    if (!o) return erreur(reply, 404, 'introuvable', 'Commande introuvable.');
    await c.query(`update commercial.documents set donnees = donnees - 'archive', maj_le = now(), maj_par = $2
      where collection = 'orders' and id = $1`, [req.params.id, req.utilisateur.id]);
    await S.auditer(c, req, 'commande_desarchivee', { entite: 'commande', entiteId: o.number || req.params.id });
    return { ok: true, numero: o.number };
  }).catch((e) => { if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message); throw e; }));

  // Numéros officiels : attribués par le serveur (sans doublon ni trou), au format des Paramètres
  app.post('/api/commercial/numero', {
    preHandler: S.exigerConnexion(),
    schema: { body: { type: 'object', required: ['kind'], additionalProperties: false, properties: { kind: { type: 'string', enum: Object.keys(KIND) }, date: { type: 'string', format: 'date' } } } },
  }, async (req, reply) => {
    const droit = { order: ['commercial.commandes', 'creer'], bl: ['commercial.bl', 'creer'], invoice: ['commercial.factures', 'creer'], receipt: ['commercial.reglements', 'creer'] }[req.body.kind];
    if (!D.peut(req.droits, ...droit)) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de créer ce document.');
    const date = req.body.date || new Date().toISOString().slice(0, 10);
    const r = await pool.query('select parametres.attribuer_numero($1, $2::date) n', [KIND[req.body.kind], date]);
    await S.auditer(pool, req, 'numero_attribue', { entite: 'numerotation', entiteId: KIND[req.body.kind], details: { numero: r.rows[0].n } });
    return { numero: r.rows[0].n };
  });
  app.get('/api/commercial/numero/:kind', { preHandler: S.exigerConnexion(), schema: { params: { type: 'object', properties: { kind: { type: 'string', enum: Object.keys(KIND) } } } } }, async (req) => {
    const r = (await pool.query(`select n.prefixe, n.chiffres, coalesce(c.dernier, 0) d from parametres.numerotation n
      left join parametres.compteurs c on c.type = n.type and c.annee = extract(year from current_date)::int where n.type = $1`, [KIND[req.params.kind]])).rows[0];
    return { prochain: `${r.prefixe}-${new Date().getFullYear()}-${String(r.d + 1).padStart(r.chiffres, '0')}`, suivant: r.d + 1 };
  });

  // ============ Registres (fournisseurs, articles matières) ============
  app.get('/api/registres/:reg', { preHandler: S.exigerConnexion(), schema: { params: { type: 'object', properties: { reg: { type: 'string', enum: Object.keys(REGISTRES) } } } } }, async (req, reply) => {
    const R = REGISTRES[req.params.reg];
    if (!D.peut(req.droits, R.droit, 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter ce registre.');
    const r = await pool.query('select id, donnees, actif, version, maj_le from registres.fiches where registre = $1 order by actif desc, lower(coalesce(donnees->>\'nom\', donnees->>\'designation\'))', [req.params.reg]);
    let lignes = r.rows.map((x) => ({ id: Number(x.id), ...x.donnees, actif: x.actif, version: x.version, maj_le: x.maj_le }));
    if (req.params.reg === 'articles_mp' && !D.voit(req.droits, 'achats')) lignes = lignes.map(({ prix_achat, ...l }) => l);
    return lignes;
  });
  const enregistrer = async (req, reply, id) => {
    const R = REGISTRES[req.params.reg];
    if (!D.peut(req.droits, R.droit, id ? 'modifier' : 'creer')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas cette action.');
    if (req.params.reg === 'fournisseurs') {
      try {
        const resultat = await transaction(c => require('./fournisseurs').enregistrer(c, req, id));
        if (!id) reply.code(201);
        return resultat;
      } catch (e) {
        if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message);
        if (e.code === '23505') return erreur(reply, 409, 'code_pris', 'Ce code est déjà réservé.');
        throw e;
      }
    }
    const d = {};
    for (const k of R.champs) if (req.body[k] !== undefined && req.body[k] !== null) d[k] = typeof req.body[k] === 'string' ? req.body[k].trim().slice(0, 300) : req.body[k];
    for (const k of R.requis) if (!d[k]) return erreur(reply, 400, 'incomplet', `Champ obligatoire : ${k}.`);
    for (const k of ['stock_mini', 'prix_achat']) if (d[k] !== undefined && d[k] !== '' && !(Number(d[k]) >= 0)) return erreur(reply, 400, 'valeur_invalide', `${k} doit être un nombre positif.`);
    if ('prix_achat' in d && !D.voit(req.droits, 'achats')) delete d.prix_achat;
    try {
      return await transaction(async (c) => {
        // Les articles gardent leur texte historique ; seules les nouvelles affectations sont résolues.
        await require('./fournisseurs').verrouCategories(c);
        const ancien = id ? (await c.query("select donnees from registres.fiches where id=$1 and registre='articles_mp' for update", [id])).rows[0]?.donnees : null;
        const changement = !ancien || ('fournisseur_id' in d && String(d.fournisseur_id ?? '') !== String(ancien.fournisseur_id ?? '')) || ('fournisseur' in d && d.fournisseur !== ancien.fournisseur);
        if (changement) {
          const fo = await require('./fournisseurs').choisir(c, d.fournisseur_id, d.fournisseur);
          d.fournisseur = fo.nom; d.fournisseur_id = fo.id;
        } else if (ancien) { d.fournisseur = ancien.fournisseur; d.fournisseur_id = ancien.fournisseur_id; }
        if (!id) {
          const r = await c.query('insert into registres.fiches (registre, donnees, cree_par, maj_par) values ($1, $2, $3, $3) returning id', [req.params.reg, d, req.utilisateur.id]);
          await S.auditer(c, req, 'fiche_creee', { entite: req.params.reg, entiteId: r.rows[0].id, apres: d });
          reply.code(201); return { id: Number(r.rows[0].id) };
        }
        const av = (await c.query('select donnees, version from registres.fiches where id = $1 and registre = $2 for update', [id, req.params.reg])).rows[0];
        if (!av) return erreur(reply, 404, 'introuvable', 'Fiche introuvable.');
        if (req.body.version !== av.version) return erreur(reply, 409, 'conflit_version', 'Fiche modifiée entre-temps sur un autre poste. Rechargez.');
        if (!D.voit(req.droits, 'achats') && av.donnees.prix_achat !== undefined) d.prix_achat = av.donnees.prix_achat;
        await c.query('update registres.fiches set donnees = $2, actif = coalesce($3, actif), version = version + 1, maj_le = now(), maj_par = $4 where id = $1', [id, d, req.body.actif ?? null, req.utilisateur.id]);
        await S.auditer(c, req, 'fiche_modifiee', { entite: req.params.reg, entiteId: id, avant: av.donnees, apres: d });
        return { ok: true };
      });
    } catch (e) {
      if (e.statusCode) return erreur(reply, e.statusCode, e.code, e.message);
      if (e.code === '23505') return erreur(reply, 409, 'code_pris', 'Ce code est déjà utilisé.');
      throw e;
    }
  };
  const sch = { params: { type: 'object', properties: { reg: { type: 'string', enum: Object.keys(REGISTRES) }, id: { type: 'integer' } } }, body: { type: 'object' } };
  app.post('/api/registres/:reg', { preHandler: S.exigerConnexion(), schema: sch }, (req, reply) => enregistrer(req, reply, null));
  app.put('/api/registres/:reg/:id', { preHandler: S.exigerConnexion(), schema: sch }, (req, reply) => enregistrer(req, reply, req.params.id));

  // ============ Sauvegardes (lecture de l'état, Super admin) ============
  app.get('/api/sauvegardes', { preHandler: exige('parametres.sauvegardes', 'lire') }, async () => {
    const lister = (sous) => { try { return fs.readdirSync(path.join(SAUVEGARDES, sous)).map((n) => { const s = fs.statSync(path.join(SAUVEGARDES, sous, n)); return { nom: n, taille: s.size, date: s.mtime }; }).sort((a, b) => b.date - a.date); } catch (_) { return []; } };
    const db = lister('db'), fi = lister('fichiers'), co = lister('code');
    return { base: db.slice(0, 30), fichiers: fi.slice(0, 30), code: co.slice(0, 30), conservation_jours: 30, heure: '02:30 (UTC) chaque nuit', restauration_testee: 'chaque dimanche 04:00 (UTC)' };
  });
};
module.exports.lireCatalogue = lireCatalogue; // 0.17.1 : Produits 3D charge aussi les réglages 3D au premier accès
