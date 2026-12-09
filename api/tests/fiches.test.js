'use strict';
// 0.20.0 (contrat v2) : les anciennes fiches (schéma Gestion `fiches`) sont un HISTORIQUE en lecture seule — routes GET
// conservées, routes d'écriture 410 « remplace_v2 ». La chaîne aval (commande Studio terminée → validation commerciale →
// OF bloqués sans BOM/gamme → codes-barres, fibres / entretien, étiquettes une par pièce, Excel, traçabilité) passe par
// le flux v2 (Studio → techniques). Droits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));

const { pool } = require('../lib/db');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const E = require('../lib/etiquetage');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body, headers } = {}) => app.inject({ method, url, payload: body, headers: { ...(jeton ? { authorization: 'Bearer ' + jeton } : {}), ...(headers || {}) } });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Fiche-Polo-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['f.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'f.' + cle, mot_de_passe: 'Fiche-Polo-2026' } })).json().jeton;
}
const AN = new Date().getFullYear();
let TISSU, CLIENT, FICHE, CMD;

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'], magasin: ['magasin'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'magic', $1), ('clients', 'autre', $2)`,
    [{ id: 'magic', name: 'Magic Life' }, { id: 'autre', name: 'Hôtel Sousse' }]);
  CLIENT = 'magic';
  TISSU = (await appel('POST', '/api/registres/articles_mp', { jeton: J.admin, body: { code: 'T65', designation: 'Polycoton 65/35', famille: 'Tissu', unite: 'm', prix_achat: 9 } })).json().id;
  await appel('POST', '/api/stocks/mp/receptions', { jeton: J.admin, body: { fournisseur: 'Tissage', lignes: [{ article_id: TISSU, qte: 200, n_lot: 'L9', bain: 'B1', rouleau: 'R7', cout_unitaire: 9 }] } });
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('étiquetage : clé EAN-13, Code 128, arabe en formes de présentation, fibres à 100 %', () => {
  assert.equal(E.cleEan13('619123456789'), String(E.cleEan13('619123456789')));
  assert.ok(E.eanValide('4006381333931'));
  assert.equal(E.modulesEan13('4006381333931').length, 95);
  assert.ok(E.modules128('DT00000001').startsWith('11010010000')); // Start B
  assert.equal(E.formerArabe('قطن'), '\uFED7\uFEC4\uFEE6');
  assert.equal(E.formerArabe('لا'), '\uFEFB');
  // dessin arabe : les nombres restent dans l'ordre (« 65% » et non « %56 »), segments posés de droite à gauche
  const traces = []; const page = { drawText: (t, o) => traces.push([t, o.x]) }; const font = { widthOfTextAtSize: (t) => [...t].length };
  E.dessinerArabe(page, 'بوليستر 65%', 100, 0, 6, font);
  assert.deepEqual(traces.map((x) => x[0]), ['بوليستر', '65%']); assert.ok(traces[1][1] < traces[0][1]);
  assert.throws(() => E.nettoyerFibres([{ fibre: 'coton', pct: 60 }]), /100 %/);
  assert.deepEqual(E.nettoyerFibres([{ fibre: 'coton', pct: 35 }, { fibre: 'polyester', pct: 65 }]).map((f) => f.fibre), ['polyester', 'coton']);
  assert.throws(() => E.nettoyerEntretien({ lavage: 'lav40' }), /incomplet/);
  assert.match(E.codeEtiquette(), /^[A-Z2-7]{10}$/);
});

// historique 0.15–0.19 inséré tel que la bascule l'a laissé (aucune route ne l'écrit plus)
async function historique() {
  const p = (await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'P', sexe: 'H', taillant: ['S', 'M', 'L'], designation: 'Polo piqué MC', prix_source: 'manuel', prix_ht: 30 } })).json();
  const f = (await pool.query(`insert into fiches.fiches (produit_id, reference, client_id, client_nom, designation, version_courante) values ($1,$2,$3,'Magic Life','Polo piqué MC',2) returning id`, [p.id, p.reference, CLIENT])).rows[0].id;
  const v1 = (await pool.query(`insert into fiches.versions (fiche_id, numero, statut, config_studio) values ($1, 1, 'proposee', '{"article":"polo","logo":"v1"}') returning id`, [f])).rows[0].id;
  const v2 = (await pool.query(`insert into fiches.versions (fiche_id, numero, statut, config_studio, motif_modif) values ($1, 2, 'proposee', '{"article":"polo","logo":"v2"}', 'Logo agrandi') returning id`, [f])).rows[0].id;
  const b = (await pool.query(`insert into fiches.brouillons (client_id, client_nom, origine, statut, lignes) values ($1, 'Magic Life', 'studio', 'acceptee_client', $2) returning id`,
    [CLIENT, JSON.stringify([{ fiche_id: Number(f), fiche_version_id: Number(v2), version: 2, produit_id: p.id, reference: p.reference, detail: [{ couleur: 'Blanc', taille: 'M', qte: 3 }], pu: 30, remise: 5 }])])).rows[0].id;
  return { produit: p, fiche: Number(f), v1: Number(v1), v2: Number(v2), brouillon: Number(b) };
}
let H;

