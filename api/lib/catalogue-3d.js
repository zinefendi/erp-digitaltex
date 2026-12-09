'use strict';
// 0.17.1 — « Produits 3D » : un produit = UNE fiche, créée une seule fois avec son nom commercial.
// 0.21.0 — « Paramètres produit 3D » : les modèles 3D se gèrent seuls (nom libre) et se relient à des références existantes.
// 0.20.0 (contrat v2) : les réglages 3D vivent dans la base STUDIO (reglages3d.catalogue, ligne unique id = 1, même
// verrou de ligne + numéro de version qu'avant) ; le lien modèle ↔ références dans reglages3d.modeles_references.
// Le produit fini (pf.produits, base Gestion) reste écrit par son module ; ici on ne touche QUE la base Studio.
// Les appelants passent encore leur client Gestion `c` : il ne sert qu'à LIRE pf.produits (modèle déjà pris).
// Écriture Studio dans sa propre transaction : si la transaction Gestion échoue ensuite, l'entrée 3D reste
// « à compléter » (sans produit) — rien n'est perdu ni inventé.
const fs = require('fs');
const path = require('path');
const { poolStudio, transactionStudio } = require('./db');

const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'produit';
const stop = (code, err, msg, extra) => Object.assign(new Error(msg), { reponse: extra ? [code, err, msg, extra] : [code, err, msg], statusCode: code, code: err });

/** Catalogue de première lecture : repris de l'application 3.3.0, sinon catalogue d'usine. */
function catalogueInitial() {
  const FACTORY = process.env.ERP_CATALOGUE_USINE || '/data/catalogue-usine.json';
  const rep = process.env.ERP_CATALOGUE_REPRISE || '/data/reprise/catalogue.json';
  let c = null;
  for (const f of [rep, FACTORY]) { try { c = JSON.parse(fs.readFileSync(f, 'utf8')); break; } catch (_) { /* suivant */ } }
  if (!c) return null;
  // les modèles ajoutés par l'utilisateur (« user-models/x.glb ») sont servis par le serveur
  for (const m of Object.values(c.models || {})) if (m && typeof m.url === 'string' && m.url.startsWith('user-models/')) m.url = '/api/infographie/modeles/' + path.basename(m.url);
  return c;
}

/**
 * Lecture des réglages 3D : { donnees, version, maj_le } ou null. `cs` = client de la base STUDIO (facultatif).
 * Premier accès : la ligne est créée à partir du catalogue repris / d'usine (on conflict do nothing).
 */
async function lire(cs = poolStudio) {
  const r = (await cs.query('select donnees, version, maj_le from reglages3d.catalogue where id = 1')).rows[0];
  if (r) return r;
  const c = catalogueInitial();
  if (!c) return null;
  await cs.query('insert into reglages3d.catalogue (id, donnees) values (1, $1) on conflict do nothing', [c]);
  return (await cs.query('select donnees, version, maj_le from reglages3d.catalogue where id = 1')).rows[0];
}

/**
 * Modification verrouillée : fn(donnees, cs) modifie `donnees` (ou renvoie false pour ne rien écrire).
 * version attendue facultative → 409 conflit_version. Retourne { version, resultat, avant }.
 */
async function modifier(fn, { utilisateurId = null, version } = {}) {
  return transactionStudio(async (cs) => {
    await lire(cs);
    const r = (await cs.query('select donnees, version from reglages3d.catalogue where id = 1 for update')).rows[0];
    if (!r) throw stop(409, 'catalogue_absent', 'Les réglages 3D ne sont pas encore chargés sur le serveur : ouvrez une fois le Studio 3D puis recommencez.');
    if (version !== undefined && version !== null && version !== r.version) throw stop(409, 'conflit_version', 'Le catalogue a été modifié sur un autre poste. Rechargez avant d’enregistrer.');
    const avant = structuredClone(r.donnees);
    const d = r.donnees;
    const resultat = await fn(d, cs);
    if (resultat === false) return { version: r.version, resultat, avant };
    const n = (await cs.query('update reglages3d.catalogue set donnees = $1, version = version + 1, maj_le = now(), maj_par = $2 where id = 1 returning version', [d, utilisateurId])).rows[0].version;
    return { version: n, resultat, avant };
  });
}

