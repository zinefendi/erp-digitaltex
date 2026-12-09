'use strict';
// 0.20.0 — RH › Personnes : matricule unique, pas de suppression (actif = false), droits, audit, lien ouvriers.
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
  const h = await mdp.hacher('Rh-Personnes-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['rh.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'rh.' + cle, mot_de_passe: 'Rh-Personnes-2026' } })).json().jeton;
}
test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], rh: ['rh_paie'], direction: ['direction'], atelier: ['production'], commercial: ['commercial'] })) await compte(k, r);
});
test.after(async () => { await app.close(); await pool.end(); });

test('création : matricule unique (409), nom obligatoire, audit', async () => {
  let r = await appel('POST', '/api/rh/personnes', { jeton: J.rh, body: { matricule: 'm0012', nom: 'Ben Salah', prenom: 'Amel', fonction: 'Couturière', date_entree: '2024-02-01' } });
  assert.equal(r.statusCode, 201, r.body);
  const p = r.json(); assert.equal(p.matricule, 'M0012'); assert.equal(p.actif, true); assert.equal(p.date_entree, '2024-02-01');
  r = await appel('POST', '/api/rh/personnes', { jeton: J.rh, body: { matricule: 'M0012', nom: 'Autre' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'matricule_existe');
  r = await appel('POST', '/api/rh/personnes', { jeton: J.rh, body: { matricule: 'M0013', nom: ' X ' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'nom_obligatoire');
  r = await appel('POST', '/api/rh/personnes', { jeton: J.rh, body: { matricule: '', nom: 'Sans matricule' } });
  assert.equal(r.statusCode, 400);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'personne_creee'`)).rows[0].n, 1);
});

test('modification : version, matricule pris, sortie = actif false (jamais supprimée)', async () => {
  await appel('POST', '/api/rh/personnes', { jeton: J.rh, body: { matricule: 'M0020', nom: 'Trabelsi' } });
  const L = (await appel('GET', '/api/rh/personnes', { jeton: J.rh })).json();
  const p = L.find((x) => x.matricule === 'M0012');
  let r = await appel('PUT', '/api/rh/personnes/' + p.id, { jeton: J.rh, body: { version: p.version, matricule: 'M0020' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'matricule_existe');
  r = await appel('PUT', '/api/rh/personnes/' + p.id, { jeton: J.rh, body: { version: p.version, fonction: 'Cheffe de chaîne', actif: false } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().actif, false); assert.equal(r.json().fonction, 'Cheffe de chaîne');
  r = await appel('PUT', '/api/rh/personnes/' + p.id, { jeton: J.rh, body: { version: p.version, nom: 'Conflit' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  assert.deepEqual((await appel('GET', '/api/rh/personnes?actif=true', { jeton: J.rh })).json().map((x) => x.matricule), ['M0020']);
  await assert.rejects(pool.query('delete from rh.personnes where id = $1', [p.id]), /Suppression interdite/);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'personne_desactivee'`)).rows[0].n, 1);
});

test('droits : direction et production lisent ; seul rh_paie (et le super admin) écrit ; commercial rien', async () => {
  assert.equal((await appel('GET', '/api/rh/personnes', { jeton: J.direction })).statusCode, 200);
  assert.equal((await appel('GET', '/api/rh/personnes', { jeton: J.atelier })).statusCode, 200);
  assert.equal((await appel('POST', '/api/rh/personnes', { jeton: J.atelier, body: { matricule: 'Z1', nom: 'Zz' } })).statusCode, 403);
  assert.equal((await appel('POST', '/api/rh/personnes', { jeton: J.direction, body: { matricule: 'Z1', nom: 'Zz' } })).statusCode, 403);
  assert.equal((await appel('GET', '/api/rh/personnes', { jeton: J.commercial })).statusCode, 403);
  assert.equal((await appel('POST', '/api/rh/personnes', { jeton: J.admin, body: { matricule: 'Z1', nom: 'Zz' } })).statusCode, 201);
});
