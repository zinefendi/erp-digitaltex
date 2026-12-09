'use strict';
// Tests production v2 (lot 0.22.0) : ateliers (paramètres « à renseigner »), postes, produit rattaché à un atelier →
// OF sur le circuit par étapes ; coupe (sorties MP) → contrôle → paquets QR → marquage → contrôle du marquage
// (paquets manquants refusés) → assemblage → finition (entrée PF) ; plafonds, annulations, file d'un poste, étiquettes PDF.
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
const { migrer } = require('../lib/migrations');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const { construire } = require('../server');
let app;
const appel = (method, url, { jeton, body, headers } = {}) => app.inject({ method, url, payload: body, headers: { ...(jeton ? { authorization: 'Bearer ' + jeton } : {}), ...(headers || {}) } });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Atelier-Polo-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $1, $2, false) returning id`, ['v.' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'v.' + cle, mot_de_passe: 'Atelier-Polo-2026' } })).json().jeton;
  return r.rows[0].id;
}
let TISSU, PF, PF_UNI, OF, R1, ATELIERS, POSTES = {};
const XL = (q) => [{ taille: 'XL', couleur: 'Blanc', qte: q }];
const dec = (etape, action, body, jeton = J.atelier) => appel('POST', `/api/prod/of/${OF.id}/etapes/${etape}/${action}`, { jeton, body });

test.before(async () => {
  await require('./_base').viderBase();
  await migrer(pool, { info: () => {} });
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], atelier: ['production'], infographie: ['infographie'], magasin: ['magasin'] })) await compte(k, r);
  await pool.query(`insert into parametres.tarifs_marquages (code, libelle, unite, prix, en_vigueur_le) values ('broderie', 'Broderie', 'par_face', 2, current_date) on conflict do nothing`);
  TISSU = (await appel('POST', '/api/registres/articles_mp', { jeton: J.admin, body: { code: 'T01', designation: 'Piqué 220 g', famille: 'Tissu', unite: 'm', stock_mini: 1, prix_achat: 10 } })).json().id;
  PF = (await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'P', sexe: 'H', taillant: ['S', 'M', 'L', 'XL'], bom: [{ designation: 'Piqué', qte: 0.4, pu: 10 }],
    gamme: [{ operation: 'Assemblage', temps_min: 30 }], marquages: [{ type: 'broderie', libelle: 'Logo poitrine', faces: 1 }] } })).json();
  PF_UNI = (await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'P', sexe: 'F', taillant: ['M'], bom: [{ designation: 'Piqué', qte: 0.4, pu: 10 }], gamme: [{ operation: 'Assemblage', temps_min: 20 }] } })).json();
  await appel('POST', '/api/pf/boms', { jeton: J.admin, body: { produit_id: PF.id, lignes: [{ article_id: TISSU, qte_base: 0.4 }] } });
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('orders', 'c1', $1), ('orders', 'c2', $2)`,
    [{ id: 'c1', number: 'CM-2026-0101', status: 'confirmee', client: { id: 'k1', name: 'Hôtel Monastir' }, lines: [] },
      { id: 'c2', number: 'CM-2026-0102', status: 'confirmee', client: { id: 'k1', name: 'Hôtel Monastir' }, lines: [] }]);
  await appel('POST', '/api/stocks/mp/receptions', { jeton: J.admin, body: { fournisseur: 'Tissage', lignes: [{ article_id: TISSU, qte: 100, n_lot: 'L1', bain: 'B1', rouleau: 'R1', cout_unitaire: 10 }] } });
  R1 = (await appel('GET', `/api/stocks/mp/articles/${TISSU}/lots`, { jeton: J.admin })).json().find((l) => l.rouleau === 'R1');
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('usines : Bazim et Taourit actives, ancien atelier marquage désactivé ; seul le nombre de tablettes reste « à renseigner »', async () => {
  ATELIERS = (await appel('GET', '/api/prod/ateliers', { jeton: J.atelier })).json();
  assert.deepEqual(ATELIERS.map((a) => [a.code, a.actif]), [['maille', true], ['chaine_trame', true], ['marquage', false]]);
  assert.match(ATELIERS[0].libelle, /^Bazim/); assert.match(ATELIERS[1].libelle, /^Taourit/);
  const m = ATELIERS[0];
  assert.deepEqual(m.a_renseigner, ['nb_tablettes']);
  let r = await appel('PATCH', `/api/prod/ateliers/${m.id}`, { jeton: J.infographie, body: { version: m.version, taille_paquet_defaut: 10 } });
  assert.equal(r.statusCode, 403);
  r = await appel('PATCH', `/api/prod/ateliers/${m.id}`, { jeton: J.atelier, body: { version: m.version, taille_paquet_defaut: 10 } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().taille_paquet_defaut, 10);
  r = await appel('PATCH', `/api/prod/ateliers/${m.id}`, { jeton: J.atelier, body: { version: m.version, nb_tablettes: 3 } });
  assert.equal(r.statusCode, 409, 'version périmée');
});

test('postes : unités de chaque usine ; marquage = techniques ; coupe = mesures de la table', async () => {
  const [bazim, taourit, ancien] = ATELIERS;
  const cree = (body) => appel('POST', '/api/prod/postes', { jeton: J.atelier, body });
  for (const [type, extra] of [['coupe', { longueur_table_m: 8, hauteur_matelas_max: 30 }], ['controle', {}], ['assemblage', {}], ['finition', {}]]) {
    const r = await cree({ atelier_id: bazim.id, code: 'M-' + type.slice(0, 4), libelle: 'Poste ' + type, type, ...extra });
    assert.equal(r.statusCode, 201, r.body); POSTES[type] = r.json();
  }
  // Bazim : broderie + impression ; Taourit : broderie seulement (plus ses propres postes)
  let r = await cree({ atelier_id: bazim.id, code: 'BZ-BROD', libelle: 'Brodeuse Bazim', type: 'marquage', techniques: ['broderie'] });
  assert.equal(r.statusCode, 201, r.body); POSTES.broderie = r.json(); POSTES.marquage = POSTES.broderie;
  r = await cree({ atelier_id: bazim.id, code: 'BZ-IMP', libelle: 'Impression Bazim', type: 'marquage', techniques: ['impression'], procedes: ['serigraphie', 'transfert', 'dtf', 'sublimation'] });
  assert.equal(r.statusCode, 201, r.body); POSTES.impression = r.json();
  r = await cree({ atelier_id: taourit.id, code: 'TR-BROD', libelle: 'Brodeuse Taourit', type: 'marquage', techniques: ['broderie'] });
  assert.equal(r.statusCode, 201, r.body); POSTES.tr_broderie = r.json();
  for (const type of ['coupe', 'controle', 'assemblage', 'finition']) {
    r = await cree({ atelier_id: taourit.id, code: 'T-' + type.slice(0, 4), libelle: 'Taourit ' + type, type });
    assert.equal(r.statusCode, 201, r.body); POSTES['tr_' + type] = r.json();
  }
  // refus
  r = await cree({ atelier_id: bazim.id, code: 'X-1', libelle: 'Sans technique', type: 'marquage' });
  assert.equal(r.statusCode, 400); assert.match(r.json().message, /technique/);
  r = await cree({ atelier_id: bazim.id, code: 'X-2', libelle: 'Procédé sans impression', type: 'marquage', techniques: ['broderie'], procedes: ['dtf'] });
  assert.equal(r.statusCode, 400);
  r = await cree({ atelier_id: bazim.id, code: 'X-3', libelle: 'Table sur assemblage', type: 'assemblage', longueur_table_m: 5 });
  assert.equal(r.statusCode, 400);
  r = await cree({ atelier_id: ancien.id, code: 'X-4', libelle: 'Ancien atelier', type: 'marquage', techniques: ['impression'] });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'usine_inactive');
  r = await cree({ atelier_id: bazim.id, code: 'm-coup', libelle: 'Doublon', type: 'coupe' });
  assert.equal(r.statusCode, 409);
  const P = (await appel('GET', '/api/prod/postes', { jeton: J.atelier })).json();
  const tc = P.find((p) => p.code === 'T-COUP');
  assert.deepEqual(tc.a_renseigner, ['longueur_table_m', 'hauteur_matelas_max']);
  r = await appel('PATCH', `/api/prod/postes/${tc.id}`, { jeton: J.atelier, body: { longueur_table_m: 5, hauteur_matelas_max: 50 } });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual((await appel('GET', '/api/prod/postes', { jeton: J.atelier })).json().find((p) => p.code === 'T-COUP').a_renseigner, []);
  assert.deepEqual(P.find((p) => p.code === 'BZ-IMP').etapes, ['marquage', 'impression']);
});

