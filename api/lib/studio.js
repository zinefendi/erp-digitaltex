'use strict';
// 0.20.0 (contrat v2) — accès à la base STUDIO et lectures de la base GESTION pour le Studio 3D.
// Règles : le Studio n'écrit JAMAIS un client, un produit ni une saison (source de vérité = Gestion, lue par `pool`).
// Aucune clé étrangère entre les deux bases : les identifiants (client_id, produit_id, saison_id, fichier_id) sont
// contrôlés ICI avant toute écriture côté Studio.
const { pool, poolStudio, transactionStudio, apresValidation } = require('./db');
const { contexte } = require('./securite');
const { normaliserTaillant } = require('./produits-finis');

const leve = (code, message, statusCode = 400, extra) => Object.assign(new Error(message), { statusCode, code, extra });

/** Client de la Gestion (commercial.documents 'clients') : { id, nom, donnees } ou null. */
async function client(id, db = pool) {
  if (id === undefined || id === null || id === '') return null;
  const r = (await db.query(`select id, donnees from commercial.documents where collection = 'clients' and id = $1`, [String(id)])).rows[0];
  return r ? { id: r.id, nom: r.donnees?.name || '', donnees: r.donnees || {} } : null;
}
/** Client obligatoire et existant (400 sinon). */
async function exigerClient(id, db = pool) {
  if (id === undefined || id === null || String(id).trim() === '') throw leve('client_obligatoire', 'Choisissez le client de la commande.');
  const c = await client(id, db);
  if (!c) throw leve('client_inconnu', 'Client introuvable dans la Gestion : choisissez un client de la liste (ou créez-le dans Gestion › Clients).');
  return c;
}
async function clients(db = pool) {
  // 0.21.40 : uniquement les clients ACTIFS (un client archivé ne doit plus être proposé dans une commande)
  return (await db.query(`select id, donnees->>'name' nom from commercial.documents
    where collection = 'clients' and donnees->'archive'->>'le' is null and coalesce(donnees->>'archived','false') <> 'true'
    order by lower(donnees->>'name')`)).rows;
}

