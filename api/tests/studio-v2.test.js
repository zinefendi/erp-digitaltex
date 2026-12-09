'use strict';
// 0.20.0 (contrat v2) — flux Studio 3D sur la base STUDIO : client obligatoire et existant, quantités contre le taillant,
// prix masqué sans visibilité, « Terminer » idempotent (commande Gestion attente_accord, VC base Studio, FF/FC Gestion),
// panne entre les deux transactions, Rouvrir → même numéro, abandon, anciennes routes 410, catalogue 3D dans reglages3d.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-v2-'));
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
  const h = await mdp.hacher('Studio-V2-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['v2.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'v2.' + cle, mot_de_passe: 'Studio-V2-2026' } })).json().jeton;
}
const P = {}; let SAISON; let CMD;
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const cle = (s) => ('cle-' + s + '-' + Math.random().toString(36).slice(2, 10)).slice(0, 64);
const nOrders = async () => (await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders'`)).rows[0].n;
const ajouter = (id, version, produitId, detail, extra = {}, jeton = J.infographie) => appel('POST', `/api/studio/commandes/${id}/lignes`, { jeton, body: {
  version, produit_id: produitId, detail, config_studio: { article: 'x' }, vignette: VUE,
  vues: { vues: { Blanc: { front: VUE } }, marquages: { front: { mode: 'print', layers: [{ type: 'image', label: 'Logo', w: 8, h: 4 }] } }, couleurs: [{ nom: 'Blanc', hex: '#ffffff' }] }, ...extra } });

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1), ('clients', 'cliB', $2)`,
    [{ id: 'cliA', name: 'Hôtel Alpha' }, { id: 'cliB', name: 'Clinique Bêta' }]);
  SAISON = (await pool.query(`insert into parametres.saisons (code, libelle) values ('ETE-2027', 'Été 2027') on conflict (code) do update set libelle = excluded.libelle returning id, code`)).rows[0];
  for (const [k, code, t, prix] of [['polo', 'P', ['S', 'M', 'L'], 30], ['ts', 'TS', ['M', 'L', 'XL'], 18]]) {
    const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: 'Produit ' + k, taillant: t, prix_source: 'manuel', prix_ht: prix } });
    assert.equal(r.statusCode, 201, r.body); P[k] = r.json();
  }
});
test.after(async () => { RCS._pannes.apresGestion = false; await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('création : sans client → 400 ; client inconnu → 400 ; saison inconnue → 400 ; tout est dans la base Studio', async () => {
  let r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: {} });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'client_obligatoire');
  r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'inconnu' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'client_inconnu'); assert.match(r.json().message, /Client introuvable/);
  r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', saison_id: 999999 } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'saison_inconnue');
  r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', saison_id: Number(SAISON.id), bc_client: 'BC-1' } });
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  assert.equal(CMD.statut, 'en_preparation'); assert.equal(CMD.client_nom, 'Hôtel Alpha'); assert.equal(CMD.saison_code, 'ETE-2027');
  assert.equal((await poolStudio.query('select count(*)::int n from studio.commandes where id = $1', [CMD.id])).rows[0].n, 1);
  // l'atelier ne crée pas de commande
  assert.equal((await appel('POST', '/api/studio/commandes', { jeton: J.atelier, body: { client_id: 'cliA' } })).statusCode, 403);
});

test('lignes : taille hors taillant → 400 ; produit lu en Gestion ; prix initial = prix du produit ; version non figée', async () => {
  let r = await ajouter(CMD.id, CMD.version, P.polo.id, [{ couleur: 'Blanc', taille: 'XXL', qte: 3 }]);
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'taille_inconnue');
  r = await ajouter(CMD.id, CMD.version, 999999, [{ couleur: 'Blanc', taille: 'M', qte: 3 }]);
  assert.equal(r.statusCode, 404);
  r = await ajouter(CMD.id, CMD.version - 1, P.polo.id, [{ couleur: 'Blanc', taille: 'M', qte: 3 }]);
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  r = await ajouter(CMD.id, CMD.version, P.polo.id, [{ couleur: 'Blanc', taille: 's', qte: 10 }, { couleur: 'Blanc', taille: 'M', qte: 20 }, { couleur: 'Marine', taille: 'L', qte: 5 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  r = await ajouter(CMD.id, CMD.version, P.ts.id, [{ couleur: 'Blanc', taille: 'XL', qte: 7 }]);
  assert.equal(r.statusCode, 201, r.body); CMD = r.json();
  assert.equal(CMD.produits, 2); assert.equal(CMD.pieces, 42);
  assert.equal(CMD.lignes[0].designation, 'Produit polo'); assert.equal(CMD.lignes[0].pu, 30, 'prix initial = pf.produits.prix_ht');
  assert.equal(CMD.lignes[0].detail[0].taille, 'S', 'tailles en majuscules');
  assert.equal(CMD.lignes[0].saison_code, 'ETE-2027', 'saison de la commande par défaut');
  const f = (await poolStudio.query('select f.saison_code, v.figee, v.numero from studio.fiches_client f join studio.versions v on v.fiche_client_id = f.id where f.client_id = $1 and f.produit_id = $2', ['cliA', P.polo.id])).rows;
  assert.deepEqual(f.map((x) => [x.saison_code, x.figee, x.numero]), [['ETE-2027', false, 1]]);
  // aucune écriture dans les anciens schémas
  assert.equal((await pool.query('select count(*)::int n from fiches.brouillons')).rows[0].n, 0);
  assert.equal((await pool.query('select count(*)::int n from fiches.fiches')).rows[0].n, 0);
});

test('prix : absent du JSON sans visibilité ; modifiable par l’infographiste, tracé « prix_modifie » ; remise réservée au commercial', async () => {
  const a = await appel('GET', `/api/studio/commandes/${CMD.id}`, { jeton: J.atelier });
  assert.equal(a.statusCode, 200); assert.ok(!/"(pu|remise|prix_ht|prix_affiche)"/.test(a.body), 'aucun prix pour l’atelier');
  const pa = await appel('GET', '/api/studio/produits?client_id=cliA', { jeton: J.atelier });
  assert.equal(pa.statusCode, 200); assert.ok(pa.json().length >= 2); assert.ok(!/"prix_ht"/.test(pa.body));
  const pi = (await appel('GET', '/api/studio/produits?client_id=cliA', { jeton: J.infographie })).json();
  assert.equal(pi.find((p) => p.id === P.polo.id).prix_ht, 30);
  assert.deepEqual(pi.find((p) => p.id === P.polo.id).taillant, ['S', 'M', 'L']);
  const ligne = CMD.lignes[1];
  let r = await appel('PUT', `/api/studio/commandes/${CMD.id}/lignes/${ligne.id}`, { jeton: J.infographie, body: { version: CMD.version, pu: 19.5 } });
  assert.equal(r.statusCode, 200, r.body); CMD = r.json();
  assert.equal(CMD.lignes[1].pu, 19.5);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'prix_modifie' and entite_id = $1`, [String(CMD.id)])).rows[0].n, 1);
  r = await appel('PUT', `/api/studio/commandes/${CMD.id}/lignes/${ligne.id}`, { jeton: J.infographie, body: { version: CMD.version, remise: 5 } });
  assert.equal(r.statusCode, 403);
  r = await appel('PUT', `/api/studio/commandes/${CMD.id}/lignes/${ligne.id}`, { jeton: J.atelier, body: { version: CMD.version, pu: 1 } });
  assert.equal(r.statusCode, 403);
  const cl = (await appel('GET', '/api/studio/clients', { jeton: J.infographie })).json();
  assert.ok(cl.some((c) => c.id === 'cliA' && c.nom === 'Hôtel Alpha'));
});

