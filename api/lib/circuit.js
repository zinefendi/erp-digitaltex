'use strict';
// Production v2 (lot 0.22.0, CDC v1.2 §4.6) — circuit d'un OF par étapes :
//   coupe → contrôle après coupe (paquets) → [broderie] → [impression] → [contrôle du marquage] → assemblage → finition.
// Celui qui exécute déclare « commencer », « fait » (quantités faites) puis « envoyer » (quantités passées à
// l'étape suivante). Une étape ne reçoit jamais plus que ce que la précédente a envoyé. Coupe « fait » = sorties
// MP (prorata des besoins figés ou consommations saisies) ; finition « fait » = entrée PF. Les déclarations sont
// en ajout seul : une annulation (responsable + motif) inverse les effets et l'état est recalculé depuis elles.
// Les OF dont le produit n'a pas d'atelier restent sur le circuit v1 (3 parties, routes-prod.js).
const ST = require('./stocks');
const PR = require('./prod');
const { r3 } = require('./calculs');

const leve = (code, message, statusCode = 400) => Object.assign(new Error(message), { statusCode, code });
const EPS = PR.EPS;
// 0.22.2 : le marquage se décline en broderie puis impression (l'une après l'autre) ; « marquage » reste pour les OF
// créés en 0.22.0. Une étape de marquage se fait dans l'usine de l'OF si elle a un poste de cette technique, sinon
// dans une autre usine qui en a un ; le contrôle du marquage se fait toujours dans l'usine de l'OF.
const ETAPES = ['coupe', 'controle', 'marquage', 'broderie', 'impression', 'controle_marquage', 'assemblage', 'finition'];
const MARQUAGES = ['marquage', 'broderie', 'impression'];
const NOM = { coupe: 'Coupe', controle: 'Contrôle après coupe', marquage: 'Marquage', broderie: 'Broderie', impression: 'Impression', controle_marquage: 'Contrôle du marquage', assemblage: 'Assemblage', finition: 'Finition' };
const PARTIE = { coupe: 1, controle: 1, marquage: 2, broderie: 2, impression: 2, controle_marquage: 2, assemblage: 3, finition: 3 };
// postes → étapes qu'ils traitent (le contrôle traite aussi le retour du marquage ; un poste de marquage, ses techniques)
const ETAPES_POSTE = { coupe: ['coupe'], controle: ['controle', 'controle_marquage'], marquage: ['marquage', 'broderie', 'impression'], assemblage: ['assemblage'], finition: ['finition'] };
const etapesDuPoste = (p) => (p.type === 'marquage' ? ['marquage', ...(p.techniques || [])] : ETAPES_POSTE[p.type]);

/** Techniques de marquage d'un produit : broderie si le code, le libellé ou l'unité du tarif l'indique, sinon impression. */
function techniquesProduit(marquages, unites = {}) {
  const t = new Set();
  for (const m of marquages || []) {
    const txt = `${m.type || ''} ${m.libelle || ''}`;
    t.add(/brod/i.test(txt) || unites[m.type] === 'par_1000_points' ? 'broderie' : 'impression');
  }
  return ['broderie', 'impression'].filter((x) => t.has(x));
}

/** Usine(s) où se fait une étape de marquage d'un OF : la sienne si elle a un poste de la technique, sinon les autres. */
async function lieuxMarquage(db, atelierId, etape) {
  const r = (await db.query(`select a.id, a.libelle from prod.postes p join prod.ateliers a on a.id = p.atelier_id
    where p.actif and a.actif and p.type = 'marquage' and ($1 = 'marquage' or $1 = any(p.techniques)) group by a.id, a.libelle order by a.id`, [etape])).rows;
  const chez = r.filter((x) => Number(x.id) === Number(atelierId));
  return (chez.length ? chez : r).map((x) => ({ id: Number(x.id), libelle: x.libelle, nom: String(x.libelle).split(' — ')[0], interne: Number(x.id) === Number(atelierId) }));
}

const cle = (t, c) => JSON.stringify([String(t ?? '').trim(), String(c ?? '').trim()]);
const versMap = (arr) => { const m = new Map(); for (const q of arr || []) m.set(cle(q.taille, q.couleur), r3((m.get(cle(q.taille, q.couleur)) || 0) + (+q.qte || 0))); return m; };
const versTab = (m) => [...m].filter(([, q]) => q > EPS).map(([k, q]) => { const [taille, couleur] = JSON.parse(k); return { taille, couleur, qte: r3(q) }; });
const total = (arr) => r3((arr || []).reduce((s, q) => s + (+q.qte || 0), 0));