test('produit → atelier maille, patronage = code produit ; produit sans atelier reste en circuit v1', async () => {
  let r = await appel('PUT', `/api/pf/produits/${PF.id}/production`, { jeton: J.atelier, body: { atelier_code: 'maille' } });
  assert.equal(r.statusCode, 200, r.body);
  r = await appel('POST', '/api/prod/of', { jeton: J.atelier, body: { commande_id: 'c2', produit_id: PF_UNI.id, tailles_couleurs: [{ taille: 'M', couleur: 'Noir', qte: 5 }] } });
  assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().circuit, 'v1');
  r = await appel('POST', '/api/prod/of', { jeton: J.atelier, body: { commande_id: 'c1', produit_id: PF.id, tailles_couleurs: XL(50) } });
  assert.equal(r.statusCode, 201, r.body);
  OF = r.json();
  assert.equal(OF.circuit, 'v2'); assert.equal(OF.avec_marquage, true);
  const v = (await appel('GET', `/api/prod/of/${OF.id}/v2`, { jeton: J.atelier })).json();
  assert.deepEqual(v.etapes.map((e) => e.etape), ['coupe', 'controle', 'broderie', 'controle_marquage', 'assemblage', 'finition']);
  assert.deepEqual(v.etapes.find((e) => e.etape === 'broderie').lieux.map((l) => l.nom), ['Bazim']);
  assert.equal(v.patronage.nom, PF.reference); assert.equal(v.patronage.type, 'manuel'); assert.equal(v.patronage.pdf, null);
  // routes v1 bloquées
  r = await appel('POST', `/api/prod/of/${OF.id}/partie/1/commencer`, { jeton: J.atelier });
  assert.equal(r.statusCode, 409); assert.equal(r.json().erreur, 'circuit_v2');
});

