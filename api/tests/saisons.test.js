'use strict';
// 0.20.0 — Paramètres › Saisons : code normalisé et unique, dates contrôlées, droits, pas de suppression, audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Saisons-2026-ok');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['sa.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'sa.' + cle, mot_de_passe: 'Saisons-2026-ok' } })).json().jeton;
}
test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], commercial: ['commercial'], infographie: ['infographie'], atelier: ['production'] })) await compte(k, r);
});
test.after(async () => { await app.close(); await pool.end(); });

test('création : code mis en majuscules, unicité (409), dates contrôlées, audit', async () => {
  let r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'pe2027', libelle: 'Printemps-été 2027', debut: '2027-03-01', fin: '2027-08-31' } });
  assert.equal(r.statusCode, 201, r.body);
  const s = r.json(); assert.equal(s.code, 'PE2027'); assert.equal(s.active, true); assert.equal(s.debut, '2027-03-01'); assert.equal(typeof s.version, 'number');
  r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'PE2027' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'saison_existe');
  r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'A' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'code_invalide');
  r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'PE 2027!' } });
  assert.equal(r.statusCode, 400);
  r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'AH2026', debut: '2026-10-01', fin: '2026-09-01' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'dates_invalides');
  r = await appel('POST', '/api/saisons', { jeton: J.commercial, body: { code: 'ah 2026' } });
  assert.equal(r.statusCode, 201); assert.equal(r.json().code, 'AH-2026');
  const a = (await pool.query(`select count(*)::int n from noyau.audit where action = 'saison_creee'`)).rows[0].n;
  assert.equal(a, 2);
});

test('modification : version (409), code figé, désactivation au lieu de suppression ; filtre active', async () => {
  const L = (await appel('GET', '/api/saisons', { jeton: J.infographie })).json();
  const s = L.find((x) => x.code === 'PE2027');
  let r = await appel('PUT', '/api/saisons/' + s.id, { jeton: J.commercial, body: { version: s.version, libelle: 'PE 27', active: false } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().active, false); assert.equal(r.json().libelle, 'PE 27');
  r = await appel('PUT', '/api/saisons/' + s.id, { jeton: J.commercial, body: { version: s.version, libelle: 'conflit' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  r = await appel('PUT', '/api/saisons/' + s.id, { jeton: J.commercial, body: { code: 'XX2027' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'code_fige');
  r = await appel('PUT', '/api/saisons/' + s.id, { jeton: J.commercial, body: { fin: '2027-01-01' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'dates_invalides');
  const act = (await appel('GET', '/api/saisons?active=true', { jeton: J.commercial })).json();
  assert.deepEqual(act.map((x) => x.code), ['AH-2026']);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'saison_desactivee'`)).rows[0].n, 1);
  assert.equal((await appel('DELETE', '/api/saisons/' + s.id, { jeton: J.admin })).statusCode, 404, 'aucune route de suppression');
});

test('droits : infographie lit seulement ; production rien', async () => {
  assert.equal((await appel('GET', '/api/saisons', { jeton: J.infographie })).statusCode, 200);
  assert.equal((await appel('POST', '/api/saisons', { jeton: J.infographie, body: { code: 'ZZ01' } })).statusCode, 403);
  assert.equal((await appel('PUT', '/api/saisons/1', { jeton: J.infographie, body: { libelle: 'x' } })).statusCode, 403);
  assert.equal((await appel('GET', '/api/saisons', { jeton: J.atelier })).statusCode, 403);
  assert.equal((await appel('GET', '/api/saisons')).statusCode, 401);
});
