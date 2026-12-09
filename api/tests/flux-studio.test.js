'use strict';
// 0.20.0 (contrat v2, « Flux v2 ») — parcours Studio 3D → Gestion › Commandes :
// client d'abord → produits lus en Gestion (sans nom saisi) → quantités couleur × taille → « Terminer » → commande
// « En attente accord client » dans la Gestion, VC (prix, sans quantités) côté Studio, FF (sans prix) / FC (prix) côté Gestion
// → validation commerciale (A2) → lancement MANUEL des OF (12.6). Fiche client × produit × saison réutilisée au réassort.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-flux-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));

const { pool, poolStudio } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
const { PDFDocument } = require('pdf-lib');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Flux-Studio-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['s.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 's.' + cle, mot_de_passe: 'Flux-Studio-2026' } })).json().jeton;
}
const P = {};
let CMD, NUM, OID;
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const cle = () => 'flux-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function produit(nom, code, taillant, prix, extra = {}) {
  const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: nom, taillant, prix_source: 'manuel', prix_ht: prix, ...extra } });
  assert.equal(r.statusCode, 201, r.body); return r.json();
}

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1), ('clients', 'cliB', $2)`,
    [{ id: 'cliA', name: 'Hôtel Alpha' }, { id: 'cliB', name: 'Clinique Bêta' }]);
  P.polo = await produit('Polo piqué MC', 'P', ['S', 'M', 'L'], 30);
  P.ts = await produit('T-shirt col rond', 'TS', ['M', 'L', 'XL'], 18);
  P.tab = await produit('Tablier cuisine', 'TAB', ['TU'], 12);
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

const ajouter = (id, version, produitId, detail, extra = {}) => appel('POST', `/api/studio/commandes/${id}/lignes`, { jeton: J.infographie, body: {
  version, produit_id: produitId, detail, config_studio: { article: 'x', couleurs: [...new Set(detail.map((d) => d.couleur))] }, vignette: VUE,
  vues: { vues: { Blanc: { front: VUE, back: VUE }, Marine: { front: VUE } }, marquages: { front: { mode: 'print', layers: [{ type: 'image', label: 'Logo', w: 8, h: 4 }] } } }, ...extra } });

test('client d’abord, puis trois produits du catalogue avec quantités, sans aucun nom saisi', async () => {
  let r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { bc_client: 'BC-A-01' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'client_obligatoire');
  r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', bc_client: 'BC-A-01', livraison: '2026-12-15' } });
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  assert.equal(CMD.statut, 'en_preparation'); assert.equal(CMD.client_nom, 'Hôtel Alpha'); assert.equal(CMD.livraison, '2026-12-15');
  r = await ajouter(CMD.id, CMD.version, P.polo.id, [{ couleur: 'Blanc', taille: 'S', qte: 10 }, { couleur: 'Blanc', taille: 'M', qte: 20 }, { couleur: 'Marine', taille: 'L', qte: 5 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Blanc', taille: 'XL', qte: 7 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  r = await ajouter(CMD.id, CMD.version, P.tab.id, [{ couleur: 'Noir', taille: 'TU', qte: 12 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  assert.equal(CMD.produits, 3); assert.equal(CMD.pieces, 54);
  assert.deepEqual(CMD.lignes.map((l) => l.designation), ['Polo piqué MC', 'T-shirt col rond', 'Tablier cuisine']);
  assert.equal(CMD.lignes[0].pu, 30); assert.equal(CMD.lignes[0].remise, undefined, 'la remise n’est jamais envoyée à l’infographiste');
  // fiche client × produit × saison (sans saison ici), quantités dans la ligne, une version non figée
  const f = (await poolStudio.query(`select f.client_id, f.saison_code, v.figee from studio.fiches_client f join studio.versions v on v.fiche_client_id = f.id where f.produit_id = $1`, [P.polo.id])).rows;
  assert.deepEqual(f.map((x) => [x.client_id, x.saison_code, x.figee]), [['cliA', '', false]]);
});

test('quantités contrôlées : taille inconnue, quantité invalide, ligne en double, conflit de version', async () => {
  let r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Rouge', taille: 'XXL', qte: 3 }]);
  assert.equal(r.json().erreur, 'taille_inconnue');
  r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Rouge', taille: 'M', qte: 2.5 }]);
  assert.equal(r.json().erreur, 'quantite_invalide');
  r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Rouge', taille: 'M', qte: 10000 }]);
  assert.equal(r.json().erreur, 'quantite_invalide');
  r = await ajouter(CMD.id, CMD.version, P.polo.id, [{ couleur: 'Blanc', taille: 'L', qte: 3 }]);
  assert.equal(r.json().erreur, 'ligne_en_double', 'même produit, même couleur');
  r = await ajouter(CMD.id, CMD.version - 1, P.ts.id, [{ couleur: 'Rouge', taille: 'M', qte: 2 }]);
  assert.equal(r.json().erreur, 'conflit_version');
});

test('produit réservé à un autre client refusé ; produit annulé refusé', async () => {
  const reserve = await produit('Chemise Bêta', 'CH', ['M'], 20, { client_id: 'cliB' });
  let r = await ajouter(CMD.id, CMD.version, reserve.id, [{ couleur: 'Blanc', taille: 'M', qte: 1 }]);
  assert.equal(r.json().erreur, 'client_different');
  assert.ok(!(await appel('GET', '/api/studio/produits?client_id=cliA', { jeton: J.infographie })).json().some((p) => p.id === reserve.id), 'non proposé au client A');
  await pool.query('update pf.produits set annule = true where id = $1', [reserve.id]);
  r = await ajouter(CMD.id, CMD.version, reserve.id, [{ couleur: 'Blanc', taille: 'M', qte: 1 }]);
  assert.equal(r.json().erreur, 'produit_introuvable');
});

test('retrait d’une ligne en préparation ; la commande se supprime tant qu’elle n’est pas terminée', async () => {
  let r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Rouge', taille: 'M', qte: 4 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  r = await appel('DELETE', `/api/studio/commandes/${CMD.id}/lignes/${CMD.lignes.at(-1).id}?version=${CMD.version}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body); CMD = r.json(); assert.equal(CMD.produits, 3);
  const c2 = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliB' } })).json();
  assert.equal((await appel('DELETE', `/api/studio/commandes/${c2.id}`, { jeton: J.infographie })).statusCode, 200);
});