/** Saison de la Gestion (parametres.saisons) ou null. */
async function saison(id, db = pool) {
  if (id === undefined || id === null || id === '') return null;
  const r = (await db.query('select id, code, libelle, active from parametres.saisons where id = $1', [id])).rows[0];
  return r ? { ...r, id: Number(r.id) } : null;
}
async function exigerSaison(id, db = pool) {
  if (id === undefined || id === null || id === '') return null;
  const s = await saison(id, db);
  if (!s) throw leve('saison_inconnue', 'Saison introuvable : choisissez une saison de la liste (Paramètres › Saisons).');
  return s;
}
/** Code de saison tiré d'une collection produit (« PE 2027 » → « PE-2027 »). */
function codeSaison(collection) {
  return String(collection || '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 20);
}
/** 0.21.0 : saison proposée PAR DÉFAUT d'après la collection du produit — seulement une saison ACTIVE (sinon null). */
async function saisonParDefaut(collection, db = pool) {
  const code = codeSaison(collection);
  if (!code) return null;
  const s = (await db.query('select id, code, libelle, active from parametres.saisons where code = $1 and active', [code])).rows[0];
  return s ? { ...s, id: Number(s.id) } : null;
}

/** Produit fini de la Gestion (non annulé), taillant normalisé. */
async function produit(id, db = pool) {
  const p = (await db.query(`select id, reference, designation, taillant, client_id, client_nom, prix_ht, collection, catalogue_id, modele_3d, annule
    from pf.produits where id = $1`, [id])).rows[0];
  if (!p) return null;
  return { ...p, id: Number(p.id), taillant: normaliserTaillant(p.taillant || []), prix_ht: p.prix_ht === null ? null : Number(p.prix_ht) };
}

/** Modèles 3D reliés à des produits (reglages3d.modeles_references), repli : pf.produits.catalogue_id. */
async function modelesDe(produits) {
  const ids = produits.map((p) => Number(p.id));
  const out = new Map(ids.map((i) => [i, []]));
  if (ids.length) {
    const r = (await poolStudio.query('select produit_id, modele_id from reglages3d.modeles_references where produit_id = any($1::bigint[]) order by cree_le, modele_id', [ids])).rows;
    for (const x of r) out.get(Number(x.produit_id))?.push(x.modele_id);
  }
  for (const p of produits) { const l = out.get(Number(p.id)); if (l && !l.length && p.catalogue_id) l.push(p.catalogue_id); }
  return out;
}

/** Produits proposés au Studio, non annulés : catalogue (non réservés) + produits réservés au client donné.
 *  0.21.0 : sans client → seulement les produits non réservés (jamais ceux réservés à un client). */
async function produitsPourClient(clientId) {
  const r = (await pool.query(`select id, reference, designation, taillant, client_id, client_nom, prix_ht, collection, catalogue_id, modele_3d
    from pf.produits where not annule and (client_id is null or client_id = $1) order by designation, reference`, [clientId || null])).rows;
  const P = r.map((p) => ({ ...p, id: Number(p.id), taillant: normaliserTaillant(p.taillant || []) }));
  const couleurs = new Map();
  if (P.length) for (const x of (await pool.query(`select produit_id, array_agg(distinct couleur order by couleur) c from pf.codes_barres
      where produit_id = any($1::bigint[]) and couleur <> '' and actif group by produit_id`, [P.map((p) => p.id)])).rows) couleurs.set(Number(x.produit_id), x.c);
  // 0.21.0 : saison par défaut = saison ACTIVE de même code que la collection (une saison inactive n'est jamais proposée)
  const saisons = Object.fromEntries((await pool.query('select id, code from parametres.saisons where active')).rows.map((s) => [s.code, Number(s.id)]));
  const mods = await modelesDe(P);
  return P.map((p) => {
    const code = codeSaison(p.collection);
    return { ...p, couleurs: couleurs.get(p.id) || [], modeles: mods.get(p.id) || [], saison_defaut: saisons[code] ? { id: saisons[code], code } : null };
  });
}

/* ================================================================ 0.21.0 (B3) — audit du Studio sans trou
 * auditer(cs, req, action, {...}) : même format que securite.auditer, mais la ligne est écrite dans studio.audit_attente
 * avec le client `cs` de la transaction STUDIO en cours (elle n'existe que si l'écriture Studio est validée). Après le
 * COMMIT, elle est recopiée dans noyau.audit (colonne cle_studio unique → jamais de doublon) puis effacée de l'attente.
 * Lignes restées en attente (panne) : recopiées au démarrage et par l'essai périodique (server.js). */
const _pannes = { recopie: false };   // tests : simule une panne de la recopie (jamais activé en production)

async function auditer(cs, req, action, { utilisateur, entite, entiteId, avant, apres, details } = {}) {
  const u = utilisateur || req?.utilisateur || null;
  const cx = req ? contexte(req) : {};
  await cs.query(`insert into studio.audit_attente (utilisateur_id, identifiant, poste, ip, action, entite, entite_id, avant, apres, details)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [u?.id || null, u?.identifiant || null, cx.poste || null, cx.ip || null, action, entite || null,
    entiteId == null ? null : String(entiteId), avant ?? null, apres ?? null, details ?? null]);
  if (!cs._dtxRecopie && apresValidation(cs, () => recopierAudit().catch((e) => console.error('Audit du Studio : recopie différée —', e.message)))) cs._dtxRecopie = true;
}

/** Recopie les lignes en attente dans noyau.audit (sans doublon) puis les efface. Renvoie le nombre de lignes traitées. */
async function recopierAudit({ lot = 500 } = {}) {
  if (_pannes.recopie) return 0;
  let total = 0;
  for (;;) {
    const n = await transactionStudio(async (cs) => {
      const L = (await cs.query(`select * from studio.audit_attente order by id limit $1 for update skip locked`, [lot])).rows;
      if (!L.length) return 0;
      // écriture Gestion (validée tout de suite) puis effacement Studio : si l'effacement échoue, la ligne est
      // recopiée au prochain essai et ignorée par l'index unique (cle_studio)
      await pool.query(`insert into noyau.audit (horodatage, utilisateur_id, identifiant, poste, ip, action, entite, entite_id, avant, apres, details, cle_studio)
        select x.horodatage, x.utilisateur_id, x.identifiant, x.poste, x.ip, x.action, x.entite, x.entite_id, x.avant, x.apres, x.details, x.cle
          from jsonb_to_recordset($1::jsonb) as x(horodatage timestamptz, utilisateur_id integer, identifiant text, poste text, ip text, action text, entite text,
            entite_id text, avant jsonb, apres jsonb, details jsonb, cle uuid)
        on conflict (cle_studio) where cle_studio is not null do nothing`, [JSON.stringify(L)]);
      await cs.query('delete from studio.audit_attente where id = any($1::bigint[])', [L.map((x) => x.id)]);
      return L.length;
    });
    total += n;
    if (n < lot) return total;
  }
}

module.exports = { poolStudio, transactionStudio, client, exigerClient, clients, saison, exigerSaison, codeSaison, saisonParDefaut, produit, produitsPourClient, modelesDe, leve,
  auditer, recopierAudit, _pannes };
