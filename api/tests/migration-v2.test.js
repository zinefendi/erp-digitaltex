'use strict';
// Lot 0.20.0 — architecture v2 : base Gestion (migration 024) + base Studio (migrations-studio/001) + bascule des données.
// Contrat : dev/CONTRAT-V2-0.20.0.md (sections « Deux bases », « Schéma — base GESTION / STUDIO », « Bascule des données »).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pool, poolStudio, nomBaseStudio, transactionStudio } = require('../lib/db');
const { migrer, migrerStudio, assurerBaseStudio } = require('../lib/migrations');
const { basculer } = require('../lib/bascule-v2');
const { preparerBases } = require('./_base');
const SILENCE = { info: () => {}, warn: () => {}, error: () => {} };
const SQL024 = fs.readFileSync(path.join(__dirname, '..', 'migrations', '024_architecture_v2.sql'), 'utf8');
const un = async (db, sql, p = []) => (await db.query(sql, p)).rows[0];
const ids = {};

test.before(async () => { await preparerBases(); });
test.after(async () => { await pool.end(); assert.ok(poolStudio.ending, 'le pool Studio doit être fermé avec le pool Gestion'); });

test('base Studio : nom, création idempotente, migrations rejouables (empreinte contrôlée)', async () => {
  assert.equal(nomBaseStudio(), process.env.POSTGRES_DB_STUDIO || process.env.POSTGRES_DB + '_studio');
  assert.equal(await assurerBaseStudio(SILENCE), false, 'déjà créée par preparerBases');
  assert.deepEqual(await migrer(pool, SILENCE), []);
  assert.deepEqual(await migrerStudio(poolStudio, SILENCE), []);
  const m = (await poolStudio.query('select fichier from public.migrations order by 1')).rows.map((r) => r.fichier);
  assert.deepEqual(m, ['001_studio.sql', '002_audit_attente.sql', '003_fiches_brouillon.sql']);   // 0.22.17 : 003 = fiches en brouillon
  for (const t of ['reglages3d.catalogue', 'reglages3d.modeles_references', 'studio.commandes', 'studio.fiches_client', 'studio.versions',
    'studio.commande_lignes', 'studio.visuels', 'studio.documents_vc', 'studio.operations'])
    assert.ok((await un(poolStudio, 'select to_regclass($1) r', [t])).r, t);
  for (const t of ['parametres.saisons', 'rh.personnes', 'techniques.fiches', 'techniques.versions', 'techniques.documents', 'public.bascule_v2'])
    assert.ok((await un(pool, 'select to_regclass($1) r', [t])).r, t);
  assert.ok(await un(pool, `select 1 from information_schema.columns where table_schema = 'prod' and table_name = 'of' and column_name = 'technique_version_id'`));
  assert.ok(await un(pool, `select 1 from information_schema.columns where table_schema = 'prod' and table_name = 'ouvriers' and column_name = 'personne_id'`));
  assert.match((await un(pool, `select obj_description('fiches'::regnamespace) d`)).d, /lecture seule depuis 0\.20\.0/);
  // 024 rejouée telle quelle : aucune erreur (idempotente)
  await pool.query(SQL024);
  // une migration Studio modifiée après application est refusée
  await poolStudio.query(`update public.migrations set empreinte = 'x' where fichier = '001_studio.sql'`);
  await assert.rejects(migrerStudio(poolStudio, SILENCE), /modifiée après application/);
  const emp = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'migrations-studio', '001_studio.sql'), 'utf8')).digest('hex');
  await poolStudio.query(`update public.migrations set empreinte = $1 where fichier = '001_studio.sql'`, [emp]);
});

test('droits 024 : parametres.saisons et rh.personnes selon le contrat', async () => {
  const d = async (role, f) => (await pool.query(`select array_agg(rd.action order by rd.action) a from noyau.role_droits rd join noyau.roles r on r.id = rd.role_id
    where r.code = $1 and rd.fonction = $2`, [role, f])).rows[0].a || [];
  assert.deepEqual(await d('commercial', 'parametres.saisons'), ['creer', 'lire', 'modifier']);
  assert.deepEqual(await d('infographie', 'parametres.saisons'), ['lire']);
  assert.deepEqual(await d('direction', 'parametres.saisons'), ['lire']);
  assert.deepEqual(await d('rh_paie', 'rh.personnes'), ['creer', 'lire', 'modifier']);
  assert.deepEqual(await d('direction', 'rh.personnes'), ['lire']);
  assert.deepEqual(await d('production', 'rh.personnes'), ['lire']);
  assert.deepEqual(await d('comptabilite', 'rh.personnes'), []);
  assert.equal((await un(pool, `select module from noyau.fonctions where code = 'rh.personnes'`)).module, 'rh');
});