test('historique en lecture seule : bibliothèque, fiche, versions, comparaison, commandes 0.19 consultables (sans remise pour l’infographiste)', async () => {
  H = await historique();
  FICHE = { id: H.fiche, produit_id: H.produit.id, ref_produit: H.produit.reference };
  const cl = (await appel('GET', '/api/fiches/clients', { jeton: J.infographie })).json();
  assert.ok(cl.length >= 2 && cl.every((c) => c.id && !/^basique$/i.test(c.nom)), 'uniquement des clients réels');
  const L = (await appel('GET', '/api/fiches', { jeton: J.infographie })).json();
  assert.ok(L.some((x) => x.id === H.fiche && x.client_libelle === 'Magic Life' && x.numero === 2));
  const f = (await appel('GET', `/api/fiches/${H.fiche}`, { jeton: J.infographie })).json();
  assert.deepEqual(f.versions.map((v) => v.numero), [2, 1]);
  assert.equal((await appel('GET', `/api/fiches/versions/${H.v1}`, { jeton: J.infographie })).json().numero, 1);
  const cmp = (await appel('GET', `/api/fiches/comparer/${H.v1}/${H.v2}`, { jeton: J.infographie })).json();
  assert.deepEqual(cmp.differences.map((d) => d.champ), ['logo']);
  const b = (await appel('GET', `/api/commandes-a-completer/${H.brouillon}`, { jeton: J.infographie })).json();
  assert.equal(b.lignes[0].remise, undefined); assert.equal(b.lignes[0].pu, 30, 'prix unitaire (prix_produits) sans remise');
  assert.ok((await appel('GET', '/api/commandes-a-completer', { jeton: J.commercial })).json().some((x) => x.id === H.brouillon));
  assert.equal((await appel('GET', `/api/fiches/${H.fiche}`)).statusCode, 401, 'connexion obligatoire');
});

test('écritures retirées : 410 « remplace_v2 » avec le nouveau chemin ; rien n’est écrit dans `fiches`', async () => {
  const avant = (await pool.query('select (select count(*) from fiches.fiches) + (select count(*) from fiches.versions) + (select count(*) from fiches.brouillons) n')).rows[0].n;
  const cas = [['POST', '/api/fiches', { code_article: 'P', sexe: 'H', client_id: CLIENT }, /studio\/commandes/],
    ['PUT', `/api/fiches/versions/${H.v2}`, { version_ligne: 1 }, /Studio 3D/], ['POST', `/api/fiches/${H.fiche}/versions`, { depuis: H.v1, motif: 'essai long' }, /rouvrir/],
    ['POST', `/api/fiches/versions/${H.v2}/proposer`, {}, /terminer/], ['POST', `/api/fiches/${H.fiche}/dupliquer`, {}, /Studio 3D/],
    ['POST', `/api/fiches/${H.fiche}/archiver`, {}, /lecture seule/], ['DELETE', `/api/fiches/${H.fiche}`, undefined, /rien n’est supprimé/],
    ['POST', `/api/fiches/${H.fiche}/client`, { client_id: CLIENT }, /lecture seule/],
    ['PUT', `/api/commandes-a-completer/${H.brouillon}`, { version: 1, lignes: [] }, /Gestion/], ['POST', `/api/commandes-a-completer/${H.brouillon}/valider`, { version: 1 }, /valider-studio/],
    ['POST', `/api/commandes-a-completer/${H.brouillon}/abandonner`, { version: 1, motif: 'abc' }, /abandonner/], ['POST', '/api/commandes/x/dupliquer', {}, /Studio 3D/],
    ['POST', `/api/fiches/versions/${H.v2}/valider-modification`, { commande_id: 'x' }, /valider-studio|Gestion/]];
  for (const [m, u, body, re] of cas) {
    const r = await appel(m, u, { jeton: J.admin, body });
    assert.equal(r.statusCode, 410, `${m} ${u} → ${r.body}`); assert.equal(r.json().erreur, 'remplace_v2'); assert.match(r.json().message, re);
  }
  assert.equal((await appel('POST', '/api/fiches', { body: {} })).statusCode, 401, 'même la réponse 410 demande une session');
  assert.equal((await pool.query('select (select count(*) from fiches.fiches) + (select count(*) from fiches.versions) + (select count(*) from fiches.brouillons) n')).rows[0].n, avant);
});