test('coupe : rien à contrôler avant ; coupe faite 30 = sortie MP ; plafond ; envoi au contrôle', async () => {
  let r = await dec('controle', 'commencer');
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'rien_recu');
  r = await dec('coupe', 'commencer', { poste_id: POSTES.coupe.id });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('coupe', 'fait', { qtes: XL(30), poste_id: POSTES.assemblage.id, sorties: [{ article_id: TISSU, lot_id: R1.id, qte: 12 }] });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'poste_incompatible');
  r = await dec('coupe', 'fait', { qtes: XL(30), poste_id: POSTES.coupe.id, sorties: [{ article_id: TISSU, lot_id: R1.id, qte: 12 }] });
  assert.equal(r.statusCode, 201, r.body);
  const lot = (await appel('GET', `/api/stocks/mp/articles/${TISSU}/lots`, { jeton: J.admin })).json().find((l) => l.rouleau === 'R1');
  assert.equal(lot.qte_restante, 88);
  r = await dec('coupe', 'envoyer', { qtes: XL(31) });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'quantite_trop_grande');
  r = await dec('coupe', 'fait', { qtes: XL(21), sorties: [{ article_id: TISSU, lot_id: R1.id, qte: 8 }] });
  assert.equal(r.statusCode, 400, '30 + 21 > 50');
  r = await dec('coupe', 'envoyer', { qtes: XL(30) });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().statut, 'en_cours');
});