// ------------------------------------------------------------------ jeu de données « 0.19.1 » inséré en SQL direct
async function garnir() {
  await pool.query(`insert into pf.codes_article (code, libelle) values ('P', 'Polo'), ('TS', 'T-shirt') on conflict do nothing`);
  const prod = async (ref, code, num, coll, cat) => Number((await un(pool, `insert into pf.produits (reference, code_article, numero, annee, sexe, designation, taillant, prix_ht, collection, catalogue_id, modele_3d)
    values ($1, $2, $3, 2026, 'H', $1 || ' désignation', '["S","M","L"]', 30, $4, $5::text, coalesce($5::text, '') <> '') returning id`, [ref, code, num, coll, cat])).id);
  ids.p1 = await prod('P00126H', 'P', 1, 'Hiver 2026', 'cat-polo');
  ids.p2 = await prod('TS00226H', 'TS', 2, '  hiver 2026 ', 'cat-ts');
  ids.p3 = await prod('P00326H', 'P', 3, 'Été 2026', null);
  ids.p4 = await prod('P00426H', 'P', 4, 'PE 27', '');
  await pool.query(`insert into infographie.catalogue (id, donnees, version) values (1, '{"catalog":[{"id":"cat-polo"}],"models":{}}', 3) on conflict do nothing`);
  const fichier = async (n) => Number((await un(pool, `insert into commercial.fichiers (nature, cible_type, cible_id, nom, mime, taille, empreinte, chemin)
    values ('fiche_technique', 'commande', 'cmdX', $1, 'application/pdf', 10, $1, '/tmp/' || $1) returning id`, [n])).id);
  ids.fi = [await fichier('a.pdf'), await fichier('b.pdf'), await fichier('c.pdf')];
  const fiche = async (p, ref, client, areg = false) => Number((await un(pool, `insert into fiches.fiches (produit_id, reference, client_id, client_nom, designation, version_courante, a_regulariser)
    values ($1, $2, $3, $4, 'Fiche ' || $2, 1, $5) returning id`, [p, ref, client, client ? 'Hôtel ' + client : '', areg])).id);
  ids.f1 = await fiche(ids.p1, 'P00126H', 'cliA');
  ids.f2 = await fiche(ids.p2, 'TS00226H', 'cliA');
  ids.f3 = await fiche(ids.p3, 'P00326H', null, true);   // à régulariser : jamais devinée
  const L1 = [{ fiche_id: ids.f1, fiche_version_id: 0, version: 1, produit_id: ids.p1, reference: 'P00126H', designation: 'Polo', detail: [{ couleur: 'Blanc', taille: 'S', qte: 10 }, { couleur: 'Blanc', taille: 'M', qte: 5 }], pu: 30, remise: 5, commentaire: 'logo cœur' }];
  const brouillon = async (statut, lignes, extra = {}) => Number((await un(pool, `insert into fiches.brouillons (client_id, client_nom, statut, lignes, commande_id, commande_numero, bc_client, note, version)
    values ('cliA', 'Hôtel Alpha', $1, $2, $3, $4, 'BC-9', 'note', 4) returning id`, [statut, JSON.stringify(lignes), extra.cid || '', extra.num || ''])).id);
  ids.b1 = await brouillon('validee', L1, { cid: 'cmdX', num: 'CMD-2026-0001' });
  const version = async (f, n, statut, b, conf) => Number((await un(pool, `insert into fiches.versions (fiche_id, numero, statut, config_studio, vignette, brouillon_id, quantites)
    values ($1, $2, $3, $4, 'data:vignette', $5, '[{"couleur":"Blanc","taille":"S","qte":10}]') returning id`, [f, n, statut, JSON.stringify(conf), b])).id);
  ids.v11 = await version(ids.f1, 1, 'validee', ids.b1, { article: 'polo', couleurs: ['Blanc'], layers: [{ type: 'image' }] });
  // la ligne de b1 pointe la version 1 (même format que l'API 0.19.1)
  L1[0].fiche_version_id = ids.v11;
  await pool.query('update fiches.brouillons set lignes = $2 where id = $1', [ids.b1, JSON.stringify(L1)]);
  const L2 = [{ fiche_id: ids.f2, fiche_version_id: 0, produit_id: ids.p2, reference: 'TS00226H', designation: 'TS', detail: [{ couleur: 'Noir', taille: 'L', qte: 2 }, { couleur: 'Rouge', taille: 'L', qte: 3 }], pu: 18 },
    { fiche_id: ids.f1, fiche_version_id: 0, produit_id: ids.p1, reference: 'P00126H', designation: 'Polo', detail: [{ couleur: 'Marine', taille: 'S', qte: 1 }], pu: 30 }];
  ids.b2 = await brouillon('envoyee_client', L2);
  ids.b3 = await brouillon('abandonnee', []);
  ids.b4 = await brouillon('acceptee_client', []);
  ids.b5 = await brouillon('en_preparation', []);
  ids.v12 = await version(ids.f1, 2, 'brouillon', ids.b2, { article: 'polo', logo: 'v2' });
  ids.v21 = await version(ids.f2, 1, 'proposee', ids.b2, { article: 'ts' });
  ids.v31 = await version(ids.f3, 1, 'brouillon', null, { article: 'x' });
  await pool.query(`insert into fiches.lignes_vues (brouillon_id, fiche_id, donnees) values ($1, $2, $3)`,
    [ids.b1, ids.f1, JSON.stringify({ vues: { Blanc: { front: 'img-f', back: 'img-b' } }, marquages: { front: { mode: 'print' } }, couleurs: [{ nom: 'Blanc', hex: '#fff' }], vignette: 'data:vue' })]);
  const doc = (type, fi, page) => pool.query(`insert into fiches.documents (type, code, fichier_id, page, client_id, client_nom, collection, produit_id, reference, designation, couleur,
    fiche_id, version, brouillon_id, commande_id, commande_numero, origine, vignette) values ($1, $1 || '-P00126H-BLA-v1', $2, $3, 'cliA', 'Hôtel Alpha', 'Hiver 2026', $4, 'P00126H', 'Polo', 'Blanc',
    $5, 1, $6, 'cmdX', 'CMD-2026-0001', 'validation', 'data:v')`, [type, fi, page, ids.p1, ids.f1, ids.b1]);
  await doc('VC', ids.fi[0], 1); await doc('FC', ids.fi[1], 1); await doc('FF', ids.fi[2], 1);
  ids.ouv = Number((await un(pool, `insert into prod.ouvriers (nom, poste) values ('Ali Ben Salah', 'Piqueur') returning id`)).id);
  // 024 rejouée sur la base garnie : reprise des saisons (pf.produits.collection) et des ouvriers → rh.personnes
  await pool.query(SQL024);
}

