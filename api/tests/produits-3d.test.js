'use strict';
// 0.21.0 — « Produits 3D » est retiré (remplacé par « Paramètres produit 3D ») : routes /api/produits-3d en 410 remplace_v2,
// libellé du droit, liaison modèle ↔ référence encore possible depuis la fiche produit fini (commercial), nom du modèle
// indépendant de la désignation. Le détail des nouvelles routes est dans tests/modeles-3d.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-p3d-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({
  sections: [{ key: 'haut', label: 'Hauts', base: 'tee_h' }],
  families: [{ key: 'polo', section: 'haut', label: 'Polo', icon: 'polo_h_mc' }],
  catalog: [{ id: 'polo_h', name: 'Polo homme', section: 'haut', family: 'polo', familyLabel: 'Polo', print: {} }],
  shop: { articles: { polo_h: { name: 'Polo homme', price: 30, sizes: ['M', 'L'], sp: { M: 30, L: 30 } } }, colors: [] },
  models: { polo_h: { url: '/api/infographie/modeles/polo.glb', rot: 0, scale: 1, dy: 0 } } }));

const { pool, poolStudio } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Produits-3D-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['p3.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'p3.' + cle, mot_de_passe: 'Produits-3D-2026' } })).json().jeton;
}
const catalogue = async () => (await poolStudio.query('select donnees from reglages3d.catalogue where id = 1')).rows[0].donnees;

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], production: ['production'] })) await compte(k, r);
  await appel('GET', '/api/infographie/catalogue', { jeton: J.admin }); // premier chargement des réglages 3D
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('le droit s’appelle « Paramètres produit 3D »', async () => {
  const r = (await pool.query(`select libelle from noyau.fonctions where code = 'infographie.catalogue'`)).rows[0];
  assert.equal(r.libelle, 'Paramètres produit 3D (modèles 3D, zones, couleurs, sections, tarifs)');
});

test('GET et POST /api/produits-3d : 410 remplace_v2 pour tous (rien n’est créé) ; 401 sans connexion', async () => {
  const avant = (await pool.query('select count(*)::int n from pf.produits')).rows[0].n;
  for (const k of ['admin', 'infographie', 'commercial', 'production']) {
    for (const m of ['GET', 'POST']) {
      const r = await appel(m, '/api/produits-3d', { jeton: J[k], body: m === 'POST' ? { nom: 'Blouse', code_article: 'BL', sexe: 'F' } : undefined });
      assert.equal(r.statusCode, 410, `${k} ${m}`);
      assert.deepEqual(r.json(), { erreur: 'remplace_v2', message: 'Les références se créent dans Commercial › Produits finis ; les modèles 3D dans Infographie › Paramètres produit 3D.' });
    }
  }
  assert.equal((await appel('GET', '/api/produits-3d')).statusCode, 401);
  assert.equal((await pool.query('select count(*)::int n from pf.produits')).rows[0].n, avant);
});

test('fiche produit fini (commercial) : relier un modèle reste possible ; renommer ne renomme plus le modèle 3D', async () => {
  let r = await appel('POST', '/api/produits', { jeton: J.commercial, body: { code_article: 'P', sexe: 'H', designation: 'Polo piqué homme MC', taillant: 'M L', catalogue_id: 'polo_h' } });
  assert.equal(r.statusCode, 201, r.body);
  const p = r.json(); assert.equal(p.catalogue_id, 'polo_h');
  r = await appel('PUT', '/api/produits/' + p.id, { jeton: J.commercial, body: { version: p.version, designation: 'Polo piqué MC homme' } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().designation, 'Polo piqué MC homme');
  const c = await catalogue();
  assert.equal(c.catalog.find((x) => x.id === 'polo_h').name, 'Polo homme', 'le nom du modèle 3D ne suit plus la désignation');
  assert.equal(c.shop.articles.polo_h.name, 'Polo homme');
  // la référence reliée apparaît dans « Références reliées » du modèle, avec sa désignation commerciale
  const L = (await appel('GET', '/api/modeles-3d/polo_h/references', { jeton: J.infographie })).json();
  assert.deepEqual(L.references.map((x) => [x.reference, x.designation]), [[p.reference, 'Polo piqué MC homme']]);
});

test('l’infographiste ne crée plus de produit fini, même avec un modèle 3D', async () => {
  const r = await appel('POST', '/api/produits', { jeton: J.infographie, body: { code_article: 'P', sexe: 'H', designation: 'Interdit', catalogue_id: 'polo_h' } });
  assert.equal(r.statusCode, 403);
  assert.equal((await pool.query(`select count(*)::int n from pf.produits where designation = 'Interdit'`)).rows[0].n, 0);
});