/** Étapes d'un OF v2 dans l'ordre (techniques = ['broderie', 'impression'] présentes sur le produit). */
const listeEtapes = (techniques) => {
  const t = Array.isArray(techniques) ? techniques : (techniques ? ['marquage'] : []);
  return ETAPES.filter((e) => (MARQUAGES.includes(e) ? t.includes(e) : e !== 'controle_marquage' || t.length > 0));
};

/** Bascule un OF fraîchement créé sur le circuit v2 si son produit a une usine (sinon rien : circuit v1). */
async function initialiserV2(c, ofId, produit) {
  if (!produit.atelier_code) return false;
  const at = (await c.query('select id from prod.ateliers where code = $1 and actif', [produit.atelier_code])).rows[0];
  if (!at) return false;
  const unites = Object.fromEntries((await c.query('select distinct on (code) code, unite from parametres.tarifs_marquages order by code, en_vigueur_le desc')).rows.map((x) => [x.code, x.unite]));
  const tech = techniquesProduit(produit.marquages, unites);
  await c.query(`update prod.of set circuit = 'v2', atelier_id = $2, avec_marquage = $3 where id = $1`, [ofId, at.id, tech.length > 0]);
  let o = 0;
  for (const e of listeEtapes(tech)) await c.query('insert into prod.of_etapes (of_id, etape, ordre) values ($1, $2, $3)', [ofId, e, ++o]);
  return true;
}

async function etapesDe(c, ofId, verrou = false) {
  return (await c.query(`select id, etape, ordre, etat, qtes_faites, qtes_envoyees, commence_le, termine_le from prod.of_etapes where of_id = $1 order by ordre ${verrou ? 'for update' : ''}`, [ofId])).rows
    .map((e) => ({ ...e, id: Number(e.id), nom: NOM[e.etape], faites: total(e.qtes_faites), envoyees: total(e.qtes_envoyees) }));
}

/** Quantités reçues par une étape (ce que la précédente a envoyé ; la coupe reçoit les quantités de l'OF). */
function recues(of, etapes, etape) {
  const i = etapes.findIndex((e) => e.etape === etape);
  return i <= 0 ? versMap(of.tailles_couleurs) : versMap(etapes[i - 1].qtes_envoyees);
}

/** Sorties MP de la coupe : consommations saisies, sinon prorata des besoins figés de l'OF. */
async function sortiesCoupe(c, u, of, qtes, saisies) {
  let consos;
  if (saisies && saisies.length) consos = saisies.map((s) => ({ article_id: s.article_id, lot_id: s.lot_id || null, qte: r3(s.qte) }));
  else {
    const tot = total(of.tailles_couleurs);
    consos = [];
    for (const bl of of.besoins || []) {
      if (!bl.article_id) continue;
      let q = 0;
      for (const v of qtes) {
        const t = String(v.taille || '').trim();
        const pp = bl.par_piece && bl.par_piece[t] !== undefined ? bl.par_piece[t] : r3(bl.qte_totale / tot);
        q = r3(q + pp * (+v.qte || 0));
      }
      if (q > EPS) consos.push({ article_id: bl.article_id, lot_id: null, qte: q });
    }
  }
  const detail = [], parArticle = {};
  for (const s of consos) {
    if (!(s.qte > EPS)) continue;
    const res = await ST.sortieMP(c, u, { article_id: s.article_id, lot_id: s.lot_id, qte: s.qte, type: 'sortie_of', motif: `Coupe OF ${of.numero}`, ref_doc: of.numero });
    for (const d of res.detail) detail.push({ article_id: s.article_id, lot_id: d.lot_id, qte: d.qte });
    parArticle[s.article_id] = r3((parArticle[s.article_id] || 0) + s.qte);
  }
  await PR.consommerReservations(c, of.numero, parArticle);
  return detail;
}

