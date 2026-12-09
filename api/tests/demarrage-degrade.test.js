'use strict';
// 0.21.0 (B3, cahier partie B point 1) — démarrage résilient : un échec de la base Studio n'arrête plus l'API.
//  - migrations Gestion : toujours bloquantes (refus si une migration a été modifiée) ;
//  - base Studio en échec (ici : nom invalide, refusé par assurerBaseStudio) → mode dégradé :
//      /api/sante 200 { statut: 'degrade', base_studio: 'indisponible' }, routes Studio 503 studio_indisponible,
//      Gestion normale ; nouvel essai périodique jusqu'à réussite ; minuterie arrêtée à la fermeture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-degrade-'));
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');

const { pool, studioDisponible } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire, demarrer } = require('../server');
const NOM_STUDIO = process.env.POSTGRES_DB_STUDIO;
const SILENCE = { level: 'silent' };
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => { await require('./_base').preparerBases(); D._viderCache(); });
test.after(async () => { process.env.POSTGRES_DB_STUDIO = NOM_STUDIO; await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('migrations Gestion : toujours bloquantes (une migration modifiée arrête le démarrage)', async () => {
  const f = (await pool.query(`select fichier, empreinte from public.migrations order by fichier limit 1`)).rows[0];
  await pool.query(`update public.migrations set empreinte = 'x' where fichier = $1`, [f.fichier]);
  const app = construire({ logger: false });
  try {
    await assert.rejects(demarrer({ app, ecouter: false, sortie: false, intervalle: 50 }), /modifiée après application/);
  } finally {
    await pool.query(`update public.migrations set empreinte = $2 where fichier = $1`, [f.fichier, f.empreinte]);
    await app.close();
  }
});

test('base Studio en échec : mode dégradé, Gestion normale, 503 sur le Studio, nouvel essai jusqu’à réussite, arrêt à la fermeture', async () => {
  process.env.POSTGRES_DB_STUDIO = 'Studio-Invalide!';   // refusé par assurerBaseStudio (vraie erreur, pas de simulation)
  const app = construire({ logger: SILENCE, limiteConnexion: 1000 });
  const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
  try {
    await demarrer({ app, ecouter: false, sortie: false, intervalle: 100 });
    assert.equal(studioDisponible(), false);
    let r = await appel('GET', '/api/sante');
    assert.equal(r.statusCode, 200, 'le HEALTHCHECK Docker reste vert');
    assert.equal(r.json().statut, 'degrade'); assert.equal(r.json().base_studio, 'indisponible'); assert.equal(r.json().base, 'ok');
    // la Gestion fonctionne : connexion + une route Gestion
    const h = await mdp.hacher('Degrade-2026');
    const u = (await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ('d.admin', 'Admin', $1, false) returning id`, [h])).rows[0];
    await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = 'super_admin'`, [u.id]);
    const jeton = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'd.admin', mot_de_passe: 'Degrade-2026' } })).json().jeton;
    assert.ok(jeton);
    assert.equal((await appel('GET', '/api/saisons', { jeton })).statusCode, 200);
    // 0.21.0 : Commercial › Produits finis reste utilisable (produits sans modèle 3D)
    const code = (await pool.query(`select code from pf.codes_article where actif order by code limit 1`)).rows[0].code;
    r = await appel('POST', '/api/produits', { jeton, body: { code_article: code, sexe: 'H', designation: 'Produit dégradé', taillant: ['M', 'L'] } });
    assert.equal(r.statusCode, 201, 'création d’un produit fini sans modèle : ' + r.body);
    r = await appel('GET', '/api/produits', { jeton });
    assert.equal(r.statusCode, 200, r.body);
    // les routes qui ont besoin de la base Studio : 503 clair
    for (const url of ['/api/studio/commandes', '/api/studio/produits', '/api/infographie/catalogue']) {
      r = await appel('GET', url, { jeton });
      assert.equal(r.statusCode, 503, url); assert.equal(r.json().erreur, 'studio_indisponible');
      assert.match(r.json().message, /Studio 3D est momentanément indisponible\. La gestion fonctionne normalement/);
    }
    // la panne disparaît : le prochain essai automatique remet le Studio en service
    process.env.POSTGRES_DB_STUDIO = NOM_STUDIO;
    for (let i = 0; i < 60 && !studioDisponible(); i++) await attendre(100);
    assert.equal(studioDisponible(), true, 'nouvel essai réussi');
    r = await appel('GET', '/api/sante');
    assert.equal(r.json().statut, 'ok'); assert.equal(r.json().base_studio, 'ok');
    assert.equal((await appel('GET', '/api/studio/commandes', { jeton })).statusCode, 200);
  } finally {
    process.env.POSTGRES_DB_STUDIO = NOM_STUDIO;
    await app.close();
  }
  assert.equal(app.surveillanceStudio.active(), false, 'minuterie arrêtée à la fermeture');
});

test('la minuterie est arrêtée à la fermeture même en mode dégradé', async () => {
  process.env.POSTGRES_DB_STUDIO = 'Studio-Invalide!';
  const app = construire({ logger: false });
  await demarrer({ app, ecouter: false, sortie: false, intervalle: 60000 });
  assert.equal(studioDisponible(), false);
  assert.equal(app.surveillanceStudio.active(), true);
  await app.close();
  assert.equal(app.surveillanceStudio.active(), false);
  process.env.POSTGRES_DB_STUDIO = NOM_STUDIO;
  // remise en état pour les fichiers de test suivants (même processus seulement : chaque fichier a le sien)
  await demarrer({ app: construire({ logger: false }), ecouter: false, sortie: false, intervalle: 60000 }).then((a) => a.close());
  assert.equal(studioDisponible(), true);
});
