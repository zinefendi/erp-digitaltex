'use strict';
// Lot 0.18.0 — fiche technique UNIQUE (A4 paysage, VC / FC / FF) + parcours des visuels (filtres client × collection × type).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-fu-'));
process.env.ERP_GLB_DIR = path.join(TMP, 'glb');
process.env.ERP_CATALOGUE_REPRISE = path.join(TMP, 'reprise.json');
process.env.ERP_CATALOGUE_USINE = path.join(TMP, 'usine.json');
process.env.ERP_SAUVEGARDES = path.join(TMP, 'sauv');
process.env.ERP_FICHIERS_DIR = path.join(TMP, 'fichiers');
fs.writeFileSync(process.env.ERP_CATALOGUE_USINE, JSON.stringify({ catalog: [], shop: { articles: {} }, models: {} }));

const { pool, poolStudio } = require('../lib/db');
const { migrer } = require('../lib/migrations');
const mdp = require('../lib/mdp');
const D = require('../lib/droits');
const U = require('../lib/pdf-fiche-unique');
const { construire } = require('../server');
const { PDFDocument } = require('pdf-lib');
let app;
const appel = (method, url, { jeton, body } = {}) => app.inject({ method, url, payload: body, headers: jeton ? { authorization: 'Bearer ' + jeton } : {} });
const J = {};
async function compte(cle, roles) {
  const h = await mdp.hacher('Fiche-Unique-2026');
  const r = await pool.query(`insert into noyau.utilisateurs (identifiant, nom_complet, mot_de_passe_hash, doit_changer_mdp) values ($1, $2, $3, false) returning id`, ['u.' + cle, 'Compte ' + cle, h]);
  await pool.query(`insert into noyau.utilisateur_roles select $1, id from noyau.roles where code = any($2)`, [r.rows[0].id, roles]);
  J[cle] = (await appel('POST', '/api/auth/connexion', { body: { identifiant: 'u.' + cle, mot_de_passe: 'Fiche-Unique-2026' } })).json().jeton;
}
const VUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const P = {}; let SAISON;
const info = async (octets) => { const d = await PDFDocument.load(octets); const p = d.getPage(0); return { pages: d.getPageCount(), w: Math.round(p.getWidth()), h: Math.round(p.getHeight()), mots: String(d.getKeywords() || ''), sujet: d.getSubject() }; };

async function produit(nom, code, taillant, prix, collection) {
  const r = await appel('POST', '/api/produits', { jeton: J.admin, body: { code_article: code, sexe: 'H', designation: nom, taillant, catalogue_id: 'fu-' + code.toLowerCase(), prix_source: 'manuel', prix_ht: prix } });
  assert.equal(r.statusCode, 201, r.body);
  const p = r.json();
  const m = await appel('PUT', '/api/produits/' + p.id, { jeton: J.admin, body: { version: p.version, collection } });
  assert.equal(m.statusCode, 200, m.body);
  return m.json();
}
async function commande(client, lignes, saison) {
  let c = (await appel('POST', '/api/studio/commandes', { jeton: J.infographie, body: { client_id: client, bc_client: 'BC-' + client, ...(saison ? { saison_id: saison } : {}) } })).json();
  for (const [p, detail] of lignes) {
    const r = await appel('POST', `/api/studio/commandes/${c.id}/lignes`, { jeton: J.infographie, body: { version: c.version, produit_id: p.id, detail, config_studio: { v: 1 }, vignette: VUE,
      vues: { vues: Object.fromEntries([...new Set(detail.map((d) => d.couleur))].map((k) => [k, { front: VUE, back: VUE, left: VUE, right: VUE }])),
        marquages: { front: { mode: 'embroidery', stitches: 5200, layers: [{ type: 'image', label: 'Logo', w: 8, h: 5 }] }, back: { mode: 'print', layers: [{ type: 'text', label: 'ALPHA', w: 28, h: 6 }] } },
        couleurs: [...new Set(detail.map((d) => d.couleur))].map((k) => ({ nom: k, hex: '#27365a' })) } } });
    assert.ok(r.statusCode < 300, r.body); c = r.json();
  }
  return c;
}
const terminer = async (c) => {
  const r = await appel('POST', `/api/studio/commandes/${c.id}/terminer`, { jeton: J.infographie, body: { version: c.version, cle_operation: 'fu-' + c.id + '-' + Date.now().toString(36) } });
  assert.equal(r.statusCode, 200, r.body); return r.json();
};