test('saisons reprises depuis pf.produits.collection (code normalisé, invalide ignoré) ; ouvriers → rh.personnes', async () => {
  await garnir();
  const s = (await pool.query('select code, libelle, active from parametres.saisons order by code')).rows;
  assert.deepEqual(s.map((x) => x.code), ['HIVER-2026', 'PE-27']);
  assert.equal(s[0].active, true);
  assert.ok(['Hiver 2026', 'hiver 2026'].includes(s[0].libelle));
  await assert.rejects(pool.query(`insert into parametres.saisons (code) values ('été')`), /check/);
  const o = await un(pool, 'select o.personne_id, p.matricule, p.nom, p.fonction from prod.ouvriers o join rh.personnes p on p.id = o.personne_id where o.id = $1', [ids.ouv]);
  assert.equal(o.matricule, 'OUV-' + ids.ouv); assert.equal(o.nom, 'Ali Ben Salah'); assert.equal(o.fonction, 'Piqueur');
  await pool.query(SQL024);   // pas de doublon au rejeu
  assert.equal((await un(pool, `select count(*)::int n from rh.personnes where matricule = $1`, ['OUV-' + ids.ouv])).n, 1);
});

test('bascule : bons totaux, compositions, statuts ; 2ᵉ appel = aucune copie ; rapport + audit', async () => {
  const r1 = await basculer(SILENCE);
  const E = r1.etapes;
  assert.equal(E.catalogue.copie, 1);
  assert.deepEqual([E.modeles_references.source, E.modeles_references.copie], [2, 2]);
  assert.deepEqual([E.fiches_client.source, E.fiches_client.copie], [2, 2]);
  assert.deepEqual(E.fiches_client.ecarts.a_regulariser.map((x) => x.id), [ids.f3]);
  assert.deepEqual([E.versions.source, E.versions.copie], [3, 3]);
  assert.deepEqual([E.commandes.source, E.commandes.copie], [5, 5]);
  assert.deepEqual([E.commande_lignes.source, E.commande_lignes.copie], [3, 3]);
  assert.deepEqual([E.documents_vc.source, E.documents_vc.copie], [1, 1]);
  assert.deepEqual([E.documents_techniques.source, E.documents_techniques.copie], [2, 2]);
  assert.ok(E.saisons.ecarts.invalides.includes('Été 2026'));
  assert.ok(r1.nouvelles > 0);

  // catalogue : copie conforme
  const cat = await un(poolStudio, 'select donnees, version from reglages3d.catalogue');
  assert.equal(cat.version, 3); assert.equal(cat.donnees.catalog[0].id, 'cat-polo');
  // commandes : statuts du contrat, numéro repris pour la commande validée seulement
  const C = Object.fromEntries((await poolStudio.query('select * from studio.commandes')).rows.map((x) => [Number(x.ancien_brouillon_id), x]));
  assert.deepEqual([C[ids.b1].statut, C[ids.b1].commande_id, C[ids.b1].numero_cmd], ['terminee', 'cmdX', 'CMD-2026-0001']);
  assert.deepEqual([C[ids.b2].statut, C[ids.b2].numero_cmd], ['en_preparation', '']);
  assert.equal(C[ids.b3].statut, 'abandonnee'); assert.equal(C[ids.b4].statut, 'en_preparation'); assert.equal(C[ids.b5].statut, 'en_preparation');
  assert.equal(C[ids.b1].bc_client, 'BC-9'); assert.equal(C[ids.b1].version, 4);
  // versions : composition = config_studio + vues/marquages/couleurs/vignette de lignes_vues (brouillon × fiche)
  const V = Object.fromEntries((await poolStudio.query('select * from studio.versions')).rows.map((x) => [Number(x.ancienne_version_id), x]));
  assert.equal(V[ids.v11].figee, true); assert.equal(V[ids.v12].figee, false); assert.equal(V[ids.v21].figee, true);
  assert.equal(V[ids.v11].composition.article, 'polo');
  assert.deepEqual(V[ids.v11].composition.vues, { Blanc: { front: 'img-f', back: 'img-b' } });
  assert.deepEqual(V[ids.v11].composition.marquages, { front: { mode: 'print' } });
  assert.deepEqual(V[ids.v11].composition.couleurs, [{ nom: 'Blanc', hex: '#fff' }]);
  assert.deepEqual(V[ids.v11].composition.config_studio_couleurs, ['Blanc'], 'valeur d’origine conservée en cas de collision');
  assert.equal(V[ids.v11].composition.vignette, 'data:vue');
  assert.equal(V[ids.v12].composition.vues, undefined);
  assert.equal(Number(V[ids.v11].commande_id), Number(C[ids.b1].id));
  assert.ok(!Object.values(V).some((x) => Number(x.ancienne_version_id) === ids.v31), 'version d’une fiche à régulariser non copiée');
  // lignes : une ligne Studio par ligne 0.19 (pas de découpage deviné), quantités par taille
  const L = (await poolStudio.query('select * from studio.commande_lignes where commande_id = $1 order by ordre', [C[ids.b1].id])).rows;
  assert.equal(L.length, 1);
  assert.deepEqual([L[0].couleur, L[0].quantites, Number(L[0].prix_affiche), Number(L[0].remise), L[0].commentaire], ['Blanc', { S: 10, M: 5 }, 30, 5, 'logo cœur']);
  assert.equal(L[0].modele_id, 'cat-polo');
  assert.equal(Number(L[0].version_id), Number(V[ids.v11].id));
  const L2 = (await poolStudio.query('select * from studio.commande_lignes where commande_id = $1 order by ordre', [C[ids.b2].id])).rows;
  assert.deepEqual(L2.map((x) => [x.couleur, x.quantites]), [['', { L: 5 }], ['Marine', { S: 1 }]]);
  // documents : VC → base Studio, FC/FF → techniques.documents (origine reprise_0.19, version_id null)
  const vc = await un(poolStudio, 'select * from studio.documents_vc');
  assert.deepEqual([vc.numero_cmd, Number(vc.fichier_id), Number(vc.version_id), Number(vc.commande_id)], ['CMD-2026-0001', ids.fi[0], Number(V[ids.v11].id), Number(C[ids.b1].id)]);
  const td = (await pool.query('select type, origine, version_id, saison_code, commande_numero from techniques.documents order by type')).rows;
  assert.deepEqual(td.map((x) => [x.type, x.origine, x.version_id, x.saison_code, x.commande_numero]),
    [['FC', 'reprise_0.19', null, 'HIVER-2026', 'CMD-2026-0001'], ['FF', 'reprise_0.19', null, 'HIVER-2026', 'CMD-2026-0001']]);
  // modèles 3D
  assert.deepEqual((await poolStudio.query('select modele_id from reglages3d.modeles_references order by 1')).rows.map((x) => x.modele_id), ['cat-polo', 'cat-ts']);

  // 2ᵉ appel : aucune nouvelle copie, mêmes totaux, pas de nouvelle ligne d'audit
  const r2 = await basculer(SILENCE);
  assert.equal(r2.nouvelles, 0);
  for (const [k, e] of Object.entries(r2.etapes)) assert.deepEqual([e.source, e.copie], [E[k].source, E[k].copie], k);
  const rap = (await pool.query('select etape, source, copie, ecarts from public.bascule_v2 order by etape')).rows;
  assert.ok(rap.length >= 9);
  assert.equal(rap.find((x) => x.etape === 'fiches_client').ecarts.a_regulariser[0].id, ids.f3);
  assert.equal((await un(pool, `select count(*)::int n from noyau.audit where action = 'bascule_v2'`)).n, 1);
});