/** Remplacement complet, sans contrôle (réservé aux reprises ; l'écran passe par remplacerProtege). */
async function remplacer(donnees, { utilisateurId, version } = {}) {
  return modifier((d) => { for (const k of Object.keys(d)) delete d[k]; Object.assign(d, donnees); }, { utilisateurId, version });
}

const MSG_MODELE_UTILISE = 'Ce modèle a déjà servi dans des commandes : il ne peut pas être supprimé. Cochez « Masquer dans le studio » à la place.';
const idsDe = (d) => new Set((d?.catalog || []).filter((e) => e && typeof e.id === 'string' && e.id).map((e) => e.id));

// Même périmètre pour la lecture masquée et l'écriture technique sans visibilité « prix ».
const TARIFS_SHOP = ['printPrice', 'embSetup', 'embPiece', 'surcharge', 'money'];
const TARIFS_ARTICLE = ['price', 'sp'];
const TARIFS_GESTION = ['tva', 'timbre'];
function masquerTarifs(donnees) {
  const d = structuredClone(donnees);
  if (d.shop) {
    for (const k of TARIFS_SHOP) delete d.shop[k];
    for (const a of Object.values(d.shop.articles || {})) if (a && typeof a === 'object') {
      for (const k of TARIFS_ARTICLE) delete a[k];
    }
  }
  delete d.passPrice;
  for (const k of TARIFS_GESTION) delete d.gestion?.[k];
  return d;
}

/** Reprend UNIQUEMENT les tarifs serveur, jamais ceux du client, y compris 0/null et absence.
 * Appelé avec la ligne verrouillée dans modifier() : aucune lecture préalable exposée aux courses.
 * Les tarifs par taille restent intacts même si le taillant change ; aucun prix de taille n'est inventé.
 */
function avecTarifsConserves(donnees, avant) {
  const d = masquerTarifs(donnees);
  const reprendre = (cible, source, cles) => {
    for (const k of cles) if (source && Object.hasOwn(source, k)) cible[k] = structuredClone(source[k]);
  };
  reprendre(d, avant, ['passPrice']);
  reprendre(d.shop, avant.shop, TARIFS_SHOP);
  if (avant.gestion && TARIFS_GESTION.some(k => Object.hasOwn(avant.gestion, k))) {
    d.gestion ||= {};
    reprendre(d.gestion, avant.gestion, TARIFS_GESTION);
  }
  const anciens = avant.shop?.articles || {};
  const articles = Object.entries(d.shop.articles || {});
  // Si un article masqué est omis mais que son modèle reste présent, ne pas perdre ses tarifs.
  const ids = new Set(articles.map(([id]) => id));
  for (const id of idsDe(d)) if (!ids.has(id) && Object.hasOwn(anciens, id)) {
    articles.push([id, structuredClone(anciens[id])]);
  }
  d.shop.articles = Object.fromEntries(articles.map(([id, a]) => {
    const article = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
    if (Object.hasOwn(anciens, id)) reprendre(article, anciens[id], TARIFS_ARTICLE);
    return [id, article];
  }));
  return d;
}

/**
 * 0.21.0 — Usages de modèles 3D dans la base Studio. `cs` = client Studio.
 * Retourne Map id → { lignes, commandes, vc, references } :
 *  - lignes / commandes : studio.commande_lignes.modele_id ;
 *  - vc : visuels clients (studio.documents_vc) dont la version porte ce modèle (composition.config.garment, garment
 *    à la racine pour les versions reprises de 0.19, composition.modele_id) ou dont la ligne de commande le porte ;
 *  - references : liaisons reglages3d.modeles_references.
 */