test('« Terminer » → commande « En attente accord client » dans la Gestion ; VC chiffré sans quantités ; FF sans prix', async () => {
  // prix à 0 : refus explicite
  let r = await appel('PUT', `/api/studio/commandes/${CMD.id}/lignes/${CMD.lignes[2].id}`, { jeton: J.infographie, body: { version: CMD.version, pu: 0 } });
  CMD = r.json();
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: cle() } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'prix_manquant');
  r = await appel('PUT', `/api/studio/commandes/${CMD.id}/lignes/${CMD.lignes[2].id}`, { jeton: J.infographie, body: { version: CMD.version, pu: 13.5 } });
  assert.equal(r.statusCode, 200, r.body); CMD = r.json();
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: cle() } });
  assert.equal(r.statusCode, 200, r.body);
  NUM = r.json().numero; OID = String(r.json().commande_id); CMD = r.json().commande;
  assert.match(NUM, /^CMD-\d{4}-\d{4}$/); assert.equal(CMD.statut, 'terminee');
  const o = (await pool.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [OID])).rows[0].donnees;
  assert.equal(o.status, 'attente_accord'); assert.equal(o.clientPO, 'BC-A-01'); assert.equal(o.client.id, 'cliA');
  assert.equal(Number(o.studio_commande_id), CMD.id);
  // VC : une page par produit × couleur ; PDF lisible avec un droit de prix seulement
  const v = await appel('GET', `/api/studio/commandes/${CMD.id}/visuel/1`, { jeton: J.infographie });
  assert.equal(v.statusCode, 200); assert.equal((await PDFDocument.load(v.rawPayload)).getPageCount(), 4, 'polo Blanc + Marine, t-shirt, tablier');
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/visuel/1`, { jeton: J.atelier })).statusCode, 403);
  const det = (await appel('GET', `/api/studio/commandes/${CMD.id}`, { jeton: J.infographie })).json();
  assert.equal(det.documents_vc.length, 1);
  // l'atelier consulte les fiches de fabrication (FF, aucun prix)
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/fiches.pdf`, { jeton: J.atelier })).statusCode, 200);
  const ff = (await pool.query(`select count(*)::int n from techniques.documents where commande_id = $1 and type = 'FF'`, [OID])).rows[0].n;
  assert.ok(ff >= 1);
});

test('validation par le commercial (Gestion) → en_cours ; AUCUN OF lancé (12.6) ; lancement manuel ensuite', async () => {
  let r = await appel('POST', `/api/commandes/${OID}/valider-studio`, { jeton: J.infographie, body: {} });
  assert.equal(r.statusCode, 403, 'l’infographiste ne valide pas');
  // 0.21.0 : version obligatoire (version de la commande Gestion)
  r = await appel('POST', `/api/commandes/${OID}/valider-studio`, { jeton: J.commercial, body: { version: (await pool.query(`select donnees->'version' v from commercial.documents where collection = 'orders' and id = $1`, [OID])).rows[0].v } });
  assert.ok([200, 201].includes(r.statusCode), r.body);
  const o = (await pool.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [OID])).rows[0].donnees;
  assert.equal(o.status, 'en_cours');
  assert.equal((await pool.query('select count(*)::int n from prod.of')).rows[0].n, 0, 'aucun OF lancé à la validation');
  r = await appel('POST', `/api/prod/commandes/${OID}/lancer-of`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().lances.length, 0); assert.ok(r.json().bloques.length >= 1, 'bloqués sans BOM ni gamme');
});