/** Recalcule cumuls, états des étapes, parties v1 (affectations / pointages) et statut de l'OF depuis les déclarations. */
async function recalculer(c, of) {
  const decl = (await c.query('select etape, action, qtes, rebuts from prod.of_declarations where of_id = $1 and not annule order by id', [of.id])).rows;
  const etapes = await etapesDe(c, of.id, true);
  const totalOF = total(of.tailles_couleurs);
  const etatsPartie = { 1: [], 2: [], 3: [] };
  let rebutsAvant = 0;
  for (const e of etapes) {
    const d = decl.filter((x) => x.etape === e.etape);
    const faites = versMap(d.filter((x) => x.action === 'fait').flatMap((x) => x.qtes));
    const env = versMap(d.filter((x) => x.action === 'envoyer').flatMap((x) => x.qtes));
    const rebuts = total(d.filter((x) => x.action === 'fait').flatMap((x) => x.rebuts || []));
    const nf = total(versTab(faites)), ne = total(versTab(env));
    // 0.22.18 : le rebut réduit l'objectif des étapes suivantes ; une étape est finie quand tout est envoyé ou rebuté
    const objectif = Math.max(0, r3(totalOF - rebutsAvant));
    const finale = e.etape === 'finition';
    const terminee = nf >= objectif - EPS && (finale || r3(ne + rebuts) >= nf - EPS);
    const etat = terminee ? 'terminee' : (d.length ? 'en_cours' : 'en_attente');
    await c.query(`update prod.of_etapes set qtes_faites = $2, qtes_envoyees = $3, etat = $4,
        commence_le = case when $4 = 'en_attente' then null else coalesce(commence_le, now()) end,
        termine_le = case when $4 = 'terminee' then coalesce(termine_le, now()) else null end where id = $1`,
    [e.id, JSON.stringify(versTab(faites)), JSON.stringify(versTab(env)), etat]);
    etatsPartie[PARTIE[e.etape]].push(etat);
    rebutsAvant = r3(rebutsAvant + rebuts);
  }
  for (const n of [1, 2, 3]) {
    const L = etatsPartie[n];
    const etat = !L.length ? 'sans_objet' : L.every((x) => x === 'terminee') ? 'validee' : L.some((x) => x !== 'en_attente') ? 'en_cours' : 'en_attente';
    await c.query('update prod.of_parties set etat = $3 where of_id = $1 and partie = $2', [of.id, n, etat]);
  }
  const fin = etapes.length && (await c.query(`select etat from prod.of_etapes where of_id = $1 and etape = 'finition'`, [of.id])).rows[0]?.etat === 'terminee';
  const statut = fin ? 'termine' : decl.length ? 'en_cours' : 'cree';
  await c.query(`update prod.of set statut = $2, termine_le = $3, version = version + 1, maj_le = now() where id = $1`, [of.id, statut, fin ? new Date().toISOString() : null]);
  return statut;
}

/** Contrôle les quantités d'une déclaration : lignes de l'OF, plafond par ligne. */
function controlerQtes(of, qtes, plafond, deja, libelle) {
  const ordre = versMap(of.tailles_couleurs);
  const ajout = versMap(qtes);
  for (const [k, q] of ajout) {
    const [t, co] = JSON.parse(k);
    if (!ordre.has(k)) throw leve('ligne_inconnue', `« ${t} ${co} » ne fait pas partie de cet OF.`);
    const max = plafond.get(k) || 0, d = deja.get(k) || 0;
    if (d + q > max + EPS) throw leve('quantite_trop_grande', `« ${t} ${co} » : ${r3(Math.max(0, max - d))} pièce(s) ${libelle} au plus.`);
  }
  return ajout;
}

/** Déplace des paquets d'une étape vers la suivante. codes fournis : ceux-là ; sinon paquets entiers des lignes envoyées (FIFO). */
async function deplacerPaquets(c, u, of, de, vers, qtes, codes, posteId) {
  let choisis = [];
  if (codes && codes.length) {
    choisis = (await c.query(`select id, code, taille, couleur, qte::float8 qte, etape_courante from prod.paquets where of_id = $1 and code = any($2) and statut = 'actif' for update`, [of.id, codes])).rows;
    const manquants = codes.filter((x) => !choisis.some((p) => p.code === x));
    if (manquants.length) throw leve('paquet_inconnu', `Paquet(s) inconnu(s) sur cet OF : ${manquants.join(', ')}.`);
    const ailleurs = choisis.filter((p) => p.etape_courante !== de);
    if (ailleurs.length) throw leve('paquet_ailleurs', `Paquet(s) pas à l'étape ${NOM[de]} : ${ailleurs.map((p) => `${p.code} (${NOM[p.etape_courante] || p.etape_courante})`).join(', ')}.`);
  } else {
    const besoin = versMap(qtes);
    const dispo = (await c.query(`select id, code, taille, couleur, qte::float8 qte from prod.paquets where of_id = $1 and etape_courante = $2 and statut = 'actif' order by numero for update`, [of.id, de])).rows;
    for (const p of dispo) {
      const k = cle(p.taille, p.couleur), reste = besoin.get(k) || 0;
      if (p.qte <= reste + EPS) { choisis.push(p); besoin.set(k, r3(reste - p.qte)); }
    }
  }
  for (const p of choisis) {
    await c.query(`update prod.paquets set etape_courante = $2, marque = marque or $3 where id = $1`, [p.id, vers, de === 'controle_marquage']);
    await c.query('insert into prod.paquet_mouvements (paquet_id, de, vers, poste_id, utilisateur) values ($1,$2,$3,$4,$5)', [p.id, de, vers, posteId || null, u.id]);
  }
  return choisis;
}