let NUM, OID;
test('Terminer : clé obligatoire ; commande Gestion attente_accord avec numéro CMD ; VC dans studio.documents_vc ; FF/FC dans techniques.documents', async () => {
  let r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: 'court' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'cle_operation_invalide');
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version - 1, cle_operation: cle('v') } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  const k = cle('a');
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: k } });
  assert.equal(r.statusCode, 200, r.body);
  const t = r.json();
  NUM = t.numero; OID = t.commande_id;
  assert.match(NUM, /^CMD-\d{4}-\d{4}$/);
  assert.equal(t.commande.statut, 'terminee'); assert.equal(t.commande.numero_cmd, NUM); assert.equal(t.commande.commande_id, String(OID));
  assert.ok(Array.isArray(t.documents.vc) && t.documents.vc.length === 3, 'VC : une page par produit × couleur (polo Blanc, polo Marine, t-shirt Blanc)');
  assert.ok(t.documents.ff_commande, 'FF de la commande');
  assert.ok(!('fc_commande' in t.documents), 'FC non renvoyée à un compte sans le droit « prix »');
  const o = (await pool.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [String(OID)])).rows[0].donnees;
  assert.equal(o.status, 'attente_accord'); assert.equal(o.number, NUM);
  const vc = (await poolStudio.query('select numero_cmd, client_id, saison_code, reference, couleur from studio.documents_vc where commande_id = $1 order by id', [CMD.id])).rows;
  assert.equal(vc.length, 3);
  assert.ok(vc.every((x) => x.numero_cmd === NUM && x.client_id === 'cliA' && x.saison_code === 'ETE-2027'));
  assert.deepEqual(vc.map((x) => x.couleur).sort(), ['Blanc', 'Blanc', 'Marine']);
  const docs = (await pool.query('select type, count(*)::int n from techniques.documents where commande_id = $1 group by type order by type', [String(OID)])).rows;
  assert.ok(docs.some((d) => d.type === 'FF' && d.n > 0) && docs.some((d) => d.type === 'FC' && d.n > 0), JSON.stringify(docs));
  const fig = (await poolStudio.query('select figee, commande_id from studio.versions where commande_id = $1', [CMD.id])).rows;
  assert.equal(fig.length, 2); assert.ok(fig.every((x) => x.figee));
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'commande_studio_terminee' and entite_id = $1`, [String(CMD.id)])).rows[0].n, 1);
  // PDF : VC (prix requis), FF (sans prix), FC (droit prix)
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/visuel/1`, { jeton: J.infographie })).rawPayload.slice(0, 5).toString(), '%PDF-');
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/visuel/1`, { jeton: J.atelier })).statusCode, 403);
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/fiches.pdf`, { jeton: J.atelier })).statusCode, 200);
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/fiches.pdf?type=FC`, { jeton: J.infographie })).statusCode, 403);
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/fiches.pdf?type=FC`, { jeton: J.commercial })).statusCode, 200);
  // version figée : la composition ne change plus (trigger)
  await assert.rejects(poolStudio.query(`update studio.versions set composition = '{}' where commande_id = $1`, [CMD.id]), /figée/);
  // terminée : plus de modification, ni suppression, ni abandon
  r = await ajouter(CMD.id, t.commande.version, P.polo.id, [{ couleur: 'Rouge', taille: 'M', qte: 1 }]);
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'commande_terminee');
  assert.equal((await appel('DELETE', `/api/studio/commandes/${CMD.id}`, { jeton: J.infographie })).statusCode, 409);
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/abandonner`, { jeton: J.infographie, body: { version: t.commande.version, motif: 'essai' } });
  assert.equal(r.statusCode, 409); assert.match(r.json().message, /annulez-la dans Gestion/);
  // rejeu de la même clé : même résultat, aucun doublon
  const n = await nOrders();
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: k } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().numero, NUM); assert.equal(r.json().deja_fait, true);
  assert.deepEqual(r.json().documents.vc, t.documents.vc);
  assert.equal(await nOrders(), n, 'aucune nouvelle commande Gestion');
  assert.equal((await poolStudio.query('select count(*)::int n from studio.documents_vc where commande_id = $1', [CMD.id])).rows[0].n, 3, 'aucun VC en double');
  CMD = t.commande;
});

test('Rouvrir (motif obligatoire) puis Terminer → même numéro et même commande, versions 2', async () => {
  let r = await appel('POST', `/api/studio/commandes/${CMD.id}/rouvrir`, { jeton: J.infographie, body: { version: CMD.version, motif: '' } });
  assert.equal(r.statusCode, 400);
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/rouvrir`, { jeton: J.infographie, body: { version: CMD.version, motif: 'Logo changé' } });
  assert.equal(r.statusCode, 200, r.body); CMD = r.json();
  assert.equal(CMD.statut, 'en_modification'); assert.equal(CMD.rouvert_motif, 'Logo changé');
  r = await ajouter(CMD.id, CMD.version, P.polo.id, CMD.lignes[0].detail, { remplacer_ligne_id: CMD.lignes[0].id, config_studio: { article: 'polo', logo: 'v2' } });
  assert.equal(r.statusCode, 200, r.body); CMD = r.json();
  assert.equal(CMD.lignes[0].version, 2, 'la version figée reste, nouvelle version 2');
  const n = await nOrders();
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/terminer`, { jeton: J.infographie, body: { version: CMD.version, cle_operation: cle('b') } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().numero, NUM); assert.equal(String(r.json().commande_id), String(OID));
  assert.equal(await nOrders(), n);
  const tv = (await pool.query(`select f.reference, max(v.numero)::int n from techniques.fiches f join techniques.versions v on v.fiche_id = f.id where f.commande_id = $1 group by f.reference order by f.reference`, [String(OID)])).rows;
  assert.ok(tv.every((x) => x.n === 2), 'versions techniques 2 : ' + JSON.stringify(tv));
  const sv = (await poolStudio.query('select max(numero)::int n from studio.versions v join studio.fiches_client f on f.id = v.fiche_client_id where f.produit_id = $1 and f.client_id = $2', [P.ts.id, 'cliA'])).rows[0].n;
  assert.equal(sv, 2, 'la ligne non modifiée reçoit aussi une nouvelle version');
  assert.equal((await poolStudio.query('select count(distinct fichier_id)::int n from studio.documents_vc where commande_id = $1', [CMD.id])).rows[0].n, 2, 'VC V1 et V2');
  assert.equal((await appel('GET', `/api/studio/commandes/${CMD.id}/visuel/1`, { jeton: J.infographie })).statusCode, 200, 'V1 reste consultable');
  CMD = r.json().commande;
});

test('panne simulée entre la transaction Gestion et la transaction Studio, puis rejeu → un seul numéro', async () => {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliB' } })).json();
  c = (await ajouter(c.id, c.version, P.ts.id, [{ couleur: 'Blanc', taille: 'M', qte: 3 }])).json();
  const n = await nOrders();
  const k = cle('panne');
  RCS._pannes.apresGestion = true;
  let r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.infographie, body: { version: c.version, cle_operation: k } });
  RCS._pannes.apresGestion = false;
  assert.equal(r.statusCode, 500); assert.equal(r.json().erreur, 'terminer_interrompu'); assert.match(r.json().message, /aucun doublon/);
  assert.equal(await nOrders(), n + 1, 'la commande Gestion existe déjà (étape ①)');
  assert.equal((await poolStudio.query('select statut from studio.commandes where id = $1', [c.id])).rows[0].statut, 'en_preparation');
  r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.infographie, body: { version: c.version, cle_operation: k } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(await nOrders(), n + 1, 'aucun doublon');
  const num = r.json().numero;
  assert.equal((await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders' and donnees->>'number' = $1`, [num])).rows[0].n, 1);
  // perte de la clé (nouveau poste, nouvelle clé) : A2 retrouve la commande par studio_commande_id → même numéro
  let d = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliB' } })).json();
  d = (await ajouter(d.id, d.version, P.polo.id, [{ couleur: 'Blanc', taille: 'S', qte: 2 }])).json();
  RCS._pannes.apresGestion = true;
  await appel('POST', `/api/studio/commandes/${d.id}/terminer`, { jeton: J.infographie, body: { version: d.version, cle_operation: cle('perdue') } });
  RCS._pannes.apresGestion = false;
  await poolStudio.query('delete from studio.operations where commande_id = $1', [d.id]);
  const n2 = await nOrders();
  r = await appel('POST', `/api/studio/commandes/${d.id}/terminer`, { jeton: J.infographie, body: { version: d.version, cle_operation: cle('nouvelle') } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(await nOrders(), n2, 'commande retrouvée par studio_commande_id : pas de doublon');
});

