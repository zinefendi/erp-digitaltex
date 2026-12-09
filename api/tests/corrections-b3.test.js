'use strict';
// 0.21.0 (B3, cahier partie B points 2 à 8) — corrections relevées par le contrôle 0.20.0.
//  2. audit du Studio sans trou (studio.audit_attente dans la transaction Studio, recopie dans noyau.audit sans doublon)
//  3. plus aucune écriture dans fiches.* (OF d'une commande d'avant 0.20 reprise par la bascule)
//  4. PDF sans orphelins (fichier temporaire, renommé après validation, supprimé si annulation)
//  5. version obligatoire (valider-studio, retrait de ligne, archiver / désarchiver)
//  6. audit du changement d'en-tête d'une commande Studio
//  7. saison inactive jamais proposée par défaut
//  8. /api/studio/produits sans client_id → seulement les produits non réservés
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-b3-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));

const { pool, poolStudio, transaction } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const ST = require('../lib/studio');
const T = require('../lib/techniques');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {}; const U = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Corrections-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id, identifiant`, ['b3.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  U[cle] = r.rows[0];
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'b3.' + cle, mot_de_passe: 'Corrections-2026' } })).json().jeton;
}
const P = {};
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const cle = () => 'b3-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const n = async (db, sql, p = []) => (await db.query(sql, p)).rows[0].n;
async function produit(nom, code, taillant, prix, { collection, ...extra } = {}) {
  const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: nom, taillant, prix_source: 'manuel', prix_ht: prix, ...extra } });
  assert.equal(r.statusCode, 201, r.body);
  if (!collection) return r.json();
  const m = await appel('PUT', '/api/produits/' + r.json().id, { jeton: J.admin, body: { version: r.json().version, collection } });
  assert.equal(m.statusCode, 200, m.body); return m.json();
}
const ajouter = (id, version, produitId, detail, extra = {}) => appel('POST', `/api/studio/commandes/${id}/lignes`, { jeton: J.infographie, body: {
  version, produit_id: produitId, detail, config_studio: { article: 'x' }, vignette: VUE, vues: { vues: { Blanc: { front: VUE } }, marquages: {} }, ...extra } });
async function commandeTerminee(client = 'cliA') {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.commercial, body: { client_id: client } })).json();
  c = (await ajouter(c.id, c.version, P.polo.id, [{ couleur: 'Blanc', taille: 'M', qte: 3 }])).json();
  const t = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.commercial, body: { version: c.version, cle_operation: cle() } });
  assert.equal(t.statusCode, 200, t.body);
  return { studio: t.json().commande, commande_id: t.json().commande_id };
}
function fichiersSurDisque(dir = process.env.ERP_FICHIERS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? fichiersSurDisque(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1), ('clients', 'cliB', $2)`,
    [{ id: 'cliA', name: 'Hôtel Alpha' }, { id: 'cliB', name: 'Clinique Bêta' }]);
  P.polo = await produit('Polo piqué MC', 'P', ['S', 'M', 'L'], 30);
});
test.after(async () => { ST._pannes.recopie = false; await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ------------------------------------------------------------------ 2. audit sans trou
test('2. audit Studio : écrit dans la transaction Studio, recopié dans noyau.audit, aucun doublon ; rien si annulation', async () => {
  // opération normale : la ligne arrive dans noyau.audit (avec son identifiant unique), la table d'attente est vide
  let r = await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', bc_client: 'BC-1' } });
  assert.equal(r.statusCode, 201, r.body);
  const c = r.json();
  const a = (await pool.query(`select identifiant, entite, entite_id, details, cle_studio from noyau.audit where action = 'commande_studio_ouverte' and entite_id = $1`, [String(c.id)])).rows;
  assert.equal(a.length, 1); assert.ok(a[0].cle_studio, 'identifiant unique de la ligne Studio'); assert.equal(a[0].identifiant, 'b3.infographie');
  assert.equal(a[0].entite, 'commande_studio'); assert.equal(a[0].details.client, 'Hôtel Alpha');
  assert.equal(await n(poolStudio, 'select count(*)::int n from studio.audit_attente'), 0);

  // panne de la recopie : l'opération est validée, sa ligne d'audit attend dans la base Studio (pas de trou)
  ST._pannes.recopie = true;
  r = await ajouter(c.id, c.version, P.polo.id, [{ couleur: 'Blanc', taille: 'S', qte: 2 }]);
  ST._pannes.recopie = false;
  assert.equal(r.statusCode, 201, r.body);
  const attente = (await poolStudio.query(`select cle, action, identifiant, details from studio.audit_attente`)).rows;
  assert.deepEqual(attente.map((x) => x.action), ['commande_studio_ligne_ajoutee']);
  assert.equal(attente[0].identifiant, 'b3.infographie');
  assert.equal(await n(pool, `select count(*)::int n from noyau.audit where action = 'commande_studio_ligne_ajoutee'`), 0);
  // panne entre l'écriture Gestion et l'effacement Studio : la ligne est déjà dans noyau.audit → pas de doublon
  await pool.query(`insert into noyau.audit (action, entite, entite_id, cle_studio) values ('commande_studio_ligne_ajoutee', 'commande_studio', $1, $2)`, [String(c.id), attente[0].cle]);
  assert.equal(await ST.recopierAudit(), 1);
  assert.equal(await ST.recopierAudit(), 0);
  assert.equal(await n(pool, `select count(*)::int n from noyau.audit where cle_studio = $1`, [attente[0].cle]), 1, 'aucun doublon');
  assert.equal(await n(poolStudio, 'select count(*)::int n from studio.audit_attente'), 0);

  // transaction Studio annulée (conflit de version) : aucune ligne d'audit, ni en attente ni recopiée
  const avant = await n(pool, `select count(*)::int n from noyau.audit where entite = 'commande_studio'`);
  r = await ajouter(c.id, c.version - 5, P.polo.id, [{ couleur: 'Marine', taille: 'S', qte: 2 }]);
  assert.equal(r.json().erreur, 'conflit_version');
  assert.equal(await n(pool, `select count(*)::int n from noyau.audit where entite = 'commande_studio'`), avant);
  assert.equal(await n(poolStudio, 'select count(*)::int n from studio.audit_attente'), 0);
});

test('2. audit : lignes en attente recopiées au démarrage', async () => {
  await poolStudio.query(`insert into studio.audit_attente (action, entite, entite_id, details) values ('essai_demarrage', 'commande_studio', '0', '{"x":1}')`);
  const { demarrer } = require('../server');
  const a2 = construire({ logger: false });
  await demarrer({ app: a2, ecouter: false, sortie: false, intervalle: 60000 });
  await a2.close();
  assert.equal(await n(pool, `select count(*)::int n from noyau.audit where action = 'essai_demarrage' and cle_studio is not null`), 1);
  assert.equal(await n(poolStudio, 'select count(*)::int n from studio.audit_attente'), 0);
});

// ------------------------------------------------------------------ 6. en-tête audité
test('6. changement d’en-tête d’une commande Studio audité (avant / après)', async () => {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', bc_client: 'BC-avant', note: 'n1' } })).json();
  const r = await appel('PUT', `/api/studio/commandes/${c.id}`, { jeton: J.infographie, body: { version: c.version, bc_client: 'BC-après', livraison: '2026-12-24' } });
  assert.equal(r.statusCode, 200, r.body);
  const a = (await pool.query(`select avant, apres from noyau.audit where action = 'commande_studio_modifiee' and entite_id = $1`, [String(c.id)])).rows;
  assert.equal(a.length, 1);
  assert.equal(a[0].avant.bc_client, 'BC-avant'); assert.equal(a[0].apres.bc_client, 'BC-après'); assert.equal(a[0].apres.livraison, '2026-12-24');
  assert.ok(!('note' in a[0].apres), 'seuls les champs changés');
});

// ------------------------------------------------------------------ 5. version obligatoire
test('5. version obligatoire : valider-studio, retrait de ligne, archiver, désarchiver', async () => {
  // retrait de ligne
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA' } })).json();
  c = (await ajouter(c.id, c.version, P.polo.id, [{ couleur: 'Blanc', taille: 'S', qte: 2 }])).json();
  let r = await appel('DELETE', `/api/studio/commandes/${c.id}/lignes/${c.lignes[0].id}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'version_obligatoire');
  r = await appel('DELETE', `/api/studio/commandes/${c.id}/lignes/${c.lignes[0].id}?version=${c.version - 1}`, { jeton: J.infographie });
  assert.equal(r.json().erreur, 'conflit_version');
  r = await appel('DELETE', `/api/studio/commandes/${c.id}/lignes/${c.lignes[0].id}?version=${c.version}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body); c = r.json();
  // archiver / désarchiver
  r = await appel('POST', `/api/studio/commandes/${c.id}/archiver`, { jeton: J.infographie, body: { motif: 'essai' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'version_obligatoire');
  r = await appel('POST', `/api/studio/commandes/${c.id}/archiver`, { jeton: J.infographie, body: { motif: 'essai', version: c.version + 3 } });
  assert.equal(r.json().erreur, 'conflit_version');
  r = await appel('POST', `/api/studio/commandes/${c.id}/archiver`, { jeton: J.infographie, body: { motif: 'essai', version: c.version } });
  assert.equal(r.statusCode, 200, r.body);
  const v = r.json().version; assert.equal(v, c.version + 1, 'archiver change la version');
  r = await appel('POST', `/api/studio/commandes/${c.id}/desarchiver`, { jeton: J.infographie });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'version_obligatoire');
  r = await appel('POST', `/api/studio/commandes/${c.id}/desarchiver`, { jeton: J.infographie, body: { version: v } });
  assert.equal(r.statusCode, 200, r.body);
  // valider-studio
  const t = await commandeTerminee();
  const o = (await pool.query(`select donnees from commercial.documents where id = $1`, [t.commande_id])).rows[0].donnees;
  r = await appel('POST', `/api/commandes/${t.commande_id}/valider-studio`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'version_obligatoire'); assert.match(r.json().message, /version/i);
  r = await appel('POST', `/api/commandes/${t.commande_id}/valider-studio`, { jeton: J.commercial, body: { version: o.version } });
  assert.equal(r.statusCode, 200, r.body);
});

// ------------------------------------------------------------------ 7 et 8. produits proposés
test('7. saison inactive jamais proposée par défaut ; 8. sans client_id : produits non réservés seulement', async () => {
  await pool.query(`insert into parametres.saisons (code, libelle, active) values ('AH-2025', 'AH 2025', false), ('PE-2028', 'PE 2028', true)`);
  const vieux = await produit('Veste AH 2025', 'V', ['M'], 40, { collection: 'AH 2025' });
  const neuf = await produit('Gilet PE 2028', 'BLO', ['M'], 40, { collection: 'PE 2028' });
  const reserve = await produit('Chemise réservée', 'CH', ['M'], 20, { client_id: 'cliB' });
  let L = (await appel('GET', '/api/studio/produits?client_id=cliA', { jeton: J.infographie })).json();
  assert.equal(L.find((p) => p.id === vieux.id).saison_defaut, null, 'saison inactive non proposée');
  assert.equal(L.find((p) => p.id === neuf.id).saison_defaut.code, 'PE-2028');
  // ligne ajoutée sans saison : la saison inactive n'est pas reprise par défaut
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA' } })).json();
  c = (await ajouter(c.id, c.version, vieux.id, [{ couleur: 'Blanc', taille: 'M', qte: 1 }])).json();
  assert.equal(c.lignes[0].saison_code, '');
  // commande ouverte sur une saison devenue inactive : plus proposée aux nouvelles lignes
  const s = Number((await pool.query(`insert into parametres.saisons (code, active) values ('ETE-2026', true) returning id`)).rows[0].id);
  let c2 = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: 'cliA', saison_id: s } })).json();
  await pool.query('update parametres.saisons set active = false where id = $1', [s]);
  c2 = (await ajouter(c2.id, c2.version, neuf.id, [{ couleur: 'Blanc', taille: 'M', qte: 1 }])).json();
  assert.equal(c2.lignes[0].saison_code, 'PE-2028', 'saison active du produit, pas la saison inactive de la commande');
  // 8. sans client_id
  L = (await appel('GET', '/api/studio/produits', { jeton: J.infographie })).json();
  assert.ok(!L.some((p) => p.id === reserve.id), 'produit réservé non listé sans client');
  assert.ok(L.some((p) => p.id === P.polo.id));
  assert.ok((await appel('GET', '/api/studio/produits?client_id=cliB', { jeton: J.infographie })).json().some((p) => p.id === reserve.id));
});