test('commande validée : rouvrir réservé au commercial ; terminée = jamais supprimée, archivage réversible', async () => {
  let r = await appel('POST', `/api/studio/commandes/${CMD.id}/rouvrir`, { jeton: J.infographie, body: { version: CMD.version, motif: 'Changement de logo' } });
  assert.equal(r.statusCode, 403);
  r = await appel('DELETE', `/api/studio/commandes/${CMD.id}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'suppression_bloquee');
  CMD = (await appel('GET', `/api/studio/commandes/${CMD.id}`, { jeton: J.commercial })).json();
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/archiver`, { jeton: J.commercial, body: { motif: 'saison close', version: CMD.version } });   // 0.21.0 : version obligatoire
  assert.equal(r.statusCode, 200, r.body);
  const vArch = r.json().version;
  assert.ok(!(await appel('GET', '/api/studio/commandes', { jeton: J.infographie })).json().some((x) => x.id === CMD.id));
  assert.ok((await appel('GET', '/api/studio/commandes?archivees=true', { jeton: J.infographie })).json().some((x) => x.id === CMD.id));
  const f = (await appel('GET', `/api/studio/commandes?archivees=true&numero=${NUM}`, { jeton: J.infographie })).json();
  assert.deepEqual(f.map((x) => x.id), [CMD.id], 'filtre par n° CMD');
  assert.equal((await appel('POST', `/api/studio/commandes/${CMD.id}/desarchiver`, { jeton: J.commercial, body: { version: vArch } })).statusCode, 200);
});

test('réassort du client A : la dernière composition est proposée ; même produit pour un autre client = autre fiche', async () => {
  const ex = (await appel('GET', `/api/studio/fiche-client?client_id=cliA&produit_id=${P.polo.id}`, { jeton: J.infographie })).json();
  assert.ok(ex.fiche && ex.fiche.version === 1 && ex.fiche.figee);
  let c3 = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA' } })).json();
  let r = await ajouter(c3.id, c3.version, P.polo.id, [{ couleur: 'Blanc', taille: 'M', qte: 40 }], { config_studio: ex.fiche.config_studio });
  assert.equal(r.statusCode, 201, r.body); c3 = r.json();
  assert.equal(c3.lignes[0].version, 2, 'même fiche, version suivante');
  assert.equal((await poolStudio.query(`select count(*)::int n from studio.fiches_client where client_id = 'cliA' and produit_id = $1`, [P.polo.id])).rows[0].n, 1);
  const c4 = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliB' } })).json();
  r = await ajouter(c4.id, c4.version, P.polo.id, [{ couleur: 'Blanc', taille: 'M', qte: 2 }]);
  assert.equal(r.statusCode, 201, r.body);
  assert.equal((await poolStudio.query(`select count(*)::int n from studio.fiches_client where produit_id = $1`, [P.polo.id])).rows[0].n, 2);
  r = await appel('POST', `/api/studio/commandes/${c4.id}/abandonner`, { jeton: J.infographie, body: { version: r.json().version, motif: 'Client sans suite' } });
  assert.equal(r.statusCode, 200, r.body);
  r = await ajouter(c4.id, 99, P.ts.id, [{ couleur: 'Blanc', taille: 'M', qte: 1 }]);
  assert.equal(r.json().erreur, 'commande_abandonnee');
});

test('droits : l’atelier consulte sans aucun prix et ne compose pas ; aucun coût n’est envoyé à l’infographiste', async () => {
  const LA = await appel('GET', '/api/studio/commandes', { jeton: J.atelier });
  assert.equal(LA.statusCode, 200); assert.ok(!/"(pu|remise|prix_ht|prix_affiche)"/.test(LA.body), 'aucun prix pour l’atelier');
  assert.equal((await appel('POST', '/api/studio/commandes', { jeton: J.atelier, body: { client_id: 'cliA' } })).statusCode, 403);
  assert.equal((await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.atelier, body: { version: 1, cle_operation: cle() } })).statusCode, 403);
  const L = (await appel('GET', '/api/studio/commandes', { jeton: J.infographie })).json();
  assert.ok(!/"(pri|marge|cout_[a-z_]+|remise)"/.test(JSON.stringify(L)), 'ni PRI, ni marge, ni coût, ni remise');
  const PR = (await appel('GET', '/api/studio/produits', { jeton: J.infographie })).json();
  assert.ok(!/"(pri|marge|cout_[a-z_]+|bom|gamme)"/.test(JSON.stringify(PR)));
});
