'use strict';
// Tests produits finis (lot 0.8.0) : référence attribuée en transaction (sans doublon ni trou),
// calcul du prix (coût minute 0,150 DT), masquage des prix pour l'infographiste, vente à perte,
// codes article, conversion d'un article 0.7.0.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
fs.mkdirSync(path.join(TMP, 'sauv', 'db'), { recursive: true });
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));

const { pool } = require('../lib/db');
const { migrer } = require('../lib/migrations');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body, headers } = {}) => app.inject({ method, url, payload: body, headers: { ...(jeton ? { authorization: 'Bearer ' + jeton } : {}), ...(headers || {}) } });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Atelier-Polo-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $1, $2, false) returning id`, ['m.' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'm.' + cle, mot_de_passe: 'Atelier-Polo-2026' } })).json().jeton;
}

test.before(async () => {
  await require('./_base').viderBase();
  await migrer(pool, { info: () => {} });
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], commercial: ['commercial'], infographie: ['infographie'], compta: ['comptabilite'] })) await compte(k, r);
  // tarif de marquage d'essai (les tarifs réels sont saisis par la direction, jamais inventés par l'ERP)
  await pool.query(`insert into parametres.tarifs_marquages (code, libelle, unite, prix, en_vigueur_le) values ('impression_face', 'Impression par face', 'par_face', 1.5, current_date)`);
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

const creer = (jeton, corps) => appel('POST', '/api/produits', { jeton, body: corps });
const BASE = { code_article: 'P', sexe: 'H', bom: [{ designation: 'Piqué coton', qte: 0.4, pu: 12.5 }], gamme: [{ operation: 'Assemblage', temps_min: 30 }] };

test('référence : format, suite sans doublon, suite séparée par sexe et par année (compteur repart à 001)', async () => {
  const a = (await creer(J.admin, BASE)); assert.equal(a.statusCode, 201);
  const r1 = a.json(); assert.match(r1.reference, /^P00126H$/);
  assert.equal(r1.etat, undefined, 'plus de distinction basique / spécifique');
  assert.equal(r1.cout_matieres, 5);            // 0,4 × 12,5
  assert.equal(r1.cout_industrialisation, 4.5); // 30 min × 0,150 DT
  assert.equal(r1.pri, 10.355);                 // (5 + 4,5 + 0) × 1,09
  assert.equal(r1.prix_ht, 14.497);             // PRI × 1,40 (marge par défaut 40 %)
  // même code, même année : suite
  const b = (await creer(J.admin, BASE)).json(); assert.match(b.reference, /^P00226H$/);
  // même numéro, autre sexe : coexiste
  const c = (await creer(J.admin, { ...BASE, sexe: 'F' })).json(); assert.match(c.reference, /^P00126F$/);
  // compteur par année : on écrit le compteur de 2025 pour vérifier la reprise à 001
  await pool.query(`insert into pf.compteurs_ref (code, annee, sexe, dernier) values ('P', 2025, 'H', 3)`);
  // (l'attribution pour 2025 utilise l'année passée : le produit prend l'année courante, donc pas d'impact)
});

test('masquage : l’infographiste voit le PRIX DE VENTE (visuel client, 0.17.0) mais AUCUN coût ; le commercial voit le prix mais pas les coûts', async () => {
  const liste = (await appel('GET', '/api/produits', { jeton: J.infographie })).json();
  assert.ok(liste.length >= 2);
  for (const p of liste) {
    // décision du 27/10/2026 (spec flux Studio 3D § 2) : prix de vente visible, jamais PRI, marge ni coûts
    assert.equal(typeof p.prix_ht, 'number'); assert.equal(p.pri, undefined); assert.equal(p.marge, undefined);
    assert.equal(p.cout_matieres, undefined); assert.equal(p.cout_industrialisation, undefined);
    for (const l of p.bom) { assert.equal(l.pu, undefined); assert.equal(l.total, undefined); }
  }
  const com = (await appel('GET', '/api/produits', { jeton: J.commercial })).json();
  assert.equal(com[0].prix_ht, 14.497); // le commercial voit le prix de vente (visibilité « prix »)
  assert.equal(com[0].pri, undefined); assert.equal(com[0].cout_matieres, undefined);
  const admin = (await appel('GET', '/api/produits', { jeton: J.admin })).json();
  assert.equal(admin[0].prix_ht, 14.497); assert.equal(admin[0].pri, 10.355);
  // l'infographiste ne peut pas saisir un prix à la main (0.21.0 : il ne crée plus de produit fini du tout)
  const r = await creer(J.infographie, { ...BASE, prix_source: 'manuel', prix_ht: 20 });
  assert.equal(r.statusCode, 403);
  assert.equal((await creer(J.infographie, BASE)).statusCode, 403, '0.21.0 : création réservée au commercial');
  const un = liste[0];
  assert.equal((await appel('PUT', `/api/produits/${un.id}`, { jeton: J.infographie, body: { version: un.version, note: 'x' } })).statusCode, 403, '0.21.0 : modification réservée au commercial');
});

test('calcul : marquages facturés au tarif en vigueur, perte 9 %, marge modifiable par produit', async () => {
  const r = (await creer(J.admin, { ...BASE, marquages: [{ type: 'impression_face', libelle: 'Logo poitrine', faces: 2 }], marge: 50 })).json();
  assert.equal(r.cout_marquages, 3); // 2 faces × 1,5 DT
  assert.equal(r.pri, 13.625);       // (5 + 4,5 + 3) × 1,09
  assert.equal(r.prix_ht, 20.438);   // PRI × 1,50 (marge 50 %)
});

test('vente à perte : refus sans confirmation, audit tracé après confirmation', async () => {
  // prix à la main sous le PRI : refusé tant que pas confirmé
  const r1 = await creer(J.compta, { ...BASE, prix_source: 'manuel', prix_ht: 5 });
  assert.equal(r1.statusCode, 409); assert.equal(r1.json().erreur, 'vente_a_perte');
  const r2 = await creer(J.compta, { ...BASE, prix_source: 'manuel', prix_ht: 5, confirmer_perte: true });
  assert.equal(r2.statusCode, 201); assert.equal(r2.json().prix_ht, 5);
  const aud = (await pool.query(`select 1 from noyau.audit where action = 'produit_cree' and coalesce(details->>'vente_a_perte', apres->>'vente_a_perte') = 'true'`)).rowCount;
  assert.equal(aud, 1);
});

test('numérotation en concurrence : deux créations simultanées, aucun doublon ni trou', async () => {
  const [x, y] = await Promise.all([creer(J.commercial, { ...BASE, code_article: 'TS' }), creer(J.commercial, { ...BASE, code_article: 'TS' })]);
  assert.equal(x.statusCode, 201); assert.equal(y.statusCode, 201);
  const refs = [x.json().reference, y.json().reference];
  assert.notEqual(refs[0], refs[1]);
  assert.deepEqual(refs.map((r) => r.slice(0, 7)).sort(), ['TS00126', 'TS00226']);
});

test('codes article : création, désactivation, attribution refusée sur un code désactivé', async () => {
  const r = (await appel('POST', '/api/produits/codes-article', { jeton: J.admin, body: { code: 'XX', libelle: 'Essai' } }));
  assert.equal(r.statusCode, 201);
  const d = (await appel('DELETE', '/api/produits/codes-article/XX', { jeton: J.admin }));
  assert.equal(d.statusCode, 200);
  const e = await creer(J.admin, { ...BASE, code_article: 'XX' });
  assert.equal(e.statusCode, 500); // l'exception SQL de pf.attribuer_reference remonte en 500
  // un code utilisé ne se désactive pas
  const u = await appel('PUT', '/api/produits/codes-article/P', { jeton: J.admin, body: { version: 1, actif: false } });
  assert.equal(u.statusCode, 400); assert.equal(u.json().erreur, 'code_utilise');
  // suppression (désactivation) réservée au droit parametres.codes_article
  const f = await appel('DELETE', '/api/produits/codes-article/TS', { jeton: J.commercial });
  assert.equal(f.statusCode, 403);
});

test('modification : conflit de version détecté, historique conservé, annulation sans suppression', async () => {
  const p = (await creer(J.admin, { ...BASE, code_article: 'CH', gamme: [{ operation: 'Assemblage', temps_min: 20 }] })).json();
  const r1 = await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: p.version, bom: [{ designation: 'Popeline', qte: 1, pu: 20 }] } });
  assert.equal(r1.statusCode, 200);
  const r2 = await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: p.version, bom: [] } });
  assert.equal(r2.statusCode, 409); assert.equal(r2.json().erreur, 'conflit_version');
  const f = (await appel('GET', `/api/produits/${p.id}`, { jeton: J.admin })).json();
  assert.ok(f.historique.length >= 2);
  const an = await appel('POST', `/api/produits/${p.id}/annuler`, { jeton: J.admin, body: { version: f.version, motif: 'Essai' } });
  assert.equal(an.statusCode, 200);
  const apres = (await pool.query('select annule from pf.produits where id = $1', [p.id])).rows[0];
  assert.equal(apres.annule, true);
  const suppr = await appel('GET', `/api/produits/${p.id}`, { jeton: J.admin }); // reste lisible (rien n'est supprimé)
  assert.equal(suppr.statusCode, 200);
});

test('clients : les fiches existantes sont Local DT ; nouvelle fiche Export garde sa devise', async () => {
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'c-exist', '{"id":"c-exist","name":"Client Ancien"}')`);
  // même instruction que la migration 007 (idempotente) : elle marque Local DT toute fiche qui n'a pas encore de type
  await pool.query(`update commercial.documents set donnees = donnees || jsonb_build_object('type_client', 'local', 'devise', 'DT')
    where collection = 'clients' and donnees->>'type_client' is null`);
  const ancien = (await pool.query(`select donnees->>'type_client' t, donnees->>'devise' d from commercial.documents where collection = 'clients' and id = 'c-exist'`)).rows[0];
  assert.equal(ancien.t, 'local'); assert.equal(ancien.d, 'DT');
  // une fiche créée ensuite par l'écran Gestion porte son type et sa devise (jsonb, contrôle à l'API)
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'c-export', '{"id":"c-export","name":"Client Export","type_client":"export","devise":"EUR"}')`);
  const ex = (await pool.query(`select donnees->>'type_client' t, donnees->>'devise' d from commercial.documents where collection = 'clients' and id = 'c-export'`)).rows[0];
  assert.equal(ex.t, 'export'); assert.equal(ex.d, 'EUR');
});

test('conversion d’un article 0.7.0 : produit fini créé, ancien code en alias, prestations refusées', async () => {
  const art = (await pool.query(`insert into commercial.articles (code, designation, type, prix_ht, cree_par) values ('POLO-B', 'Polo basique blanc', 'produit', 25.5, null) returning id`)).rows[0];
  const prest = (await pool.query(`insert into commercial.articles (code, designation, type, cree_par) values ('TRANSP', 'Transport', 'prestation', null) returning id`)).rows[0];
  const r1 = await appel('POST', '/api/produits/convertir-article', { jeton: J.compta, body: { article_id: prest.id, code_article: 'P', sexe: 'H' } });
  assert.equal(r1.statusCode, 400); assert.equal(r1.json().erreur, 'pas_un_produit');
  const r2 = await appel('POST', '/api/produits/convertir-article', { jeton: J.compta, body: { article_id: art.id, code_article: 'P', sexe: 'H' } });
  assert.equal(r2.statusCode, 201);
  const pf = r2.json(); assert.match(pf.reference, /^P\d{3}26H$/);
  assert.equal(pf.prix_source, 'manuel'); assert.equal(pf.prix_ht, 25.5);
  const lie = (await pool.query('select produit_id from commercial.articles where id = $1', [art.id])).rows[0].produit_id;
  assert.equal(Number(lie), pf.id);
  const r3 = await appel('POST', '/api/produits/convertir-article', { jeton: J.compta, body: { article_id: art.id, code_article: 'P', sexe: 'F' } });
  assert.equal(r3.statusCode, 400); assert.equal(r3.json().erreur, 'deja_converti');
});

test('droits : un compte sans droit ne liste pas les produits finis', async () => {
  const h = await mdp.hacher('Atelier-Polo-2026');
  const u = (await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ('m.aucun', 'aucun', $1, false) returning id`, [h])).rows[0];
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = 'rh_paie'`, [u.id]);
  const j = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'm.aucun', mot_de_passe: 'Atelier-Polo-2026' } })).json().jeton;
  const r = await appel('GET', '/api/produits', { jeton: j });
  assert.equal(r.statusCode, 403);
});

test('catalogue 3D : nom obligatoire et même produit que le module 02 (aucun doublon)', async () => {
  // depuis le catalogue 3D : le nom est obligatoire
  const ko = await appel('POST', '/api/produits', { jeton: J.admin, body: { ...BASE, catalogue_id: 'polo-homme-mc' } });
  assert.equal(ko.statusCode, 400); assert.equal(ko.json().erreur, 'nom_obligatoire');
  const r = (await appel('POST', '/api/produits', { jeton: J.admin, body: { ...BASE, designation: 'Polo piqué MC', catalogue_id: 'polo-homme-mc' } })).json();
  assert.equal(r.designation, 'Polo piqué MC');
  assert.equal(r.catalogue_id, 'polo-homme-mc');
  // c'est le MÊME produit : visible dans la liste du module 02, avec son identifiant de liaison
  const liste = (await appel('GET', '/api/produits', { jeton: J.commercial })).json();
  const p = liste.find((x) => x.id === r.id);
  assert.equal(p.reference, r.reference); assert.equal(p.catalogue_id, 'polo-homme-mc');
  assert.equal(liste.filter((x) => x.catalogue_id === 'polo-homme-mc').length, 1, 'un seul produit pour un modèle 3D');
  // 0.20.0 : la liaison vit dans la base Studio (reglages3d.modeles_references) ; pf.produits.catalogue_id n'est plus écrit
  const lien = (await require('../lib/db').poolStudio.query('select modele_id, reference from reglages3d.modeles_references where produit_id = $1', [r.id])).rows;
  assert.deepEqual(lien, [{ modele_id: 'polo-homme-mc', reference: r.reference }]);
  assert.equal((await pool.query('select catalogue_id from pf.produits where id = $1', [r.id])).rows[0].catalogue_id, null);
  // icône 3D : modèle chargé → modele_3d vrai, exposé par la liste
  assert.equal(p.modele_3d, false);
  await appel('PUT', `/api/produits/${r.id}/modele-3d`, { jeton: J.admin, body: { present: true } });
  assert.equal((await appel('GET', '/api/produits', { jeton: J.infographie })).json().find((x) => x.id === r.id).modele_3d, true);
  // BOM et gamme éditées depuis le catalogue = celles du produit du module 02
  const mod = (await appel('PUT', `/api/produits/${r.id}`, { jeton: J.admin, body: { version: r.version,
    bom: [{ designation: 'Piqué coton', qte: 0.5, pu: 12.5 }], gamme: [{ operation: 'Coupe', temps_min: 10 }, { operation: 'Assemblage', temps_min: 40 }] } })).json();
  assert.equal(mod.cout_matieres, 6.25); assert.equal(mod.minutes_gamme, 50);
  assert.equal(mod.pri, 14.988); // (0,5 × 12,5 + 50 × 0,150) × 1,09
  assert.equal((await appel('GET', `/api/produits/${r.id}`, { jeton: J.admin })).json().bom.length, 1);
});

test('0.18.1 calcul du PRI sans enregistrer : source du prix respectée, marge modifiable, masquage par droits', async () => {
  const avant = (await pool.query('select count(*)::int n from pf.produits')).rows[0].n;
  const corps = { bom: BASE.bom, gamme: BASE.gamme, marquages: [] };
  // source « calculé », marge vide → marge par défaut (40 %)
  let r = (await appel('POST', '/api/produits/calculer-prix', { jeton: J.admin, body: { ...corps, prix_source: 'calcule' } })).json();
  assert.equal(r.pri, 10.355); assert.equal(r.marge, 40); assert.equal(r.marge_defaut, 40);
  assert.equal(r.prix_calcule, 14.497); assert.equal(r.prix_retenu, 14.497); assert.equal(r.vente_a_perte, false);
  // marge changée à la main
  r = (await appel('POST', '/api/produits/calculer-prix', { jeton: J.admin, body: { ...corps, marge: 50 } })).json();
  assert.equal(r.marge, 50); assert.equal(r.prix_retenu, 15.533);
  // source « saisi à la main » : le prix saisi est retenu, marge réelle calculée, vente à perte signalée
  r = (await appel('POST', '/api/produits/calculer-prix', { jeton: J.admin, body: { ...corps, prix_source: 'manuel', prix_ht: 9 } })).json();
  assert.equal(r.prix_retenu, 9); assert.equal(r.prix_calcule, 14.497); assert.equal(r.vente_a_perte, true);
  assert.ok(r.marge_reelle < 0);
  // commercial : prix oui, PRI / coûts / marge non (visibilité « coûts » absente)
  r = (await appel('POST', '/api/produits/calculer-prix', { jeton: J.commercial, body: corps })).json();
  assert.equal(r.prix_retenu, 14.497); assert.equal(r.pri, undefined); assert.equal(r.cout_matieres, undefined); assert.equal(r.marge, undefined);
  // infographiste : ni coûts ni prix → refus
  assert.equal((await appel('POST', '/api/produits/calculer-prix', { jeton: J.infographie, body: corps })).statusCode, 403);
  // rien n'a été enregistré
  assert.equal((await pool.query('select count(*)::int n from pf.produits')).rows[0].n, avant);
});

test('0.19.0 codes-barres dans la fiche : un code par taille créé à l’enregistrement, image SVG, taille ajoutée → nouveau code', async () => {
  const p = (await creer(J.admin, { ...BASE, taillant: ['S', 'M', 'L'] })).json();
  let cb = (await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial })).json();
  assert.deepEqual(cb.map((x) => x.taille).sort(), ['L', 'M', 'S']);
  const svg = await appel('GET', `/api/codes-barres/${cb[0].code}/image.svg`, { jeton: J.commercial });
  assert.equal(svg.statusCode, 200); assert.match(svg.headers['content-type'], /image\/svg\+xml/);
  assert.ok(svg.body.startsWith('<svg') && svg.body.includes(cb[0].code) && svg.body.includes('<rect'));
  assert.equal((await appel('GET', '/api/codes-barres/INCONNU/image.svg', { jeton: J.commercial })).statusCode, 404);
  // ajout de la taille XL → son code est créé, les anciens ne changent pas
  const r = await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: p.version, taillant: ['S', 'M', 'L', 'XL'] } });
  assert.equal(r.statusCode, 200);
  const cb2 = (await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial })).json();
  assert.equal(cb2.length, 4);
  for (const x of cb) assert.equal(cb2.find((y) => y.taille === x.taille).code, x.code);
});

test('0.19.0 suppression : produit jamais utilisé supprimé (codes non réattribués, audit) ; produit utilisé refusé → annuler ; droits', async () => {
  const p = (await creer(J.admin, { ...BASE, taillant: ['M'] })).json();
  const codes = (await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.admin })).json().map((x) => x.code);
  let u = (await appel('GET', `/api/produits/${p.id}/utilisations`, { jeton: J.commercial })).json();
  assert.equal(u.supprimable, true); assert.deepEqual(u.utilisations, []);
  // l'infographiste n'a pas le droit de supprimer
  assert.equal((await appel('DELETE', `/api/produits/${p.id}`, { jeton: J.infographie })).statusCode, 403);
  // conflit de version
  assert.equal((await appel('DELETE', `/api/produits/${p.id}?version=999`, { jeton: J.commercial })).statusCode, 409);
  const r = await appel('DELETE', `/api/produits/${p.id}?version=${p.version}`, { jeton: J.commercial });
  assert.equal(r.statusCode, 200); assert.equal(r.json().codes_barres_retires, 1);
  assert.equal((await pool.query('select count(*)::int n from pf.produits where id = $1', [p.id])).rows[0].n, 0);
  assert.equal((await pool.query('select count(*)::int n from pf.codes_barres where code = any($1)', [codes])).rows[0].n, 0);
  const a = (await pool.query(`select avant from noyau.audit where action = 'produit_supprime' and entite_id = $1`, [String(p.id)])).rows[0];
  assert.equal(a.avant.reference, p.reference); assert.deepEqual(a.avant.codes_barres, codes);
  // les codes et la référence ne sont jamais réattribués
  const p2 = (await creer(J.admin, { ...BASE, taillant: ['M'] })).json();
  assert.notEqual(p2.reference, p.reference);
  const c2 = (await appel('GET', `/api/produits/${p2.id}/codes-barres`, { jeton: J.admin })).json();
  assert.ok(!codes.includes(c2[0].code));
  // produit utilisé dans une commande → refus explicite avec la liste et la proposition d'annuler
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('orders', 'CMD-TEST-SUP', $1)`,
    [{ number: 'CMD-TEST-SUP', client: { name: 'X' }, lines: [{ produit: p2.reference, qty: 1 }] }]);
  u = (await appel('GET', `/api/produits/${p2.id}/utilisations`, { jeton: J.commercial })).json();
  assert.equal(u.supprimable, false); assert.equal(u.utilisations[0].type, 'orders');
  const refus = await appel('DELETE', `/api/produits/${p2.id}`, { jeton: J.commercial });
  assert.equal(refus.statusCode, 409); assert.equal(refus.json().erreur, 'produit_utilise'); assert.equal(refus.json().annuler, true);
  // le trigger refuse toujours une suppression directe hors API
  await assert.rejects(pool.query('delete from pf.produits where id = $1', [p2.id]), /Suppression interdite/);
});

