'use strict';
// Régression : le droit catalogue/modifier n'implique pas la visibilité prix.
// Vraies routes, vrai calcul des droits, vraies transactions PostgreSQL sur bases isolées.
const test = require('node:test');
const A = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-catalogue-droits-'));
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'absent.json');
const { pool, poolStudio } = require('../lib/db');
const K3 = require('../lib/catalogue-3d');
const S = require('../lib/securite');
const D = require('../lib/droits');
const { construire } = require('../server');
let app; const J = {};
const fixture = () => ({
  catalog: [{ id: 'tee_f', name: 'T-shirt femme', print: {} }, { id: 'polo', name: 'Polo', print: {} }],
  models: { tee_f: { url: '/modeles/tee_f.glb', scale: 1 } },
  shop: { colors: [['Blanc', '#ffffff']], printPrice: 7.125, embSetup: 18, embPiece: 0.75,
    surcharge: { XXL: 3 }, money: { sym: 'DT', dec: 3 }, minQty: 2,
    articles: { tee_f: { name: 'T-shirt femme', price: 22, sizes: ['S', 'M'], sp: { S: 22, M: 25 } },
      polo: { name: 'Polo', price: 40, sizes: ['L'], sp: { L: 41 } } } },
  passPrice: { urgent: 8 }, gestion: { tva: 19, timbre: 1, dueDays: 30 }, staff: ['Accueil'],
});
const appel = (method, url, role, body) => app.inject({ method, url, payload: body,
  headers: role ? { authorization: 'Bearer ' + J[role] } : {} });