test('commande Studio terminée puis validée par le commercial : numéro CMD, aucun OF à la validation (12.6), lancement bloqué sans BOM', async () => {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: CLIENT, bc_client: 'BC-77' } })).json();
  const r1 = await appel('POST', `/api/studio/commandes/${c.id}/lignes`, { jeton: J.infographie, body: { version: c.version, produit_id: H.produit.id, config_studio: { article: 'polo' },
    detail: [{ couleur: 'Blanc', taille: 'M', qte: 3 }, { couleur: 'Blanc', taille: 'L', qte: 2 }] } });
  assert.equal(r1.statusCode, 201, r1.body); c = r1.json();
  let r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.infographie, body: { version: c.version, cle_operation: 'fiches-test-' + Date.now() } });
  assert.equal(r.statusCode, 200, r.body);
  CMD = { id: String(r.json().commande_id), numero: r.json().numero };
  assert.match(CMD.numero, new RegExp(`^CMD-${AN}-\\d{4}$`));
  r = await appel('POST', `/api/commandes/${CMD.id}/valider-studio`, { jeton: J.infographie, body: {} });
  assert.equal(r.statusCode, 403, 'l’infographiste ne valide pas');
  // 0.21.0 : version obligatoire (version de la commande Gestion)
  r = await appel('POST', `/api/commandes/${CMD.id}/valider-studio`, { jeton: J.commercial, body: { version: (await pool.query(`select donnees->'version' v from commercial.documents where collection = 'orders' and id = $1`, [CMD.id])).rows[0].v } });
  assert.ok([200, 201].includes(r.statusCode), r.body);
  assert.equal((await pool.query('select count(*)::int n from prod.of')).rows[0].n, 0);
  const lm = await appel('POST', `/api/prod/commandes/${CMD.id}/lancer-of`, { jeton: J.commercial, body: {} });
  assert.equal(lm.statusCode, 200, lm.body); assert.match(lm.json().bloques[0].motif, /nomenclature/);
  const o = (await pool.query(`select donnees from commercial.documents where id = $1`, [CMD.id])).rows[0].donnees;
  assert.equal(o.clientPO, 'BC-77'); assert.equal(o.status, 'en_cours');
});

