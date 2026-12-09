'use strict';
// Produits finis (lot 0.8.0) : codes article, références attribuées par le serveur, BOM et gamme,
// marquages, calcul du prix de revient et de vente, vente à perte contrôlée, historique.
// Règle CDC § 5.2 : un montant non autorisé n'est JAMAIS envoyé au poste — masquage côté serveur.
// L'infographiste ne voit AUCUN prix (visibilité « prix » absente) et pas les coûts (visibilité « coûts »).
const { pool, transaction, poolStudio } = require('./db');
const S = require('./securite');
const D = require('./droits');
const PF = require('./produits-finis');
const K3 = require('./catalogue-3d');

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const exige = (f, a) => S.exigerConnexion({ droit: [f, a] });
const r3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const SECTES = ['B', 'E', 'F', 'H', 'U'];
// 0.22.1 : type de fabrication choisi dès la création du produit → atelier de l'OF v2 (maille ou chaîne et trame)
const ATELIER_SCHEMA = { type: 'string', nullable: true, enum: ['maille', 'chaine_trame', null] };

/** Retire les montants que ce compte n'a pas le droit de voir. */
function masquer(eff, p) {
  if (!p) return p;
  const x = structuredClone(p);
  // les colonnes numeric(14,3) arrivent en texte : on rend des nombres
  for (const k of ['id', 'cout_matieres', 'cout_industrialisation', 'cout_marquages', 'pri', 'marge', 'prix_ht', 'minutes_gamme']) if (x[k] !== undefined && x[k] !== null) x[k] = Number(x[k]);
  const voitPrix = D.voit(eff, 'prix'), voitCouts = D.voit(eff, 'couts');
  if (voitPrix && voitCouts) return x;
  if (!voitCouts) {
    for (const k of ['cout_matieres', 'cout_industrialisation', 'cout_marquages', 'pri', 'marge']) delete x[k];
    x.bom = (x.bom || []).map(({ pu, total, ...l }) => l);              // prix unitaire CMUP = coût d'achat
    x.marquages = (x.marquages || []).map(({ montant, ...l }) => l);    // tarifs de marquage = coûts
  }
  // 0.17.0 : l'infographiste voit le prix de vente du produit (visuel client), pas les coûts
  if (!voitPrix && !D.voit(eff, 'prix_produits')) delete x.prix_ht;
  return x;
}

/** Champs de fiche acceptés du client ; les montants calculés restent au serveur. */
function champsFiche(b) {
  const d = {};
  if (b.illustration !== undefined) d.illustration = String(b.illustration || '').slice(0, 700000);
  if (b.taillant !== undefined) d.taillant = PF.normaliserTaillant(b.taillant); // 0.19.1 : règle unique (espaces)
  if (b.bom !== undefined) d.bom = b.bom;
  if (b.gamme !== undefined) d.gamme = b.gamme;
  if (b.marquages !== undefined) d.marquages = b.marquages;
  if (b.note !== undefined) d.note = String(b.note || '').trim().slice(0, 1000);
  if (b.designation !== undefined) d.designation = String(b.designation || '').trim().slice(0, 160);
  if (b.client_id !== undefined) { d.client_id = b.client_id ? String(b.client_id).slice(0, 40) : null; }
  if (b.marge !== undefined) d.marge = b.marge;
  if (b.prix_source !== undefined) d.prix_source = b.prix_source;
  if (b.prix_ht !== undefined) d.prix_ht = b.prix_ht;
  return d;
}

/** Calcule et enregistre les montants serveur d'un produit (BOM/gamme/marquages nettoyés d'abord). */
async function calculerEtEnregistrer(c, req, produit, id) {
  const couts = await PF.lireCouts(c);
  const tarifs = await PF.lireTarifsMarquages(c);
  const bom = PF.nettoyerBom(produit.bom || []);
  const gamme = PF.nettoyerGamme(produit.gamme || []);
  const marq = PF.nettoyerMarquages(produit.marquages || [], tarifs);
  const erreurs = [...bom.erreurs, ...gamme.erreurs, ...marq.erreurs];
  if (erreurs.length) return { erreur_saisie: erreurs.join(' ') };
  const marge = produit.marge !== undefined && produit.marge !== null ? r3(produit.marge) : null;
  const calc = PF.calculer({ bom: bom.lignes, gamme: gamme.lignes, marquages: marq.lignes }, marge, couts, tarifs);
  // Garde-fou vente à perte (spec § 3) : prix < PRI → confirmation obligatoire, tracée dans l'audit.
  // 0.21.18 : le prix saisi à la main fait foi — un prix POSITIF transmis n'est jamais remplacé par le prix calculé,
  // même si la source est absente ou inattendue (un poste avec un ancien écran en cache n'envoie pas toujours prix_source).
  const brut = produit.prix_ht;
  const saisi = brut === undefined || brut === null || brut === '' || Number.isNaN(Number(brut)) ? null : r3(brut);
  const source = ['calcule', 'manuel', 'devis'].includes(produit.prix_source)
    ? produit.prix_source : (saisi !== null && saisi > 0 ? 'manuel' : 'calcule');
  const perte = source !== 'calcule' && saisi !== null && saisi > 0 ? saisi : calc.prix_ht;
  const venteAPerte = calc.pri > 0 && perte < calc.pri;
  if (venteAPerte && !produit.confirmer_perte) {
    return { vente_a_perte: { pri: calc.pri, prix_propose: perte, marge: calc.marge } };
  }
  const params = [produit.illustration ?? '', JSON.stringify(produit.taillant || []), JSON.stringify(bom.lignes),
    JSON.stringify(gamme.lignes), JSON.stringify(marq.lignes), calc.cout_matieres, calc.cout_industrialisation,
    calc.cout_marquages, calc.pri, calc.marge, perte, source, calc.minutes_gamme,
    produit.note || '', produit.client_id || null, produit.client_nom || '', String(produit.designation || '').trim().slice(0, 160)];
  if (id) {
    await c.query(`update pf.produits set illustration=$1, taillant=$2, bom=$3, gamme=$4, marquages=$5,
      cout_matieres=$6, cout_industrialisation=$7, cout_marquages=$8, pri=$9, marge=$10, prix_ht=$11,
      prix_source=$12, minutes_gamme=$13, note=$14, client_id=$15, client_nom=$16, designation=$17,
      version = version + 1, maj_le = now(), maj_par = $18 where id = $19`, [...params, req.utilisateur.id, id]);
  } else {
    await c.query(`insert into pf.produits (illustration, taillant, bom, gamme, marquages, cout_matieres,
      cout_industrialisation, cout_marquages, pri, marge, prix_ht, prix_source, minutes_gamme,
      note, client_id, client_nom, designation, cree_par, maj_par, reference, code_article, numero, annee, sexe)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,$19,$20,$21,$22,$23)`,
      [...params, req.utilisateur.id, produit.reference, produit.code_article, produit.numero, produit.annee, produit.sexe]);
  }
  return { calc, bom: bom.lignes, gamme: gamme.lignes, marquages: marq.lignes,
    vente_a_perte: venteAPerte ? { pri: calc.pri, prix_propose: perte, marge: calc.marge } : null };
}

