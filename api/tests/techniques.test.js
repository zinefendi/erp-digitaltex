'use strict';
// 0.20.0 — fiches techniques de commande (base Gestion) : enregistrerCommandeStudio (création numérotée, 2ᵉ appel = même
// numéro + version 2, FC/FF indexées, FF sans prix), valider-studio (droits, statut, vente à perte, en_cours), BL/facture/OF
// refusés en attente d'accord, OF lié à la version technique validée.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-tech-'));
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');

const { pool, transaction } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const T = require('../lib/techniques');
const { construire } = require('../server');
const { PDFDocument } = require('pdf-lib');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {}; const U = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Techniques-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id, identifiant`, ['t.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  U[cle] = r.rows[0];
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 't.' + cle, mot_de_passe: 'Techniques-2026' } })).json().jeton;
}
const P = {}; let SAISON;
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const faux = (cle) => ({ utilisateur: { id: U[cle].id, identifiant: U[cle].identifiant }, headers: {}, ip: '127.0.0.1' });
const ligne = (p, detail, extra = {}) => ({ produit_id: p.id, reference: p.reference, designation: p.designation, couleur: '', detail, pu: 30, remise: 0,
  composition: { config: { layers: [] }, vues: { Blanc: { front: VUE }, Marine: { front: VUE } }, marquages: { front: { mode: 'print' } }, couleurs: [{ nom: 'Blanc', hex: '#fff' }, { nom: 'Marine', hex: '#123' }], vignette: VUE, commentaire: '' },
  studio_version_id: 1, modele_id: 'polo', ...extra });
const enregistrer = (args, cle = 'commercial') => transaction((c) => T.enregistrerCommandeStudio(c, faux(cle), { client_id: 'cliA', saison_id: SAISON, bc_client: 'BC-7', livraison: '2026-12-20', note: 'n', voitPrix: true, ...args }));
const order = async (id) => (await pool.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [id])).rows[0].donnees;

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1)`, [{ id: 'cliA', name: 'Hôtel Alpha' }]);
  SAISON = Number((await pool.query(`insert into parametres.saisons (code, libelle) values ('PE-2027', 'PE 2027') returning id`)).rows[0].id);
  for (const [k, code, t, prix] of [['polo', 'P', ['S', 'M', 'L'], 30], ['ts', 'TS', ['M', 'L'], 18]]) {
    const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: 'Produit ' + k, taillant: t, prix_source: 'manuel', prix_ht: prix, collection: undefined } });
    assert.equal(r.statusCode, 201, r.body); P[k] = r.json();
  }
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

let R1;
test('contrôles : client, produit, quantités, taille du taillant, prix', async () => {
  const L = [ligne(P.polo, [{ couleur: 'Blanc', taille: 'S', qte: 2 }])];
  await assert.rejects(enregistrer({ studio_commande_id: 900, client_id: 'inconnu', lignes: L }), (e) => e.code === 'client_inconnu');
  await assert.rejects(enregistrer({ studio_commande_id: 900, lignes: [] }), (e) => e.code === 'vide');
  await assert.rejects(enregistrer({ studio_commande_id: 900, lignes: [{ ...L[0], produit_id: 999999 }] }), (e) => e.code === 'produit_introuvable');
  await assert.rejects(enregistrer({ studio_commande_id: 900, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 'S', qte: 0 }])] }), (e) => e.code === 'quantites_manquantes');
  await assert.rejects(enregistrer({ studio_commande_id: 900, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 'XXL', qte: 1 }])] }), (e) => e.code === 'taille_inconnue');
  // 0.21.17 : un prix de ligne à 0 ne bloque plus (le prix du produit fait foi) — le refus ne vise que le produit sans prix
  await pool.query('update pf.produits set prix_ht = 0 where id = $1', [P.polo.id]);
  await assert.rejects(enregistrer({ studio_commande_id: 900, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 'S', qte: 1 }], { pu: 0 })] }), (e) => e.code === 'prix_manquant');
  await pool.query('update pf.produits set prix_ht = 30 where id = $1', [P.polo.id]);
  assert.equal((await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders'`)).rows[0].n, 0, 'rien de créé');
});