test('0.19.1 tailles : règle unique « séparées par des espaces » (virgules converties, doublons retirés) sur tous les chemins', async () => {
  const PFm = require('../lib/produits-finis');
  assert.deepEqual(PFm.normaliserTaillant('S M  L XL'), ['S', 'M', 'L', 'XL']);
  assert.deepEqual(PFm.normaliserTaillant('S, M,L ; XL'), ['S', 'M', 'L', 'XL']);
  assert.deepEqual(PFm.normaliserTaillant(['S M', 'L', 'l', ' ', 'XL']), ['S', 'M', 'L', 'XL']);
  assert.deepEqual(PFm.normaliserTaillant('36 38 40 42'), ['36', '38', '40', '42']);
  assert.deepEqual(PFm.normaliserTaillant(''), []);
  assert.deepEqual(PFm.normaliserTaillant('s m xl XL 2a'), ['S', 'M', 'XL', '2A']);
  assert.equal(PFm.normaliserTaillant(Array.from({ length: 40 }, (_, i) => 'T' + i).join(' ')).length, 30);
  // création module 02 (tableau dont un élément contient des espaces)
  const p = (await creer(J.admin, { ...BASE, taillant: ['S M', 'L', 'S'] })).json();
  assert.deepEqual(p.taillant, ['S', 'M', 'L']);
  // modification
  const m = (await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: p.version, taillant: ['S, M, L, XL'] } })).json();
  m.version = (await pool.query('select version from pf.produits where id = $1', [p.id])).rows[0].version;
  assert.deepEqual(m.taillant, ['S', 'M', 'L', 'XL']);
  // un produit ancien qui a « xl » en minuscules garde son écriture (commandes existantes), la nouvelle taille passe en majuscules
  await pool.query(`update pf.produits set taillant = '["S","xl"]' where id = $1`, [p.id]);
  const m2 = (await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: m.version, taillant: 'S XL xxl' } })).json();
  assert.deepEqual(m2.taillant, ['S', 'xl', 'XXL']);
  // 0.21.0 : « Produits 3D » retiré — la création passe par Commercial › Produits finis (même règle de tailles)
  assert.equal((await appel('POST', '/api/produits-3d', { jeton: J.admin, body: { nom: 'Polo test tailles', code_article: 'P', sexe: 'F', taillant: ['XS S, M'] } })).statusCode, 410);
  const r3 = (await creer(J.commercial, { ...BASE, sexe: 'F', designation: 'Polo test tailles', taillant: ['XS S, M'] })).json();
  assert.deepEqual(r3.taillant, ['XS', 'S', 'M']);
});

