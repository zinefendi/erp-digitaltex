'use strict';
// 0.20.0 — contrôle A6 : défauts bloquants corrigés
//  1. valider-studio « vente_a_perte » : le prix de revient (coût) n'est jamais renvoyé sans la visibilité « couts ».
//  2. Terminer rejoué avec la même clé APRÈS une modification de la commande : la Gestion reçoit les nouvelles lignes.
//  3. Commande reprise par la bascule (brouillon « validee », déjà numérotée) rouverte puis terminée : même commande, même numéro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-a6-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [{ id: 'polo_h', name: 'Polo' }], shop: { articles: {} }, models: {} }));

const { pool, poolStudio } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
const RCS = require('../lib/routes-commandes-studio');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Controle-A6-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['a6.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'a6.' + cle, mot_de_passe: 'Controle-A6-2026' } })).json().jeton;
}
const P = {};
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const cle = (s) => ('cle-' + s + '-' + Math.random().toString(36).slice(2, 10)).slice(0, 64);
const nOrders = async () => (await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders'`)).rows[0].n;
const order = async (id) => (await pool.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [String(id)])).rows[0].donnees;
const ajouter = (id, version, produitId, detail, extra = {}) => appel('POST', `/api/studio/commandes/${id}/lignes`, { jeton: J.commercial, body: {
  version, produit_id: produitId, detail, config_studio: { article: 'x' }, vignette: VUE,
  vues: { vues: { Blanc: { front: VUE } }, marquages: {}, couleurs: [{ nom: 'Blanc', hex: '#ffffff' }] }, ...extra } });

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], commercial: ['commercial'], direction: ['direction'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1)`, [{ id: 'cliA', name: 'Hôtel Alpha' }]);
  for (const [k, code, t, prix] of [['polo', 'P', ['S', 'M', 'L'], 30], ['ts', 'TS', ['M', 'L'], 18]]) {
    const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: 'Produit ' + k, taillant: t, prix_source: 'manuel', prix_ht: prix } });
    assert.equal(r.statusCode, 201, r.body); P[k] = r.json();
  }
});
test.after(async () => { RCS._pannes.apresGestion = false; await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('1. vente à perte : le prix de revient (coût) n’est pas renvoyé au commercial sans « couts »', async () => {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.commercial, body: { client_id: 'cliA' } })).json();
  c = (await ajouter(c.id, c.version, P.polo.id, [{ couleur: 'Blanc', taille: 'M', qte: 4 }])).json();
  const t = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.commercial, body: { version: c.version, cle_operation: cle('perte') } });
  assert.equal(t.statusCode, 200, t.body);
  await pool.query('update pf.produits set pri = 100 where id = $1', [P.polo.id]);
  const o = await order(t.json().commande_id);
  const r = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.commercial, body: { version: o.version } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'vente_a_perte');
  assert.equal(r.json().lignes[0].ref, P.polo.reference);
  assert.ok(!('pri' in r.json().lignes[0]), 'coût de revient masqué : ' + JSON.stringify(r.json().lignes[0]));
  assert.doesNotMatch(r.body, /"pri"/);
  // la direction (visibilité « couts ») le voit — mais n'a pas le droit de valider : on vérifie la règle par le compte admin
  const a = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.admin, body: { version: o.version } });
  assert.equal(a.statusCode, 409); assert.equal(a.json().lignes[0].pri, 100);
  await pool.query('update pf.produits set pri = 0 where id = $1', [P.polo.id]);
});

test('2. Terminer : panne après la Gestion, commande modifiée, rejeu avec la même clé → la Gestion a les nouvelles lignes, même numéro', async () => {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.commercial, body: { client_id: 'cliA' } })).json();
  c = (await ajouter(c.id, c.version, P.polo.id, [{ couleur: 'Blanc', taille: 'S', qte: 2 }])).json();
  const k = cle('modif');
  RCS._pannes.apresGestion = true;
  let r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.commercial, body: { version: c.version, cle_operation: k } });
  RCS._pannes.apresGestion = false;
  assert.equal(r.statusCode, 500);
  const n = await nOrders();
  // la commande est toujours en préparation : on ajoute un produit
  c = (await ajouter(c.id, c.version, P.ts.id, [{ couleur: 'Blanc', taille: 'L', qte: 5 }])).json();
  assert.equal(c.produits, 2);
  r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.commercial, body: { version: c.version, cle_operation: k } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(await nOrders(), n, 'aucune nouvelle commande');
  const o = await order(r.json().commande_id);
  assert.deepEqual([...new Set(o.lines.map((l) => l.article))].sort(), [P.polo.reference, P.ts.reference].sort(), 'la commande Gestion contient le produit ajouté');
  assert.equal(o.number, r.json().numero);
  assert.equal((await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders' and donnees->>'number' = $1`, [o.number])).rows[0].n, 1);
});

test('3. commande reprise par la bascule (déjà numérotée) : Rouvrir puis Terminer → même commande Gestion, aucun nouveau numéro', async () => {
  // état 0.19.1 : commande Gestion validée (origine infographie) + brouillon « validee » qui la référence
  const num = (await pool.query("select parametres.attribuer_numero('commande', current_date) n")).rows[0].n;
  const ancienne = { id: 'cmdLegacy', number: num, client: { id: 'cliA', name: 'Hôtel Alpha' }, status: 'en_cours', date: '2026-10-20',
    lines: [{ id: 'l1', src: 'infographie', article: P.polo.reference, designation: 'Produit polo', color: 'Blanc', size: 'M', qty: 3, pu: 35.7 }], origine: { type: 'infographie', id: 1 } };
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('orders', 'cmdLegacy', $1)`, [ancienne]);
  await pool.query(`insert into fiches.brouillons (client_id, client_nom, statut, lignes, commande_id, commande_numero, version) values ('cliA', 'Hôtel Alpha', 'validee', $1, 'cmdLegacy', $2, 3)`,
    [JSON.stringify([{ produit_id: P.polo.id, reference: P.polo.reference, designation: 'Produit polo', detail: [{ couleur: 'Blanc', taille: 'M', qte: 3 }], pu: 30, remise: 0 }]), num]);
  await require('../lib/bascule-v2').basculer({ info: () => {} });
  let c = (await poolStudio.query(`select id, version, statut, commande_id, numero_cmd from studio.commandes where commande_id = 'cmdLegacy'`)).rows[0];
  assert.equal(c.statut, 'terminee'); assert.equal(c.numero_cmd, num);
  let r = await appel('POST', `/api/studio/commandes/${c.id}/rouvrir`, { jeton: J.commercial, body: { version: c.version, motif: 'Quantités changées' } });
  assert.equal(r.statusCode, 200, r.body); c = r.json();
  r = await appel('PUT', `/api/studio/commandes/${c.id}/lignes/${c.lignes[0].id}`, { jeton: J.commercial, body: { version: c.version, detail: [{ couleur: 'Blanc', taille: 'M', qte: 8 }] } });
  assert.equal(r.statusCode, 200, r.body); c = r.json();
  const n = await nOrders();
  r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.commercial, body: { version: c.version, cle_operation: cle('legacy') } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(await nOrders(), n, 'aucune deuxième commande Gestion pour la même commande');
  assert.equal(r.json().numero, num, 'même numéro CMD');
  assert.equal(String(r.json().commande_id), 'cmdLegacy');
  const o = await order('cmdLegacy');
  assert.equal(o.status, 'attente_accord'); assert.equal(o.lines[0].qty, 8); assert.equal(o.studio_commande_id, Number(c.id));
});