test('triggers : version technique figée, documents en ajout seul, personnes non supprimables, Studio figé', async () => {
  const f = await un(pool, `insert into techniques.fiches (commande_id, commande_numero, produit_id, reference, client_id) values ('cmdX', 'CMD-2026-0001', $1, 'P00126H', 'cliA') returning id`, [ids.p1]);
  const v = await un(pool, `insert into techniques.versions (fiche_id, numero, quantites, pu) values ($1, 1, '[{"taille":"S","qte":1}]', 30) returning id`, [f.id]);
  await pool.query(`update techniques.versions set pu = 31 where id = $1`, [v.id]);           // en attente d'accord : modifiable
  await pool.query(`update techniques.versions set statut = 'validee', valide_le = now() where id = $1`, [v.id]);
  await assert.rejects(pool.query(`update techniques.versions set pu = 32 where id = $1`, [v.id]), /figée/);
  await assert.rejects(pool.query(`update techniques.versions set quantites = '[]' where id = $1`, [v.id]), /figée/);
  await assert.rejects(pool.query(`update techniques.versions set composition = '{"x":1}' where id = $1`, [v.id]), /figée/);
  await pool.query(`update techniques.versions set statut = 'en_production' where id = $1`, [v.id]);   // le statut avance
  await assert.rejects(pool.query(`delete from techniques.versions where id = $1`, [v.id]), /Suppression interdite/);
  const d = await un(pool, `insert into techniques.documents (type, code, version_id, fichier_id) values ('FF', 'FF-P00126H-BLA-v1', $1, $2) returning id`, [v.id, ids.fi[2]]);
  await assert.rejects(pool.query(`update techniques.documents set page = 2 where id = $1`, [d.id]), /ajout seul/);
  await assert.rejects(pool.query(`delete from techniques.documents where id = $1`, [d.id]), /ajout seul/);
  const p = await un(pool, `insert into rh.personnes (matricule, nom) values ('M-001', 'Sonia Trabelsi') returning id`);
  await pool.query(`update rh.personnes set fonction = 'Coupeuse' where id = $1`, [p.id]);
  await assert.rejects(pool.query(`delete from rh.personnes where id = $1`, [p.id]), /Suppression interdite/);
  await assert.rejects(pool.query(`insert into rh.personnes (matricule, nom) values ('M-002', ' ')`), /check/);
  // OF → version technique
  assert.ok(await un(pool, `select 1 from pg_constraint where conrelid = 'prod.of'::regclass and pg_get_constraintdef(oid) like '%techniques.versions%'`));

  // base Studio
  const vs = await un(poolStudio, `select id from studio.versions where figee limit 1`);
  await assert.rejects(poolStudio.query(`update studio.versions set composition = '{}' where id = $1`, [vs.id]), /figée/);
  await poolStudio.query(`update studio.versions set figee = true where id = $1`, [vs.id]);   // sans changement : accepté
  await assert.rejects(poolStudio.query(`delete from studio.versions where id = $1`, [vs.id]), /Suppression interdite/);
  const nf = await un(poolStudio, `select id from studio.versions where not figee limit 1`);
  await transactionStudio(async (c) => { await c.query(`update studio.versions set composition = '{"ok":1}', figee = true where id = $1`, [nf.id]); });
  const dv = await un(poolStudio, 'select id from studio.documents_vc limit 1');
  await assert.rejects(poolStudio.query(`update studio.documents_vc set page = 2 where id = $1`, [dv.id]), /ajout seul/);
  await assert.rejects(poolStudio.query(`delete from studio.documents_vc where id = $1`, [dv.id]), /ajout seul/);
});