// ------------------------------------------------------------------ 4. PDF sans orphelins
test('4. PDF : aucun fichier laissé sur disque si la transaction est annulée ; fichiers à leur place après validation', async () => {
  const faux = { utilisateur: { id: U.commercial.id, identifiant: U.commercial.identifiant }, headers: {}, ip: '127.0.0.1' };
  const lignes = [{ produit_id: P.polo.id, reference: P.polo.reference, designation: 'Polo', couleur: '', detail: [{ couleur: 'Blanc', taille: 'S', qte: 2 }], pu: 30,
    composition: { config: {}, vues: { Blanc: { front: VUE } }, marquages: {}, couleurs: [{ nom: 'Blanc' }] } }];
  const avant = fichiersSurDisque().length;
  await assert.rejects(transaction(async (c) => {
    const r = await T.enregistrerCommandeStudio(c, faux, { studio_commande_id: 7001, client_id: 'cliA', lignes, voitPrix: true });
    assert.ok(r.documents.ff_commande);
    throw new Error('annulation volontaire');
  }), /annulation volontaire/);
  assert.equal(fichiersSurDisque().length, avant, 'aucun PDF orphelin (ni définitif ni temporaire)');
  const r = await transaction((c) => T.enregistrerCommandeStudio(c, faux, { studio_commande_id: 7002, client_id: 'cliA', lignes, voitPrix: true }));
  const chemins = (await pool.query(`select chemin from commercial.fichiers where cible_id = $1 or cible_id like 'T%'`, [r.commande_id])).rows.map((x) => x.chemin);
  assert.ok(chemins.length >= 3);
  for (const ch of chemins) assert.ok(fs.existsSync(path.join(process.env.ERP_FICHIERS_DIR, ch)), ch);
  assert.ok(!fichiersSurDisque().some((f) => /\.tmp/.test(f)), 'aucun temporaire restant');
});

