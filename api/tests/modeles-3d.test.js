'use strict';
// 0.21.0 — « Paramètres produit 3D » : liaison modèle 3D ↔ références (produits finis existants), suppression protégée
// d'un modèle qui a servi, nom du modèle indépendant de la désignation commerciale, retrait de « Produits 3D »,
// infographiste en lecture seule sur les produits finis. Aucun prix dans les réponses de liaison.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-m3d-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
const entree = (id, name) => ({ id, name, section: 'haut', family: 'polo', familyLabel: 'Polo', print: {} });
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({
  sections: [{ key: 'haut', label: 'Hauts', base: 'tee_h' }], families: [{ key: 'polo', section: 'haut', label: 'Polo' }],
  catalog: [entree('polo_h', 'Polo homme'), entree('chef', 'Veste de chef'), entree('veste', 'Veste froid'), entree('libre', 'Modèle libre')],
  shop: { articles: { polo_h: { name: 'Polo homme', price: 30, sizes: ['M', 'L'], sp: { M: 30, L: 30 } } }, colors: [] },
  models: { polo_h: { url: '/api/infographie/modeles/polo.glb' } } }));

const { pool, poolStudio } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {}; const P = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Modeles-3D-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $1, $2, false) returning id`, ['m3.' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'm3.' + cle, mot_de_passe: 'Modeles-3D-2026' } })).json().jeton;
}
const catalogue = async () => (await poolStudio.query('select donnees, version from reglages3d.catalogue where id = 1')).rows[0];
const liens = async (modele) => (await poolStudio.query('select produit_id::int, reference from reglages3d.modeles_references where modele_id = $1 order by produit_id', [modele])).rows;
const sansPrix = (x) => { const t = JSON.stringify(x); for (const k of ['prix', 'prix_ht', 'pri', 'marge', 'cout', 'price']) assert.ok(!t.includes(`"${k}`), `champ ${k} envoyé : ${t.slice(0, 300)}`); };

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], production: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1)`, [{ id: 'cliA', name: 'Hôtel Alpha' }]);
  for (const [k, code, nom, extra] of [['polo', 'P', 'Polo piqué MC', { client_id: 'cliA' }], ['blouse', 'BL', 'Blouse médicale', {}], ['tablier', 'TAB', 'Tablier cuisine', {}], ['annule', 'V', 'Produit annulé', {}]]) {
    const r = await appel('POST', '/api/produits', { jeton: J.commercial, body: { code_article: code, sexe: 'H', designation: nom, taillant: 'S M L', prix_source: 'manuel', prix_ht: 25, ...extra } });
    assert.equal(r.statusCode, 201, r.body); P[k] = r.json();
  }
  assert.equal((await appel('POST', `/api/produits/${P.annule.id}/annuler`, { jeton: J.commercial, body: { motif: 'essai' } })).statusCode, 200);
  await appel('GET', '/api/infographie/catalogue', { jeton: J.admin }); // premier chargement des réglages 3D
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('infographiste : lit les produits finis mais ne les crée ni ne les modifie plus (403)', async () => {
  assert.equal((await appel('GET', '/api/produits', { jeton: J.infographie })).statusCode, 200);
  assert.equal((await appel('GET', '/api/produits/' + P.polo.id, { jeton: J.infographie })).statusCode, 200);
  const c = await appel('POST', '/api/produits', { jeton: J.infographie, body: { code_article: 'P', sexe: 'H', designation: 'Interdit' } });
  assert.equal(c.statusCode, 403);
  const m = await appel('PUT', '/api/produits/' + P.polo.id, { jeton: J.infographie, body: { version: P.polo.version, designation: 'Interdit' } });
  assert.equal(m.statusCode, 403);
  assert.equal((await pool.query('select designation from pf.produits where id = $1', [P.polo.id])).rows[0].designation, 'Polo piqué MC');
});

test('Produits 3D est retiré : GET et POST /api/produits-3d → 410 remplace_v2', async () => {
  for (const [m, body] of [['GET'], ['POST', { nom: 'X', code_article: 'P', sexe: 'H' }]]) {
    const r = await appel(m, '/api/produits-3d', { jeton: J.admin, body });
    assert.equal(r.statusCode, 410, m); assert.equal(r.json().erreur, 'remplace_v2');
    assert.match(r.json().message, /Commercial › Produits finis.*Infographie › Paramètres produit 3D/);
  }
  assert.equal((await pool.query(`select count(*)::int n from pf.produits where designation = 'X'`)).rows[0].n, 0);
});

test('relier : liste, ajout idempotent, modele_3d mis à jour, audit, aucun prix', async () => {
  let r = await appel('GET', '/api/modeles-3d/polo_h/references', { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), { modele_id: 'polo_h', references: [] });
  r = await appel('POST', '/api/modeles-3d/polo_h/references', { jeton: J.infographie, body: { produit_id: P.polo.id } });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().references, [{ produit_id: P.polo.id, reference: P.polo.reference, designation: 'Polo piqué MC', client: 'Hôtel Alpha', taillant: ['S', 'M', 'L'] }]);
  sansPrix(r.json());
  // deuxième appel : rien de plus (idempotent)
  r = await appel('POST', '/api/modeles-3d/polo_h/references', { jeton: J.infographie, body: { produit_id: P.polo.id } });
  assert.equal(r.statusCode, 200); assert.equal(r.json().references.length, 1);
  // un modèle sert plusieurs références
  r = await appel('POST', '/api/modeles-3d/polo_h/references', { jeton: J.infographie, body: { produit_id: P.blouse.id } });
  assert.deepEqual(r.json().references.map((x) => x.produit_id).sort(), [P.polo.id, P.blouse.id].sort());
  assert.deepEqual((await liens('polo_h')).map((x) => x.produit_id).sort(), [P.polo.id, P.blouse.id].sort());
  assert.equal((await pool.query('select modele_3d from pf.produits where id = $1', [P.polo.id])).rows[0].modele_3d, true);
  assert.ok((await pool.query(`select 1 from noyau.audit where action = 'produit_modele_lie' and entite_id = $1 and details->>'modele' = 'polo_h'`, [String(P.blouse.id)])).rowCount >= 1);
  // le produit garde ce modèle dans sa fiche (catalogue_id / modeles)
  const f = (await appel('GET', '/api/produits/' + P.polo.id, { jeton: J.commercial })).json();
  assert.deepEqual(f.modeles, ['polo_h']);
  r = await appel('GET', '/api/modeles-3d/polo_h/references', { jeton: J.commercial });
  assert.equal(r.statusCode, 200); assert.equal(r.json().references.length, 2); sansPrix(r.json());
});

test('relier : erreurs claires (modèle, produit, produit annulé, identifiant invalide, droits)', async () => {
  let r = await appel('POST', '/api/modeles-3d/inconnu/references', { jeton: J.infographie, body: { produit_id: P.polo.id } });
  assert.equal(r.statusCode, 404); assert.equal(r.json().erreur, 'modele_introuvable');
  r = await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: { produit_id: 999999 } });
  assert.equal(r.statusCode, 404); assert.equal(r.json().erreur, 'produit_introuvable');
  r = await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: { produit_id: P.annule.id } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'produit_annule');
  assert.equal((await liens('chef')).length, 0);
  // identifiant de modèle : lettres, chiffres, _ et - seulement, 60 caractères max
  for (const id of ['a.b', 'x'.repeat(61), '%27or%271']) assert.equal((await appel('GET', `/api/modeles-3d/${id}/references`, { jeton: J.infographie })).statusCode, 400, id);
  // corps strict
  r = await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: { produit_id: P.polo.id, prix_ht: 1 } });
  assert.equal(r.statusCode, 400);
  assert.equal((await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: {} })).statusCode, 400);
  // droits : le commercial et la production lisent, ne relient pas ; sans connexion → 401
  for (const k of ['commercial', 'production']) assert.equal((await appel('POST', '/api/modeles-3d/chef/references', { jeton: J[k], body: { produit_id: P.polo.id } })).statusCode, 403, k);
  assert.equal((await appel('DELETE', `/api/modeles-3d/polo_h/references/${P.polo.id}`, { jeton: J.commercial })).statusCode, 403);
  assert.equal((await appel('GET', '/api/modeles-3d/polo_h/references')).statusCode, 401);
});

test('références disponibles : recherche, 200 max, produits non annulés, modèles reliés, aucun prix', async () => {
  let r = await appel('GET', '/api/modeles-3d/references-disponibles', { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body);
  const L = r.json(); sansPrix(L);
  assert.ok(!L.some((x) => x.id === P.annule.id), 'produit annulé exclu');
  const polo = L.find((x) => x.id === P.polo.id);
  assert.deepEqual(polo, { id: P.polo.id, reference: P.polo.reference, designation: 'Polo piqué MC', client: 'Hôtel Alpha', taillant: ['S', 'M', 'L'], modeles: ['polo_h'] });
  r = await appel('GET', '/api/modeles-3d/references-disponibles?q=blouse', { jeton: J.infographie });
  assert.deepEqual(r.json().map((x) => x.id), [P.blouse.id]);
  r = await appel('GET', '/api/modeles-3d/references-disponibles?q=alpha', { jeton: J.infographie });
  assert.deepEqual(r.json().map((x) => x.id), [P.polo.id]);
  r = await appel('GET', '/api/modeles-3d/references-disponibles?q=' + encodeURIComponent(P.tablier.reference.toLowerCase()), { jeton: J.infographie });
  assert.deepEqual(r.json().map((x) => x.id), [P.tablier.id]);
  r = await appel('GET', '/api/modeles-3d/references-disponibles?q=%25', { jeton: J.infographie });
  assert.equal(r.json().length, 0, 'le % est cherché tel quel');
  assert.equal((await appel('GET', '/api/modeles-3d/references-disponibles?q=' + 'x'.repeat(81), { jeton: J.infographie })).statusCode, 400);
  assert.equal((await appel('GET', '/api/modeles-3d/references-disponibles', { jeton: J.production })).statusCode, 200);
});

test('délier : liste mise à jour, modele_3d faux quand le produit n’a plus de modèle, audit', async () => {
  await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: { produit_id: P.blouse.id } });
  let r = await appel('DELETE', `/api/modeles-3d/polo_h/references/${P.blouse.id}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().references.map((x) => x.produit_id), [P.polo.id]); sansPrix(r.json());
  assert.equal((await pool.query('select modele_3d from pf.produits where id = $1', [P.blouse.id])).rows[0].modele_3d, true, 'encore relié à « chef »');
  r = await appel('DELETE', `/api/modeles-3d/chef/references/${P.blouse.id}`, { jeton: J.infographie });
  assert.deepEqual(r.json().references, []);
  assert.equal((await pool.query('select modele_3d from pf.produits where id = $1', [P.blouse.id])).rows[0].modele_3d, false);
  assert.ok((await pool.query(`select 1 from noyau.audit where action = 'produit_modele_delie' and entite_id = $1 and details->>'modele' = 'chef'`, [String(P.blouse.id)])).rowCount);
  // délier ce qui n'est pas relié : sans erreur
  assert.equal((await appel('DELETE', `/api/modeles-3d/chef/references/${P.blouse.id}`, { jeton: J.infographie })).statusCode, 200);
  assert.equal((await appel('DELETE', '/api/modeles-3d/chef/references/abc', { jeton: J.infographie })).statusCode, 400);
});

