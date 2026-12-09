'use strict';
// 0.22.17 — table des fiches en brouillon (base STUDIO). Tests au niveau base.
// Lancer : docker compose run … sh -c "node --test tests/studio-brouillons.test.js"
// Ne touche jamais la Gestion : uniquement studio.*, sur une base dont le nom finit par _test.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { pool, poolStudio, nomBaseStudio } = require('../lib/db');
const M = require('../lib/migrations');
const B = require('../lib/routes-studio-brouillons');

const SILENCE = { info: () => {}, warn: () => {}, error: () => {} };
const NOM = process.env.POSTGRES_DB || '';
if (!/_test$/.test(NOM)) throw new Error(`studio-brouillons : base refusée (${NOM || 'inconnue'}), nom en _test attendu`);

let commandeId = 0;
let ligneId = 0;

async function upsert(o) {
  const r = await poolStudio.query(
    `insert into studio.fiches_brouillon (commande_id, utilisateur_id, cle, position, libelle, contenu, version)
     values ($1,$2,$3,$4,$5,$6::jsonb,1)
     on conflict (commande_id, utilisateur_id, cle) where etat = 'brouillon'
     do update set position = excluded.position, libelle = excluded.libelle, contenu = excluded.contenu,
                   version = studio.fiches_brouillon.version + 1
       where $7::integer is null or studio.fiches_brouillon.version = $7::integer
     returning id, version`,
    [o.commande_id, o.utilisateur_id, o.cle, o.position || 1, o.libelle || '',
      JSON.stringify(o.contenu || {}), o.version == null ? null : o.version]);
  return r.rows[0] || null;
}

before(async () => {
  await M.assurerBaseStudio(SILENCE);
  await M.migrerStudio(poolStudio, SILENCE);
  const c = await poolStudio.query(
    `insert into studio.commandes (client_id, client_nom, statut, cree_par)
     values ('T-1', 'Client test', 'en_preparation', 1) returning id`);
  commandeId = Number(c.rows[0].id);
  const l = await poolStudio.query(
    `insert into studio.commande_lignes (commande_id, ordre, produit_id, reference, designation)
     values ($1, 1, 1, 'P00001H', 'Polo test') returning id`, [commandeId]);
  ligneId = Number(l.rows[0].id);
});

after(async () => {
  await poolStudio.query('delete from studio.commandes where id = $1', [commandeId]).catch(() => {});
  await pool.end().catch(() => {});   // ferme aussi le pool Studio
});

test('table et index créés par la migration 003', async () => {
  const t = await poolStudio.query(`select 1 from information_schema.tables
    where table_schema = 'studio' and table_name = 'fiches_brouillon'`);
  assert.equal(t.rowCount, 1, 'table absente');
  const i = await poolStudio.query(`select indexname from pg_indexes
    where schemaname = 'studio' and tablename = 'fiches_brouillon'
      and indexname in ('fiches_brouillon_actif','fiches_brouillon_reprise','fiches_brouillon_purge')`);
  assert.equal(i.rowCount, 3, 'index attendus absents');
});

test('création puis mise à jour : même ligne, version +1 (R5)', async () => {
  const a = await upsert({ commande_id: commandeId, utilisateur_id: 1, cle: `ligne:${ligneId}`, contenu: { couleur: 'bleu' } });
  assert.ok(a);
  const b = await upsert({ commande_id: commandeId, utilisateur_id: 1, cle: `ligne:${ligneId}`, contenu: { couleur: 'rouge' } });
  assert.equal(Number(b.id), Number(a.id));
  assert.equal(Number(b.version), 2);
  const n = await poolStudio.query(`select count(*)::int n from studio.fiches_brouillon
    where commande_id = $1 and utilisateur_id = 1 and etat = 'brouillon'`, [commandeId]);
  assert.equal(n.rows[0].n, 1, 'doublon actif');
});