// ------------------------------------------------------------------ 3. plus d'écriture dans fiches.*
test('3. OF d’une commande d’avant 0.20 (reprise par la bascule) : lancé sans aucune écriture dans fiches.*', async () => {
  const p = await produit('Polo ancien', 'PO', ['S', 'M'], 25);
  const f = Number((await pool.query(`insert into fiches.fiches (produit_id, reference, client_id, client_nom, designation, version_courante) values ($1, $2, 'cliA', 'Hôtel Alpha', 'Polo ancien', 1) returning id`, [p.id, p.reference])).rows[0].id);
  const v = Number((await pool.query(`insert into fiches.versions (fiche_id, numero, statut, config_studio, valide_par_nom, valide_le) values ($1, 1, 'validee', '{"article":"polo"}', 'Ancien commercial', now()) returning id`, [f])).rows[0].id);
  const cid = 'cmd-ancienne';
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('orders', $1, $2)`, [cid, { id: cid, number: 'CMD-2026-0099', status: 'en_cours', client: { id: 'cliA', name: 'Hôtel Alpha' },
    lines: [{ id: 'l1', article: p.reference, color: 'Blanc', size: 'M', qty: 4, pu: 30, fiche_version_id: v }] }]);
  const b = Number((await pool.query(`insert into fiches.brouillons (client_id, client_nom, statut, lignes, commande_id, commande_numero) values ('cliA', 'Hôtel Alpha', 'validee', $1, $2, 'CMD-2026-0099') returning id`,
    [JSON.stringify([{ fiche_id: f, fiche_version_id: v, produit_id: p.id, reference: p.reference, detail: [{ couleur: 'Blanc', taille: 'M', qte: 4 }], pu: 30 }]), cid])).rows[0].id);
  await pool.query(`update fiches.versions set brouillon_id = $2 where id = $1`, [v, b]);
  await pool.query(`insert into fiches.lignes_vues (brouillon_id, fiche_id, donnees) values ($1, $2, $3)`, [b, f, { vues: { Blanc: { front: VUE } }, couleurs: [{ nom: 'Blanc' }] }]);
  await require('../lib/bascule-v2').basculer({ info: () => {} });
  const tissu = (await appel('POST', '/api/registres/articles_mp', { jeton: J.admin, body: { code: 'TXA', designation: 'Piqué', famille: 'Tissu', unite: 'm', prix_achat: 5, fibres: [{ fibre: 'coton', pct: 100 }] } })).json().id;
  await appel('POST', '/api/stocks/mp/receptions', { jeton: J.admin, body: { fournisseur: 'F', lignes: [{ article_id: tissu, qte: 100, n_lot: 'L1', bain: 'B', rouleau: 'R1', cout_unitaire: 5 }] } });
  await appel('POST', '/api/pf/boms', { jeton: J.admin, body: { produit_id: p.id, lignes: [{ article_id: tissu, qte_base: 1 }] } });
  await appel('POST', '/api/pf/gammes', { jeton: J.admin, body: { produit_id: p.id, operations: [{ operation: 'Assemblage', temps_min: 10 }] } });
  const empreinte = async () => (await pool.query(`select (select count(*) from fiches.documents) docs, (select string_agg(id || ':' || statut, ',' order by id) from fiches.versions) versions,
    (select count(*) from fiches.fiches) fiches`)).rows[0];
  const e0 = await empreinte();
  const r = await appel('POST', `/api/prod/commandes/${cid}/lancer-of`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().lances.length, 1, JSON.stringify(r.json()));
  const of = r.json().lances[0];
  assert.deepEqual(await empreinte(), e0, 'fiches.* inchangé (lecture seule)');
  const o = (await pool.query('select fiche_version_id, technique_version_id from prod.of where id = $1', [of.id])).rows[0];
  assert.equal(Number(o.fiche_version_id), v, 'OF relié (lecture) à la fiche d’origine'); assert.equal(o.technique_version_id, null);
  const d = (await pool.query(`select type, of_numero, commande_id, origine, version_id from techniques.documents where of_id = $1`, [of.id])).rows;
  assert.equal(d.length, 1); assert.equal(d[0].type, 'FF'); assert.equal(d[0].of_numero, of.numero); assert.equal(d[0].commande_id, cid); assert.equal(d[0].version_id, null);
  const pdf = await appel('GET', `/api/prod/of/${of.id}/fiche.pdf`, { jeton: J.atelier });
  assert.equal(pdf.statusCode, 200); assert.equal(pdf.rawPayload.slice(0, 5).toString(), '%PDF-');
  assert.equal((await appel('GET', '/api/visuels?of=' + of.id, { jeton: J.atelier })).json().visuels.length, 1);
});