// une commande Studio avec une ligne sur « polo_h » ; « veste » n'a servi que dans un VC (ligne supprimée depuis)
async function semerStudio() {
  const cmd = (await poolStudio.query(`insert into studio.commandes (client_id, client_nom) values ('cliA', 'Hôtel Alpha') returning id`)).rows[0].id;
  await poolStudio.query(`insert into studio.commande_lignes (commande_id, produit_id, reference, designation, modele_id) values ($1, $2, $3, 'Polo piqué MC', 'polo_h')`, [cmd, P.polo.id, P.polo.reference]);
  const fc = (await poolStudio.query(`insert into studio.fiches_client (client_id, produit_id, reference) values ('cliA', $1, $2) returning id`, [P.tablier.id, P.tablier.reference])).rows[0].id;
  const v = (await poolStudio.query(`insert into studio.versions (fiche_client_id, numero, composition, figee, commande_id) values ($1, 1, $2, true, $3) returning id`,
    [fc, { config: { v: 1, garment: 'veste' } }, cmd])).rows[0].id;
  await poolStudio.query(`insert into studio.documents_vc (code, version_id, commande_id, reference, fichier_id) values ('VC-1', $1, $2, $3, 1)`, [v, cmd, P.tablier.reference]);
}

test('utilisations d’un modèle : lignes, commandes, VC, références, supprimable', async () => {
  await semerStudio();
  await appel('POST', '/api/modeles-3d/chef/references', { jeton: J.infographie, body: { produit_id: P.tablier.id } });
  let r = await appel('GET', '/api/modeles-3d/polo_h/utilisations', { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { lignes: 1, commandes: 1, vc: 0, references: 1, supprimable: false });
  r = await appel('GET', '/api/modeles-3d/veste/utilisations', { jeton: J.infographie });
  assert.deepEqual(r.json(), { lignes: 0, commandes: 0, vc: 1, references: 0, supprimable: false });
  r = await appel('GET', '/api/modeles-3d/chef/utilisations', { jeton: J.commercial });
  assert.deepEqual(r.json(), { lignes: 0, commandes: 0, vc: 0, references: 1, supprimable: true });
  r = await appel('GET', '/api/modeles-3d/libre/utilisations', { jeton: J.infographie });
  assert.deepEqual(r.json(), { lignes: 0, commandes: 0, vc: 0, references: 0, supprimable: true });
});

test('suppression protégée : un modèle qui a servi ne se supprime pas (409 modele_utilise), rien n’est écrit', async () => {
  const avant = await catalogue();
  const sans = (ids) => ({ ...avant.donnees, catalog: avant.donnees.catalog.filter((e) => !ids.includes(e.id)) });
  const r = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: avant.version, catalogue: sans(['polo_h', 'veste', 'libre']) } });
  assert.equal(r.statusCode, 409, r.body);
  const b = r.json();
  assert.equal(b.erreur, 'modele_utilise');
  assert.equal(b.message, 'Ce modèle a déjà servi dans des commandes : il ne peut pas être supprimé. Cochez « Masquer dans le studio » à la place.');
  assert.deepEqual(b.modeles.sort((x, y) => x.id.localeCompare(y.id)), [{ id: 'polo_h', nom: 'Polo homme', lignes: 1, vc: 0 }, { id: 'veste', nom: 'Veste froid', lignes: 0, vc: 1 }]);
  const apres = await catalogue();
  assert.equal(apres.version, avant.version); assert.equal(apres.donnees.catalog.length, avant.donnees.catalog.length);
  assert.equal((await liens('polo_h')).length, 1, 'liaisons intactes');
  // masquer (sans retirer) reste possible
  const masque = { ...avant.donnees, catalog: avant.donnees.catalog.map((e) => (e.id === 'polo_h' ? { ...e, hidden: true } : e)) };
  const m = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: avant.version, catalogue: masque } });
  assert.equal(m.statusCode, 200, m.body);
  // la réinitialisation (catalogue d'usine, sans « polo_h » ici) passe par le même contrôle
  const usine = { ...JSON.parse(fs.readFileSync(process.env.ERP_CATALOGUE_USINE, 'utf8')) };
  usine.catalog = usine.catalog.filter((e) => e.id !== 'polo_h');
  const z = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: m.json().version, catalogue: usine } });
  assert.equal(z.statusCode, 409); assert.equal(z.json().erreur, 'modele_utilise');
});