/** Déclaration d'une étape : commencer / fait / envoyer. */
async function declarer(c, u, ofId, etape, action, { qtes = [], sorties = [], paquets = [], poste_id = null, remarques = '', rebuts = [], motif_rebut = '' } = {}) {
  const of = (await c.query('select * from prod.of where id = $1 for update', [ofId])).rows[0];
  if (!of) throw leve('introuvable', 'Ordre de fabrication introuvable.', 404);
  if (of.circuit !== 'v2') throw leve('circuit_v1', 'Cet OF suit le circuit en 3 parties : utilisez Commencer / Valider de la partie.', 409);
  if (['annule', 'termine'].includes(of.statut)) throw leve('of_ferme', 'Cet OF est ' + (of.statut === 'annule' ? 'annulé' : 'terminé') + '.');
  const etapes = await etapesDe(c, of.id, true);
  const i = etapes.findIndex((e) => e.etape === etape);
  if (i < 0) throw leve('etape_inconnue', `Étape « ${NOM[etape] || etape} » absente de cet OF${[...MARQUAGES, 'controle_marquage'].includes(etape) ? ' (le produit n’a pas ce marquage)' : ''}.`);
  const e = etapes[i];
  if (poste_id) {
    const p = (await c.query('select p.id, p.type, p.actif, p.techniques, p.atelier_id, a.libelle usine from prod.postes p join prod.ateliers a on a.id = p.atelier_id where p.id = $1', [poste_id])).rows[0];
    if (!p || !p.actif) throw leve('poste_inconnu', 'Poste inconnu ou désactivé.');
    if (!etapesDuPoste(p).includes(etape)) throw leve('poste_incompatible', `Le poste ${p.type === 'marquage' ? 'de marquage (' + ((p.techniques || []).join(', ') || 'aucune technique') + ')' : '« ' + p.type + ' »'} ne déclare pas l'étape ${NOM[etape]}.`);
    if (MARQUAGES.includes(etape)) {
      const lieux = await lieuxMarquage(c, of.atelier_id, etape);
      if (lieux.length && !lieux.some((l) => l.id === Number(p.atelier_id))) throw leve('poste_autre_usine', `${NOM[etape]} de cet OF : à faire chez ${lieux.map((l) => l.nom).join(' ou ')}, pas sur ce poste.`);
    } else if (Number(p.atelier_id) !== Number(of.atelier_id)) throw leve('poste_autre_usine', `Cet OF est fabriqué dans une autre usine : le poste ${String(p.usine).split(' — ')[0]} ne déclare pas son étape ${NOM[etape]}.`);
  }
  const rebutPrononce = versTab(versMap(rebuts));
  if (rebutPrononce.length && action !== 'fait') throw leve('rebut_sur_envoyer', 'Le rebut se déclare avec « fait », pas avec « envoyer ».');
  if (rebutPrononce.length && String(motif_rebut || '').trim().length < 3) throw leve('motif_rebut_manquant', 'Indiquez le motif du rebut (au moins 3 caractères).');
  const recu = recues(of, etapes, etape);
  if (total(versTab(recu)) <= EPS) throw leve('rien_recu', `${NOM[etape]} : rien n'a encore été envoyé par l'étape ${NOM[etapes[i - 1].etape]}.`);
  let qDecl = [], sortiesDetail = [], deplaces = [];
  if (action === 'commencer') {
    if (e.etat !== 'en_attente') throw leve('deja_commencee', `${NOM[etape]} est déjà commencée.`);
  } else if (action === 'fait') {
    if (!qtes.length && !rebutPrononce.length) throw leve('qtes_manquantes', 'Indiquez les quantités faites.');
    // le rebut est consommé par l'étape (il compte dans le fait) mais n'entre jamais en stock
    const combine = versTab(versMap([...(qtes || []), ...rebutPrononce]));
    controlerQtes(of, combine, recu, versMap(e.qtes_faites), 'restant à faire');
    qDecl = combine;
    if (etape === 'coupe') sortiesDetail = await sortiesCoupe(c, u, of, qDecl, sorties);
    if (etape === 'finition') {
      const mr = versMap(rebutPrononce), bonnes = [];
      for (const v of versTab(versMap(qDecl))) {
        const g = r3(v.qte - (mr.get(cle(v.taille, v.couleur)) || 0));
        if (g > EPS) bonnes.push({ taille: v.taille, couleur: v.couleur, qte: g });
      }
      for (const v of bonnes) await ST.entreePF(c, u, { produit_id: of.produit_id, taille: v.taille, couleur: v.couleur, qte: v.qte, type: 'entree_of', motif: `Finition OF ${of.numero}`, ref_doc: String(of.id), ref_num: of.numero });
    }
  } else if (action === 'envoyer') {
    if (i === etapes.length - 1) throw leve('derniere_etape', 'La finition est la dernière étape : déclarez « fait », les pièces entrent en stock.');
    const suivante = etapes[i + 1].etape;
    if (paquets.length && !qtes.length) {
      const ps = (await c.query(`select taille, couleur, qte::float8 qte from prod.paquets where of_id = $1 and code = any($2) and statut = 'actif'`, [of.id, paquets])).rows;
      qtes = ps;
    }
    if (!qtes.length) throw leve('qtes_manquantes', 'Indiquez les quantités ou les paquets envoyés.');
    const rbEtape = versMap((await c.query(`select rebuts from prod.of_declarations where of_id = $1 and etape = $2 and action = 'fait' and not annule`, [of.id, etape])).rows.flatMap((x) => x.rebuts || []));
    const faitsUtiles = new Map(versMap(e.qtes_faites));
    for (const [k, v] of rbEtape) faitsUtiles.set(k, r3((faitsUtiles.get(k) || 0) - v));
    controlerQtes(of, qtes, faitsUtiles, versMap(e.qtes_envoyees), 'faite(s) et non envoyée(s)');
    qDecl = versTab(versMap(qtes));
    // retour du marquage : tous les paquets de la ligne doivent être revenus avant de partir à l'assemblage
    if (etape === 'controle_marquage') {
      const lignes = qDecl.map((q) => cle(q.taille, q.couleur));
      const absents = (await c.query(`select code, taille, couleur from prod.paquets where of_id = $1 and statut = 'actif' and etape_courante = any($2) order by numero`, [of.id, MARQUAGES])).rows
        .filter((p) => lignes.includes(cle(p.taille, p.couleur)));
      if (absents.length) throw leve('paquets_au_marquage', `Paquets pas encore revenus du marquage : ${absents.map((p) => p.code).join(', ')}. Récupérez-les avant d'envoyer la ligne à l'assemblage.`);
    }
    if (etape === 'coupe') deplaces = [];
    else {
      const ps = await deplacerPaquets(c, u, of, etape, suivante, qDecl, paquets, poste_id);
      // à partir du contrôle, les pièces circulent en paquets entiers : l'envoi doit correspondre aux paquets déplacés
      const mp = versMap(ps), mq = versMap(qDecl);
      for (const [k, n] of mq) if (Math.abs((mp.get(k) || 0) - n) > EPS) {
        const [t, co] = JSON.parse(k);
        throw leve('paquets_incomplets', `« ${t} ${co} » : ${n} pièce(s) à envoyer mais ${mp.get(k) || 0} en paquets entiers à l'étape ${NOM[etape]}. ${etape === 'controle' ? 'Créez les paquets d’abord, ou' : ''} envoyez des paquets entiers (scannez-les).`);
      }
      deplaces = ps.map((p) => p.code);
    }
  } else throw leve('action_inconnue', 'Action inconnue.');
  const d = (await c.query(`insert into prod.of_declarations (of_id, etape, action, qtes, sorties, paquets, poste_id, remarques, utilisateur, rebuts, motif_rebut)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
  [of.id, etape, action, JSON.stringify(qDecl), JSON.stringify(sortiesDetail), JSON.stringify(deplaces), poste_id, String(remarques || '').slice(0, 500), u.id,
   JSON.stringify(rebutPrononce), rebutPrononce.length ? String(motif_rebut || '').trim().slice(0, 200) : null])).rows[0];
  const statut = await recalculer(c, of);
  return { of, declaration_id: Number(d.id), statut, paquets: deplaces, sorties_mp: sortiesDetail.length, rebuts: total(rebutPrononce) };
}

/** Annulation d'une déclaration (responsable + motif) : effets inversés, aval vérifié, état recalculé. */
async function annulerDeclaration(c, u, ofId, did, motif) {
  const of = (await c.query('select * from prod.of where id = $1 for update', [ofId])).rows[0];
  if (!of) throw leve('introuvable', 'Ordre de fabrication introuvable.', 404);
  if (of.statut === 'annule') throw leve('of_annule', 'Cet OF est annulé.');
  const d = (await c.query('select * from prod.of_declarations where id = $1 and of_id = $2 for update', [did, of.id])).rows[0];
  if (!d) throw leve('introuvable', 'Déclaration introuvable.', 404);
  if (d.annule) throw leve('deja_annulee', 'Cette déclaration est déjà annulée.');
  const etapes = await etapesDe(c, of.id, true);
  const i = etapes.findIndex((e) => e.etape === d.etape), e = etapes[i];
  const q = versMap(d.qtes);
  for (const [k, n] of q) {
    const [t, co] = JSON.parse(k);
    if (d.action === 'fait' && (versMap(e.qtes_faites).get(k) || 0) - n < (versMap(e.qtes_envoyees).get(k) || 0) - EPS)
      throw leve('aval_engage', `« ${t} ${co} » : ces pièces ont déjà été envoyées à l'étape suivante. Annulez d'abord l'envoi.`);
    if (d.action === 'envoyer' && etapes[i + 1] && (versMap(e.qtes_envoyees).get(k) || 0) - n < (versMap(etapes[i + 1].qtes_faites).get(k) || 0) - EPS)
      throw leve('aval_engage', `« ${t} ${co} » : l'étape ${NOM[etapes[i + 1].etape]} a déjà déclaré ces pièces faites. Annulez d'abord sa déclaration.`);
  }
  const m = `Annulation ${NOM[d.etape]} ${of.numero} : ${motif}`;
  if (d.action === 'fait' && d.etape === 'coupe') {
    const parArticle = {};
    for (const s of d.sorties || []) {
      await ST.retourLot(c, u, { lot_id: s.lot_id, qte: s.qte, type: 'retour', motif: m, ref_doc: of.numero });
      parArticle[s.article_id] = r3((parArticle[s.article_id] || 0) + s.qte);
    }
    await PR.reconstituerReservations(c, u, of.numero, parArticle);
  }
  if (d.action === 'fait' && d.etape === 'finition') {
    const mrFin = versMap(d.rebuts || []);
    const bonnesFin = versTab(versMap(d.qtes || [])).map((v) => ({ ...v, qte: r3(v.qte - (mrFin.get(cle(v.taille, v.couleur)) || 0)) })).filter((v) => v.qte > EPS);
    for (const v of bonnesFin) {
      await ST.sortiePF(c, u, { produit_id: of.produit_id, taille: v.taille, couleur: v.couleur, qte: v.qte, type: 'sortie', motif: m, ref_doc: String(of.id), ref_num: of.numero })
        .catch((x) => { if (x.code === 'stock_insuffisant') throw leve('stock_pf_insuffisant', 'Impossible d’annuler : ces pièces ont déjà quitté le stock (livrées). Passez par un ajustement d’inventaire.'); throw x; });
    }
  }
  if (d.action === 'envoyer' && (d.paquets || []).length && etapes[i + 1]) {
    const ps = (await c.query(`select id, code, etape_courante from prod.paquets where of_id = $1 and code = any($2) for update`, [of.id, d.paquets])).rows;
    const partis = ps.filter((p) => p.etape_courante !== etapes[i + 1].etape);
    if (partis.length) throw leve('aval_engage', `Paquet(s) déjà passés plus loin : ${partis.map((p) => p.code).join(', ')}.`);
    for (const p of ps) {
      await c.query(`update prod.paquets set etape_courante = $2, marque = case when $2 = 'controle_marquage' then false else marque end where id = $1`, [p.id, d.etape]);
      await c.query('insert into prod.paquet_mouvements (paquet_id, de, vers, utilisateur) values ($1,$2,$3,$4)', [p.id, etapes[i + 1].etape, d.etape, u.id]);
    }
  }
  await c.query('update prod.of_declarations set annule = true, motif = $2, annule_le = now(), annule_par = $3 where id = $1', [d.id, motif, u.id]);
  const statut = await recalculer(c, of);
  return { of, declaration: d, statut };
}

/** Génère les paquets au contrôle : quantités contrôlées (faites) pas encore en paquet, découpées par taille de paquet. */
async function genererPaquets(c, u, ofId, { taille_paquet, lignes } = {}) {
  const of = (await c.query('select o.*, a.taille_paquet_defaut from prod.of o left join prod.ateliers a on a.id = o.atelier_id where o.id = $1 for update of o', [ofId])).rows[0];
  if (!of) throw leve('introuvable', 'Ordre de fabrication introuvable.', 404);
  if (of.circuit !== 'v2') throw leve('circuit_v1', 'Les paquets concernent les OF du circuit par ateliers.', 409);
  if (['annule', 'termine'].includes(of.statut)) throw leve('of_ferme', 'Cet OF est fermé.');
  const ctrl = (await etapesDe(c, of.id, true)).find((e) => e.etape === 'controle');
  const faites = versMap(ctrl.qtes_faites);
  const rbCtrl = versMap((await c.query(`select rebuts from prod.of_declarations where of_id = $1 and etape = 'controle' and action = 'fait' and not annule`, [of.id])).rows.flatMap((x) => x.rebuts || []));
  for (const [k, v] of rbCtrl) faites.set(k, r3((faites.get(k) || 0) - v));
  const deja = versMap((await c.query(`select taille, couleur, qte::float8 qte from prod.paquets where of_id = $1 and statut = 'actif'`, [of.id])).rows);
  const tp = Math.max(1, Math.min(500, +taille_paquet || +of.taille_paquet_defaut || 20));
  const demandes = lignes && lignes.length ? lignes : versTab(faites).map((x) => ({ ...x, qte: r3(x.qte - (deja.get(cle(x.taille, x.couleur)) || 0)) }));
  let num = (await c.query('select coalesce(max(numero), 0) n from prod.paquets where of_id = $1', [of.id])).rows[0].n;
  const crees = [];
  for (const l of demandes) {
    const k = cle(l.taille, l.couleur);
    const reste = r3((faites.get(k) || 0) - (deja.get(k) || 0));
    let q = r3(+l.qte || 0);
    if (q <= EPS) continue;
    if (q > reste + EPS) throw leve('quantite_trop_grande', `« ${l.taille || ''} ${l.couleur || ''} » : ${Math.max(0, reste)} pièce(s) contrôlée(s) pas encore en paquet.`);
    while (q > EPS) {
      const n = Math.min(tp, q);
      num += 1;
      const code = `${of.numero}-${String(num).padStart(3, '0')}`;
      const r = (await c.query(`insert into prod.paquets (code, of_id, numero, commande_numero, taille, couleur, qte, matelas, rouleau, etape_courante, cree_par)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'controle',$10) returning id`,
      [code, of.id, num, of.commande_numero, String(l.taille || '').trim(), String(l.couleur || '').trim(), r3(n), String(l.matelas || '').slice(0, 40), String(l.rouleau || '').slice(0, 40), u.id])).rows[0];
      await c.query(`insert into prod.paquet_mouvements (paquet_id, de, vers, utilisateur) values ($1, '', 'controle', $2)`, [r.id, u.id]);
      crees.push({ id: Number(r.id), code, taille: String(l.taille || '').trim(), couleur: String(l.couleur || '').trim(), qte: r3(n) });
      q = r3(q - n);
      deja.set(k, r3((deja.get(k) || 0) + n));
    }
  }
  if (!crees.length) throw leve('rien_a_emballer', 'Aucune pièce contrôlée à mettre en paquet (déclarez d’abord le contrôle « fait »).');
  return { of, paquets: crees, taille_paquet: tp };
}

module.exports = { ETAPES, MARQUAGES, NOM, PARTIE, ETAPES_POSTE, etapesDuPoste, techniquesProduit, lieuxMarquage, listeEtapes, initialiserV2, etapesDe, recues, declarer, annulerDeclaration, genererPaquets, recalculer, versMap, versTab, total, cle };
