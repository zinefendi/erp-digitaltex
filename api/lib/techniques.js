'use strict';
// 0.20.0 (contrat v2) — fiches techniques de COMMANDE dans la base Gestion (schéma techniques).
//   Studio « Terminer » (A3) → enregistrerCommandeStudio (transaction Gestion fournie par l'appelant) :
//     commande « orders » status 'attente_accord' (numéro attribué à la PREMIÈRE création seulement), une techniques.fiches
//     par (commande, produit, couleur), une NOUVELLE techniques.versions à chaque appel (composition figée), PDF FF (sans prix)
//     par fiche + FF commande + FC commande (prix) indexés dans techniques.documents (ajout seul).
//   Gestion › Commandes : POST /api/commandes/:id/valider-studio → 'en_cours', versions 'validee', FF tamponnée. Pas d'OF (12.6).
//   GET /api/commandes/:id/fiches.pdf?type=FF|FC → dernier PDF de la commande (FC : droit « prix »).
// Règles : FF JAMAIS de prix (retirés par construction dans fiches-uniques + pdf-fiche-unique) ; prix jamais renvoyés sans droit.
const { pool, transaction } = require('./db');
const S = require('./securite');
const D = require('./droits');
const V = require('./ventes');
const FU = require('./fiches-uniques');

const leve = (code, message, statusCode = 400, extra) => Object.assign(new Error(message), { statusCode, code, extra });
const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const capte = (reply) => (e) => { if (e.statusCode && e.code && /^[a-z_]+$/.test(e.code)) return erreur(reply, e.statusCode, e.code, e.message, e.extra); throw e; };
const txt = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const r3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const jour = () => new Date().toISOString().slice(0, 10);
const STATUT_ATTENTE = 'attente_accord';