/* 0.20.0 : la liaison modèle 3D ↔ produit vit dans la base Studio (reglages3d.modeles_references ; un modèle peut servir
 * plusieurs références). pf.produits.catalogue_id n'est plus écrit (lecture seule, historique) ; les réponses gardent un champ
 * `catalogue_id` (1er modèle relié) pour les écrans existants, plus `modeles` (tous) et `saison_defaut` (saison de même code
 * que la collection du produit, sinon null). Les écritures Studio se font DANS la transaction Gestion (dernière étape) : une
 * erreur côté Studio annule tout. */
async function modelesDe(ids) {
  const out = new Map();
  if (!ids.length) return out;
  // 0.21.0 : base Studio indisponible (mode dégradé) → produits affichés sans modèle, la gestion continue
  if (!require('./db').studioDisponible()) return out;
  const r = await poolStudio.query('select produit_id, modele_id from reglages3d.modeles_references where produit_id = any($1::bigint[]) order by cree_le, modele_id', [ids]);
  for (const x of r.rows) { const k = Number(x.produit_id); if (!out.has(k)) out.set(k, []); out.get(k).push(x.modele_id); }
  return out;
}
async function saisonsActives(db) {
  return new Map((await db.query('select id, code, libelle from parametres.saisons where active')).rows.map((x) => [x.code, { id: Number(x.id), code: x.code, libelle: x.libelle }]));
}
const codeSaison = (col) => { const c = String(col || '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 20); return /^[A-Z0-9-]{2,20}$/.test(c) ? c : ''; };
/** Ajoute catalogue_id / modeles / saison_defaut à des lignes pf.produits. */
async function enrichir(db, rows) {
  const L = Array.isArray(rows) ? rows : [rows];
  const ok = L.filter(Boolean);
  if (!ok.length) return rows;
  const m = await modelesDe(ok.map((p) => Number(p.id)));
  const sa = await saisonsActives(db);
  for (const p of ok) {
    const mod = m.get(Number(p.id)) || [];
    p.modeles = mod; p.catalogue_id = mod[0] || null;
    if (p.collection !== undefined) p.saison_defaut = sa.get(codeSaison(p.collection)) || null;
  }
  return rows;
}
async function lierModele(produit, modeleId, u) {
  const id = String(modeleId || '').trim().slice(0, 60);
  if (id) await K3.relierModele({ modele_id: id, produit_id: Number(produit.id), reference: produit.reference }, u?.id || null);
}
const delierModeles = async (produitId) => { for (const m of await K3.modelesReferences({ produit_id: Number(produitId) })) await K3.delierModele(m); };

/** Relit une fiche complète (pour l'historique et les réponses). */
const lireFiche = async (db, id) => enrichir(db, (await db.query('select * from pf.produits where id = $1', [id])).rows[0]);

/** 0.19.0 — Usages d'un produit fini (tout ce qui empêche une suppression réelle). [{type, n, libelle}] */
async function utilisations(db, p) {
  const ref = String(p.reference), id = p.id, out = [];
  const compte = async (type, libelle, sql, params) => {
    const n = (await db.query(sql, params)).rows[0]?.n || 0;
    if (n) out.push({ type, n, libelle: libelle(n) });
  };
  const s = (n) => (n > 1 ? 's' : '');
  const coll = { orders: 'commande', invoices: 'facture', bls: 'bon de livraison', quotes: 'devis', proformas: 'proforma' };
  const docs = (await db.query(`select collection, count(*)::int n from commercial.documents
    where collection <> 'clients' and (donnees->'lines' @> $1::jsonb or donnees->'lines' @> $2::jsonb or donnees->'lines' @> $3::jsonb)
    group by collection`, [JSON.stringify([{ produit: ref }]), JSON.stringify([{ article: ref }]), JSON.stringify([{ reference: ref }])])).rows;
  for (const d of docs) out.push({ type: d.collection, n: d.n, libelle: `${d.n} ${coll[d.collection] || d.collection}${d.collection === 'quotes' ? '' : s(d.n)} (Gestion)` });
  await compte('ventes', (n) => `${n} document${s(n)} de vente (devis, proforma, avoir…)`, `select count(*)::int n from ventes.documents
    where lignes @> $1::jsonb or lignes @> $2::jsonb or lignes @> $3::jsonb`, [JSON.stringify([{ produit: ref }]), JSON.stringify([{ ref }]), JSON.stringify([{ reference: ref }])]);
  await compte('of', (n) => `${n} ordre${s(n)} de fabrication`, 'select count(*)::int n from prod.of where produit_id = $1', [id]);
  await compte('stock', (n) => `${n} mouvement${s(n)} de stock`, 'select count(*)::int n from stocks.mouvements_pf where produit_id = $1', [id]);
  await compte('stock', (n) => `stock en cours (${n} case${s(n)})`, 'select count(*)::int n from stocks.pf_stock where produit_id = $1 and qte <> 0', [id]);
  await compte('stock', (n) => `${n} lot${s(n)} de stock`, 'select count(*)::int n from stocks.couches_pf where produit_id = $1', [id]);
  await compte('inventaire', (n) => `${n} inventaire${s(n)}`, 'select count(*)::int n from stocks.inventaires where lignes @> $1::jsonb', [JSON.stringify([{ produit_id: Number(id) }])]);
  await compte('fiche', (n) => `${n} fiche${s(n)} technique${s(n)}`, 'select count(*)::int n from fiches.fiches where produit_id = $1', [id]);
  await compte('commande_studio', (n) => `${n} commande${s(n)} du Studio 3D`, 'select count(*)::int n from fiches.brouillons where lignes @> $1::jsonb or lignes @> $2::jsonb',
    [JSON.stringify([{ produit_id: Number(id) }]), JSON.stringify([{ reference: ref }])]);
  await compte('visuel', (n) => `${n} visuel${s(n)} / fiche${s(n)} PDF`, 'select count(*)::int n from fiches.documents where produit_id = $1', [id]);
  await compte('etiquette', (n) => `${n} étiquette${s(n)} imprimée${s(n)}`, 'select count(*)::int n from prod.etiquettes where produit_id = $1', [id]);
  await compte('article', (n) => `${n} article${s(n)} de vente lié${s(n)}`, 'select count(*)::int n from commercial.articles where produit_id = $1', [id]);
  return out;
}

/** Création d'un produit fini : référence serveur attribuée dans la transaction. `apres(c, id)` : étape optionnelle
 * dans la MÊME transaction (ex. entrée 3D du produit) ; elle lève Object.assign(new Error(), { reponse: [code, err, msg] }) pour tout annuler. */
async function creerProduitFini(req, reply, apres) {
  try { return await creerProduitFiniTx(req, reply, apres); } catch (e) { if (e.reponse) return erreur(reply, ...e.reponse); throw e; }
}
async function creerProduitFiniTx(req, reply, apres) {
  if (req.body.taillant !== undefined) req.body.taillant = PF.normaliserTaillant(req.body.taillant); // 0.19.1
  const code = String(req.body.code_article || '').trim().toUpperCase();
  const sexe = req.body.sexe;
  // un produit créé depuis le catalogue 3D doit obligatoirement avoir un nom (décision du 27/10/2026)
  if (req.body.catalogue_id && !String(req.body.designation || '').trim())
    return erreur(reply, 400, 'nom_obligatoire', 'Indiquez le nom du produit : un produit du catalogue 3D porte toujours un nom.');
  if (!SECTES.includes(sexe)) return erreur(reply, 400, 'sexe_invalide', 'Sexe : B Bébé, E Enfant, F Femme, H Homme, U Unisexe.');
  if ((req.body.prix_source === 'manuel' || req.body.prix_source === 'devis') && !D.voit(req.droits, 'prix'))
    return erreur(reply, 403, 'interdit', 'Saisir un prix à la main ou depuis un devis demande de voir les prix.');
  if (req.body.client_id) {
    const cl = (await pool.query(`select donnees->>'name' as nom from commercial.documents
      where collection = 'clients' and id = $1`, [req.body.client_id])).rows[0];
    if (!cl) return erreur(reply, 400, 'client_inconnu', 'Client introuvable.');
    req.body.client_nom = cl.nom;
  }
  return transaction(async (c) => {
    const ref = (await c.query('select pf.attribuer_reference($1, $2) as r', [code, sexe])).rows[0].r;
    req.body.reference = ref;
    req.body.code_article = code;
    if (req.body.catalogue_id) req.body.catalogue_id = String(req.body.catalogue_id).trim().slice(0, 60);
    const m = ref.match(/^([A-Z]+)([0-9]{3})([0-9]{2})[BEFHU]$/);
    req.body.numero = Number(m[2]); req.body.annee = 2000 + Number(m[3]);
    const res = await calculerEtEnregistrer(c, req, req.body, null);
    if (res.erreur_saisie) return erreur(reply, 400, 'saisie_invalide', res.erreur_saisie);
    if (res.vente_a_perte && !req.body.confirmer_perte) return erreur(reply, 409, 'vente_a_perte',
      `Attention : vente à perte. Prix de revient ${res.vente_a_perte.pri.toFixed(3)} DT, prix proposé ${res.vente_a_perte.prix_propose.toFixed(3)} DT. Cochez « Confirmer la vente à perte » pour enregistrer.`, res.vente_a_perte);
    const newId = (await c.query('select id from pf.produits where reference = $1', [ref])).rows[0].id;
    if (req.body.atelier_code) await c.query('update pf.produits set atelier_code = $2 where id = $1', [newId, req.body.atelier_code]);
    if (apres) await apres(c, newId); // une erreur levée ici annule TOUT (référence comprise)
    if (req.body.catalogue_id) await lierModele({ id: newId, reference: ref }, req.body.catalogue_id, req.utilisateur);   // base Studio (dernière étape)
    // 0.19.0 : un code-barres par taille, créé à l'enregistrement (spec 0.15.0 § 4 : jamais réutilisé)
    await require('./routes-codes-barres').creerCodesProduit(c, req.utilisateur, newId);
    const fiche = await lireFiche(c, newId);
    await c.query('insert into pf.historique (produit_id, version, action, donnees, utilisateur) values ($1, 1, \'cree\', $2, $3)',
      [fiche.id, fiche, req.utilisateur.id]);
    await S.auditer(c, req, 'produit_cree', { entite: 'produit_fini', entiteId: fiche.id,
      apres: { reference: fiche.reference, prix_ht: D.voit(req.droits, 'prix') ? Number(fiche.prix_ht) : undefined,
        vente_a_perte: res.vente_a_perte ? true : undefined } });
    reply.code(201);
    return masquer(req.droits, fiche);
  });
}

module.exports = async function routesProduitsFinis(app) {
  // ------------------------------------------------------------ codes article (Paramètres)
  app.get('/api/produits/codes-article', { preHandler: S.exigerConnexion() }, async () =>
    (await pool.query('select code, libelle, actif, version, maj_le from pf.codes_article order by code')).rows);

  app.post('/api/produits/codes-article', {
    preHandler: exige('parametres.codes_article', 'creer'),
    schema: { body: { type: 'object', required: ['code', 'libelle'], additionalProperties: false,
      properties: { code: { type: 'string', maxLength: 10 }, libelle: { type: 'string', maxLength: 80 } } } },
  }, async (req, reply) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const libelle = String(req.body.libelle || '').trim();
    if (!/^[A-Z][A-Z0-9]{0,9}$/.test(code)) return erreur(reply, 400, 'code_invalide', 'Code : 1 à 10 lettres majuscules ou chiffres, commençant par une lettre.');
    if (!libelle) return erreur(reply, 400, 'libelle_manquant', 'Indiquez le libellé du code article.');
    return transaction(async (c) => {
      try {
        await c.query('insert into pf.codes_article (code, libelle, maj_par) values ($1, $2, $3)', [code, libelle, req.utilisateur.id]);
      } catch (e) {
        if (e.code === '23505') return erreur(reply, 409, 'code_pris', 'Ce code article existe déjà (éventuellement désactivé : réactivez-le).');
        throw e;
      }
      await S.auditer(c, req, 'code_article_cree', { entite: 'code_article', entiteId: code, apres: { code, libelle } });
      reply.code(201);
      return (await c.query('select code, libelle, actif, version, maj_le from pf.codes_article order by code')).rows;
    });
  });

  app.put('/api/produits/codes-article/:code', {
    preHandler: exige('parametres.codes_article', 'modifier'),
    schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 10 } } },
      body: { type: 'object', required: ['version'], additionalProperties: false,
        properties: { version: { type: 'integer' }, libelle: { type: 'string', maxLength: 80 }, actif: { type: 'boolean' } } } },
  }, async (req, reply) => transaction(async (c) => {
    const code = req.params.code.toUpperCase();
    const avant = (await c.query('select * from pf.codes_article where code = $1 for update', [code])).rows[0];
    if (!avant) return erreur(reply, 404, 'introuvable', 'Code article introuvable.');
    if (avant.version !== req.body.version) return erreur(reply, 409, 'conflit_version', 'Code modifié entre-temps sur un autre poste. Rechargez.');
    // Un code utilisé par un produit fini ne se désactive pas deux fois : contrôle de bon sens.
    if (req.body.actif === false) {
      const utilises = (await c.query('select count(*)::int n from pf.produits where code_article = $1', [code])).rows[0].n;
      if (utilises) return erreur(reply, 400, 'code_utilise', `Ce code est déjà utilisé par ${utilises} produit(s) fini(s) : il reste actif.`);
    }
    const libelle = req.body.libelle?.trim() || avant.libelle;
    const actif = req.body.actif ?? avant.actif;
    await c.query('update pf.codes_article set libelle = $2, actif = $3, version = version + 1, maj_le = now(), maj_par = $4 where code = $1',
      [code, libelle, actif, req.utilisateur.id]);
    await S.auditer(c, req, 'code_article_modifie', { entite: 'code_article', entiteId: code,
      avant: { libelle: avant.libelle, actif: avant.actif }, apres: { libelle, actif } });
    return (await c.query('select code, libelle, actif, version, maj_le from pf.codes_article order by code')).rows;
  }));

  // « Supprimer » un code = le désactiver (rien n'est supprimé ; la liste § 2 reste complète).
  app.delete('/api/produits/codes-article/:code', {
    preHandler: exige('parametres.codes_article', 'supprimer'),
    schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 10 } } } },
  }, async (req, reply) => transaction(async (c) => {
    const code = req.params.code.toUpperCase();
    const avant = (await c.query('select * from pf.codes_article where code = $1 for update', [code])).rows[0];
    if (!avant) return erreur(reply, 404, 'introuvable', 'Code article introuvable.');
    await c.query('update pf.codes_article set actif = false, version = version + 1, maj_le = now(), maj_par = $2 where code = $1', [code, req.utilisateur.id]);
    await S.auditer(c, req, 'code_article_desactive', { entite: 'code_article', entiteId: code, avant: { actif: avant.actif }, apres: { actif: false } });
    return { ok: true };
  }));

  // ------------------------------------------------------------ coûts et tarifs (Paramètres, valeurs datées)
  app.get('/api/produits/couts', { preHandler: S.exigerConnexion() }, async (req) => {
    const [couts, tarifs] = await Promise.all([lireCoutsDetail(pool), lireTarifsDetail(pool)]);
    const peutVoir = D.voit(req.droits, 'couts') || req.droits.super_admin;
    return { couts: peutVoir ? couts : null, tarifs: peutVoir ? tarifs : null,
      en_vigueur: peutVoir ? Object.fromEntries([...(couts || []), ...(tarifs || [])].map((x) => [x.code, x.valeur])) : {} };
  });

  app.post('/api/produits/couts', {
    preHandler: exige('parametres.couts', 'modifier'),
    schema: { body: { type: 'object', required: ['code', 'valeur', 'en_vigueur_le'], additionalProperties: false,
      properties: { code: { type: 'string', maxLength: 40 }, valeur: { type: 'number', minimum: 0, maximum: 1000000 },
        en_vigueur_le: { type: 'string', format: 'date' }, commentaire: { type: 'string', maxLength: 300 } } } },
  }, async (req, reply) => {
    const LIBELLES = { cout_minute: ['Coût minute (industrialisation)', 'DT'], perte_matiere: ['Perte matière générale', '%'], marge_defaut: ['Marge par défaut', '%'] };
    const l = LIBELLES[req.body.code];
    if (!l) return erreur(reply, 400, 'code_inconnu', 'Coût inconnu (coût_minute, perte_matiere, marge_defaut).');
    if (req.body.code === 'perte_matiere' && req.body.valeur > 100) return erreur(reply, 400, 'valeur_invalide', 'Une perte en pourcentage ne dépasse pas 100.');
    try {
      return await transaction(async (c) => {
        const r = await c.query('insert into parametres.couts (code, libelle, valeur, unite, en_vigueur_le, commentaire, cree_par) values ($1,$2,$3,$4,$5,$6,$7) returning id',
          [req.body.code, l[0], req.body.valeur, l[1], req.body.en_vigueur_le, (req.body.commentaire || '').trim(), req.utilisateur.id]);
        await S.auditer(c, req, 'cout_ajoute', { entite: 'cout', entiteId: r.rows[0].id,
          apres: { code: req.body.code, valeur: req.body.valeur, unite: l[1], en_vigueur_le: req.body.en_vigueur_le } });
        reply.code(201);
        // 0.21.20 : renvoyer AUSSI les tarifs — sinon l'écran perdait la liste des tarifs après un ajout de coût
        return { ok: true, couts: await lireCoutsDetail(c), tarifs: await lireTarifsDetail(c) };
      });
    } catch (e) { if (e.code === '23505') return erreur(reply, 409, 'date_prise', 'Une valeur existe déjà pour ce coût à cette date.'); throw e; }
  });

  app.post('/api/produits/tarifs-marquages', {
    preHandler: exige('parametres.couts', 'modifier'),
    schema: { body: { type: 'object', required: ['code', 'libelle', 'unite', 'prix', 'en_vigueur_le'], additionalProperties: false,
      properties: { code: { type: 'string', maxLength: 40 }, libelle: { type: 'string', maxLength: 80 },
        unite: { type: 'string', enum: ['par_face', 'par_1000_points', 'par_piece'] },
        prix: { type: 'number', minimum: 0, maximum: 1000000 }, en_vigueur_le: { type: 'string', format: 'date' },
        commentaire: { type: 'string', maxLength: 300 } } } },
  }, async (req, reply) => {
    const code = req.body.code.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(code)) return erreur(reply, 400, 'code_invalide', 'Code : minuscules, chiffres et souligné.');
    try {
      return await transaction(async (c) => {
        const r = await c.query('insert into parametres.tarifs_marquages (code, libelle, unite, prix, en_vigueur_le, commentaire, cree_par) values ($1,$2,$3,$4,$5,$6,$7) returning id',
          [code, req.body.libelle.trim(), req.body.unite, req.body.prix, req.body.en_vigueur_le, (req.body.commentaire || '').trim(), req.utilisateur.id]);
        await S.auditer(c, req, 'tarif_marquage_ajoute', { entite: 'tarif_marquage', entiteId: r.rows[0].id,
          apres: { code, prix: req.body.prix, unite: req.body.unite, en_vigueur_le: req.body.en_vigueur_le } });
        reply.code(201);
        // 0.21.20 : renvoyer AUSSI les coûts (même raison, dans l'autre sens)
        return { ok: true, couts: await lireCoutsDetail(c), tarifs: await lireTarifsDetail(c) };
      });
    } catch (e) { if (e.code === '23505') return erreur(reply, 409, 'date_prise', 'Une valeur existe déjà pour ce tarif à cette date.'); throw e; }
  });

  // 0.21.20 : supprimer UNE valeur datée de tarif (une faute de frappe se corrige ; les autres dates restent).
  // Refusé si un produit fini utilise ce tarif : son prix de revient a été calculé avec.
  app.delete('/api/produits/tarifs-marquages/:id', {
    preHandler: exige('parametres.couts', 'supprimer'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } },
  }, async (req, reply) => transaction(async (c) => {
    const avant = (await c.query('select * from parametres.tarifs_marquages where id = $1 for update', [req.params.id])).rows[0];
    if (!avant) return erreur(reply, 404, 'introuvable', 'Ce tarif de marquage est introuvable.');
    const n = (await c.query(`select count(*)::int n from pf.produits
      where annule = false and marquages @> jsonb_build_array(jsonb_build_object('type', $1::text))`, [avant.code])).rows[0].n;
    if (n) return erreur(reply, 409, 'tarif_utilise',
      `Ce tarif est utilisé par ${n} produit(s) fini(s) : son prix de revient en dépend, il ne peut pas être supprimé. `
      + 'Créez une nouvelle valeur datée pour changer le montant.');
    await c.query('delete from parametres.tarifs_marquages where id = $1', [avant.id]);
    await S.auditer(c, req, 'tarif_marquage_supprime', { entite: 'tarif_marquage', entiteId: avant.id,
      avant: { code: avant.code, libelle: avant.libelle, unite: avant.unite, prix: Number(avant.prix), en_vigueur_le: avant.en_vigueur_le } });
    return { ok: true, couts: await lireCoutsDetail(c), tarifs: await lireTarifsDetail(c) };
  }));

  // ------------------------------------------------------------ produits finis
  app.get('/api/produits', { preHandler: exige('commercial.produits_finis', 'lire') }, async (req) => {
    const r = await pool.query(`select id, reference, code_article, numero, annee, sexe, client_id, client_nom, designation,
      catalogue_id, modele_3d, taillant, bom, gamme, marquages, cout_matieres, cout_industrialisation, cout_marquages, pri, marge, prix_ht,
      prix_source, minutes_gamme, note, version, annule, cree_le, maj_le, collection, atelier_code from pf.produits where annule = false
      order by annee desc, code_article, numero desc`);
    return (await enrichir(pool, r.rows)).map((p) => masquer(req.droits, p));
  });

  app.get('/api/produits/:id', {
    preHandler: exige('commercial.produits_finis', 'lire'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } },
  }, async (req, reply) => {
    const p = await lireFiche(pool, req.params.id);
    if (!p) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
    const hist = (await pool.query(`select h.version, h.action, h.horodatage, u.identifiant as utilisateur, h.donnees
      from pf.historique h left join noyau.utilisateurs u on u.id = h.utilisateur
      where produit_id = $1 order by h.version desc limit 50`, [req.params.id])).rows;
    return { ...masquer(req.droits, p), historique: hist.map((h) => ({ ...h, donnees: masquer(req.droits, h.donnees) })) };
  });

  // Création : la référence est attribuée par le serveur, dans la transaction (sans doublon ni trou).
  app.post('/api/produits', {
    preHandler: exige('commercial.produits_finis', 'creer'), bodyLimit: 1024 * 1024,
    schema: { body: { type: 'object', required: ['code_article', 'sexe'], additionalProperties: false,
      properties: { code_article: { type: 'string', maxLength: 10 }, sexe: { type: 'string', enum: SECTES },
        illustration: { type: 'string', maxLength: 700000 }, taillant: { anyOf: [{ type: 'array', maxItems: 60 }, { type: 'string', maxLength: 600 }] },
        bom: { type: 'array', maxItems: 100 }, gamme: { type: 'array', maxItems: 100 }, marquages: { type: 'array', maxItems: 20 },
        note: { type: 'string', maxLength: 1000 }, client_id: { type: 'string', maxLength: 40, nullable: true },
        designation: { type: 'string', maxLength: 160 }, catalogue_id: { type: 'string', maxLength: 60 },
        marge: { type: 'number', minimum: 0, maximum: 1000 }, prix_source: { type: 'string', enum: ['calcule', 'manuel', 'devis'] },
        prix_ht: { type: 'number', minimum: 0, maximum: 1000000 }, confirmer_perte: { type: 'boolean' },
        atelier_code: ATELIER_SCHEMA } } },
  }, async (req, reply) => creerProduitFini(req, reply));

  // ------------------------------------------------------------ Produits 3D (Infographie) — retiré en 0.21.0
  // Les références se créent dans Commercial › Produits finis ; les modèles 3D se gèrent (et se relient aux références)
  // dans Infographie › Paramètres produit 3D (lib/routes-modeles-3d.js). Les anciens appels reçoivent une réponse claire.
  const REMPLACE_V2 = 'Les références se créent dans Commercial › Produits finis ; les modèles 3D dans Infographie › Paramètres produit 3D.';
  for (const m of ['GET', 'POST']) app.route({ method: m, url: '/api/produits-3d', preHandler: S.exigerConnexion(),
    handler: async (req, reply) => erreur(reply, 410, 'remplace_v2', REMPLACE_V2) });
  app.register(require('./routes-modeles-3d'));

  // Modification : verrou de version, recalcul complet, historique.
  app.put('/api/produits/:id', {
    preHandler: exige('commercial.produits_finis', 'modifier'), bodyLimit: 1024 * 1024,
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: { type: 'object', required: ['version'], additionalProperties: false,
        properties: { version: { type: 'integer' }, illustration: { type: 'string', maxLength: 700000 },
          taillant: { anyOf: [{ type: 'array', maxItems: 60 }, { type: 'string', maxLength: 600 }] }, bom: { type: 'array', maxItems: 100 }, gamme: { type: 'array', maxItems: 100 },
          marquages: { type: 'array', maxItems: 20 }, note: { type: 'string', maxLength: 1000 },
          designation: { type: 'string', maxLength: 160 }, catalogue_id: { type: 'string', maxLength: 60 }, collection: { type: 'string', maxLength: 60 },
          client_id: { type: 'string', maxLength: 40, nullable: true }, marge: { type: 'number', minimum: 0, maximum: 1000 },
          prix_source: { type: 'string', enum: ['calcule', 'manuel', 'devis'] }, prix_ht: { type: 'number', minimum: 0, maximum: 1000000 },
          confirmer_perte: { type: 'boolean' }, atelier_code: ATELIER_SCHEMA } } },
  }, async (req, reply) => {
    if ((req.body.prix_source === 'manuel' || req.body.prix_source === 'devis') && !D.voit(req.droits, 'prix'))
      return erreur(reply, 403, 'interdit', 'Saisir un prix à la main ou depuis un devis demande de voir les prix.');
    return transaction(async (c) => {
      const avant = (await c.query('select * from pf.produits where id = $1 for update', [req.params.id])).rows[0];
      if (!avant) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
      if (avant.annule) return erreur(reply, 400, 'annule', 'Ce produit fini est annulé : il ne se modifie plus.');
      if (avant.version !== req.body.version) return erreur(reply, 409, 'conflit_version', 'Le produit fini a été modifié sur un autre poste. Rechargez la page.');
      if (req.body.client_id !== undefined && req.body.client_id) {
        const cl = (await c.query(`select donnees->>'name' as nom from commercial.documents
          where collection = 'clients' and id = $1`, [req.body.client_id])).rows[0];
        if (!cl) return erreur(reply, 400, 'client_inconnu', 'Client introuvable.');
        req.body.client_nom = cl.nom;
      }
      const champ = champsFiche(req.body);
      // 0.19.1 : une taille déjà enregistrée garde son écriture d'origine (ex. « xl » déjà utilisé dans des commandes)
      if (champ.taillant) {
        const exist = Object.fromEntries((avant.taillant || []).map((t) => [String(t).toUpperCase(), String(t)]));
        champ.taillant = champ.taillant.map((t) => exist[t] ?? t);
      }
      const fusion = { illustration: avant.illustration, taillant: avant.taillant, bom: avant.bom, gamme: avant.gamme,
        marquages: avant.marquages, note: avant.note, designation: avant.designation, client_id: avant.client_id, client_nom: avant.client_nom,
        marge: Number(avant.marge), prix_source: avant.prix_source, prix_ht: Number(avant.prix_ht), ...champ };
      if (fusion.client_id !== undefined) fusion.client_nom = req.body.client_nom ?? (fusion.client_id ? avant.client_nom : '');
      const res = await calculerEtEnregistrer(c, req, fusion, avant.id);
      if (res.erreur_saisie) return erreur(reply, 400, 'saisie_invalide', res.erreur_saisie);
      if (res.vente_a_perte && !req.body.confirmer_perte) return erreur(reply, 409, 'vente_a_perte',
        `Attention : vente à perte. Prix de revient ${res.vente_a_perte.pri.toFixed(3)} DT, prix proposé ${res.vente_a_perte.prix_propose.toFixed(3)} DT. Cochez « Confirmer la vente à perte » pour enregistrer.`, res.vente_a_perte);
      let lier = undefined;
      if (req.body.catalogue_id !== undefined) {
        // 0.20.0 : catalogue_id = le modèle relié (base Studio) ; '' = délier tous les modèles
        lier = String(req.body.catalogue_id || '').trim().slice(0, 60) || null;
        if (lier) await c.query('update pf.produits set modele_3d = true where id = $1', [avant.id]);
      }
      if (req.body.atelier_code !== undefined && (req.body.atelier_code || null) !== (avant.atelier_code || null)) {
        await c.query('update pf.produits set atelier_code = $2 where id = $1', [avant.id, req.body.atelier_code || null]);
        await S.auditer(c, req, 'produit_atelier', { entite: 'produit_fini', entiteId: avant.id, avant: { atelier_code: avant.atelier_code }, apres: { atelier_code: req.body.atelier_code || null } });
      }
      if (req.body.collection !== undefined) await c.query('update pf.produits set collection = $2 where id = $1', [avant.id, String(req.body.collection || '').trim().slice(0, 60)]);
      // 0.21.0 : le nom du modèle 3D est indépendant de la désignation commerciale (plus de renommage du modèle) ;
      // Studio, VC, FC et FF affichent la désignation du produit fini.
      // 0.19.0 : taille ajoutée au taillant → son code-barres est créé (les anciens restent).
      // 0.19.1 : seulement si le produit a déjà des codes — après « Supprimer les codes-barres », rien n'est recréé
      // automatiquement : on recrée avec le bouton « Créer les codes-barres ».
      if ((await c.query('select 1 from pf.codes_barres where produit_id = $1 limit 1', [avant.id])).rowCount)
        await require('./routes-codes-barres').creerCodesProduit(c, req.utilisateur, avant.id);
      if (lier !== undefined) {   // base Studio, dernière étape avant la relecture (une erreur annule la transaction Gestion)
        if (lier) await lierModele(avant, lier, req.utilisateur); else await delierModeles(avant.id);
        if (lier !== null) await S.auditer(c, req, 'produit_modele_lie', { entite: 'produit_fini', entiteId: avant.id, details: { reference: avant.reference, modele: lier } });
        else await S.auditer(c, req, 'produit_modele_delie', { entite: 'produit_fini', entiteId: avant.id, details: { reference: avant.reference } });
      }
      const fiche = await lireFiche(c, avant.id);
      const action = 'modifie';
      await c.query('insert into pf.historique (produit_id, version, action, donnees, utilisateur) values ($1, $2, $3, $4, $5)',
        [avant.id, fiche.version, action, fiche, req.utilisateur.id]);
      await S.auditer(c, req, 'produit_modifie',
        { entite: 'produit_fini', entiteId: avant.id, avant: { reference: avant.reference, designation: avant.designation },
          apres: { reference: fiche.reference, designation: fiche.designation, vente_a_perte: res.vente_a_perte ? true : undefined } });
      return masquer(req.droits, fiche);
    });
  });

  // Annulation (rien n'est supprimé) : réservée à ceux qui peuvent annuler.
  app.post('/api/produits/:id/annuler', {
    preHandler: exige('commercial.produits_finis', 'annuler'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: { type: 'object', additionalProperties: false, properties: { version: { type: 'integer' }, motif: { type: 'string', maxLength: 300 } } } },
  }, async (req, reply) => transaction(async (c) => {
    const avant = (await c.query('select * from pf.produits where id = $1 for update', [req.params.id])).rows[0];
    if (!avant) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
    if (avant.annule) return erreur(reply, 400, 'deja_annule', 'Ce produit fini est déjà annulé.');
    const utilises = (await c.query(`select count(*)::int n from commercial.documents
      where collection in ('orders','invoices') and donnees->'lines' @> $1::jsonb`, [JSON.stringify([{ produit: String(avant.reference) }])])).rows[0].n;
    await c.query('update pf.produits set annule = true, version = version + 1, maj_le = now(), maj_par = $2 where id = $1', [avant.id, req.utilisateur.id]);
    await c.query('insert into pf.historique (produit_id, version, action, donnees, utilisateur) values ($1, $2, \'annule\', $3, $4)',
      [avant.id, avant.version + 1, { motif: (req.body.motif || '').trim() }, req.utilisateur.id]);
    await S.auditer(c, req, 'produit_annule', { entite: 'produit_fini', entiteId: avant.id,
      avant: { reference: avant.reference, annule: false }, apres: { annule: true }, details: { motif: (req.body.motif || '').trim() } });
    return { ok: true };
  }));

  // ------------------------------------------------------------ 0.19.0 : suppression d'un produit JAMAIS utilisé
  // Un produit déjà utilisé quelque part s'annule (bouton « Annuler le produit ») : la suppression est refusée avec la
  // liste des usages. Sinon : suppression réelle du produit, de son historique, de ses codes-barres (jamais réattribués),
  // de ses BOM/gammes versionnées ; son modèle 3D redevient « à compléter ». Tracée dans le journal d'audit (avant complet).
  app.get('/api/produits/:id/utilisations', {
    preHandler: exige('commercial.produits_finis', 'lire'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } },
  }, async (req, reply) => {
    const p = await lireFiche(pool, req.params.id);
    if (!p) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
    const u = await utilisations(pool, p);
    return { reference: p.reference, supprimable: !u.length, utilisations: u };
  });

  app.delete('/api/produits/:id', {
    preHandler: exige('commercial.produits_finis', 'supprimer'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } },
      querystring: { type: 'object', properties: { version: { type: 'integer' } } } },
  }, async (req, reply) => {
    try {
      return await transaction(async (c) => {
        const p = (await c.query('select * from pf.produits where id = $1 for update', [req.params.id])).rows[0];
        if (!p) throw Object.assign(new Error(), { reponse: [404, 'introuvable', 'Produit fini introuvable.'] });
        if (req.query.version !== undefined && req.query.version !== p.version)
          throw Object.assign(new Error(), { reponse: [409, 'conflit_version', 'Le produit fini a été modifié sur un autre poste. Rechargez la page.'] });
        const u = await utilisations(c, p);
        if (u.length) throw Object.assign(new Error(), { reponse: [409, 'produit_utilise',
          `Suppression impossible : ${p.reference} est déjà utilisé (${u.map((x) => x.libelle).join(' ; ')}). Utilisez « Annuler le produit » : la référence et l'historique sont conservés.`, { utilisations: u, annuler: true }] });
        const codes = (await c.query('select code, taille, couleur, conditionnement from pf.codes_barres where produit_id = $1', [p.id])).rows;
        await c.query(`select set_config('erp.suppression_produit', $1, true)`, [String(p.id)]);
        for (const t of ['pf.bom_lignes where bom_id in (select id from pf.boms where produit_id = $1)', 'pf.boms where produit_id = $1',
          'pf.gamme_operations where gamme_id in (select id from pf.gammes where produit_id = $1)', 'pf.gammes where produit_id = $1',
          'pf.codes_barres where produit_id = $1', 'pf.historique where produit_id = $1', 'pf.produits where id = $1']) await c.query('delete from ' + t, [p.id]);
        await c.query(`select set_config('erp.suppression_produit', '', true)`);
        // le modèle 3D n'est PAS effacé : il redevient « à compléter » dans Produits 3D (réutilisable, GLB conservé)
        const mods = (await modelesDe([Number(p.id)])).get(Number(p.id)) || [];
        await delierModeles(p.id);   // base Studio : le modèle (et son GLB) reste, il redevient « à compléter »
        const modele3d = mods[0] || null;
        const { illustration, ...avant } = p;
        await S.auditer(c, req, 'produit_supprime', { entite: 'produit_fini', entiteId: p.id,
          avant: { ...masquer(req.droits, avant), codes_barres: codes.map((x) => x.code) }, details: { modele_3d_libere: modele3d } });
        return { ok: true, reference: p.reference, codes_barres_retires: codes.length, modele_3d_libere: modele3d };
      });
    } catch (e) { if (e.reponse) return erreur(reply, ...e.reponse); throw e; }
  });

  // ------------------------------------------------------------ 0.18.1 : calcul du PRI sans enregistrer
  // Bouton « Calculer le prix de revient industriel » de la fenêtre produit fini. Même calcul que
  // l'enregistrement (lib/produits-finis.js), rien n'est écrit. Le PRI et son détail sont des coûts :
  // envoyés seulement avec la visibilité « coûts » ; le prix de vente seulement avec « prix ».
  app.post('/api/produits/calculer-prix', {
    preHandler: exige('commercial.produits_finis', 'lire'), bodyLimit: 256 * 1024,
    schema: { body: { type: 'object', additionalProperties: false,
      properties: { bom: { type: 'array', maxItems: 100 }, gamme: { type: 'array', maxItems: 100 }, marquages: { type: 'array', maxItems: 20 },
        marge: { type: 'number', minimum: 0, maximum: 1000, nullable: true }, prix_source: { type: 'string', enum: ['calcule', 'manuel', 'devis'] },
        prix_ht: { type: 'number', minimum: 0, maximum: 1000000, nullable: true } } } },
  }, async (req, reply) => {
    const voitCouts = D.voit(req.droits, 'couts'), voitPrix = D.voit(req.droits, 'prix');
    if (!voitCouts && !voitPrix) return erreur(reply, 403, 'interdit', 'Le calcul du prix demande de voir les coûts ou les prix.');
    const couts = await PF.lireCouts(pool);
    const tarifs = await PF.lireTarifsMarquages(pool);
    const bom = PF.nettoyerBom(req.body.bom || []);
    const gamme = PF.nettoyerGamme(req.body.gamme || []);
    const marq = PF.nettoyerMarquages(req.body.marquages || [], tarifs);
    const erreurs = [...bom.erreurs, ...gamme.erreurs, ...marq.erreurs];
    if (erreurs.length) return erreur(reply, 400, 'saisie_invalide', erreurs.join(' '));
    const marge = req.body.marge !== undefined && req.body.marge !== null ? r3(req.body.marge) : null;
    const calc = PF.calculer({ bom: bom.lignes, gamme: gamme.lignes, marquages: marq.lignes }, marge, couts, tarifs);
    const source = req.body.prix_source || 'calcule';
    const saisi = source !== 'calcule' && req.body.prix_ht !== undefined && req.body.prix_ht !== null ? r3(req.body.prix_ht) : null;
    const retenu = saisi !== null ? saisi : calc.prix_ht;
    const res = { source, marge_defaut: r3(couts.marge_defaut ?? 0), marge: calc.marge,
      prix_calcule: calc.prix_ht, prix_retenu: retenu,
      vente_a_perte: calc.pri > 0 && retenu < calc.pri - 0.0005 };
    if (voitCouts) Object.assign(res, {
      cout_matieres: calc.cout_matieres, minutes_gamme: calc.minutes_gamme, cout_minute: r3(couts.cout_minute ?? 0),
      cout_industrialisation: calc.cout_industrialisation, cout_marquages: calc.cout_marquages,
      perte_matiere: r3(couts.perte_matiere ?? 0), pri: calc.pri,
      marge_reelle: calc.pri > 0 ? r3((retenu / calc.pri - 1) * 100) : null });
    if (!voitPrix) { delete res.prix_calcule; delete res.prix_retenu; }
    // sans « coûts », la marge permettrait de retrouver le PRI (prix ÷ (1 + marge)) : on ne l'envoie pas
    if (!voitCouts) { delete res.marge; delete res.marge_defaut; }
    return res;
  });

  // ------------------------------------------------------------ conversion d'un article 0.7.0 (spec § 5)
  app.post('/api/produits/convertir-article', {
    preHandler: exige('commercial.produits_finis', 'creer'),
    schema: { body: { type: 'object', required: ['article_id', 'code_article', 'sexe'], additionalProperties: false,
      properties: { article_id: { type: 'integer' }, code_article: { type: 'string', maxLength: 10 }, sexe: { type: 'string', enum: SECTES } } } },
  }, async (req, reply) => transaction(async (c) => {
    const a = (await c.query('select * from commercial.articles where id = $1 for update', [req.body.article_id])).rows[0];
    if (!a) return erreur(reply, 404, 'introuvable', 'Article introuvable.');
    if (a.type !== 'produit') return erreur(reply, 400, 'pas_un_produit', 'Seuls les articles de type « produit » deviennent des produits finis (les prestations restent des articles).');
    if (a.produit_id) return erreur(reply, 400, 'deja_converti', 'Cet article est déjà converti en produit fini.');
    if (!a.actif) return erreur(reply, 400, 'inactif', 'Cet article est désactivé.');
    const code = String(req.body.code_article || '').toUpperCase();
    const ref = (await c.query('select pf.attribuer_reference($1, $2) as r', [code, req.body.sexe])).rows[0].r;
    const m = ref.match(/^([A-Z]+)([0-9]{3})([0-9]{2})[BEFHU]$/);
    const couts = await PF.lireCouts(c);
    const calc = PF.calculer({ bom: [], gamme: [], marquages: [] }, null, couts, {});
    const fiche = (await c.query(`insert into pf.produits (reference, code_article, numero, annee, sexe, prix_ht, prix_source,
      note, cree_par, maj_par) values ($1,$2,$3,$4,$5,$6,'manuel',$7,$8,$8) returning id`,
      [ref, code, Number(m[2]), 2000 + Number(m[3]), req.body.sexe, a.prix_ht,
       `Converti depuis l’article 0.7.0 ${a.code} — ancien code conservé comme alias.`,
       req.utilisateur.id])).rows[0];
    await c.query('update commercial.articles set produit_id = $2 where id = $1', [a.id, fiche.id]);
    await c.query('insert into pf.historique (produit_id, version, action, donnees, utilisateur) values ($1, 1, \'cree\', $2, $3)',
      [fiche.id, await lireFiche(c, fiche.id), req.utilisateur.id]);
    await S.auditer(c, req, 'article_converti', { entite: 'produit_fini', entiteId: fiche.id,
      apres: { reference: ref, article: a.code, prix_ht: Number(a.prix_ht) } });
    reply.code(201);
    return masquer(req.droits, await lireFiche(c, fiche.id));
  }));

  // Modèle 3D chargé pour ce produit (icône 3D dans la liste Produits du module 02)
  app.put('/api/produits/:id/modele-3d', {
    preHandler: exige('infographie.catalogue', 'modifier'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: { type: 'object', required: ['present'], additionalProperties: false, properties: { present: { type: 'boolean' } } } },
  }, async (req) => {
    await pool.query('update pf.produits set modele_3d = $2 where id = $1', [req.params.id, !!req.body.present]);
    return { ok: true };
  });

  // Aperçu de la prochaine référence (affichage, sans attribution).
  app.get('/api/produits/prochaine-reference/:code/:sexe', {
    preHandler: exige('commercial.produits_finis', 'lire'),
    schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 10 }, sexe: { type: 'string', enum: SECTES } } } },
  }, async (req) => {
    const r = (await pool.query(`select coalesce(max(dernier), 0) d from pf.compteurs_ref
      where code = $1 and annee = extract(year from current_date)::int and sexe = $2`, [req.params.code.toUpperCase(), req.params.sexe])).rows[0];
    return { prochaine: `${req.params.code.toUpperCase()}${String(r.d + 1).padStart(3, '0')}${String(new Date().getFullYear()).slice(2)}${req.params.sexe}` };
  });
};

// Détails des coûts/tarifs (avec historique des valeurs datées) — pour l'écran Paramètres.
async function lireCoutsDetail(db) {
  return (await db.query(`select c.id, c.code, c.libelle, c.valeur::float8 as valeur, c.unite,
    to_char(c.en_vigueur_le, 'YYYY-MM-DD') as en_vigueur_le, c.commentaire,
    (c.en_vigueur_le = (select max(x.en_vigueur_le) from parametres.couts x where x.code = c.code and x.en_vigueur_le <= current_date)) as en_vigueur
    from parametres.couts c order by c.code, c.en_vigueur_le desc`)).rows;
}
async function lireTarifsDetail(db) {
  return (await db.query(`select t.id, t.code, t.libelle, t.unite, t.prix::float8 as prix,
    to_char(t.en_vigueur_le, 'YYYY-MM-DD') as en_vigueur_le, t.commentaire,
    (t.en_vigueur_le = (select max(x.en_vigueur_le) from parametres.tarifs_marquages x where x.code = t.code and x.en_vigueur_le <= current_date)) as en_vigueur
    from parametres.tarifs_marquages t order by t.code, t.en_vigueur_le desc`)).rows;
}