test('abandon : seulement jamais terminée ; ancienne route d’écriture → 410 ; catalogue 3D dans reglages3d', async () => {
  const c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA' } })).json();
  let r = await appel('POST', `/api/studio/commandes/${c.id}/abandonner`, { jeton: J.infographie, body: { version: c.version, motif: 'Sans suite' } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await poolStudio.query('select statut from studio.commandes where id = $1', [c.id])).rows[0].statut, 'abandonnee');
  r = await appel('POST', `/api/studio/commandes/${CMD.id}/abandonner`, { jeton: J.infographie, body: { version: CMD.version, motif: 'Sans suite' } });
  assert.equal(r.statusCode, 409);
  for (const [m, u] of [['POST', '/api/fiches'], ['POST', '/api/fiches/versions/1/proposer'], ['POST', '/api/commandes-a-completer/1/valider'], ['POST', '/api/commandes/x/dupliquer'], ['POST', '/api/fiches/versions/1/valider-modification']]) {
    r = await appel(m, u, { jeton: J.admin, body: {} });
    assert.equal(r.statusCode, 410, u); assert.equal(r.json().erreur, 'remplace_v2'); assert.match(r.json().message, /0\.20\.0/);
  }
  // catalogue 3D : lu et écrit dans la base Studio (reglages3d.catalogue), même version, audit dans noyau
  const g = (await appel('GET', '/api/infographie/catalogue', { jeton: J.admin })).json();
  assert.ok(g.catalogue.catalog.some((x) => x.id === 'polo_h'));
  const v = (await poolStudio.query('select version from reglages3d.catalogue where id = 1')).rows[0].version;
  assert.equal(g.version, v);
  r = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: v, catalogue: { catalog: [{ id: 'polo_h' }, { id: 'tee' }], shop: { articles: {} }, models: {} } } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().version, v + 1);
  r = await appel('PUT', '/api/infographie/catalogue', { jeton: J.admin, body: { version: v, catalogue: { catalog: [], shop: {}, models: {} } } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  assert.equal((await poolStudio.query('select jsonb_array_length(donnees->\'catalog\') n from reglages3d.catalogue')).rows[0].n, 2);
  assert.equal((await pool.query('select count(*)::int n from infographie.catalogue')).rows[0].n, 0, 'l’ancien schéma n’est plus écrit');
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'catalogue_modifie'`)).rows[0].n, 1);
});