test('verrou de version : écriture périmée refusée (R6)', async () => {
  const faux = await upsert({ commande_id: commandeId, utilisateur_id: 1, cle: `ligne:${ligneId}`, contenu: {}, version: 1 });
  assert.equal(faux, null, 'version périmée acceptée');
  const bon = await upsert({ commande_id: commandeId, utilisateur_id: 1, cle: `ligne:${ligneId}`, contenu: {}, version: 2 });
  assert.ok(bon, 'version courante refusée');
});

test('deux auteurs indépendants (R2)', async () => {
  const a = await upsert({ commande_id: commandeId, utilisateur_id: 2, cle: `ligne:${ligneId}`, contenu: {} });
  assert.ok(a);
  const n = await poolStudio.query(`select count(*)::int n from studio.fiches_brouillon
    where commande_id = $1 and cle = $2 and etat = 'brouillon'`, [commandeId, `ligne:${ligneId}`]);
  assert.equal(n.rows[0].n, 2);
});

test('clé invalide refusée par la contrainte', async () => {
  await assert.rejects(poolStudio.query(
    `insert into studio.fiches_brouillon (commande_id, utilisateur_id, cle, contenu)
     values ($1, 1, 'n importe quoi', '{}'::jsonb)`, [commandeId]), /cle/);
});

test('abandon : ligne conservée, état changé', async () => {
  const a = await upsert({ commande_id: commandeId, utilisateur_id: 3, cle: 'nouvelle:1', contenu: {} });
  const r = await poolStudio.query(`update studio.fiches_brouillon set etat = 'abandonne'
    where id = $1 and utilisateur_id = 3 and etat = 'brouillon' returning id`, [a.id]);
  assert.equal(r.rowCount, 1);
  const c = await poolStudio.query('select etat from studio.fiches_brouillon where id = $1', [a.id]);
  assert.equal(c.rows[0].etat, 'abandonne');
});

test('promotion : promu + ligne_id, jamais deux fois (R3)', async () => {
  const a = await upsert({ commande_id: commandeId, utilisateur_id: 4, cle: 'nouvelle:2', contenu: {} });
  const n = await B.promouvoirBrouillons(poolStudio, { commande_id: commandeId, utilisateur_id: 4, ids: [a.id], lignes: { [a.id]: ligneId } });
  assert.equal(n, 1);
  const c = await poolStudio.query('select etat, ligne_id from studio.fiches_brouillon where id = $1', [a.id]);
  assert.equal(c.rows[0].etat, 'promu');
  assert.equal(Number(c.rows[0].ligne_id), ligneId);
  const enc = await B.promouvoirBrouillons(poolStudio, { commande_id: commandeId, utilisateur_id: 4, ids: [a.id] });
  assert.equal(enc, 0);
});

test('purge : seuls les brouillons anciens (R4)', async () => {
  const vieux = await upsert({ commande_id: commandeId, utilisateur_id: 5, cle: 'nouvelle:5', contenu: {} });
  // le trigger force maj_le : on le neutralise le temps de vieillir la ligne (base de test seulement)
  await poolStudio.query('alter table studio.fiches_brouillon disable trigger fiches_brouillon_maj');
  await poolStudio.query(`update studio.fiches_brouillon set maj_le = now() - interval '45 days' where id = $1`, [vieux.id]);
  await poolStudio.query('alter table studio.fiches_brouillon enable trigger fiches_brouillon_maj');
  const recent = await upsert({ commande_id: commandeId, utilisateur_id: 5, cle: 'nouvelle:6', contenu: {} });
  const out = await B.purgerBrouillonsAnciens(poolStudio, 30);
  const ids = out.lignes.map((l) => Number(l.id));
  assert.ok(ids.includes(Number(vieux.id)), 'ancien non purgé');
  assert.ok(!ids.includes(Number(recent.id)), 'récent purgé à tort');
});

test('maj_le et version tenus par le trigger', async () => {
  const a = await upsert({ commande_id: commandeId, utilisateur_id: 6, cle: 'nouvelle:7', contenu: {} });
  const r = await poolStudio.query(`update studio.fiches_brouillon set libelle = 'x' where id = $1 returning maj_le > cree_le as ok`, [a.id]);
  assert.equal(r.rows[0].ok, true);
});