test('contrôle : fait 30, paquets de 10 (taille par défaut de l’atelier), envoi sans paquets refusé', async () => {
  let r = await dec('controle', 'fait', { qtes: XL(30), poste_id: POSTES.controle.id });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('controle', 'envoyer', { qtes: XL(30) });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'paquets_incomplets');
  r = await appel('POST', `/api/prod/of/${OF.id}/paquets`, { jeton: J.atelier, body: { lignes: [{ taille: 'XL', couleur: 'Blanc', qte: 30, matelas: 'M1', rouleau: 'R1' }] } });
  assert.equal(r.statusCode, 201, r.body);
  const P = r.json().paquets;
  assert.deepEqual(P.map((p) => p.code), [`${OF.numero}-001`, `${OF.numero}-002`, `${OF.numero}-003`]);
  assert.ok(P.every((p) => p.qte === 10));
  r = await appel('POST', `/api/prod/of/${OF.id}/paquets`, { jeton: J.atelier, body: {} });
  assert.equal(r.statusCode, 400, 'tout est déjà en paquets');
  const pdf = await appel('GET', `/api/prod/of/${OF.id}/paquets/etiquettes.pdf`, { jeton: J.atelier });
  assert.equal(pdf.statusCode, 200); assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.slice(0, 4).toString(), '%PDF');
});

test('broderie : envoi de 3 paquets (scan), retour de 2 seulement → envoi à l’assemblage refusé avec le paquet manquant', async () => {
  const codes = [1, 2, 3].map((n) => `${OF.numero}-00${n}`);
  let r = await dec('controle', 'envoyer', { paquets: codes });
  assert.equal(r.statusCode, 201, r.body);
  assert.deepEqual(r.json().paquets, codes);
  let p = (await appel('GET', `/api/prod/paquets/${codes[0].toLowerCase()}`, { jeton: J.atelier })).json();
  assert.equal(p.etape_courante, 'broderie'); assert.equal(p.mouvements.length, 2);
  // file du poste marquage : l'OF y apparaît (tous ateliers)
  const f = (await appel('GET', `/api/atelier/poste/${POSTES.marquage.id}/file`, { jeton: J.atelier })).json();
  assert.ok(f.file.some((x) => x.of_id === OF.id && x.etape === 'broderie' && x.a_faire === 30));
  // la brodeuse de Taourit ne voit pas la broderie d'un OF de Bazim (Bazim a sa brodeuse)
  const ft = (await appel('GET', `/api/atelier/poste/${POSTES.tr_broderie.id}/file`, { jeton: J.atelier })).json();
  assert.ok(!ft.file.some((x) => x.of_id === OF.id));
  let rr = await dec('broderie', 'fait', { qtes: XL(1), poste_id: POSTES.tr_broderie.id });
  assert.equal(rr.statusCode, 400); assert.equal(rr.json().erreur, 'poste_autre_usine');
  rr = await dec('broderie', 'fait', { qtes: XL(1), poste_id: POSTES.impression.id });
  assert.equal(rr.statusCode, 400); assert.equal(rr.json().erreur, 'poste_incompatible');
  r = await dec('broderie', 'fait', { qtes: XL(30), poste_id: POSTES.broderie.id });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('broderie', 'envoyer', { paquets: codes.slice(0, 2) });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('controle_marquage', 'fait', { qtes: XL(20) });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('controle_marquage', 'envoyer', { paquets: codes.slice(0, 2) });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'paquets_au_marquage');
  assert.match(r.json().message, new RegExp(codes[2]));
  r = await dec('broderie', 'envoyer', { paquets: [codes[2]] });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('controle_marquage', 'fait', { qtes: XL(10) });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('controle_marquage', 'envoyer', { paquets: codes });
  assert.equal(r.statusCode, 201, r.body);
  p = (await appel('GET', `/api/prod/paquets/${codes[2]}`, { jeton: J.atelier })).json();
  assert.equal(p.etape_courante, 'assemblage'); assert.equal(p.marque, true);
});