test('OF lancés après BOM + gamme ; codes-barres ; étiquettes une par pièce, stables ; Excel ; traçabilité', async () => {
  await appel('POST', '/api/pf/boms', { jeton: J.admin, body: { produit_id: FICHE.produit_id, lignes: [{ article_id: TISSU, qte_base: 1.2 }] } });
  await appel('POST', '/api/pf/gammes', { jeton: J.admin, body: { produit_id: FICHE.produit_id, operations: [{ operation: 'Assemblage', temps_min: 20 }] } });
  let r = await appel('POST', `/api/prod/commandes/${CMD.id}/lancer-of`, { jeton: J.atelier, body: {} });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().lances.length, 1);
  const OF = r.json().lances[0];
  const tv = (await pool.query('select technique_version_id from prod.of where id = $1', [OF.id])).rows[0];
  assert.ok(tv.technique_version_id, 'OF relié à la version technique de la commande');
  // étiquettes refusées tant que la composition du tissu n'est pas saisie
  r = await appel('POST', `/api/prod/of/${OF.id}/etiquettes`, { jeton: J.atelier });
  assert.equal(r.json().erreur, 'composition_manquante');
  const art = (await appel('GET', '/api/registres/articles_mp', { jeton: J.admin })).json().find((x) => x.id === TISSU);
  r = await appel('PUT', `/api/stocks/mp/articles/${TISSU}/composition`, { jeton: J.admin, body: { version: art.version, fibres: [{ fibre: 'coton', pct: 35 }, { fibre: 'polyester', pct: 60 }], entretien: { lavage: 'lav40', blanchiment: 'blanch_non', sechage: 'tamb_doux', repassage: 'rep2', pro: 'sec_p' } } });
  assert.equal(r.json().erreur, 'total_fibres');
  r = await appel('PUT', `/api/stocks/mp/articles/${TISSU}/composition`, { jeton: J.admin, body: { version: art.version, fibres: [{ fibre: 'coton', pct: 35 }, { fibre: 'polyester', pct: 65 }], entretien: { lavage: 'lav40', blanchiment: 'blanch_non', sechage: 'tamb_doux', repassage: 'rep2', pro: 'sec_p' } } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().composition, '65 % Polyester · 35 % Coton');
  // pièces par sachet = 2 → code « sachet » distinct
  r = await appel('PUT', `/api/produits/${FICHE.produit_id}/conditionnement`, { jeton: J.commercial, body: { pieces_par_sachet: 2 } });
  assert.equal(r.statusCode, 200, r.body);
  r = await appel('POST', `/api/prod/of/${OF.id}/etiquettes`, { jeton: J.atelier });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().nouvelles, 5 + 3, '5 pièces + 3 sachets (M : 2+1, L : 1)');
  r = await appel('POST', `/api/prod/of/${OF.id}/etiquettes`, { jeton: J.atelier });
  assert.equal(r.json().nouvelles, 0, 'régénérer = mêmes codes');
  const L = (await appel('GET', `/api/etiquettes?of_id=${OF.id}`, { jeton: J.magasin })).json();
  const comp = L.filter((e) => e.type === 'composition'), emb = L.filter((e) => e.type === 'emballage');
  assert.equal(comp.length, 5); assert.equal(emb.length, 3);
  assert.equal(new Set(L.map((e) => e.code)).size, 8);
  const cM = comp.find((e) => e.taille === 'M');
  assert.equal(cM.contenu.of, OF.numero); assert.equal(cM.contenu.origine_fr, 'Fabriqué en Tunisie'); assert.match(cM.contenu.date, /^\d{2}\/\d{4}$/);
  assert.equal(cM.contenu.fibres_ar, 'بوليستر 65% · قطن 35%');
  assert.notEqual(emb.find((e) => e.taille === 'M' && e.pieces === 2).code_barres, cM.code_barres, 'code sachet ≠ code pièce');
  assert.ok(!JSON.stringify(L).match(/"(pu|prix|prix_ht|montant)"/));
  // impression : réimpression sans motif refusée
  r = await appel('POST', '/api/etiquettes/imprimees', { jeton: J.magasin, body: { ids: comp.map((e) => e.id) } });
  assert.equal(r.json().nombre, 5);
  r = await appel('POST', '/api/etiquettes/imprimees', { jeton: J.magasin, body: { ids: [comp[0].id] } });
  assert.equal(r.json().erreur, 'motif_obligatoire');
  r = await appel('POST', '/api/etiquettes/imprimees', { jeton: J.magasin, body: { ids: [comp[0].id], motif: 'étiquette abîmée' } });
  assert.equal(r.statusCode, 200);
  // PDF et Excel
  r = await appel('GET', `/api/etiquettes/pdf?of_id=${OF.id}`, { jeton: J.atelier });
  assert.equal(r.statusCode, 200); assert.equal(r.rawPayload.slice(0, 5).toString(), '%PDF-');
  // format rouleau : une étiquette par page, au format exact 40 × 120 mm ; identifiants dans l'en-tête
  r = await appel('GET', `/api/etiquettes/pdf?of_id=${OF.id}&type=composition&format=rouleau`, { jeton: J.atelier });
  assert.equal(r.statusCode, 200); assert.equal(r.headers['x-etiquettes-ids'].split(',').length, 5);
  { const { PDFDocument } = require('pdf-lib'); const d = await PDFDocument.load(r.rawPayload); assert.equal(d.getPageCount(), 5); assert.equal(Math.round(d.getPage(0).getWidth() / 2.8346), 40); }
  r = await appel('GET', `/api/etiquettes/excel?commande_id=${CMD.id}`, { jeton: J.atelier });
  assert.equal(r.statusCode, 200); assert.match(r.headers['content-disposition'], new RegExp(`${CMD.numero}\\.xlsx`));
  assert.equal(r.rawPayload.slice(0, 2).toString(), 'PK');
  // traçabilité : connecté seulement, sans montant
  r = await appel('GET', `/api/tracabilite/${cM.code}`);
  assert.equal(r.statusCode, 401);
  r = await appel('GET', `/api/tracabilite/${cM.code}`, { jeton: J.infographie });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().of.numero, OF.numero); assert.equal(r.json().livraison.prevue !== undefined || r.json().livraison.bls, true);
  assert.ok(!/prix|montant|total/.test(JSON.stringify(r.json())));
});