test('création : numéro CMD, attente_accord, une fiche par (produit, couleur), FF par fiche + FF/FC commande, FF sans prix', async () => {
  R1 = await enregistrer({ studio_commande_id: 41, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 's', qte: 10 }, { couleur: 'Marine', taille: 'M', qte: 5 }]), ligne(P.ts, [{ couleur: 'Blanc', taille: 'L', qte: 3 }], { pu: 18 })] });
  assert.match(R1.numero, /^CMD-\d{4}-\d{4}$/); assert.equal(R1.status, 'attente_accord');
  assert.equal(R1.fiches.length, 3, 'polo Blanc, polo Marine, t-shirt Blanc');
  assert.ok(R1.documents.ff_commande && R1.documents.fc_commande);
  const o = await order(R1.commande_id);
  assert.equal(o.status, 'attente_accord'); assert.equal(o.src, 'studio'); assert.deepEqual(o.origine, { type: 'studio', id: 41 }); assert.equal(o.studio_commande_id, 41);
  assert.deepEqual(o.saison, { id: SAISON, code: 'PE-2027' }); assert.equal(o.lines.length, 3); assert.equal(o.clientPO, 'BC-7');
  assert.equal(o.lines.find((l) => l.color === 'Blanc' && l.article === P.polo.reference).size, 'S', 'taille normalisée sur le taillant');
  // prix TTC en local (TVA 19 % + FODEC du paramétrage)
  const fod = Number((await pool.query("select coalesce(parametres.taux_a('fodec', current_date), 0) v")).rows[0].v);
  assert.equal(o.lines[0].pu, 30, '0.21.15 : le prix H.T. saisi dans le Studio est repris tel quel (plus de conversion T.T.C.)');
  const v = (await pool.query(`select v.numero, v.statut, v.pu, v.quantites, v.pdf_ff_id, v.pdf_fc_id, f.saison_code from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1 order by f.ligne, f.couleur`, [R1.commande_id])).rows;
  assert.equal(v.length, 3); assert.ok(v.every((x) => x.numero === 1 && x.statut === 'attente_accord' && x.pdf_ff_id && x.pdf_fc_id && x.saison_code === 'PE-2027'));
  const d = (await pool.query(`select type, count(*)::int n from techniques.documents where commande_id = $1 group by type order by type`, [R1.commande_id])).rows;
  assert.deepEqual(d, [{ type: 'FC', n: 3 }, { type: 'FF', n: 6 }]);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'commande_studio_enregistree'`)).rows[0].n, 1);
  // FF : la donnée passée au générateur ne contient aucun prix
  const FU = require('../lib/fiches-uniques');
  const items = (await pool.query(`select v.id version_id, v.numero, v.quantites detail, v.pu, v.remise, v.composition, f.id fiche_id, f.produit_id, f.reference, f.couleur from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1`, [R1.commande_id])).rows;
  const LFF = await FU.lignesTechniques(pool, items, { prix: false });
  assert.ok(LFF.every((l) => !('pu_net' in l) && !('pu' in l)));
  // sans le droit prix : pas de FC renvoyée
  const r = await enregistrer({ studio_commande_id: 42, lignes: [ligne(P.ts, [{ couleur: 'Noir', taille: 'M', qte: 1 }], { pu: 18 })], voitPrix: false }, 'infographie');
  assert.ok(r.documents.ff_commande); assert.ok(!('fc_commande' in r.documents));
});

test('2ᵉ appel (même commande Studio) : même numéro, version 2, anciennes versions archivées', async () => {
  const R2 = await enregistrer({ studio_commande_id: 41, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 'M', qte: 12 }])] });
  assert.equal(R2.numero, R1.numero); assert.equal(R2.commande_id, R1.commande_id);
  const v = (await pool.query(`select v.numero, v.statut, f.couleur, f.produit_id from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1 order by v.id`, [R1.commande_id])).rows;
  assert.equal(v.filter((x) => x.statut === 'attente_accord').length, 1);
  assert.deepEqual(v.filter((x) => x.statut === 'attente_accord').map((x) => x.numero), [2]);
  assert.equal(v.filter((x) => x.statut === 'archivee').length, 3);
  const o = await order(R1.commande_id); assert.equal(o.lines.length, 1); assert.equal(o.lines[0].qty, 12);
  assert.equal((await pool.query(`select count(*)::int n from commercial.documents where collection = 'orders' and donnees->>'number' = $1`, [R1.numero])).rows[0].n, 1);
  // version figée côté base : une version validée ne change plus (trigger), mais reste lisible
  await assert.rejects(pool.query(`update techniques.versions set statut = 'validee' where id = (select min(id) from techniques.versions); update techniques.versions set pu = 1 where id = (select min(id) from techniques.versions)`), /figée/);
});

test('fiches.pdf de la commande : FF pour l’atelier, FC refusée sans prix', async () => {
  const ff = await appel('GET', `/api/commandes/${R1.commande_id}/fiches.pdf?type=FF`, { jeton: J.atelier });
  assert.equal(ff.statusCode, 200); assert.equal(ff.headers['content-type'], 'application/pdf');
  assert.equal((await PDFDocument.load(ff.rawPayload)).getPageCount(), 1);
  assert.equal((await appel('GET', `/api/commandes/${R1.commande_id}/fiches.pdf?type=FC`, { jeton: J.atelier })).statusCode, 403);
  assert.equal((await appel('GET', `/api/commandes/${R1.commande_id}/fiches.pdf?type=FC`, { jeton: J.infographie })).statusCode, 403);
  assert.equal((await appel('GET', `/api/commandes/${R1.commande_id}/fiches.pdf?type=FC`, { jeton: J.commercial })).statusCode, 200);
  assert.equal((await appel('GET', `/api/commandes/inconnue/fiches.pdf`, { jeton: J.commercial })).statusCode, 404);
});

test('attente_accord : BL, facture, OF et sortie par le PUT générique refusés', async () => {
  const o = await order(R1.commande_id);
  let r = await appel('PUT', '/api/commercial/bls', { jeton: J.commercial, body: { number: 'BL-2026-0001', date: '2026-10-28', orderId: o.id, orderNumber: o.number, client: o.client, status: 'livre',
    lines: [{ lineId: o.lines[0].id, designation: 'x', size: 'M', qty: 1 }] } });
  assert.equal(r.statusCode, 409, r.body); assert.equal(r.json().erreur, 'attente_accord');
  r = await appel('PUT', '/api/commercial/invoices', { jeton: J.commercial, body: { number: 'FAC-2026-0001', date: '2026-10-28', orderId: o.id, orderIds: [o.id], client: o.client, status: 'emise',
    lines: [{ orderId: o.id, designation: 'x', qty: 1, pu: 10 }] } });
  assert.equal(r.statusCode, 409, r.body); assert.equal(r.json().erreur, 'attente_accord');
  r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { ...o, status: 'en_cours' } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'attente_accord');
  r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { ...o, lines: o.lines.map((l) => ({ ...l, qty: 99 })) } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'attente_accord', 'quantités modifiées seulement dans le Studio');
  r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { ...o, note: 'remarque' } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().studio_commande_id, 41);
  r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { id: 'nouvelle', number: 'CMD-2026-9999', client: o.client, status: 'attente_accord', lines: [] } });
  assert.equal(r.statusCode, 409, 'pas de création directe en attente_accord');
  r = await appel('POST', `/api/prod/commandes/${o.id}/lancer-of`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'attente_accord');
  r = await appel('POST', '/api/prod/of', { jeton: J.admin, body: { commande_id: o.id, produit_id: P.polo.id, tailles_couleurs: [{ taille: 'M', couleur: 'Blanc', qte: 1 }] } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'attente_accord');
});

test('valider-studio : 403 sans prix, conflit de version, vente à perte confirmée, passage en_cours, FF tamponnée, 409 hors attente_accord', async () => {
  let o = await order(R1.commande_id);
  assert.equal((await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.infographie, body: {} })).statusCode, 403);
  assert.equal((await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.atelier, body: {} })).statusCode, 403);
  let r = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.commercial, body: { version: o.version - 1 } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'conflit_version');
  // PRI du polo au-dessus du prix de vente → vente à perte
  await pool.query('update pf.produits set pri = 100 where id = $1', [P.polo.id]);
  r = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.commercial, body: { version: o.version } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'vente_a_perte'); assert.equal(r.json().lignes[0].ref, P.polo.reference);
  r = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.commercial, body: { version: o.version, confirmer_perte: true } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().commande.status, 'en_cours'); assert.equal(r.json().of_a_lancer, true);
  await pool.query('update pf.produits set pri = 0 where id = $1', [P.polo.id]);
  o = await order(R1.commande_id);
  assert.equal(o.status, 'en_cours'); assert.equal(o.validation.par, 'Compte commercial');
  const v = (await pool.query(`select v.statut, v.valide_par_nom, v.pdf_ff_id from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1 and v.statut <> 'archivee'`, [o.id])).rows;
  assert.equal(v.length, 1); assert.equal(v[0].statut, 'validee'); assert.equal(v[0].valide_par_nom, 'Compte commercial');
  const doc = (await pool.query(`select origine from techniques.documents where version_id is not null and fichier_id = $1`, [v[0].pdf_ff_id])).rows;
  assert.deepEqual(doc.map((x) => x.origine), ['validation_fiche']);
  assert.ok((await pool.query(`select 1 from techniques.documents where commande_id = $1 and origine = 'validation' and type = 'FF'`, [o.id])).rowCount);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'vente_a_perte_confirmee' and entite_id = $1`, [o.id])).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int n from noyau.audit where action = 'commande_validee' and entite_id = $1`, [o.id])).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int n from prod.of where commande_id = $1`, [o.id])).rows[0].n, 0, '12.6 : aucun OF à la validation');
  r = await appel('POST', `/api/commandes/${o.id}/valider-studio`, { jeton: J.commercial, body: { version: o.version } });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'pas_en_attente');
});