/** Code de saison proposé à partir d'une collection produit (« PE 2027 » → « PE-2027 ») ; '' si invalide. */
function codeSaison(collection) {
  const c = String(collection || '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 20);
  return /^[A-Z0-9-]{2,20}$/.test(c) ? c : '';
}
/** Saison par défaut d'un produit (correspondance par code avec sa collection), sinon null. */
async function saisonParDefaut(db, collection) {
  const code = codeSaison(collection);
  if (!code) return null;
  const s = (await db.query('select id, code, libelle from parametres.saisons where code = $1 and active', [code])).rows[0];
  return s ? { id: Number(s.id), code: s.code, libelle: s.libelle } : null;
}

async function nomUtilisateur(db, id) {
  return (await db.query('select coalesce(nom_complet, identifiant) n from noyau.utilisateurs where id = $1', [id])).rows[0]?.n || '';
}

/** Commande déjà engagée : BL, facture ou OF non annulés. Renvoie la liste lisible (vide = libre). */
async function engagements(c, orderId) {
  const out = [];
  const bl = (await c.query(`select count(*)::int n from commercial.documents where collection = 'bls' and donnees->>'orderId' = $1 and coalesce(donnees->>'status', '') <> 'annule'`, [orderId])).rows[0].n;
  if (bl) out.push(`${bl} BL`);
  const fa = (await c.query(`select count(*)::int n from commercial.documents where collection = 'invoices' and coalesce(donnees->>'status', '') <> 'annulee'
      and (donnees->>'orderId' = $1 or donnees->'orderIds' ? $1 or exists (select 1 from jsonb_array_elements(coalesce(donnees->'lines', '[]'::jsonb)) l where l->>'orderId' = $1))`, [orderId])).rows[0].n;
  if (fa) out.push(`${fa} facture(s)`);
  const of = (await c.query(`select count(*)::int n from prod.of where commande_id = $1 and statut <> 'annule'`, [orderId])).rows[0].n;
  if (of) out.push(`${of} OF`);
  return out;
}

/** Contrôle et regroupe les lignes reçues du Studio : une entrée par (produit, couleur). */
async function preparerLignes(c, lignes, { saison_id, saison_code }) {
  if (!Array.isArray(lignes) || !lignes.length) throw leve('vide', 'Cette commande n’a aucun produit : ajoutez au moins un produit.');
  if (lignes.length > 200) throw leve('trop_de_lignes', 'Trop de lignes dans une seule commande (200 au plus).');
  const groupes = new Map();
  const produits = new Map();
  for (const [i, l] of lignes.entries()) {
    const pid = Number(l && l.produit_id);
    if (!Number.isInteger(pid) || pid <= 0) throw leve('produit_introuvable', `Ligne ${i + 1} : produit manquant.`);
    let p = produits.get(pid);
    if (!p) {
      p = (await c.query('select id, reference, designation, taillant, prix_ht, collection, annule from pf.produits where id = $1', [pid])).rows[0];
      if (!p || p.annule) throw leve('produit_introuvable', `Ligne ${i + 1} : produit introuvable ou annulé (${txt(l.reference, 40) || pid}).`, 404);
      produits.set(pid, p);
    }
    const taillant = (p.taillant || []).map(String);
    const parMaj = new Map(taillant.map((t) => [t.toUpperCase(), t]));
    // pu : le prix du produit (Commercial › Produits finis) est la référence. Une ligne du Studio ne peut que le préciser :
    // si elle n'apporte pas de prix positif (champ vidé, 0, studio dont le catalogue est périmé) c'est le prix du produit
    // qui s'applique — un 0 ne doit jamais faire échouer la commande.
    const saisi = l.pu === null || l.pu === undefined || l.pu === '' ? NaN : Number(l.pu);
    const pu = saisi > 0 ? saisi : Number(p.prix_ht);
    if (!(pu > 0)) throw leve('prix_manquant', `${p.reference} : prix à 0 — renseignez le prix H.T. du produit dans Commercial › Produits finis (le Studio reprend ce prix), puis relancez la commande.`);
    const remise = Math.min(100, Math.max(0, +l.remise || 0));
    const detail = Array.isArray(l.detail) ? l.detail : [];
    let total = 0;
    const couleursLigne = new Map();
    for (const x of detail) {
      const qte = Number(x && x.qte);
      if (!Number.isFinite(qte) || qte < 0 || qte > 1e6) throw leve('quantite_invalide', `${p.reference} : quantité invalide.`);
      if (!qte) continue;
      const brute = String(x.taille ?? '').trim().toUpperCase();
      const taille = parMaj.get(brute);
      if (taillant.length && taille === undefined) throw leve('taille_inconnue', `Taille « ${txt(x.taille, 30)} » absente du taillant de ${p.reference} (${taillant.join(' ')}).`);
      const couleur = txt(x.couleur ?? l.couleur ?? '', 60);
      if (!couleursLigne.has(couleur)) couleursLigne.set(couleur, []);
      couleursLigne.get(couleur).push({ couleur, taille: taille ?? txt(x.taille, 30), qte: r3(qte) });
      total += qte;
    }
    if (!(total > 0)) throw leve('quantites_manquantes', `${p.reference} : saisissez les quantités (couleurs × tailles).`);
    for (const [couleur, det] of couleursLigne) {
      const k = pid + '|' + couleur;
      const g = groupes.get(k);
      if (g) {
        if (r3(g.pu) !== r3(pu) || r3(g.remise) !== r3(remise)) throw leve('ligne_en_double', `${p.reference} ${couleur} : le même produit et la même couleur ont deux prix différents dans la commande.`);
        g.detail.push(...det);
        continue;
      }
      groupes.set(k, {
        ordre: groupes.size + 1, produit: p, produit_id: pid, reference: p.reference, designation: txt(l.designation, 160) || p.designation || '', couleur, detail: det, pu: r3(pu), remise,
        staff: txt(l.staff, 60), composition: l.composition && typeof l.composition === 'object' ? l.composition : {}, studio_version_id: Number(l.studio_version_id) || null,
        modele_id: txt(l.modele_id, 60), saison_id: Number(l.saison_id) || saison_id || null, saison_code: txt(l.saison_code, 20) || saison_code || '',
      });
    }
  }
  // saisons : identifiant contrôlé, code relu
  const cache = new Map();
  for (const g of groupes.values()) {
    if (!g.saison_id && g.saison_code) {
      const s = (await c.query('select id, code from parametres.saisons where code = $1', [g.saison_code.toUpperCase()])).rows[0];
      g.saison_id = s ? Number(s.id) : null; if (s) g.saison_code = s.code;
    } else if (g.saison_id) {
      if (!cache.has(g.saison_id)) cache.set(g.saison_id, (await c.query('select id, code from parametres.saisons where id = $1', [g.saison_id])).rows[0] || null);
      const s = cache.get(g.saison_id);
      if (!s) throw leve('saison_inconnue', 'Saison introuvable : choisissez une saison de la liste (Paramètres › Saisons).');
      g.saison_code = s.code;
    }
  }
  return [...groupes.values()];
}

/** Lignes « techniques » (format fiches-uniques) des versions données. */
async function itemsVersions(db, versionIds) {
  if (!versionIds.length) return [];
  const r = await db.query(`select v.id version_id, v.numero, v.quantites, v.pu, v.remise, v.composition, f.id fiche_id, f.produit_id, f.reference, f.designation, f.couleur, f.saison_code, f.ligne
    from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where v.id = any($1::bigint[]) order by f.ligne, f.id`, [versionIds]);
  return r.rows.map((x) => ({ ...x, version_id: Number(x.version_id), fiche_id: Number(x.fiche_id), produit_id: Number(x.produit_id), detail: x.quantites || [], pu: x.pu === null ? null : Number(x.pu), remise: Number(x.remise) || 0 }));
}

/** FF par fiche + FF commande + FC commande. Met à jour pdf_ff_id / pdf_fc_id. Retourne { ff_commande, fc_commande } (ids de fichiers). */
async function produireDocuments(c, req, { order, versionIds, entete, origine, devise }) {
  const items = await itemsVersions(c, versionIds);
  const index = { commande_id: order.id, commande_numero: order.number, client_id: order.client?.id || '', client_nom: order.client?.name || '', saison_code: order.saison?.code || '', origine };
  const LFF = await FU.lignesTechniques(c, items, { prix: false });
  for (const l of LFF) {
    const r = await FU.produireTechnique(c, req, 'FF', { entete, lignes: [l], nom: `Fiche ${l.reference}${l.couleurs[0]?.nom ? ' ' + l.couleurs[0].nom : ''} v${l.version}${entete.valide ? ' validée' : ''}.pdf`,
      cible_type: 'fiche_version', cible_id: 'T' + l.version_id, index: { ...index, origine: origine + '_fiche' } });
    await c.query('update techniques.versions set pdf_ff_id = $2 where id = $1', [l.version_id, r.fichier.id]);
  }
  const ff = await FU.produireTechnique(c, req, 'FF', { entete, lignes: LFF, nom: `fiches-techniques-${order.number}.pdf`, cible_type: 'commande', cible_id: order.id, index });
  let fc = null;
  if (origine !== 'validation') {
    const LFC = (await FU.lignesTechniques(c, items, { prix: true })).map((l) => ({ ...l, devise }));
    fc = await FU.produireTechnique(c, req, 'FC', { entete, lignes: LFC, nom: `fiches-commerciales-${order.number}.pdf`, cible_type: 'commande', cible_id: order.id, index });
    await c.query('update techniques.versions set pdf_fc_id = $2 where id = any($1::bigint[])', [versionIds, fc.fichier.id]);
  }
  return { ff_commande: ff.fichier.id, fc_commande: fc ? fc.fichier.id : null };
}

/**
 * Enregistre (crée ou met à jour) dans la Gestion la commande terminée dans le Studio. `c` = client pg EN TRANSACTION (Gestion).
 * @returns {{commande_id, numero, status, fiches:[{fiche_id, version_id, produit_id, couleur}], documents:{ff_commande, fc_commande?}}}
 */
async function enregistrerCommandeStudio(c, req, { studio_commande_id, commande_id, client_id, saison_id, saison_code, bc_client, livraison, note, lignes, voitPrix } = {}) {
  const sid = Number(studio_commande_id);
  if (!Number.isInteger(sid) || sid <= 0) throw leve('commande_studio_inconnue', 'Commande du Studio inconnue.');
  const cl = (await c.query(`select donnees from commercial.documents where collection = 'clients' and id = $1`, [String(client_id || '')])).rows[0]?.donnees;
  if (!cl) throw leve('client_inconnu', 'Client introuvable : choisissez un client de la liste (Gestion).');
  // une commande Studio = une seule commande Gestion : verrou sur l'identifiant Studio (deux « Terminer » simultanés → l'un après l'autre)
  await c.query('select pg_advisory_xact_lock(727020, ($1::bigint % 2147483647)::int)', [sid]);
  let saison = null;
  if (saison_id) {
    const s = (await c.query('select id, code from parametres.saisons where id = $1', [Number(saison_id)])).rows[0];
    if (!s) throw leve('saison_inconnue', 'Saison introuvable : choisissez une saison de la liste (Paramètres › Saisons).');
    saison = { id: Number(s.id), code: s.code };
  } else if (saison_code) {
    const s = (await c.query('select id, code from parametres.saisons where code = $1', [txt(saison_code, 20).toUpperCase()])).rows[0];
    saison = s ? { id: Number(s.id), code: s.code } : { id: null, code: txt(saison_code, 20) };
  }
  const groupes = await preparerLignes(c, lignes, { saison_id: saison?.id || null, saison_code: saison?.code || '' });

  const date = jour();
  const export_ = cl.type_client === 'export';
  const devise = export_ ? (['EUR', 'USD'].includes(cl.devise) ? cl.devise : 'EUR') : 'DT';
  const tva = export_ ? 0 : Number((await c.query("select coalesce(parametres.taux_a('tva_normale', $1::date), 19) v", [date])).rows[0].v);
  const fod = export_ ? 0 : Number((await c.query("select coalesce(parametres.taux_a('fodec', $1::date), 0) v", [date])).rows[0].v);
  const k = (1 + tva / 100) * (1 + fod / 100);

  let ex = (await c.query(`select id, donnees from commercial.documents where collection = 'orders' and donnees->>'studio_commande_id' = $1 order by maj_le desc limit 1 for update`, [String(sid)])).rows[0];
  // commande reprise par la bascule (brouillon 0.19 « validee ») : la commande Gestion existe déjà sous son identifiant, sans
  // studio_commande_id → on la reprend (même numéro), jamais une deuxième commande (contrôle A6)
  if (!ex && commande_id) {
    const r = (await c.query(`select id, donnees from commercial.documents where collection = 'orders' and id = $1 for update`, [String(commande_id)])).rows[0];
    if (r) {
      if (r.donnees.studio_commande_id && Number(r.donnees.studio_commande_id) !== sid) throw leve('commande_liee_ailleurs', `La commande ${r.donnees.number} est déjà liée à une autre commande du Studio.`, 409);
      if (String(r.donnees.client?.id || '') !== String(cl.id)) throw leve('client_different', `La commande ${r.donnees.number} appartient à un autre client.`, 409);
      ex = r;
    }
  }
  let action = 'creation', avantStatut = null;
  if (ex) {
    avantStatut = ex.donnees.status;
    if (avantStatut === 'annulee') throw leve('commande_annulee', `La commande ${ex.donnees.number} est annulée dans la Gestion : elle ne se modifie plus.`, 409);
    if (ex.donnees.archive && ex.donnees.archive.le) throw leve('commande_archivee', `La commande ${ex.donnees.number} est archivée : désarchivez-la dans la Gestion pour la modifier.`, 409);
    if (avantStatut !== STATUT_ATTENTE) {
      const eng = await engagements(c, ex.id);
      if (eng.length) throw leve('commande_engagee', `La commande ${ex.donnees.number} est déjà engagée (${eng.join(', ')}) : elle ne peut plus être modifiée depuis le Studio.`, 409);
    }
    action = 'mise_a_jour';
  }
  const numero = ex ? ex.donnees.number : (await c.query("select parametres.attribuer_numero('commande', $1::date) n", [date])).rows[0].n;
  const orderId = ex ? ex.id : rid();

  // fiches (une par commande × produit × couleur) et nouvelles versions ; les versions précédentes de la commande sont archivées
  await c.query(`update techniques.versions v set statut = 'archivee' from techniques.fiches f where f.id = v.fiche_id and f.commande_id = $1 and v.statut <> 'archivee'`, [orderId]);
  const fiches = [];
  for (const g of groupes) {
    const f = (await c.query(`insert into techniques.fiches (commande_id, commande_numero, ligne, produit_id, reference, designation, couleur, client_id, client_nom, saison_id, saison_code, studio_commande_id)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      on conflict (commande_id, produit_id, couleur) do update set commande_numero = excluded.commande_numero, ligne = excluded.ligne, designation = excluded.designation,
        client_nom = excluded.client_nom, saison_id = excluded.saison_id, saison_code = excluded.saison_code
      returning id, derniere_version`, [orderId, numero, g.ordre, g.produit_id, g.reference, g.designation, g.couleur, cl.id, cl.name || '', g.saison_id, g.saison_code, sid])).rows[0];
    const n = Number(f.derniere_version) + 1;
    const comp = { ...g.composition, staff: g.staff || undefined, modele_id: g.modele_id || undefined };
    const v = (await c.query(`insert into techniques.versions (fiche_id, numero, quantites, pu, remise, studio_version_id, composition, cree_par)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [f.id, n, JSON.stringify(g.detail), g.pu, g.remise, g.studio_version_id, comp, req.utilisateur.id])).rows[0];
    await c.query('update techniques.fiches set derniere_version = $2 where id = $1', [f.id, n]);
    Object.assign(g, { fiche_id: Number(f.id), version_id: Number(v.id), numero_version: n });
    fiches.push({ fiche_id: Number(f.id), version_id: Number(v.id), produit_id: g.produit_id, couleur: g.couleur, version: n });
  }

  // commande « orders » : même format que la validation 0.18 (prix stockés TTC en local, en devise à l'export)
  // 0.21.15 : le prix saisi dans le Studio est un prix UNITAIRE H.T. — il est repris TEL QUEL (remise déduite), sans
  // conversion TTC : c'est lui qui fait foi dans la commande, le BL, la facture, la proforma et l'avoir.
  const lines = groupes.flatMap((g) => g.detail.map((x) => ({ id: rid(), src: 'studio', article: g.reference, designation: g.designation, staff: g.staff || '',
    color: x.couleur, size: x.taille, qty: +x.qte, pu: r3(g.pu * (1 - g.remise / 100)), technique_version_id: g.version_id, technique_fiche_id: g.fiche_id })));
  const now = new Date().toISOString();
  const client = { id: cl.id, name: cl.name || '', contact: cl.contact || '', address: cl.address || '', city: cl.city || '', phone: cl.phone || '', email: cl.email || '', mf: cl.mf || '',
    liv_address: cl.liv_address || '', liv_city: cl.liv_city || '', doc_facture: cl.doc_facture || 'siege', doc_bl: cl.doc_bl || 'livraison' };
  const base = ex ? ex.donnees : { id: orderId, number: numero, advances: [], products: [], createdAt: now, date };
  const order = { ...base, id: orderId, number: numero, clientPO: txt(bc_client, 80), client, date: base.date || date,
    delivery: livraison ? String(livraison).slice(0, 10) : '', lines, status: STATUT_ATTENTE, note: txt(note, 500),
    total: r3(lines.reduce((s, l) => s + l.qty * l.pu, 0)), updatedAt: now, version: (Number(base.version) || 0) + 1,
    src: 'studio', origine: { type: 'studio', id: sid }, studio_commande_id: sid, saison: saison ? { id: saison.id, code: saison.code } : null,
    pricesTTC: false, ...(export_ ? { currency: devise, export: true } : {}) };   // 0.21.15 : prix HT dans toute la Gestion
  delete order.validation;
  await c.query(`insert into commercial.documents (collection, id, donnees, maj_par) values ('orders', $1, $2, $3)
    on conflict (collection, id) do update set donnees = excluded.donnees, maj_le = now(), maj_par = excluded.maj_par`, [orderId, order, req.utilisateur.id]);

  const entete = { commande: numero, client: cl.name || '', bc_client: order.clientPO, livraison: order.delivery, date_creation: date, saison: order.saison?.code || '',
    statut_txt: 'En attente accord client' };
  const documents = await produireDocuments(c, req, { order, versionIds: groupes.map((g) => g.version_id), entete, origine: 'studio', devise });
  await S.auditer(c, req, 'commande_studio_enregistree', { entite: 'commande', entiteId: orderId,
    avant: ex ? { numero, statut: avantStatut } : undefined,
    apres: { numero, statut: STATUT_ATTENTE, client: cl.name, lignes: lines.length, fiches: fiches.length },
    details: { action, studio_commande_id: sid, versions: fiches.map((f) => `${f.fiche_id}:v${f.version}`) } });
  return { commande_id: orderId, numero, status: STATUT_ATTENTE, fiches: fiches.map(({ version, ...f }) => f),
    documents: { ff_commande: documents.ff_commande, ...(voitPrix ? { fc_commande: documents.fc_commande } : {}) } };
}

/** VC du Studio : génère et range le PDF (sans quantité), SANS l'indexer (A3 indexe dans studio.documents_vc). */
async function produireVC(c, req, { entete, lignes, nom, cible_type, cible_id }) {
  const r = await FU.produireVC(c, req, { entete, lignes, nom, cible_type, cible_id });
  return { fichier: r.fichier, pages: r.pages };
}

/** Versions techniques en cours d'une commande (statut donné). */
async function versionsCommande(c, orderId, statuts) {
  return (await c.query(`select v.id, v.numero, f.produit_id, f.couleur, f.reference from techniques.versions v join techniques.fiches f on f.id = v.fiche_id
    where f.commande_id = $1 and v.statut = any($2) order by f.ligne, f.id`, [orderId, statuts])).rows.map((x) => ({ ...x, id: Number(x.id), produit_id: Number(x.produit_id) }));
}

/** Version technique validée (ou en production) pour un OF : (commande, produit), première couleur. */
async function versionPourOF(c, orderId, produitId) {
  const r = (await c.query(`select v.id from techniques.versions v join techniques.fiches f on f.id = v.fiche_id
    where f.commande_id = $1 and f.produit_id = $2 and v.statut in ('validee', 'en_production') order by f.ligne, f.couleur, v.numero desc limit 1`, [String(orderId), produitId])).rows[0];
  return r ? Number(r.id) : null;
}
/** Passe en production toutes les versions validées de (commande, produit). */
async function passerEnProduction(c, orderId, produitId) {
  await c.query(`update techniques.versions v set statut = 'en_production' from techniques.fiches f
    where f.id = v.fiche_id and f.commande_id = $1 and f.produit_id = $2 and v.statut = 'validee'`, [String(orderId), produitId]);
}
/** Lignes FF d'un OF lié à une version technique : quantités de l'OF, composition des versions (une page par couleur). */
async function lignesOFTechnique(db, of) {
  const vs = (await db.query(`select v.id from techniques.versions v join techniques.fiches f on f.id = v.fiche_id
    where f.commande_id = $1 and f.produit_id = $2 and v.statut in ('validee', 'en_production') order by f.ligne, f.couleur`, [String(of.commande_id), of.produit_id])).rows.map((x) => Number(x.id));
  if (!vs.includes(Number(of.technique_version_id))) vs.unshift(Number(of.technique_version_id));
  const items = await itemsVersions(db, vs);
  const det = (of.tailles_couleurs || []).map((x) => ({ couleur: x.couleur || '', taille: x.taille || '', qte: +x.qte || 0 }));
  const parCouleur = items.map((it) => ({ ...it, detail: det.filter((x) => x.couleur === (it.couleur || '')) })).filter((it) => it.detail.length);
  const lignes = await FU.lignesTechniques(db, parCouleur.length ? parCouleur : items.slice(0, 1).map((it) => ({ ...it, detail: det })), { prix: false });
  const v = (await db.query(`select valide_par_nom, valide_le from techniques.versions where id = $1`, [of.technique_version_id])).rows[0];
  return { lignes, valide: v && v.valide_par_nom ? { par: v.valide_par_nom, le: new Date(v.valide_le).toISOString().slice(0, 10) } : null };
}

/* ================================================================ routes */
async function routes(app) {
  const ID = { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 60 } } };

  // 0.21.0 : `version` obligatoire (version de la commande « orders » lue par l'écran) — sinon 400 version_obligatoire.
  app.post('/api/commandes/:id/valider-studio', {
    preHandler: S.exigerConnexion({ droit: ['commercial.commandes', 'valider'] }),
    schema: { params: ID, body: { type: 'object', additionalProperties: false, properties: { version: { type: 'integer' }, confirmer_perte: { type: 'boolean' } } } },
  }, async (req, reply) => transaction(async (c) => {
    if (!D.voit(req.droits, 'prix')) throw leve('interdit', 'Valider une commande demande de voir les prix.', 403);
    const b = req.body || {};
    const row = (await c.query(`select id, donnees from commercial.documents where collection = 'orders' and id = $1 for update`, [req.params.id])).rows[0];
    if (!row) throw leve('introuvable', 'Commande introuvable.', 404);
    const o = row.donnees;
    if (o.status !== STATUT_ATTENTE) throw leve('pas_en_attente', `La commande ${o.number} n’est pas « En attente accord client » : elle ne se valide pas ici.`, 409);
    // 0.21.0 : version OBLIGATOIRE (verrou + version) — absente → 400 version_obligatoire
    if (b.version === undefined || b.version === null) throw leve('version_obligatoire', 'Numéro de version de la commande manquant : rechargez la commande puis recommencez.');
    if (o.version !== undefined && Number(o.version) !== b.version)
      throw leve('conflit_version', 'Commande modifiée entre-temps (Studio ou autre poste). Rechargez puis recommencez.', 409);
    if (o.archive && o.archive.le) throw leve('commande_archivee', `La commande ${o.number} est archivée : désarchivez-la d’abord.`, 409);
    const vs = await versionsCommande(c, row.id, [STATUT_ATTENTE]);
    if (!vs.length) throw leve('fiches_manquantes', `La commande ${o.number} n’a aucune fiche technique en attente : terminez-la d’abord dans le Studio 3D.`, 409);
    // vente à perte (même contrôle que les autres commandes : prix HT < PRI → confirmation tracée)
    const dev = ['EUR', 'USD'].includes(o.currency) ? o.currency : 'DT';
    const tva = dev === 'DT' ? Number((await c.query("select coalesce(parametres.taux_a('tva_normale', current_date), 19) v")).rows[0].v) : 0;
    const fod = dev === 'DT' ? Number((await c.query("select coalesce(parametres.taux_a('fodec', current_date), 0) v")).rows[0].v) : 0;
    const enPerte = await V.lignesEnPerte(c, (o.lines || []).map((l) => ({ ...l, service: !!(l.service || l.artType === 'prestation') })),
      { ttc: o.pricesTTC !== false && dev === 'DT', tva, fodec: fod, devise: dev, taux: +o.taux_change || 0 }, (l) => l.article);
    if (enPerte.length && !b.confirmer_perte)
      // le prix de revient est un coût : renvoyé seulement avec la visibilité « couts » (contrôle A6)
      throw leve('vente_a_perte', `Attention : vente à perte sur ${[...new Set(enPerte.map((p) => p.ref))].join(', ')} (prix de vente inférieur au prix de revient). Cochez la confirmation pour valider.`, 409,
        { lignes: D.voit(req.droits, 'couts') ? enPerte : enPerte.map(({ pri, ...x }) => x) });
    if (enPerte.length) await S.auditer(c, req, 'vente_a_perte_confirmee', { entite: 'commande', entiteId: row.id, details: { lignes: enPerte, origine: 'valider-studio' } });
    const qui = await nomUtilisateur(c, req.utilisateur.id);
    const date = jour();
    await c.query(`update techniques.versions set statut = 'validee', valide_le = now(), valide_par = $2, valide_par_nom = $3 where id = any($1::bigint[])`,
      [vs.map((v) => v.id), req.utilisateur.id, qui]);
    const now = new Date().toISOString();
    const order = { ...o, status: 'en_cours', version: (Number(o.version) || 0) + 1, updatedAt: now, validation: { par: qui, par_id: req.utilisateur.id, le: date } };
    await c.query(`update commercial.documents set donnees = $2, maj_le = now(), maj_par = $3 where collection = 'orders' and id = $1`, [row.id, order, req.utilisateur.id]);
    // FF régénérées, tamponnées « Validée par X le JJ/MM/AAAA » (aucun prix)
    const entete = { commande: o.number, client: o.client?.name || '', bc_client: o.clientPO || '', livraison: o.delivery || '', date_creation: date, saison: o.saison?.code || '',
      valide: { par: qui, le: date } };
    const docs = await produireDocuments(c, req, { order, versionIds: vs.map((v) => v.id), entete, origine: 'validation', devise: dev });
    await S.auditer(c, req, 'commande_validee', { entite: 'commande', entiteId: row.id, avant: { statut: STATUT_ATTENTE }, apres: { numero: o.number, statut: 'en_cours', client: o.client?.name, fiches: vs.length },
      details: { origine: 'studio', studio_commande_id: o.studio_commande_id, par: qui, vente_a_perte: enPerte.length ? true : undefined } });
    // décision 12.6 : pas d'OF ici — « Lancer la production » ensuite (POST /api/prod/commandes/:id/lancer-of)
    return { commande: { id: row.id, numero: o.number, status: 'en_cours', version: order.version }, fiches_validees: vs.length, documents: { ff_commande: docs.ff_commande }, of_a_lancer: true };
  }).catch(capte(reply)));

  app.get('/api/commandes/:id/fiches.pdf', {
    preHandler: S.exigerConnexion(),
    schema: { params: ID, querystring: { type: 'object', additionalProperties: false, properties: { type: { type: 'string', enum: ['FF', 'FC'], default: 'FF' } } } },
  }, async (req, reply) => {
    const type = req.query.type || 'FF';
    if (type === 'FC' && !D.voit(req.droits, 'prix')) return erreur(reply, 403, 'interdit', 'La fiche commerciale est chiffrée : elle demande de voir les prix.');
    if (!FU.typesLisibles(req.droits).includes(type)) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter les fiches de cette commande.');
    const d = (await pool.query(`select f.chemin, f.nom from techniques.documents d join commercial.fichiers f on f.id = d.fichier_id
      where d.commande_id = $1 and d.type = $2 and f.cible_type = 'commande' and not f.annule order by d.cree_le desc, d.id desc limit 1`, [req.params.id, type])).rows[0];
    if (!d) return erreur(reply, 404, 'introuvable', type === 'FC' ? 'Aucune fiche commerciale pour cette commande.' : 'Aucune fiche technique pour cette commande (terminez-la dans le Studio 3D).');
    const octets = require('./routes-fichiers').lireOctets(d.chemin);
    reply.header('content-type', 'application/pdf').header('Cache-Control', 'private, no-store')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nom)}`);
    return reply.send(octets);
  });
}

module.exports = { enregistrerCommandeStudio, produireVC, routes, engagements, versionPourOF, passerEnProduction, lignesOFTechnique, versionsCommande,
  saisonParDefaut, codeSaison, STATUT_ATTENTE };
