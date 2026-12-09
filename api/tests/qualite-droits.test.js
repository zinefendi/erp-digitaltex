'use strict';
// Module Qualité (ISO 9001) : plus AUCUNE route ne répond sans session réelle et
// chaque route applique le droit `etat.qualite` attendu.
// Ce test ne dépend pas du schéma `qualite` : le refus intervient avant toute requête SQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../lib/db');
const { migrer } = require('../lib/migrations');
const mdp = require('../lib/mdp');
const { construire } = require('../server');

let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({
  method, url, payload: body,
  headers: jeton ? { authorization: 'Bearer ' + jeton } : {},
});

// Les 21 routes du module, avec le droit qu'elles doivent exiger.
const ROUTES = [
  ['GET', '/api/qualite/documents', 'lire'],
  ['GET', '/api/qualite/documents/PROC-001', 'lire'],
  ['GET', '/api/qualite/cartouche/PROC-001', 'lire'],
  ['GET', '/api/qualite/nc', 'lire'],
  ['GET', '/api/qualite/actions', 'lire'],
  ['GET', '/api/qualite/risques', 'lire'],
  ['GET', '/api/qualite/fournisseurs', 'lire'],
  ['GET', '/api/qualite/audits', 'lire'],
  ['GET', '/api/qualite/indicateurs', 'lire'],
  ['GET', '/api/qualite/revue/2026', 'lire'],
  ['GET', '/api/qualite/sante', 'lire'],
  ['POST', '/api/qualite/documents/publier', 'creer'],
  ['POST', '/api/qualite/documents/PROC-001/approuver', 'valider'],
  ['POST', '/api/qualite/nc', 'creer'],
  ['PATCH', '/api/qualite/nc/1', 'modifier'],
  ['POST', '/api/qualite/actions', 'creer'],
  ['POST', '/api/qualite/actions/1/efficacite', 'valider'],
  ['POST', '/api/qualite/risques', 'creer'],
  ['POST', '/api/qualite/fournisseurs/F001/evaluer', 'creer'],
  ['POST', '/api/qualite/audits', 'creer'],
  ['POST', '/api/qualite/objectifs', 'valider'],
];

test.before(async () => {
  await require('./_base').viderBase();
  await migrer(pool, { info: () => {} });
  app = construire({ logger: false, limiteConnexion: 1000 });
  await app.ready();
});

test.after(async () => { await app.close(); await pool.end(); });

test('droits : la fonction etat.qualite est dans le catalogue après migration', async () => {
  const r = await pool.query(`select action from noyau.fonction_actions where fonction='etat.qualite' order by 1`);
  assert.deepEqual(r.rows.map((x) => x.action), ['creer', 'exporter', 'lire', 'modifier', 'valider']);
  const m = await pool.query(`select 1 from noyau.modules m join noyau.fonctions f on f.module = m.code
     where f.code = 'etat.qualite'`);
  assert.equal(m.rowCount, 1);
  const d = await pool.query(`select 1 from noyau.role_droits rd join noyau.roles r on r.id=rd.role_id
     where r.code='direction' and rd.fonction='etat.qualite' and rd.action='valider'`);
  assert.equal(d.rowCount, 1);
  assert.deepEqual(await migrer(pool, { info: () => {} }), [], 'migration rejouable sans effet');
});

test('sans session : les 21 routes répondent 401 et ne livrent aucune donnée', async () => {
  for (const [m, u] of ROUTES) {
    const r = await appel(m, u, { body: m === 'GET' ? undefined : {} });
    assert.equal(r.statusCode, 401, `${m} ${u} → ${r.statusCode}`);
    assert.equal(r.json().erreur, 'non_connecte', `${u} renvoie un refus de session`);
  }
});

test('connecté sans droit : 403 sur lecture comme sur écriture', async () => {
  const h = await mdp.hacher('Provisoire-1234');
  await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp)
     values ('sansdroit','Sans Droit',$1,false)`, [h]);
  const c = await appel('POST', '/api/auth/connexion', { body: { identifiant: 'sansdroit', mot_de_passe: 'Provisoire-1234' } });
  assert.equal(c.statusCode, 200);
  const jeton = c.json().jeton;
  for (const [m, u, droit] of ROUTES) {
    const r = await appel(m, u, { jeton, body: m === 'GET' ? undefined : {} });
    assert.equal(r.statusCode, 403, `${m} ${u} → ${r.statusCode}`);
    assert.equal(r.json().droit, 'etat.qualite:' + droit, `${u} nomme le droit attendu`);
  }
});

test('un rôle sans droit d\'écriture qualité est refusé, même connecté', async () => {
  const h = await mdp.hacher('Provisoire-1234');
  const u = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp)
     values ('infographe','Infographe',$1,false) returning id`, [h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code='infographie'`, [u.rows[0].id]);
  const c = await appel('POST', '/api/auth/connexion', { body: { identifiant: 'infographe', mot_de_passe: 'Provisoire-1234' } });
  const jeton = c.json().jeton;
  // lecture accordée par la migration ; écriture non
  const w = await appel('POST', '/api/qualite/nc', { jeton, body: {} });
  assert.equal(w.statusCode, 403);
  assert.equal(w.json().droit, 'etat.qualite:creer');
});