test('suppression d’un modèle seulement relié : liaisons retirées, modele_3d remis à faux, audit par référence', async () => {
  const avant = await catalogue();
  assert.deepEqual((await liens('chef')).map((x) => x.produit_id), [P.tablier.id]);
  const r = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: avant.version, catalogue: { ...avant.donnees, catalog: avant.donnees.catalog.filter((e) => !['chef', 'libre'].includes(e.id)) } } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await liens('chef')).length, 0);
  assert.ok(!(await catalogue()).donnees.catalog.some((e) => e.id === 'chef'));
  assert.equal((await pool.query('select modele_3d from pf.produits where id = $1', [P.tablier.id])).rows[0].modele_3d, false);
  const a = (await pool.query(`select details from noyau.audit where action = 'produit_modele_delie' and entite_id = $1 order by id desc limit 1`, [String(P.tablier.id)])).rows[0];
  assert.equal(a.details.modele, 'chef'); assert.equal(a.details.reference, P.tablier.reference); assert.equal(a.details.motif, 'modele_supprime');
  // le polo (toujours relié à polo_h) n'a pas bougé
  assert.equal((await liens('polo_h')).length, 1);
});

test('nom du modèle indépendant : renommer la référence ne renomme plus le modèle 3D', async () => {
  const p = (await appel('GET', '/api/produits/' + P.polo.id, { jeton: J.commercial })).json();
  const r = await appel('PUT', '/api/produits/' + P.polo.id, { jeton: J.commercial, body: { version: p.version, designation: 'Polo piqué MC brodé' } });
  assert.equal(r.statusCode, 200, r.body);
  const c = (await catalogue()).donnees;
  assert.equal(c.catalog.find((e) => e.id === 'polo_h').name, 'Polo homme');
  assert.equal(c.shop.articles.polo_h.name, 'Polo homme');
  // la liste des références reliées montre la désignation commerciale à jour
  const L = (await appel('GET', '/api/modeles-3d/polo_h/references', { jeton: J.infographie })).json().references;
  assert.equal(L[0].designation, 'Polo piqué MC brodé');
});