test('OF accepté après validation : technique_version_id = version validée, passée en_production ; FF de l’OF sans prix', async () => {
  const o = await order(R1.commande_id);
  const r = await appel('POST', '/api/prod/of', { jeton: J.admin, body: { commande_id: o.id, produit_id: P.polo.id, tailles_couleurs: [{ taille: 'M', couleur: 'Blanc', qte: 12 }] } });
  assert.equal(r.statusCode, 201, r.body);
  const of = (await pool.query('select technique_version_id, fiche_version_id from prod.of where id = $1', [r.json().id])).rows[0];
  const v = (await pool.query(`select v.id, v.statut from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1 and v.statut <> 'archivee'`, [o.id])).rows[0];
  assert.equal(Number(of.technique_version_id), Number(v.id)); assert.equal(of.fiche_version_id, null); assert.equal(v.statut, 'en_production');
  const pdf = await appel('GET', `/api/prod/of/${r.json().id}/fiche.pdf`, { jeton: J.atelier });
  assert.equal(pdf.statusCode, 200); assert.equal((await PDFDocument.load(pdf.rawPayload)).getPageCount(), 1);
  // commande engagée (OF) : le Studio ne peut plus la remettre en attente
  await assert.rejects(enregistrer({ studio_commande_id: 41, lignes: [ligne(P.polo, [{ couleur: 'Blanc', taille: 'M', qte: 1 }])] }), (e) => e.code === 'commande_engagee' && e.statusCode === 409);
});

test('commande validée sans BL/facture/OF : le Studio la remet en attente_accord (même numéro, nouvelle version)', async () => {
  const r = await enregistrer({ studio_commande_id: 50, lignes: [ligne(P.ts, [{ couleur: 'Gris', taille: 'M', qte: 2 }], { pu: 18 })] });
  assert.equal((await appel('POST', `/api/commandes/${r.commande_id}/valider-studio`, { jeton: J.commercial, body: { version: (await order(r.commande_id)).version } })).statusCode, 200);
  const r2 = await enregistrer({ studio_commande_id: 50, lignes: [ligne(P.ts, [{ couleur: 'Gris', taille: 'L', qte: 4 }], { pu: 18 })] });
  assert.equal(r2.numero, r.numero); assert.equal(r2.status, 'attente_accord');
  assert.equal((await order(r.commande_id)).status, 'attente_accord');
  const v = (await pool.query(`select v.numero, v.statut from techniques.versions v join techniques.fiches f on f.id = v.fiche_id where f.commande_id = $1 order by v.numero`, [r.commande_id])).rows;
  assert.deepEqual(v, [{ numero: 1, statut: 'archivee' }, { numero: 2, statut: 'attente_accord' }]);
});