test('droits : l’atelier ne crée pas de fiche, le magasin ne génère pas d’étiquettes, l’infographiste ne valide pas', async () => {
  assert.equal((await appel('POST', '/api/studio/commandes', { jeton: J.atelier, body: { client_id: CLIENT } })).statusCode, 403);
  const of = (await pool.query('select id from prod.of limit 1')).rows[0].id;
  assert.equal((await appel('POST', `/api/prod/of/${of}/etiquettes`, { jeton: J.magasin })).statusCode, 403);
  assert.equal((await appel('POST', `/api/commandes/${CMD.id}/valider-studio`, { jeton: J.infographie, body: {} })).statusCode, 403);
  assert.equal((await appel('PUT', '/api/parametres/etiquettes', { jeton: J.commercial, body: { gs1_prefixe: '6191234' } })).statusCode, 403);
  // préfixe GS1 saisi → EAN-13 pour les nouveaux codes
  assert.equal((await appel('PUT', '/api/parametres/etiquettes', { jeton: J.admin, body: { gs1_prefixe: '6191234' } })).statusCode, 200);
  const r = await appel('POST', `/api/produits/${FICHE.produit_id}/codes-barres`, { jeton: J.commercial, body: { couleurs: ['Rouge'] } });
  assert.ok(r.json().crees.length > 0 && r.json().crees.every((x) => x.type === 'EAN13' && E.eanValide(x.code) && x.code.startsWith('6191234')));
});

test('0.19.1 codes-barres déjà portés par des étiquettes : suppression soumise à confirmation, recréation puis nouvelles étiquettes', async () => {
  const pid = FICHE.produit_id;
  const avant = (await appel('GET', `/api/produits/${pid}/codes-barres`, { jeton: J.commercial })).json();
  const n = (await pool.query('select count(*)::int n from prod.etiquettes where produit_id = $1 and code_barres <> \'\'', [pid])).rows[0].n;
  assert.ok(n > 0, 'des étiquettes avec code-barres existent pour ce produit');
  let r = await appel('DELETE', `/api/produits/${pid}/codes-barres`, { jeton: J.commercial });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'codes_imprimes'); assert.ok(r.json().etiquettes > 0);
  assert.equal((await appel('GET', `/api/produits/${pid}/codes-barres`, { jeton: J.commercial })).json().length, avant.length);
  r = await appel('DELETE', `/api/produits/${pid}/codes-barres?confirmer_etiquettes=true`, { jeton: J.commercial });
  assert.equal(r.statusCode, 200); assert.equal(r.json().supprimes, avant.length);
  // les étiquettes déjà générées restent (historique), avec leur ancien code
  assert.equal((await pool.query('select count(*)::int n from prod.etiquettes where produit_id = $1 and code_barres <> \'\'', [pid])).rows[0].n, n);
  r = await appel('POST', `/api/produits/${pid}/codes-barres`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 200); assert.ok(r.json().crees.length > 0);
  for (const x of r.json().crees) assert.ok(!avant.some((y) => y.code === x.code));
});

test('un document de vente a toujours un client nommé', async () => {
  const n = (await appel('POST', '/api/commercial/numero', { jeton: J.commercial, body: { kind: 'order' } })).json().numero;
  let r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { number: n, status: 'en_cours', client: { name: '' }, lines: [] } });
  assert.equal(r.json().erreur, 'client_obligatoire');
  r = await appel('PUT', '/api/commercial/orders', { jeton: J.commercial, body: { number: n, status: 'en_cours', client: { name: '   ' }, lines: [] } });
  assert.equal(r.json().erreur, 'client_obligatoire');
});

test('la base garde ses protections sur l’historique : version proposée figée, fiche sans client refusée hors « à régulariser »', async () => {
  await assert.rejects(pool.query(`update fiches.versions set config_studio = '{}' where id = $1`, [H.v1]), /figée/);
  await assert.rejects(pool.query('delete from fiches.versions where id = $1', [H.v1]), /Suppression interdite/);
  await assert.rejects(pool.query(`insert into fiches.fiches (produit_id, reference) values ($1, $2)`, [H.produit.id, H.produit.reference]), /fiches_client_si_non_regularisee|duplicate|unique/);
});