test('annulation : un envoi dont l’aval a déclaré est refusé ; annulation d’un « fait » d’assemblage par un responsable', async () => {
  let r = await dec('assemblage', 'fait', { qtes: XL(30), poste_id: POSTES.assemblage.id });
  assert.equal(r.statusCode, 201, r.body);
  const v = (await appel('GET', `/api/prod/of/${OF.id}/v2`, { jeton: J.atelier })).json();
  const envCM = v.declarations.filter((d) => d.etape === 'controle_marquage' && d.action === 'envoyer' && !d.annule).pop();
  r = await appel('POST', `/api/prod/of/${OF.id}/declarations/${envCM.id}/annuler`, { jeton: J.atelier, body: { motif: 'Erreur de saisie' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'aval_engage');
  const fa = v.declarations.find((d) => d.etape === 'assemblage' && d.action === 'fait');
  r = await appel('POST', `/api/prod/of/${OF.id}/declarations/${fa.id}/annuler`, { jeton: J.infographie, body: { motif: 'Essai' } });
  assert.equal(r.statusCode, 403);
  r = await appel('POST', `/api/prod/of/${OF.id}/declarations/${fa.id}/annuler`, { jeton: J.atelier, body: { motif: 'Mauvais OF' } });
  assert.equal(r.statusCode, 200, r.body);
  r = await dec('assemblage', 'fait', { qtes: XL(30) });
  assert.equal(r.statusCode, 201, r.body);
});

test('assemblage → finition : entrée PF à la finition, OF terminé quand les 50 pièces sont finies', async () => {
  let r = await dec('assemblage', 'envoyer', { qtes: XL(30) });
  assert.equal(r.statusCode, 201, r.body);
  r = await dec('finition', 'envoyer', { qtes: XL(1) });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'derniere_etape');
  r = await dec('finition', 'fait', { qtes: XL(30), poste_id: POSTES.finition.id });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().statut, 'en_cours', '30 / 50');
  let s = (await appel('GET', '/api/stocks/pf/etat', { jeton: J.admin })).json().find((x) => x.produit_id === PF.id && x.taille === 'XL');
  assert.equal(s.qte, 30);
  // les 20 restantes, en suivant tout le circuit
  assert.equal((await dec('coupe', 'fait', { qtes: XL(20), sorties: [{ article_id: TISSU, lot_id: R1.id, qte: 8 }] })).statusCode, 201);
  assert.equal((await dec('coupe', 'envoyer', { qtes: XL(20) })).statusCode, 201);
  assert.equal((await dec('controle', 'fait', { qtes: XL(20) })).statusCode, 201);
  assert.equal((await appel('POST', `/api/prod/of/${OF.id}/paquets`, { jeton: J.atelier, body: { taille_paquet: 20 } })).statusCode, 201);
  for (const [e, a] of [['controle', 'envoyer'], ['broderie', 'fait'], ['broderie', 'envoyer'], ['controle_marquage', 'fait'], ['controle_marquage', 'envoyer'], ['assemblage', 'fait'], ['assemblage', 'envoyer']]) {
    r = await dec(e, a, { qtes: XL(20) });
    assert.equal(r.statusCode, 201, `${e} ${a} : ${r.body}`);
  }
  r = await dec('finition', 'fait', { qtes: XL(20) });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().statut, 'termine');
  s = (await appel('GET', '/api/stocks/pf/etat', { jeton: J.admin })).json().find((x) => x.produit_id === PF.id && x.taille === 'XL');
  assert.equal(s.qte, 50);
  const of = (await appel('GET', `/api/prod/of/${OF.id}`, { jeton: J.atelier })).json();
  assert.ok(of.parties.every((p) => p.etat === 'validee'), 'parties v1 synchronisées');
  const f = (await appel('GET', `/api/atelier/poste/${POSTES.finition.id}/file`, { jeton: J.atelier })).json();
  assert.ok(!f.file.some((x) => x.of_id === OF.id), 'OF terminé sorti de la file');
});

