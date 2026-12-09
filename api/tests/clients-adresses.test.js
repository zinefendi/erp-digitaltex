'use strict';
// 0.17.2 — fiche client : siège social + livraison, adresse imprimée par document, scan de la patente.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-cli-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));
const { pool } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const J = {};
const appel = (method, url, { jeton, body, type } = {}) => app.inject({ method, url, payload: body,
  headers: { ...(jeton ? { authorization: 'Bearer ' + jeton } : {}), ...(type ? { 'content-type': type } : {}) } });
async function compte(cle, roles) {
  const h = await mdp.hacher('Clients-Adr-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['ca.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'ca.' + cle, mot_de_passe: 'Clients-Adr-2026' } })).json().jeton;
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const CLIENT = { id: 'cliAdr', name: 'Hôtel Médina', mf: '1234567A/M/A/000', address: '12 rue de Carthage', city: '1000 Tunis',
  liv_address: 'Zone industrielle, lot 7', liv_city: '2013 Ben Arous', doc_facture: 'siege', doc_bl: 'les_deux' };

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ commercial: ['commercial'], production: ['production'], infographie: ['infographie'] })) await compte(k, r);
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('la fiche client garde siège social, livraison et choix par document', async () => {
  const r = await appel('PUT', '/api/commercial/clients', { jeton: J.commercial, body: CLIENT });
  assert.equal(r.statusCode, 200, r.body);
  const c = (await pool.query(`select donnees from commercial.documents where collection = 'clients' and id = 'cliAdr'`)).rows[0].donnees;
  for (const k of Object.keys(CLIENT)) assert.equal(c[k], CLIENT[k], k);
});

test('scan de la patente : joint au client, lisible par le commercial, refusé à la production', async () => {
  const r = await appel('POST', '/api/fichiers?nature=patente&cible_type=client&cible_id=cliAdr&nom=patente.pdf', { jeton: J.commercial, body: PDF, type: 'application/pdf' });
  assert.equal(r.statusCode, 201, r.body);
  const f = r.json(); assert.equal(f.nature, 'patente'); assert.equal(f.cible_type, 'client');
  assert.equal((await appel('GET', '/api/fichiers/' + f.id, { jeton: J.commercial })).statusCode, 200);
  assert.equal((await appel('GET', '/api/fichiers/' + f.id, { jeton: J.production })).statusCode, 403);
  const l = (await appel('GET', '/api/fichiers?cible_type=client&cible_id=cliAdr', { jeton: J.commercial })).json();
  assert.equal(l.length, 1);
  // client inconnu, mauvais type de fichier, droits insuffisants
  assert.equal((await appel('POST', '/api/fichiers?nature=patente&cible_type=client&cible_id=inconnu', { jeton: J.commercial, body: PDF, type: 'application/pdf' })).statusCode, 404);
  assert.equal((await appel('POST', '/api/fichiers?nature=patente&cible_type=commande&cible_id=x', { jeton: J.commercial, body: PDF, type: 'application/pdf' })).statusCode, 400);
  assert.equal((await appel('POST', '/api/fichiers?nature=patente&cible_type=client&cible_id=cliAdr', { jeton: J.production, body: PDF, type: 'application/pdf' })).statusCode, 403);
});

test('impression : adresse(s) choisie(s) pour la facture et le BL', () => {
  // même règle que studio-src/docs-dt.js (adressesDoc), extraite du source pour éviter l'import de pdf-lib
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'studio-src', 'docs-dt.js'), 'utf8');
  const corps = src.slice(src.indexOf('export function adressesDoc'), src.indexOf('export function dataFacture'));
  const adressesDoc = new Function(corps.replace('export function adressesDoc', 'return function adressesDoc'))();
  const txt = (l) => l.map((a) => a.label + ':' + a.address).join(' | ');
  // 0.22.8 : la livraison gagne dès qu'elle existe, sur tous les documents (consigne du 05/11/2026)
  assert.equal(txt(adressesDoc(CLIENT, 'facture')), 'Livraison:Zone industrielle, lot 7');
  assert.equal(txt(adressesDoc(CLIENT, 'bl')), 'Siège:12 rue de Carthage | Livraison:Zone industrielle, lot 7');
  assert.equal(txt(adressesDoc({ ...CLIENT, doc_bl: 'livraison' }, 'bl')), 'Livraison:Zone industrielle, lot 7');
  // livraison choisie mais vide → siège social ; ancien document sans choix → facture siège, BL livraison si saisie
  assert.equal(txt(adressesDoc({ ...CLIENT, liv_address: '', liv_city: '', doc_bl: 'livraison' }, 'bl')), 'Siège:12 rue de Carthage');
  assert.equal(txt(adressesDoc({ name: 'Ancien', address: 'Rue A', city: 'Sfax' }, 'facture')), 'Siège:Rue A');
  assert.equal(txt(adressesDoc({ name: 'Ancien', address: 'Rue A', city: 'Sfax' }, 'bl')), 'Siège:Rue A');
});