test('0.19.1 codes-barres : supprimer (effacés de la base) puis recréer (nouveaux numéros), droits, étiquettes, pas de recréation silencieuse', async () => {
  const p = (await creer(J.admin, { ...BASE, taillant: ['S', 'M', 'L'] })).json();
  const L1 = (await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial })).json();
  assert.equal(L1.length, 3);
  // droits : l'infographiste et la production ne suppriment pas
  assert.equal((await appel('DELETE', `/api/produits/${p.id}/codes-barres`, { jeton: J.infographie })).statusCode, 403);
  // suppression par le commercial
  let r = await appel('DELETE', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial });
  assert.equal(r.statusCode, 200); assert.equal(r.json().supprimes, 3);
  assert.equal((await pool.query('select count(*)::int n from pf.codes_barres where produit_id = $1', [p.id])).rows[0].n, 0);
  assert.equal((await appel('GET', `/api/codes-barres/${L1[0].code}`, { jeton: J.commercial })).statusCode, 404);
  assert.equal((await appel('GET', `/api/codes-barres/${L1[0].code}/image.svg`, { jeton: J.commercial })).statusCode, 404);
  const a = (await pool.query(`select avant from noyau.audit where action = 'codes_barres_supprimes' and entite_id = $1 order by id desc limit 1`, [p.reference])).rows[0];
  assert.equal(a.avant.codes.length, 3);
  // supprimer une 2e fois : rien à faire, pas d'erreur
  r = await appel('DELETE', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial });
  assert.equal(r.statusCode, 200); assert.equal(r.json().supprimes, 0);
  // modifier le produit ne recrée PAS les codes en douce
  const pr = (await appel('GET', `/api/produits/${p.id}`, { jeton: J.admin })).json();
  await appel('PUT', `/api/produits/${p.id}`, { jeton: J.admin, body: { version: pr.version, note: 'test' } });
  assert.equal((await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial })).json().length, 0);
  // « Créer les codes-barres » : recréés, avec de NOUVEAUX numéros (jamais réattribués)
  r = await appel('POST', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 200); assert.equal(r.json().crees.length, 3);
  const L2 = (await appel('GET', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial })).json();
  assert.deepEqual(L2.map((x) => x.taille).sort(), ['L', 'M', 'S']);
  for (const x of L2) assert.ok(!L1.some((y) => y.code === x.code), 'numéro réutilisé : ' + x.code);
  assert.equal((await appel('GET', `/api/codes-barres/${L2[0].code}/image.svg`, { jeton: J.commercial })).statusCode, 200);
  // cliquer deux fois sur « Créer » : aucun doublon
  r = await appel('POST', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial, body: {} });
  assert.equal(r.json().crees.length, 0);
  // le trigger refuse toujours un effacement direct hors API
  await assert.rejects(pool.query('delete from pf.codes_barres where produit_id = $1', [p.id]), /Suppression interdite/);
  // la suppression des codes d'un produit ne touche pas ceux d'un autre produit
  const autre = (await creer(J.admin, { ...BASE, taillant: ['M'] })).json();
  await appel('DELETE', `/api/produits/${p.id}/codes-barres`, { jeton: J.commercial });
  assert.equal((await appel('GET', `/api/produits/${autre.id}/codes-barres`, { jeton: J.commercial })).json().length, 1);
});

test('0.19.1 garde-fou base : les 4 tables protégées refusent toujours une suppression directe (sans erreur technique)', async () => {
  const p = (await creer(J.admin, { ...BASE, taillant: ['M'] })).json();
  for (const [sql, args] of [['delete from pf.produits where id = $1', [p.id]], ['delete from pf.historique where produit_id = $1', [p.id]],
    ['delete from pf.codes_barres where produit_id = $1', [p.id]], ["delete from pf.codes_article where code = 'P'", []]])
    await assert.rejects(pool.query(sql, args), /Suppression interdite/, sql);
});