test('patronage Lectra : PDF joint au produit, ouvert depuis l’OF ; non-PDF refusé', async () => {
  let r = await appel('POST', `/api/pf/produits/${PF.id}/patronage`, { jeton: J.atelier, body: Buffer.from('pas un pdf'), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'fichier_invalide');
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
  r = await appel('POST', `/api/pf/produits/${PF.id}/patronage?nom=Polo.pdf`, { jeton: J.atelier, body: pdf, headers: { 'content-type': 'application/pdf' } });
  assert.equal(r.statusCode, 201, r.body);
  const v = (await appel('GET', `/api/prod/of/${OF.id}/v2`, { jeton: J.atelier })).json();
  assert.equal(v.patronage.type, 'lectra'); assert.ok(v.patronage.pdf); assert.equal(v.patronage.nom, PF.reference);
  r = await appel('GET', `/api/prod/patronage/${v.patronage.pdf.id}.pdf`, { jeton: J.atelier });
  assert.equal(r.statusCode, 200); assert.equal(r.rawPayload.slice(0, 4).toString(), '%PDF');
});

// 0.22.1 : le type de fabrication (atelier) se choisit à la création du produit et se modifie dans la fiche
test('produit : type de fabrication à la création et à la modification', async () => {
  let r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'P', sexe: 'H', designation: 'Pantalon C&T', taillant: ['40'], atelier_code: 'chaine_trame' } });
  assert.equal(r.statusCode, 201, r.body);
  const p = r.json(); assert.equal(p.atelier_code, 'chaine_trame');
  r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'P', sexe: 'H', taillant: ['40'], atelier_code: 'marquage' } });
  assert.equal(r.statusCode, 400, 'marquage n’est pas un atelier de fabrication');
  r = await appel('PUT', '/api/produits/' + p.id, { jeton: J.admin, body: { version: p.version, atelier_code: 'maille' } });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().atelier_code, 'maille');
  const l = (await appel('GET', '/api/produits', { jeton: J.admin })).json();
  assert.equal(l.find((x) => x.id === p.id).atelier_code, 'maille');
  const a = await pool.query(`select 1 from noyau.audit where action = 'produit_atelier' and entite_id = $1`, [String(p.id)]).catch(() => ({ rowCount: -1 }));
  assert.notEqual(a.rowCount, 0);
});