async function utilisationsModeles(ids, cs = poolStudio) {
  const L = [...new Set((ids || []).map(String))];
  const out = new Map(L.map((id) => [id, { lignes: 0, commandes: 0, vc: 0, references: 0 }]));
  if (!L.length) return out;
  const r = await cs.query(`with m(id) as (select unnest($1::text[]))
    select m.id,
      (select count(*)::int from studio.commande_lignes l where l.modele_id = m.id) lignes,
      (select count(distinct l.commande_id)::int from studio.commande_lignes l where l.modele_id = m.id) commandes,
      (select count(*)::int from studio.documents_vc d
         left join studio.versions v on v.id = d.version_id
        where v.composition->'config'->>'garment' = m.id or v.composition->>'garment' = m.id or v.composition->>'modele_id' = m.id
           or exists (select 1 from studio.commande_lignes l where l.modele_id = m.id and l.version_id is not null and l.version_id = d.version_id)) vc,
      (select count(*)::int from reglages3d.modeles_references x where x.modele_id = m.id) "references"
    from m`, [L]);
  for (const x of r.rows) out.set(x.id, { lignes: x.lignes, commandes: x.commandes, vc: x.vc, references: x.references });
  return out;
}

/**
 * 0.21.0 — Remplacement depuis l'écran « Paramètres produit 3D » (PUT /api/infographie/catalogue, réinitialisation comprise).
 * Modèles retirés (présents avant, absents après) :
 *  - ayant servi (lignes de commande Studio ou VC) → 409 modele_utilise { modeles: [{ id, nom, lignes, vc }] }, rien n'est écrit ;
 *  - seulement reliés à des références → liaisons supprimées dans la MÊME transaction Studio.
 * Retourne { version, avant, retires: [ids], delies: [{ modele_id, produit_id, reference }] }.
 */
async function remplacerProtege(donnees, { utilisateurId, version, conserverTarifs = false } = {}) {
  let retires = [], delies = [];
  const r = await modifier(async (d, cs) => {
    // Option interne calculée par la route à partir des droits, jamais du corps client.
    const remplacement = conserverTarifs ? avecTarifsConserves(donnees, d) : donnees;
    const nouveaux = idsDe(donnees);
    retires = [...idsDe(d)].filter((id) => !nouveaux.has(id));
    if (retires.length) {
      const u = await utilisationsModeles(retires, cs);
      const bloques = retires.filter((id) => u.get(id).lignes > 0 || u.get(id).vc > 0)
        .map((id) => ({ id, nom: String((d.catalog || []).find((e) => e && e.id === id)?.name || id), lignes: u.get(id).lignes, vc: u.get(id).vc }));
      if (bloques.length) throw stop(409, 'modele_utilise', MSG_MODELE_UTILISE, { modeles: bloques });
      delies = (await cs.query(`delete from reglages3d.modeles_references where modele_id = any($1::text[])
        returning modele_id, produit_id::int, reference`, [retires])).rows;
    }
    for (const k of Object.keys(d)) delete d[k];
    Object.assign(d, remplacement);
  }, { utilisateurId, version });
  return { ...r, retires, delies };
}


// 0.21.0 : entreePourProduit (création « Produits 3D ») et renommer (nom du modèle = désignation) sont retirés :
// une référence se crée dans Commercial › Produits finis, le nom du modèle 3D est indépendant de la désignation.

/** Relie un modèle 3D à une référence produit (un modèle sert plusieurs références). Idempotent. */
async function relierModele({ modele_id, produit_id, reference }, utilisateurId = null, cs = poolStudio) {
  if (!modele_id || !produit_id) return;
  await cs.query(`insert into reglages3d.modeles_references (modele_id, produit_id, reference, cree_par) values ($1,$2,$3,$4)
    on conflict (modele_id, produit_id) do update set reference = excluded.reference`, [String(modele_id), produit_id, String(reference || ''), utilisateurId]);
}
async function delierModele({ modele_id, produit_id }, cs = poolStudio) {
  await cs.query('delete from reglages3d.modeles_references where modele_id = $1 and produit_id = $2', [String(modele_id), produit_id]);
}
/** Modèles reliés : par produit (produit_id) ou tous. [{modele_id, produit_id, reference}] */
async function modelesReferences({ produit_id } = {}, cs = poolStudio) {
  return (await cs.query(`select modele_id, produit_id::int, reference from reglages3d.modeles_references
    where ($1::bigint is null or produit_id = $1) order by modele_id, produit_id`, [produit_id ?? null])).rows;
}

module.exports = { lire, modifier, remplacer, remplacerProtege, masquerTarifs, utilisationsModeles, MSG_MODELE_UTILISE, relierModele, delierModele, modelesReferences, slug, catalogueInitial };