test.before(async () => {
  await require('./_base').preparerBases();
  D._viderCache();
  app = construire({ logger: false, limiteConnexion: 1000 }); await app.ready();
  for (const [k, r] of Object.entries({ admin: ['super_admin'], infographie: ['infographie'], commercial: ['commercial'], atelier: ['production'] })) await compte(k, r);
  await pool.query(`insert into commercial.documents (collection, id, donnees) values ('clients', 'cliA', $1), ('clients', 'cliB', $2)`,
    [{ id: 'cliA', name: 'Hôtel Alpha' }, { id: 'cliB', name: 'Clinique Bêta' }]);
  P.polo = await produit('Polo piqué MC', 'P', ['S', 'M', 'L'], 30, 'PE 2027');
  P.ts = await produit('T-shirt col rond', 'TS', ['M', 'L'], 18, 'AH 2026');
  SAISON = Number((await pool.query(`insert into parametres.saisons (code, libelle) values ('PE-2027', 'PE 2027') on conflict (code) do update set libelle = excluded.libelle returning id`)).rows[0].id);
});
test.after(async () => { await app.close(); await pool.end(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('gabarit : A4 paysage, une page par produit × couleur, code document par position, FF sans aucun prix', async () => {
  const l = { fiche_id: 9, version: 2, reference: 'P00126H', designation: 'Polo', taillant: ['S', 'M'], couleurs: [{ nom: 'Bleu marine' }, { nom: 'Blanc' }],
    detail: [{ couleur: 'Bleu marine', taille: 'S', qte: 3 }, { couleur: 'Blanc', taille: 'M', qte: 2 }], vues: {}, pu_net: 24.5 };
  for (const t of ['VC', 'FC', 'FF']) {
    const r = await U.genererFiches(t, { client: 'X', societe: { nom: 'DIGITAL-TEX S.A.' } }, [l]);
    const i = await info(r.octets);
    assert.equal(i.w, 842); assert.equal(i.h, 595); assert.equal(i.pages, 2);
    assert.deepEqual(r.pages.map((p) => p.code), [`${t}-P00126H-BLE-v2`, `${t}-P00126H-BLA-v2`]);
    assert.ok(i.mots.includes('DTX-FICHE:9:v2') && i.mots.includes(`DTX-DOC:${t}-P00126H-BLE-v2`));
  }
  // FF : le générateur retire tout prix, quelle que soit la donnée reçue (garantie par construction)
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'pdf-fiche-unique.js'), 'utf8');
  assert.match(src, /type === 'FF' \? \{ pu_net: undefined, pu: undefined, remise: undefined, prix_net: undefined \}/);
  assert.equal(U.codeCouleur('Écru'), 'ECR'); assert.equal(U.codeCouleur(''), 'UNI');
  assert.equal(U.techniqueFace({ mode: 'embroidery' }), 'broderie'); assert.equal(U.techniqueFace({ mode: 'print', technique: 'Flex' }), 'flex');
});

test('modifier un produit sans son nom (ex. collection seule) ne l’efface pas', async () => {
  const p = (await appel('GET', '/api/produits/' + P.polo.id, { jeton: J.admin })).json();
  assert.equal(p.designation, 'Polo piqué MC'); assert.equal(p.collection, 'PE 2027');
});

test('0.20.0 Terminer → VC (base Studio, sans quantité, une page par produit × couleur) ; FF par fiche + FF/FC commande (techniques) ; FF sans prix', async () => {
  const c = await commande('cliA', [[P.polo, [{ couleur: 'Blanc', taille: 'S', qte: 10 }, { couleur: 'Marine', taille: 'M', qte: 5 }]], [P.ts, [{ couleur: 'Noir', taille: 'L', qte: 7 }]]], SAISON);
  const t = await terminer(c);
  assert.equal(t.documents.vc.length, 3);
  const vc = (await poolStudio.query('select code, client_id, saison_code, couleur, page from studio.documents_vc where commande_id = $1 order by page', [c.id])).rows;
  assert.deepEqual(vc.map((x) => x.couleur), ['Blanc', 'Marine', 'Noir']); assert.ok(vc.every((x) => x.client_id === 'cliA' && x.saison_code === 'PE-2027'));
  const v1 = await appel('GET', `/api/studio/commandes/${c.id}/visuel/1`, { jeton: J.infographie });
  const i = await info(v1.rawPayload); assert.equal(i.w, 842); assert.equal(i.pages, 3);
  // FF : 1 page par fiche (3 fiches) + 3 pages commande ; FC : 3 pages
  const tt = (await pool.query(`select type, count(*)::int n from techniques.documents where commande_numero = $1 group by type order by type`, [t.numero])).rows;
  assert.deepEqual(tt, [{ type: 'FC', n: 3 }, { type: 'FF', n: 6 }]);
  // la FF ne reçoit jamais de prix (générateur) : lignes « techniques » sans pu_net
  const FU = require('../lib/fiches-uniques');
  const L = FU.preparer('FF', [{ fiche_id: 'T1', reference: 'X', couleurs: [{ nom: 'A' }], detail: [], pu_net: 12, pu: 10, remise: 1 }]);
  assert.ok(L.every((l) => l.pu_net === undefined && l.pu === undefined && l.remise === undefined));
  const fc = (await pool.query(`select nature from commercial.fichiers where cible_id = $1 and nature = 'fiche_commerciale'`, [t.commande_id])).rows;
  assert.equal(fc.length, 1, 'une FC rangée dans la commande');
});

test('parcours des visuels : trois sources (g-, s-, a-), filtres client × saison (ou collection) × type + droits par type', async () => {
  const c2 = await commande('cliB', [[P.ts, [{ couleur: 'Blanc', taille: 'M', qte: 4 }]]]);
  await terminer(c2);
  const f = (await appel('GET', '/api/visuels/filtres', { jeton: J.commercial })).json();
  assert.deepEqual(f.types.map((x) => x.code), ['VC', 'FC', 'FF']);
  assert.deepEqual(f.clients.map((x) => x.nom).sort(), ['Clinique Bêta', 'Hôtel Alpha']);
  assert.ok(f.saisons.some((x) => x.code === 'PE-2027'));
  const q = async (jeton, s) => (await appel('GET', '/api/visuels?' + s, { jeton })).json().visuels;
  assert.equal((await q(J.commercial, 'client=cliA&saison=PE-2027&type=VC')).length, 3);
  assert.equal((await q(J.commercial, 'client=cliA&collection=PE-2027&type=VC')).length, 3, 'collection = saison (les deux acceptés)');
  assert.equal((await q(J.commercial, 'client=cliA&type=FC')).length, 3);
  assert.equal((await q(J.commercial, 'client=cliB&type=VC')).length, 1);
  assert.ok((await q(J.commercial, 'type=VC')).every((x) => /^s-\d+$/.test(x.id)));
  assert.ok((await q(J.commercial, 'type=FF')).every((x) => /^g-\d+$/.test(x.id)));
  // l'atelier ne voit QUE les fiches de fabrication ; l'infographiste voit VC et FF, jamais FC
  const at = await q(J.atelier, ''); assert.ok(at.length > 0 && at.every((x) => x.type === 'FF'));
  const inf = await q(J.infographie, ''); assert.ok(inf.some((x) => x.type === 'VC') && !inf.some((x) => x.type === 'FC'));
  const fcId = (await q(J.commercial, 'type=FC'))[0].id;
  assert.equal((await appel('GET', `/api/visuels/${fcId}/pdf`, { jeton: J.infographie })).statusCode, 403, 'FC chiffrée : infographiste refusé');
  assert.equal((await appel('GET', `/api/visuels/${fcId}/pdf`, { jeton: J.atelier })).statusCode, 403);
  const pdf = await appel('GET', `/api/visuels/${fcId}/pdf`, { jeton: J.commercial });
  assert.equal(pdf.statusCode, 200); assert.equal((await info(pdf.rawPayload)).pages, 1, 'un visuel = sa page');
  const vcId = (await q(J.infographie, 'type=VC'))[0].id;
  assert.equal((await appel('GET', `/api/visuels/${vcId}/pdf`, { jeton: J.infographie })).statusCode, 200);
  assert.equal((await appel('GET', `/api/visuels/${vcId}/pdf`, { jeton: J.atelier })).statusCode, 403);
  assert.equal((await appel('GET', '/api/visuels/x-1/pdf', { jeton: J.commercial })).statusCode, 400);
  assert.equal((await appel('GET', '/api/visuels/g-999999/pdf', { jeton: J.commercial })).statusCode, 404);
  // ancien index 0.18 (lecture seule) : toujours lisible, id entier ou « a-<n> »
  const fic = (await pool.query(`select id from commercial.fichiers where nature = 'fiche_technique' order by id limit 1`)).rows[0].id;
  const a = (await pool.query(`insert into fiches.documents (type, code, fichier_id, page, client_id, client_nom, collection) values ('FF', 'FF-ANCIEN-UNI-v1', $1, 1, 'cliA', 'Hôtel Alpha', 'AH 2026') returning id`, [fic])).rows[0].id;
  const anc = await q(J.atelier, 'collection=AH%202026');
  assert.deepEqual(anc.map((x) => x.id), ['a-' + a]);
  assert.equal((await appel('GET', `/api/visuels/${a}/pdf`, { jeton: J.atelier })).statusCode, 200);
  assert.equal((await appel('GET', `/api/visuels/a-${a}/pdf`, { jeton: J.atelier })).statusCode, 200);
  // les index sont en ajout seul
  await assert.rejects(pool.query(`delete from techniques.documents where id = $1`, [Number(fcId.slice(2))]));
});

test('lancement d’OF (commande Studio validée) → FF avec n° et QR de l’OF, indexée dans techniques ; /api/prod/of/:id/fiche.pdf', async () => {
  const oid = (await pool.query(`select id from commercial.documents where collection = 'orders' and donnees->'client'->>'id' = 'cliA' limit 1`)).rows[0].id;
  const v = await appel('POST', `/api/commandes/${oid}/valider-studio`, { jeton: J.commercial, body: { version: (await pool.query(`select donnees->'version' v from commercial.documents where collection = 'orders' and id = $1`, [oid])).rows[0].v } });   // 0.21.0 : version obligatoire
  assert.equal(v.statusCode, 200, v.body);
  const tissu = (await appel('POST', '/api/registres/articles_mp', { jeton: J.admin, body: { code: 'TXF', designation: 'Piqué 180', famille: 'Tissu', unite: 'm', prix_achat: 5,
    fibres: [{ fibre: 'coton', pct: 100 }] } })).json().id;
  await appel('POST', '/api/stocks/mp/receptions', { jeton: J.admin, body: { fournisseur: 'F', lignes: [{ article_id: tissu, qte: 500, n_lot: 'L1', bain: 'B', rouleau: 'R1', cout_unitaire: 5 }] } });
  await appel('POST', '/api/pf/boms', { jeton: J.admin, body: { produit_id: P.polo.id, lignes: [{ article_id: tissu, qte_base: 1 }] } });
  await appel('POST', '/api/pf/gammes', { jeton: J.admin, body: { produit_id: P.polo.id, operations: [{ operation: 'Assemblage', temps_min: 10 }] } });
  const r = await appel('POST', `/api/prod/commandes/${oid}/lancer-of`, { jeton: J.commercial, body: {} });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().lances.length, 1);
  const of = r.json().lances[0];
  const d = (await pool.query(`select type, of_numero, code from techniques.documents where of_id = $1`, [of.id])).rows;
  assert.equal(d.length, 2, 'FF de l’OF : une page par couleur (Blanc, Marine)'); assert.ok(d.every((x) => x.type === 'FF' && x.of_numero === of.numero));
  assert.equal((await pool.query(`select count(*)::int n from commercial.fichiers where cible_type = 'of' and cible_id = $1 and nature = 'fiche_technique'`, [String(of.id)])).rows[0].n, 1);
  const pdf = await appel('GET', `/api/prod/of/${of.id}/fiche.pdf`, { jeton: J.atelier });
  assert.equal(pdf.statusCode, 200); const i = await info(pdf.rawPayload); assert.equal(i.w, 842); assert.equal(i.pages, 2);
  assert.equal((await appel('GET', '/api/visuels?of=' + of.id, { jeton: J.atelier })).json().visuels.length, 2);
});