// 0.22.2 : OF de Taourit avec broderie ET impression → broderie à Taourit, puis impression à Bazim, retour au contrôle de Taourit
test('Taourit : broderie chez soi, impression à Bazim (l’une après l’autre), retour au contrôle de Taourit', async () => {
  await pool.query(`insert into parametres.tarifs_marquages (code, libelle, unite, prix, en_vigueur_le) values ('serigraphie', 'Sérigraphie', 'par_face', 1, current_date) on conflict do nothing`);
  let r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: 'V', sexe: 'H', designation: 'Veste brodée imprimée', taillant: ['L'], atelier_code: 'chaine_trame',
    bom: [{ designation: 'Sergé', qte: 1, pu: 10 }], gamme: [{ operation: 'Assemblage', temps_min: 40 }],
    marquages: [{ type: 'serigraphie', libelle: 'Dos', faces: 1 }, { type: 'broderie', libelle: 'Logo poitrine', faces: 1 }] } });
  assert.equal(r.statusCode, 201, r.body);
  const V = r.json();
  r = await appel('POST', '/api/prod/of', { jeton: J.atelier, body: { commande_id: 'c2', produit_id: V.id, tailles_couleurs: [{ taille: 'L', couleur: 'Blanc', qte: 2 }] } });
  assert.equal(r.statusCode, 201, r.body);
  const O = r.json();
  const d = (etape, action, body) => appel('POST', `/api/prod/of/${O.id}/etapes/${etape}/${action}`, { jeton: J.atelier, body });
  let v = (await appel('GET', `/api/prod/of/${O.id}/v2`, { jeton: J.atelier })).json();
  assert.deepEqual(v.etapes.map((e) => e.etape), ['coupe', 'controle', 'broderie', 'impression', 'controle_marquage', 'assemblage', 'finition']);
  assert.deepEqual(v.etapes.find((e) => e.etape === 'broderie').lieux.map((l) => [l.nom, l.interne]), [['Taourit', true]]);
  assert.deepEqual(v.etapes.find((e) => e.etape === 'impression').lieux.map((l) => [l.nom, l.interne]), [['Bazim', false]]);
  const L2 = [{ taille: 'L', couleur: 'Blanc', qte: 2 }];
  // la coupe de Bazim ne coupe pas un OF de Taourit
  r = await d('coupe', 'fait', { qtes: L2, poste_id: POSTES.coupe.id });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'poste_autre_usine');
  assert.equal((await d('coupe', 'fait', { qtes: L2, poste_id: POSTES.tr_coupe.id })).statusCode, 201);
  assert.equal((await d('coupe', 'envoyer', { qtes: L2 })).statusCode, 201);
  assert.equal((await d('controle', 'fait', { qtes: L2, poste_id: POSTES.tr_controle.id })).statusCode, 201);
  r = await appel('POST', `/api/prod/of/${O.id}/paquets`, { jeton: J.atelier, body: { taille_paquet: 1 } });
  assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().paquets.length, 2);
  assert.equal((await d('controle', 'envoyer', { qtes: L2 })).statusCode, 201);
  // broderie : poste de Taourit (pas celui de Bazim)
  let f = (await appel('GET', `/api/atelier/poste/${POSTES.tr_broderie.id}/file`, { jeton: J.atelier })).json();
  assert.ok(f.file.some((x) => x.of_id === O.id && x.etape === 'broderie' && !x.autre_usine));
  r = await d('broderie', 'fait', { qtes: L2, poste_id: POSTES.broderie.id });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'poste_autre_usine');
  assert.equal((await d('broderie', 'fait', { qtes: L2, poste_id: POSTES.tr_broderie.id })).statusCode, 201);
  assert.equal((await d('broderie', 'envoyer', { qtes: L2 })).statusCode, 201);
  // impression : à Bazim ; la file de l'impression de Bazim montre l'OF de Taourit
  f = (await appel('GET', `/api/atelier/poste/${POSTES.impression.id}/file`, { jeton: J.atelier })).json();
  const ligne = f.file.find((x) => x.of_id === O.id);
  assert.ok(ligne && ligne.etape === 'impression' && ligne.autre_usine && ligne.usine === 'Taourit');
  assert.equal((await d('impression', 'fait', { qtes: L2, poste_id: POSTES.impression.id })).statusCode, 201);
  // contrôle du marquage refusé tant qu'un paquet est encore à l'impression
  const codes = (await appel('GET', `/api/prod/of/${O.id}/v2`, { jeton: J.atelier })).json().paquets.map((p) => p.code);
  assert.equal((await d('impression', 'envoyer', { paquets: [codes[0]] })).statusCode, 201);
  assert.equal((await d('controle_marquage', 'fait', { qtes: [{ taille: 'L', couleur: 'Blanc', qte: 1 }], poste_id: POSTES.tr_controle.id })).statusCode, 201);
  r = await d('controle_marquage', 'envoyer', { paquets: [codes[0]] });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'paquets_au_marquage'); assert.match(r.json().message, new RegExp(codes[1]));
  // le contrôle du marquage se fait à Taourit, pas à Bazim
  r = await d('controle_marquage', 'fait', { qtes: [{ taille: 'L', couleur: 'Blanc', qte: 1 }], poste_id: POSTES.controle.id });
  assert.equal(r.statusCode, 400); assert.equal(r.json().erreur, 'poste_autre_usine');
  assert.equal((await d('impression', 'envoyer', { paquets: [codes[1]] })).statusCode, 201);
  assert.equal((await d('controle_marquage', 'fait', { qtes: [{ taille: 'L', couleur: 'Blanc', qte: 1 }] })).statusCode, 201);
  assert.equal((await d('controle_marquage', 'envoyer', { paquets: codes })).statusCode, 201);
  v = (await appel('GET', `/api/prod/of/${O.id}/v2`, { jeton: J.atelier })).json();
  assert.ok(v.paquets.every((p) => p.etape_courante === 'assemblage' && p.marque));
});