const lire = async () => (await poolStudio.query('select donnees, version from reglages3d.catalogue where id=1')).rows[0];
const vu = async role => (await appel('GET', '/api/infographie/catalogue', role)).json();
const sauver = (role, c, version) => appel('PUT', '/api/infographie/catalogue', role, { catalogue: c, version });
function sansTarifs(c) {
  for (const k of ['printPrice', 'embSetup', 'embPiece', 'surcharge', 'money']) A.equal(Object.hasOwn(c.shop, k), false, k);
  for (const a of Object.values(c.shop.articles)) for (const k of ['price', 'sp']) A.equal(Object.hasOwn(a, k), false, k);
  A.equal(Object.hasOwn(c, 'passPrice'), false);
  for (const k of ['tva', 'timbre']) A.equal(Object.hasOwn(c.gestion, k), false, k);
}
test.before(async () => {
  await require('./_base').preparerBases(); D._viderCache();
  app = construire({ logger: false }); await app.ready();
  for (const [role, code] of [['admin', 'super_admin'], ['info', 'infographie'], ['commercial', 'commercial'], ['atelier', 'production']]) {
    const u = (await pool.query(`insert into noyau.utilisateurs (identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp)
      values ($1,$1,'inutilisable-test',false) returning id`, ['cat.' + role])).rows[0].id;
    await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2', [u, code]);
    J[role] = await S.creerSession(pool, { headers: {}, ip: '127.0.0.1' }, u);
  }
});
test.beforeEach(async () => {
  const c = fixture(); fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify(c));
  await poolStudio.query(`insert into reglages3d.catalogue (id,donnees,version) values (1,$1,1)
    on conflict(id) do update set donnees=excluded.donnees,version=1`, [c]);
});
test.after(async () => { if (app) await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('Infographie : droits distincts et lecture du catalogue masquée', async () => {
  const r = await vu('info'); A.equal(r.prix_visibles, false); A.equal(r.prix_produits, true); sansTarifs(r.catalogue);
  const brut = await appel('GET', '/api/infographie/catalogue-brut', 'info');
  A.equal(brut.statusCode, 200); sansTarifs(brut.json());
});
test('sauvegarde technique sans prix : zones, GLB, couleurs et audit conservant les tarifs serveur', async () => {
  const r = await vu('info'); const c = r.catalogue;
  c.catalog[0].print.front = { wIn: 5, hIn: 4 }; c.models.tee_f.scale = 1.2;
  c.shop.colors.push(['Bleu', '#0000ff']); c.shop.minQty = 3;
  const rep = await sauver('info', c, r.version); A.equal(rep.statusCode, 200, rep.body);
  const d = (await lire()).donnees;
  A.equal(d.catalog[0].print.front.wIn, 5); A.equal(d.models.tee_f.scale, 1.2); A.equal(d.shop.minQty, 3);
  A.equal(d.shop.colors.length, 2); A.deepEqual(d.shop.articles, fixture().shop.articles);
  for (const k of ['printPrice','embSetup','embPiece','surcharge','money']) A.deepEqual(d.shop[k], fixture().shop[k]);
  A.deepEqual(d.passPrice, { urgent: 8 }); A.equal(d.gestion.tva, 19); A.equal(d.gestion.timbre, 1);
  A.equal(rep.json().version, 2); A.equal(Object.hasOwn(rep.json(), 'catalogue'), false);
  A.ok((await pool.query(`select 1 from noyau.audit where action='catalogue_modifie' and details->>'version'='2'`)).rowCount);
});
test('prix forgés, valeurs par défaut de l’éditeur et prix_produits seuls : tous ignorés côté serveur', async () => {
  const c = fixture(); c.shop.printPrice = 4; c.shop.embSetup = 10; c.shop.embPiece = 0.5;
  c.shop.surcharge = {}; c.shop.money = { sym: 'FAUX' }; c.passPrice = 0;
  c.gestion.tva = 0; c.gestion.timbre = 999;
  c.shop.articles.tee_f.price = 0; c.shop.articles.tee_f.sp = { M: 0, XXXL: 999 };
  const rep = await appel('PUT', '/api/infographie/catalogue', 'info', { catalogue: c, version: 1, conserverTarifs: false }); A.equal(rep.statusCode, 200, rep.body);
  A.deepEqual((await lire()).donnees, fixture()); sansTarifs((await vu('info')).catalogue);
});
test('prix zéro et null présents sur le serveur sont conservés sans valeur de remplacement', async () => {
  const d = fixture(); d.shop.printPrice = 0; d.shop.embSetup = null;
  d.shop.articles.tee_f.price = 0; d.shop.articles.tee_f.sp = { S: 0, M: null };
  await poolStudio.query('update reglages3d.catalogue set donnees=$1 where id=1', [d]);
  const rep = await sauver('info', fixture(), 1); A.equal(rep.statusCode, 200, rep.body);
  A.deepEqual((await lire()).donnees, d);
});
test('prix et action modifier sans super admin : les tarifs restent modifiables', async () => {
  const u = (await pool.query(`select id from noyau.utilisateurs where identifiant='cat.info'`)).rows[0].id;
  await pool.query(`insert into noyau.utilisateur_roles select $1,id from noyau.roles where code='commercial'`, [u]);
  try {
    const r = await vu('info'); A.equal(r.prix_visibles, true);
    r.catalogue.shop.articles.tee_f.sp.M = 88;
    const rep = await sauver('info', r.catalogue, 1); A.equal(rep.statusCode, 200, rep.body);
    A.equal((await lire()).donnees.shop.articles.tee_f.sp.M, 88);
  } finally {
    await pool.query(`delete from noyau.utilisateur_roles where utilisateur_id=$1 and role_id=(select id from noyau.roles where code='commercial')`, [u]);
  }
});
test('modèle inutilisé retiré sans prix : suppression technique autorisée, autres tarifs inchangés', async () => {
  const c = fixture(); c.catalog = c.catalog.filter(e => e.id !== 'polo'); delete c.shop.articles.polo;
  const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 200, rep.body);
  const d = (await lire()).donnees;
  A.equal(Object.hasOwn(d.shop.articles, 'polo'), false); A.equal(d.shop.articles.tee_f.price, 22);
});
test('conservation par identifiant, malgré ordre, nom et tailles modifiés ; nouveau modèle sans prix inventé', async () => {
  const c = (await vu('info')).catalogue;
  c.catalog.reverse(); c.catalog[0].name = 'T-shirt femme'; c.catalog[1].name = 'Autre nom';
  c.shop.articles.tee_f.sizes = ['S', 'XXL']; c.shop.articles.tee_f.price = 0; c.shop.articles.tee_f.sp = { XXL: 0 };
  c.catalog.push({ id: 'neuf', name: 'Nouveau', print: {} });
  c.shop.articles.neuf = { name: 'Nouveau', sizes: ['M'], price: 999, sp: { M: 999 } };
  const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 200, rep.body);
  const d = (await lire()).donnees;
  A.deepEqual(d.shop.articles.tee_f.sp, { S: 22, M: 25 }); A.equal(d.shop.articles.tee_f.price, 22);
  A.deepEqual(d.shop.articles.tee_f.sizes, ['S','XXL']); A.equal(d.shop.articles.polo.price, 40);
  A.deepEqual(d.shop.articles.neuf, { name: 'Nouveau', sizes: ['M'] });
});
test('champs absents du serveur : jamais remplacés par des zéros ou prix client', async () => {
  const d = fixture(); delete d.passPrice; delete d.shop.embPiece; delete d.shop.articles.tee_f.price; delete d.shop.articles.tee_f.sp;
  await poolStudio.query('update reglages3d.catalogue set donnees=$1 where id=1', [d]);
  const c = fixture(); const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 200, rep.body);
  A.deepEqual((await lire()).donnees, d);
});
test('article technique omis pour modèle gardé : ses prix masqués ne sont pas perdus', async () => {
  const c = (await vu('info')).catalogue; delete c.shop.articles.tee_f;
  const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 200, rep.body);
  const a = (await lire()).donnees.shop.articles.tee_f; A.equal(a.price, 22); A.deepEqual(a.sp, { S:22, M:25 });
});
test('catalogue d’usine : sans fuite de prix, et réinitialisation sans remplacer les tarifs existants', async () => {
  const r = await appel('GET', '/api/infographie/catalogue-usine', 'info'); A.equal(r.statusCode, 200); sansTarifs(r.json());
  const rep = await sauver('info', r.json(), 1); A.equal(rep.statusCode, 200, rep.body);
  A.deepEqual((await lire()).donnees.shop.articles, fixture().shop.articles);
});
test('super administrateur : vrais prix visibles et tarifs modifiables', async () => {
  const r = await vu('admin'); A.equal(r.prix_visibles, true); A.equal(r.catalogue.shop.articles.tee_f.price, 22);
  r.catalogue.shop.articles.tee_f.price = 28; r.catalogue.shop.printPrice = 9;
  const rep = await sauver('admin', r.catalogue, r.version); A.equal(rep.statusCode, 200, rep.body);
  const d = (await lire()).donnees; A.equal(d.shop.articles.tee_f.price, 28); A.equal(d.shop.printPrice, 9);
});
test('401 sans session et 403 sans action modifier, même avec visibilité prix', async () => {
  for (const [role, statut] of [[undefined,401],['commercial',403],['atelier',403]]) {
    const rep = await sauver(role, fixture(), 1); A.equal(rep.statusCode, statut, rep.body);
  }
  A.equal((await lire()).version, 1);
});
test('conteneurs mal formés : 400 sans effacement des tarifs par sérialisation d’un tableau', async () => {
  for (const changer of [
    c => { c.shop = []; }, c => { c.shop = 'faux'; },
    c => { c.shop.articles = []; }, c => { c.shop.articles.tee_f = []; },
    c => { c.models = []; }, c => { c.gestion = 'faux'; },
  ]) {
    const c = fixture(); changer(c);
    const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 400, rep.body);
    A.deepEqual((await lire()).donnees, fixture()); A.equal((await lire()).version, 1);
  }
});
test('conflit de version sans prix : 409 et aucune écriture', async () => {
  const rep = await sauver('info', fixture(), 0); A.equal(rep.statusCode, 409, rep.body);
  A.equal(rep.json().erreur, 'conflit_version'); A.equal((await lire()).version, 1);
});
test('modèle utilisé : 409 et fusion tarifaire annulée dans la transaction Studio', async () => {
  const cmd = (await poolStudio.query(`insert into studio.commandes(client_id,client_nom) values('test','Client fictif') returning id`)).rows[0].id;
  await poolStudio.query(`insert into studio.commande_lignes(commande_id,produit_id,reference,designation,modele_id)
    values($1,987,'REF-TEST','T-shirt','tee_f')`, [cmd]);
  const c = fixture(); c.catalog = c.catalog.filter(e => e.id !== 'tee_f'); delete c.shop.articles.tee_f; delete c.models.tee_f;
  const rep = await sauver('info', c, 1); A.equal(rep.statusCode, 409, rep.body); A.equal(rep.json().erreur, 'modele_utilise');
  A.deepEqual((await lire()).donnees, fixture()); A.equal((await lire()).version, 1);
});
test('fusion lit les tarifs après acquisition du verrou, pas avant une mise à jour concurrente', async () => {
  const client = await poolStudio.connect(); await client.query('begin');
  try {
    const d = fixture(); d.shop.articles.tee_f.price = 73;
    await client.query('update reglages3d.catalogue set donnees=$1,version=version+1 where id=1', [d]);
    const c = (await vu('info')).catalogue; c.catalog[0].name = 'Technique concurrente';
    // Appel direct à la frontière métier : version facultative, même transaction que la route.
    const attente = K3.remplacerProtege(c, { conserverTarifs: true });
    await client.query('commit'); await attente;
    const apres = await lire(); A.equal(apres.donnees.shop.articles.tee_f.price, 73);
    A.equal(apres.donnees.catalog[0].name, 'Technique concurrente'); A.equal(apres.version, 3);
  } finally { await client.query('rollback'); client.release(); }
});
