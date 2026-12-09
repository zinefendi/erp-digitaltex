'use strict';
// 0.20.0 — Bascule des données 0.19.x → architecture v2 (contrat dev/CONTRAT-V2-0.20.0.md, « Bascule des données »).
// Exécutée au démarrage après les migrations (server.js). Lecture dans la base Gestion (schémas fiches, infographie, pf),
// écriture dans la base Studio (reglages3d, studio) et dans techniques.documents (Gestion).
// Idempotente : chaque ligne copiée garde la trace de son origine (ancien_brouillon_id, ancienne_fiche_id,
// ancienne_version_id, fichier+page+code pour les documents) → une 2ᵉ exécution ne copie rien de plus.
// Toutes les écritures Studio passent dans UNE transaction (tout ou rien) ; les documents FC/FF dans une transaction Gestion.
// Rien n'est deviné : les fiches « à régulariser » (sans client) ne sont pas copiées, elles sont listées dans le rapport.
// Rapport : public.bascule_v2 (une ligne par étape : source, copie, écarts) + une ligne noyau.audit « bascule_v2 ».
const { pool, poolStudio } = require('./db');

const VERROU = 727003;
const STATUTS = { en_preparation: 'en_preparation', envoyee_client: 'en_preparation', acceptee_client: 'en_preparation', validee: 'terminee', abandonnee: 'abandonnee' };
// Même règle que la reprise SQL de la migration 024 (parametres.saisons)
const codeSaison = (t) => String(t || '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 20);
const SAISON_OK = /^[A-Z0-9-]{2,20}$/;
const n = (x) => (x == null ? null : Number(x));

/** Composition d'une version Studio = config_studio + (si présents) vues / marquages / couleurs / vignette / commentaire
 *  de fiches.lignes_vues pour ce brouillon × fiche. Une clé de config_studio recouverte est gardée sous « config_studio_<clé> ». */
function composition(config, vues) {
  const c = { ...(config && typeof config === 'object' && !Array.isArray(config) ? config : {}) };
  if (!vues) return c;
  for (const k of ['vues', 'marquages', 'couleurs', 'vignette', 'commentaire']) {
    if (vues[k] === undefined || vues[k] === '') continue;
    if (c[k] !== undefined && JSON.stringify(c[k]) !== JSON.stringify(vues[k])) c['config_studio_' + k] = c[k];
    c[k] = vues[k];
  }
  return c;
}

/** Quantités par taille d'une ligne 0.19 ({"S": 10, "M": 5}) et couleur unique (sinon ''). */
function quantitesDe(detail) {
  const q = {};
  const couleurs = new Set();
  for (const d of Array.isArray(detail) ? detail : []) {
    couleurs.add(String(d.couleur || ''));
    const t = String(d.taille || '');
    q[t] = (q[t] || 0) + (Number(d.qte) || 0);
  }
  return { quantites: q, couleur: couleurs.size === 1 ? [...couleurs][0] : '' };
}

async function existe(db, table) {
  return !!(await db.query('select to_regclass($1) r', [table])).rows[0].r;
}

async function basculer(log = console) {
  const verrou = await pool.connect();
  try {
    await verrou.query('select pg_advisory_lock($1)', [VERROU]);
    return await executer(log);
  } finally {
    try { await verrou.query('select pg_advisory_unlock($1)', [VERROU]); } catch (_) { /* ignore */ }
    verrou.release();
  }
}

async function executer(log) {
  const G = (sql, p) => pool.query(sql, p).then((r) => r.rows);
  const E = {};   // étapes du rapport : { source, copie, nouvelles, ecarts }
  const etape = (k, source, copie, nouvelles, ecarts = {}) => { E[k] = { source, copie, nouvelles, ecarts }; };
  const anciens = await existe(pool, 'fiches.fiches') && await existe(pool, 'fiches.brouillons');

  // ---------------------------------------------------------------- lecture Gestion
  const saisonsExistantes = new Set((await G('select code from parametres.saisons')).map((r) => r.code));
  const saisonDe = (collection) => { const c = codeSaison(collection); return saisonsExistantes.has(c) ? c : ''; };
  const collections = (await G(`select distinct btrim(collection) c from pf.produits where btrim(collection) <> '' order by 1`)).map((r) => r.c);
  const produits = new Map((await G('select id, reference, catalogue_id, collection from pf.produits')).map((r) => [Number(r.id), r]));
  const catalogue = (await existe(pool, 'infographie.catalogue')) ? await G('select donnees, version, maj_le, maj_par from infographie.catalogue where id = 1') : [];
  const fiches = anciens ? await G('select * from fiches.fiches order by id') : [];
  const aRegulariser = fiches.filter((f) => f.a_regulariser || !f.client_id);
  const fichesOk = fiches.filter((f) => !f.a_regulariser && f.client_id);
  const idsFichesOk = new Set(fichesOk.map((f) => Number(f.id)));
  const versions = anciens ? (await G('select * from fiches.versions order by fiche_id, numero')).filter((v) => idsFichesOk.has(Number(v.fiche_id))) : [];
  const brouillons = anciens ? await G('select * from fiches.brouillons order by id') : [];
  const vues = new Map((anciens ? await G('select brouillon_id, fiche_id, donnees from fiches.lignes_vues') : []).map((r) => [`${r.brouillon_id}:${r.fiche_id}`, r.donnees]));
  const documents = anciens && (await existe(pool, 'fiches.documents')) ? await G('select * from fiches.documents order by id') : [];
  const docsVC = documents.filter((d) => d.type === 'VC');
  const docsTech = documents.filter((d) => d.type === 'FC' || d.type === 'FF');
  const versionParFicheNumero = new Map((anciens ? await G('select id, fiche_id, numero from fiches.versions') : []).map((v) => [`${v.fiche_id}:${v.numero}`, Number(v.id)]));

  // ---------------------------------------------------------------- écriture Studio (une transaction)
  const cS = await poolStudio.connect();
  try {
    await cS.query('begin');
    const S = (sql, p) => cS.query(sql, p).then((r) => r.rows);

    // 1. catalogue (copie conforme, seulement si vide)
    let nouv = 0;
    if (catalogue.length && !(await S('select 1 from reglages3d.catalogue')).length) {
      const k = catalogue[0];
      nouv = (await cS.query('insert into reglages3d.catalogue (id, donnees, version, maj_le, maj_par) values (1, $1, $2, $3, $4) on conflict do nothing',
        [JSON.stringify(k.donnees), k.version, k.maj_le, k.maj_par])).rowCount;
    }
    etape('catalogue', catalogue.length, (await S('select count(*)::int n from reglages3d.catalogue'))[0].n, nouv);

    // 2. modèles 3D ↔ références (pf.produits.catalogue_id non vide)
    const avecModele = [...produits.values()].filter((p) => p.catalogue_id && String(p.catalogue_id).trim() !== '');
    nouv = 0;
    for (const p of avecModele) {
      nouv += (await cS.query('insert into reglages3d.modeles_references (modele_id, produit_id, reference) values ($1, $2, $3) on conflict do nothing',
        [String(p.catalogue_id).trim(), p.id, p.reference])).rowCount;
    }
    const copMod = avecModele.length ? (await S(`select count(*)::int n from reglages3d.modeles_references m
      join unnest($1::text[], $2::bigint[]) x(modele_id, produit_id) using (modele_id, produit_id)`,
    [avecModele.map((p) => String(p.catalogue_id).trim()), avecModele.map((p) => p.id)]))[0].n : 0;
    etape('modeles_references', avecModele.length, copMod, nouv);

    // 3. commandes (fiches.brouillons → studio.commandes) ; les lignes sont copiées seulement avec la commande (1ʳᵉ fois)
    const cmdParBrouillon = new Map((await S('select id, ancien_brouillon_id from studio.commandes where ancien_brouillon_id is not null'))
      .map((r) => [Number(r.ancien_brouillon_id), Number(r.id)]));
    const nouvellesCommandes = [];
    const ecartsCmd = { statuts_inconnus: [], commande_sans_validation: [] };
    nouv = 0;
    for (const b of brouillons) {
      if (cmdParBrouillon.has(Number(b.id))) continue;
      const statut = STATUTS[b.statut];
      if (!statut) { ecartsCmd.statuts_inconnus.push({ id: Number(b.id), statut: b.statut }); continue; }
      if (b.commande_id && b.statut !== 'validee') ecartsCmd.commande_sans_validation.push({ id: Number(b.id), statut: b.statut, commande_numero: b.commande_numero });
      const r = await S(`insert into studio.commandes (client_id, client_nom, bc_client, livraison, note, statut, commande_id, numero_cmd, version,
          ancien_brouillon_id, archive_le, archive_motif, cree_par, cree_le, modifie_le)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) on conflict do nothing returning id`,
      [b.client_id, b.client_nom, b.bc_client, b.livraison, String(b.note || '').slice(0, 500), statut, b.commande_id || '', b.commande_numero || '',
        b.version, b.id, b.archive_le, b.archive_motif || '', b.cree_par, b.cree_le, b.maj_le]);
      if (r.length) { cmdParBrouillon.set(Number(b.id), Number(r[0].id)); nouvellesCommandes.push(b); nouv++; }
    }
    const idsBrouillons = brouillons.map((b) => b.id);
    etape('commandes', brouillons.length, (await S('select count(*)::int n from studio.commandes where ancien_brouillon_id = any($1::bigint[])', [idsBrouillons]))[0].n, nouv,
      Object.fromEntries(Object.entries(ecartsCmd).filter(([, v]) => v.length)));

    // 4. fiches client (fiches.fiches → studio.fiches_client, saison '' ; à régulariser : listées, jamais devinées)
    const ficheClient = new Map((await S('select id, ancienne_fiche_id from studio.fiches_client where ancienne_fiche_id is not null'))
      .map((r) => [Number(r.ancienne_fiche_id), Number(r.id)]));
    const nonCopiees = [];
    nouv = 0;
    for (const f of fichesOk) {
      if (ficheClient.has(Number(f.id))) continue;
      const derniere = Math.max(Number(f.version_courante) || 0, ...versions.filter((v) => Number(v.fiche_id) === Number(f.id)).map((v) => Number(v.numero)));
      const r = await S(`insert into studio.fiches_client (client_id, client_nom, produit_id, reference, designation, saison_code, derniere_version, ancienne_fiche_id, archive_le, cree_le)
        values ($1, $2, $3, $4, $5, '', $6, $7, $8, $9) on conflict do nothing returning id`,
      [f.client_id, f.client_nom, f.produit_id, f.reference, f.designation, derniere, f.id, f.archive_le, f.cree_le]);
      if (r.length) { ficheClient.set(Number(f.id), Number(r[0].id)); nouv++; } else nonCopiees.push({ id: Number(f.id), reference: f.reference, raison: 'fiche client × produit déjà présente' });
    }
    const ecartsF = {};
    if (aRegulariser.length) ecartsF.a_regulariser = aRegulariser.map((f) => ({ id: Number(f.id), reference: f.reference, produit_id: Number(f.produit_id) }));
    if (nonCopiees.length) ecartsF.non_copiees = nonCopiees;
    etape('fiches_client', fichesOk.length, (await S('select count(*)::int n from studio.fiches_client where ancienne_fiche_id = any($1::bigint[])', [fichesOk.map((f) => f.id)]))[0].n, nouv, ecartsF);

    // 5. versions (composition = config_studio + vues de la ligne brouillon × fiche ; figée si statut <> brouillon)
    const versionStudio = new Map((await S('select id, ancienne_version_id from studio.versions where ancienne_version_id is not null'))
      .map((r) => [Number(r.ancienne_version_id), Number(r.id)]));
    const versionsNonCopiees = [];
    nouv = 0;
    for (const v of versions) {
      if (versionStudio.has(Number(v.id))) continue;
      const fc = ficheClient.get(Number(v.fiche_id));
      if (!fc) { versionsNonCopiees.push({ id: Number(v.id), raison: 'fiche non copiée' }); continue; }
      const lv = v.brouillon_id ? vues.get(`${v.brouillon_id}:${v.fiche_id}`) : null;
      const r = await S(`insert into studio.versions (fiche_client_id, numero, composition, vignette, figee, commande_id, ancienne_version_id, cree_par, cree_le)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`,
      [fc, v.numero, JSON.stringify(composition(v.config_studio, lv)), v.vignette || '', v.statut !== 'brouillon',
        v.brouillon_id ? (cmdParBrouillon.get(Number(v.brouillon_id)) ?? null) : null, v.id, v.cree_par, v.cree_le]);
      if (r.length) { versionStudio.set(Number(v.id), Number(r[0].id)); nouv++; } else versionsNonCopiees.push({ id: Number(v.id), raison: 'numéro déjà utilisé' });
    }
    etape('versions', versions.length, (await S('select count(*)::int n from studio.versions where ancienne_version_id = any($1::bigint[])', [versions.map((v) => v.id)]))[0].n, nouv,
      versionsNonCopiees.length ? { non_copiees: versionsNonCopiees } : {});

    // 6. lignes des commandes NOUVELLEMENT copiées (une ligne Studio par ligne 0.19 ; jamais recopiées ensuite)
    let sourceLignes = 0; nouv = 0;
    const multi = [];
    for (const b of brouillons) sourceLignes += (Array.isArray(b.lignes) ? b.lignes.length : 0);
    for (const b of nouvellesCommandes) {
      const cid = cmdParBrouillon.get(Number(b.id));
      for (const [i, l] of (Array.isArray(b.lignes) ? b.lignes : []).entries()) {
        const { quantites, couleur } = quantitesDe(l.detail);
        if (couleur === '' && (l.detail || []).length) multi.push({ commande: Number(b.id), reference: l.reference });
        const p = produits.get(Number(l.produit_id));
        const lv = vues.get(`${b.id}:${l.fiche_id}`);
        await S(`insert into studio.commande_lignes (commande_id, ordre, produit_id, reference, designation, modele_id, couleur, quantites, detail,
            prix_affiche, remise, fiche_client_id, version_id, saison_code, commentaire)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '', $14)`,
        [cid, i + 1, l.produit_id, l.reference || (p && p.reference) || '', l.designation || '', (p && p.catalogue_id) || '', couleur,
          JSON.stringify(quantites), JSON.stringify(Array.isArray(l.detail) ? l.detail : []), l.pu == null || l.pu === '' ? null : Number(l.pu), Number(l.remise) || 0,
          ficheClient.get(Number(l.fiche_id)) ?? null, versionStudio.get(Number(l.fiche_version_id)) ?? null, String(l.commentaire || (lv && lv.commentaire) || '')]);
        nouv++;
      }
    }
    const copLignes = (await S(`select count(*)::int n from studio.commande_lignes l join studio.commandes c on c.id = l.commande_id
      where c.ancien_brouillon_id = any($1::bigint[])`, [idsBrouillons]))[0].n;
    etape('commande_lignes', sourceLignes, copLignes, nouv, multi.length ? { lignes_multicouleurs: multi } : {});

    // 7. visuels client VC (fiches.documents → studio.documents_vc)
    const cle = (d) => `${d.fichier_id}:${d.page}:${d.code}`;
    const vcExistants = new Set((await S('select fichier_id, page, code from studio.documents_vc')).map(cle));
    nouv = 0;
    for (const d of docsVC) {
      if (vcExistants.has(cle(d))) continue;
      const ancienneV = d.fiche_id ? versionParFicheNumero.get(`${d.fiche_id}:${d.version}`) : null;
      await S(`insert into studio.documents_vc (code, version_id, commande_id, numero_cmd, client_id, client_nom, saison_code, reference, couleur, fichier_id, page, vignette, cree_le, cree_par)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [d.code, ancienneV ? (versionStudio.get(ancienneV) ?? null) : null, d.brouillon_id ? (cmdParBrouillon.get(Number(d.brouillon_id)) ?? null) : null,
        d.commande_numero || '', d.client_id || '', d.client_nom || '', saisonDe(d.collection), d.reference || '', d.couleur || '', d.fichier_id, d.page, d.vignette || '', d.cree_le, d.cree_par]);
      vcExistants.add(cle(d)); nouv++;
    }
    etape('documents_vc', docsVC.length, docsVC.filter((d) => vcExistants.has(cle(d))).length, nouv);

    await cS.query('commit');
  } catch (e) {
    try { await cS.query('rollback'); } catch (_) { /* ignore */ }
    throw new Error('Bascule v2 (base Studio) en échec, rien n\u2019a été copié : ' + e.message);
  } finally {
    cS.release();
  }

  // ---------------------------------------------------------------- Gestion : FC/FF → techniques.documents, rapport, audit
  return require('./db').transaction(async (c) => {
    const cle = (d) => `${d.type}:${d.fichier_id}:${d.page}:${d.code}`;
    const deja = new Set((await c.query(`select type, fichier_id, page, code from techniques.documents where origine = 'reprise_0.19'`)).rows.map(cle));
    let nouv = 0;
    for (const d of docsTech) {
      if (deja.has(cle(d))) continue;
      await c.query(`insert into techniques.documents (type, code, version_id, fichier_id, page, commande_id, commande_numero, client_id, client_nom, saison_code,
          produit_id, reference, designation, couleur, of_id, of_numero, origine, vignette, cree_le, cree_par)
        values ($1, $2, null, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'reprise_0.19', $16, $17, $18)`,
      [d.type, d.code, d.fichier_id, d.page, d.commande_id || '', d.commande_numero || '', d.client_id || '', d.client_nom || '', saisonDe(d.collection),
        n(d.produit_id), d.reference || '', d.designation || '', d.couleur || '', n(d.of_id), d.of_numero || '', d.vignette || '', d.cree_le, d.cree_par]);
      deja.add(cle(d)); nouv++;
    }
    etape('documents_techniques', docsTech.length, docsTech.filter((d) => deja.has(cle(d))).length, nouv);

    // contrôles de la reprise SQL de la migration 024 (saisons, personnes) — aucune copie ici, totaux seulement
    const invalides = collections.filter((x) => !SAISON_OK.test(codeSaison(x)));
    etape('saisons', collections.length, collections.filter((x) => saisonsExistantes.has(codeSaison(x))).length, 0, invalides.length ? { invalides } : {});
    const o = (await c.query('select count(*)::int s, count(personne_id)::int c from prod.ouvriers')).rows[0];
    etape('personnes', o.s, o.c, 0);

    const nouvelles = Object.values(E).reduce((s, e) => s + e.nouvelles, 0);
    for (const [k, e] of Object.entries(E)) {
      await c.query(`insert into public.bascule_v2 (etape, source, copie, ecarts, fait_le) values ($1, $2, $3, $4, now())
        on conflict (etape) do update set source = excluded.source, copie = excluded.copie, ecarts = excluded.ecarts, fait_le = excluded.fait_le`,
      [k, e.source, e.copie, JSON.stringify(e.ecarts)]);
    }
    const dejaAudite = (await c.query(`select 1 from noyau.audit where action = 'bascule_v2' limit 1`)).rowCount > 0;
    if (nouvelles > 0 || !dejaAudite) {
      await c.query(`insert into noyau.audit (action, entite, entite_id, details) values ('bascule_v2', 'architecture', '0.20.0', $1)`,
        [JSON.stringify({ nouvelles, etapes: Object.fromEntries(Object.entries(E).map(([k, e]) => [k, { source: e.source, copie: e.copie, nouvelles: e.nouvelles, ecarts: e.ecarts }])) })]);
    }
    const ecartsTotaux = Object.entries(E).filter(([k, e]) => k !== 'commande_lignes' && e.source !== e.copie).map(([k]) => k);
    log.info(`Bascule v2 : ${nouvelles} ligne(s) copiée(s)` + (ecartsTotaux.length ? ` — totaux différents (voir public.bascule_v2) : ${ecartsTotaux.join(', ')}` : ' — totaux conformes'));
    if (E.fiches_client.ecarts.a_regulariser) log.info(`Bascule v2 : ${E.fiches_client.ecarts.a_regulariser.length} fiche(s) à régulariser non copiée(s) (listées dans public.bascule_v2)`);
    return { nouvelles, etapes: E };
  });
}

module.exports = { basculer, _composition: composition, _codeSaison: codeSaison };
