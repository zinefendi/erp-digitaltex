'use strict';
// 0.20.0 (contrat v2, « Flux v2 ») — commandes du Studio 3D dans la base STUDIO.
//   en_preparation ──Terminer──▶ terminee ──Rouvrir──▶ en_modification ──Terminer──▶ terminee (même numéro CMD)
//   en_preparation ──Abandonner──▶ abandonnee (seulement si jamais terminée ; sinon annulation dans la Gestion)
// « Terminer » : ① transaction GESTION (A2 : techniques.enregistrerCommandeStudio → commande « attente_accord », FF/FC)
//                ② VC (prix unitaire net + quantités par taille) → studio.documents_vc, versions figées, statut terminee.
// Idempotence : clé d'opération (studio.operations). ① déjà fait → jamais refait pour la même clé ; si ② échoue,
// le rejeu reprend à ② ; si l'enregistrement de la clé lui-même a échoué, A2 retrouve la commande Gestion par
// studio_commande_id (mise à jour, pas de création) → jamais deux numéros pour une commande Studio.
// Le Studio n'écrit JAMAIS un client ni un produit (lus dans la Gestion par lib/studio.js). Les prix ne partent que vers
// un compte qui voit « prix » ou « prix_produits » ; la remise seulement avec « prix ».
const { pool, transaction } = require('./db');
const S = require('./securite');
const D = require('./droits');
const ST = require('./studio');
const RB = require('./routes-studio-brouillons');   // 0.22.17 : brouillons de fiches

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const leve = ST.leve;
const capte = (reply) => (e) => {
  if (e.statusCode && e.code && /^[a-z_]+$/.test(e.code)) return erreur(reply, e.statusCode, e.code, e.message, e.extra);
  if (e.reponse) return erreur(reply, ...e.reponse);
  throw e;
};
const txt = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const r3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const jour = () => new Date().toISOString().slice(0, 10);
// date pg (type date → Date à minuit LOCAL) : formatée en local, jamais via toISOString (décalage de fuseau)
const iso = (d) => { if (!d) return ''; if (typeof d === 'string') return d.slice(0, 10); const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const ID = { type: 'object', properties: { id: { type: 'integer' } } };
const IDL = { type: 'object', properties: { id: { type: 'integer' }, ligne: { type: 'integer' } } };
const STATUTS = { en_preparation: 'En préparation', terminee: 'Terminée (dans la Gestion)', en_modification: 'En modification', abandonnee: 'Abandonnée' };
const MODIFIABLES = ['en_preparation', 'en_modification'];
const CLE = /^[A-Za-z0-9_-]{8,64}$/;
const DETAIL = { type: 'array', maxItems: 400, items: { type: 'object', required: ['qte'], additionalProperties: false, properties: {
  couleur: { type: 'string', maxLength: 60 }, taille: { type: 'string', maxLength: 30 }, qte: { type: 'number' } } } };

const peutComposer = (eff) => D.peut(eff, 'infographie.fiches', 'modifier') || D.peut(eff, 'commercial.commandes', 'modifier');
const peutCreer = (eff) => D.peut(eff, 'infographie.fiches', 'creer') || D.peut(eff, 'commercial.commandes', 'creer');
const peutLire = (eff) => D.peut(eff, 'infographie.fiches', 'lire') || D.peut(eff, 'commercial.commandes', 'lire');
const voitPrixLignes = (eff) => D.voit(eff, 'prix') || D.voit(eff, 'prix_produits');
const garde = (test, message) => async (req, reply) => {
  const r = await S.exigerConnexion()(req, reply); if (reply.sent) return r;
  if (!test(req.droits)) return reply.code(403).send({ erreur: 'interdit', message });
};
const LECTURE = garde(peutLire, 'Vos droits ne permettent pas de consulter les commandes du Studio.');
const COMPOSITION = garde(peutComposer, 'Vos droits ne permettent pas de composer une commande.');
const CREATION = garde(peutCreer, 'Vos droits ne permettent pas d’ouvrir une commande.');

/** Points d'arrêt pour les tests (panne simulée entre ① et ②). Jamais activés en production. */
const _pannes = { apresGestion: false, avantFin: false };

// ------------------------------------------------------------------ lecture
async function lireCommande(cs, id, verrou) {
  const b = (await cs.query(`select * from studio.commandes where id = $1 ${verrou ? 'for update' : ''}`, [id])).rows[0];
  if (!b) throw leve('introuvable', 'Commande introuvable.', 404);
  return b;
}
async function lignesDe(cs, ids) {
  if (!ids.length) return new Map();
  const r = (await cs.query(`select l.*, v.numero version_numero, v.figee, v.composition, v.vignette version_vignette
    from studio.commande_lignes l left join studio.versions v on v.id = l.version_id where l.commande_id = any($1::bigint[]) order by l.commande_id, l.ordre, l.id`, [ids])).rows;
  const m = new Map(ids.map((i) => [Number(i), []]));
  for (const l of r) m.get(Number(l.commande_id)).push(l);
  return m;
}
const pieces = (l) => (l.detail || []).reduce((s, x) => s + (+x.qte || 0), 0);

/** Ligne vue par un compte : prix unitaire seulement si autorisé, remise seulement avec « prix », jamais de coût. */
function ligneVue(eff, l, taillants = {}) {
  const prix = voitPrixLignes(eff), remise = D.voit(eff, 'prix');
  const comp = l.composition || {};
  return {
    id: Number(l.id), ordre: l.ordre, produit_id: Number(l.produit_id), reference: l.reference, designation: l.designation, modele_id: l.modele_id,
    couleur: l.couleur, couleurs: [...new Set((l.detail || []).map((x) => x.couleur))], detail: l.detail || [], quantites: l.quantites || {}, pieces: pieces(l),
    saison_id: l.saison_id === null ? null : Number(l.saison_id), saison_code: l.saison_code, commentaire: l.commentaire, staff: comp.staff || '',
    fiche_client_id: l.fiche_client_id && Number(l.fiche_client_id), version_id: l.version_id && Number(l.version_id), version: l.version_numero || null, version_figee: !!l.figee,
    taillant: taillants[Number(l.produit_id)] || undefined,
    ...(prix ? { pu: l.prix_affiche === null ? null : Number(l.prix_affiche) } : {}), ...(remise ? { remise: Number(l.remise) || 0 } : {}),
  };
}
function vue(eff, b, lignes = [], extra = {}) {
  const L = lignes.map((l) => ligneVue(eff, l, extra.taillants));
  const { taillants, ...reste } = extra;
  return {
    id: Number(b.id), client_id: b.client_id, client_nom: b.client_nom, saison_id: b.saison_id === null ? null : Number(b.saison_id), saison_code: b.saison_code,
    bc_client: b.bc_client, livraison: iso(b.livraison), note: b.note, statut: b.statut, statut_libelle: STATUTS[b.statut] || b.statut,
    commande_id: b.commande_id, numero_cmd: b.numero_cmd, commande_numero: b.numero_cmd, version: b.version,
    lignes: L, produits: L.length, pieces: L.reduce((s, l) => s + l.pieces, 0), archive_le: b.archive_le, archive_motif: b.archive_motif,
    cree_le: b.cree_le, maj_le: b.modifie_le, ...reste,
  };
}
async function vueComplete(eff, cs, id) {
  const b = await lireCommande(cs, id);
  const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
  const docs = (await cs.query(`select id, code, fichier_id, page, numero_cmd, reference, couleur, version_id, cree_le from studio.documents_vc where commande_id = $1 order by cree_le, id`, [b.id])).rows;
  const fichiers = [...new Set(docs.map((d) => Number(d.fichier_id)))];
  const documents_vc = voitPrixLignes(eff) ? fichiers.map((f, i) => {
    const pages = docs.filter((d) => Number(d.fichier_id) === f);
    return { indice: i + 1, fichier_id: f, numero_cmd: pages[0].numero_cmd, cree_le: pages[0].cree_le, pages: pages.map((p) => ({ id: Number(p.id), code: p.code, reference: p.reference, couleur: p.couleur })),
      url: `/api/studio/commandes/${b.id}/visuel/${i + 1}` };
  }).reverse() : [];
  const taillants = Object.fromEntries((await pool.query('select id, taillant from pf.produits where id = any($1::bigint[])', [L.map((l) => l.produit_id)])).rows
    .map((p) => [Number(p.id), require('./produits-finis').normaliserTaillant(p.taillant || [])]));
  const motif = b.statut === 'en_modification' ? (await pool.query(`select details->>'motif' m from noyau.audit where action = 'commande_studio_rouverte' and entite_id = $1 order by id desc limit 1`, [String(b.id)])).rows[0]?.m || '' : '';
  return vue(eff, b, L, { documents_vc, rouvert_motif: motif, taillants });
}

// ------------------------------------------------------------------ contrôles
const exigeStatut = (b, ...ok) => {
  if (ok.includes(b.statut)) return;
  if (b.statut === 'terminee') throw leve('commande_terminee', 'Commande terminée : elle est dans la Gestion. Cliquez sur « Rouvrir » pour la modifier.', 409);
  if (b.statut === 'abandonnee') throw leve('commande_abandonnee', 'Cette commande est abandonnée (elle reste consultable).', 409);
  throw leve('statut_invalide', `Action impossible au statut « ${STATUTS[b.statut] || b.statut} ».`, 409);
};
const exigeVersion = (b, v) => { if (v !== undefined && v !== null && b.version !== v) throw leve('conflit_version', 'Commande modifiée entre-temps sur un autre poste. Rechargez.', 409); };
// 0.21.0 : version OBLIGATOIRE (retrait de ligne, archiver, désarchiver) — absente → 400 version_obligatoire
const MSG_VERSION = 'Numéro de version de la commande manquant : rechargez la commande puis recommencez.';
const exigeVersionObligatoire = (b, v) => {
  if (v === undefined || v === null || v === '') throw leve('version_obligatoire', MSG_VERSION);
  exigeVersion(b, v);
};

/** Quantités contrôlées contre le taillant du produit (normaliserTaillant). */
function controlerDetail(detail, taillant, reference) {
  const T = (taillant || []).map(String);
  const out = [];
  for (const x of Array.isArray(detail) ? detail : []) {
    const q = Number(x.qte);
    if (!Number.isInteger(q) || q < 0 || q > 9999) throw leve('quantite_invalide', `Quantité invalide pour ${txt(x.couleur, 60) || 'la couleur'} taille ${txt(x.taille, 30) || 'unique'} (${reference}) : entier de 0 à 9 999.`);
    const taille = txt(x.taille, 30).toUpperCase();
    if (T.length && taille && !T.includes(taille)) throw leve('taille_inconnue', `La taille « ${taille} » n’existe pas pour ${reference} (tailles : ${T.join(' ')}).`);
    if (q > 0) out.push({ couleur: txt(x.couleur, 60), taille, qte: q });
  }
  const vu = new Set();
  for (const x of out) { const k = x.couleur + '|' + x.taille; if (vu.has(k)) throw leve('quantite_invalide', `${reference} : la case ${x.couleur || '—'} × ${x.taille || 'TU'} est saisie deux fois.`); vu.add(k); }
  return out;
}
const parTaille = (detail) => detail.reduce((o, x) => { o[x.taille || 'TU'] = (o[x.taille || 'TU'] || 0) + x.qte; return o; }, {});

/** Fiche client × produit × saison (décision 12.1 + saisons), créée au premier usage. */
async function ficheClient(cs, b, p, sai) {
  const code = sai ? sai.code : '';
  await cs.query(`insert into studio.fiches_client (client_id, client_nom, produit_id, reference, designation, saison_id, saison_code)
    values ($1,$2,$3,$4,$5,$6,$7) on conflict (client_id, produit_id, saison_code) do nothing`, [b.client_id, b.client_nom, p.id, p.reference, txt(p.designation, 160), sai ? sai.id : null, code]);
  const f = (await cs.query('select * from studio.fiches_client where client_id = $1 and produit_id = $2 and saison_code = $3 for update', [b.client_id, p.id, code])).rows[0];
  if (f.archive_le) await cs.query('update studio.fiches_client set archive_le = null where id = $1', [f.id]);
  return f;
}
/** Nouvelle version (non figée) d'une fiche client, rattachée à la commande. */
async function nouvelleVersion(cs, req, f, b, composition, vignette, figee = false) {
  const n = f.derniere_version + 1;
  const v = (await cs.query(`insert into studio.versions (fiche_client_id, numero, composition, vignette, figee, commande_id, cree_par) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [f.id, n, composition, txt(vignette, 400000), figee, b.id, req.utilisateur.id])).rows[0];
  await cs.query('update studio.fiches_client set derniere_version = $2 where id = $1', [f.id, n]);
  f.derniere_version = n;
  return v;
}
async function toucher(cs, id) {
  await cs.query('update studio.commandes set version = version + 1, modifie_le = now() where id = $1', [id]);
}
async function saisonLigne(body, b, p) {
  if (body.saison_id !== undefined && body.saison_id !== null) return ST.exigerSaison(body.saison_id);
  // 0.21.0 : par défaut (aucune saison choisie), seulement une saison ACTIVE — celle de la commande, sinon celle du produit
  if (b.saison_id) { const s = await ST.saison(b.saison_id); if (s && s.active) return s; }
  return ST.saisonParDefaut(p.collection);
}

// ------------------------------------------------------------------ Gestion : commande liée
async function commandeGestion(db, id) {
  if (!id) return null;
  return (await db.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [id])).rows[0]?.donnees || null;
}
/** BL, facture ou OF déjà rattachés à une commande Gestion. */
async function engagements(db, o) {
  const id = String(o.id);
  const bl = (await db.query(`select count(*)::int n from commercial.documents where collection = 'bls' and donnees->>'orderId' = $1 and coalesce(donnees->>'status', '') <> 'annule'`, [id])).rows[0].n;
  const fa = (await db.query(`select count(*)::int n from commercial.documents where collection = 'invoices' and (donnees->>'orderId' = $1 or donnees->'orderIds' ? $1) and coalesce(donnees->>'status', '') <> 'annulee'`, [id])).rows[0].n;
  const of = (await db.query(`select count(*)::int n from prod.of where commande_id = $1 and statut <> 'annule'`, [id])).rows[0].n;
  return { bl, factures: fa, of };
}

// ------------------------------------------------------------------ Terminer
/** Lignes envoyées à A2 et au VC : une entrée par produit × couleur (detail filtré). */
function eclater(L) {
  const out = [];
  for (const l of L) {
    const comp = l.composition || {};
    const couleurs = [...new Set((l.detail || []).map((x) => x.couleur))];
    for (const c of couleurs.length ? couleurs : ['']) {
      out.push({ l, couleur: c, detail: (l.detail || []).filter((x) => x.couleur === c), comp,
        couleursComp: (comp.couleurs || []).filter((x) => !c || x.nom === c) });
    }
  }
  return out;
}

async function terminer(req, id, { version, cle }) {
  const eff = req.droits;
  // ① sous verrou de la commande Studio : la commande Gestion est créée (ou mise à jour) une seule fois par clé
  const etape1 = await ST.transactionStudio(async (cs) => {
    const b = await lireCommande(cs, id, true);
    const op = (await cs.query('select * from studio.operations where cle = $1', [cle])).rows[0];
    if (op && Number(op.commande_id) !== Number(b.id)) throw leve('cle_invalide', 'Cette clé d’opération appartient à une autre commande : recommencez « Terminer ».', 409);
    if (op && op.etape === 'fini') return { fini: op.resultat };
    exigeStatut(b, ...MODIFIABLES); exigeVersion(b, version);
    const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
    if (!L.length) throw leve('vide', 'Cette commande n’a aucun produit : ajoutez au moins un produit avant de terminer.');
    for (const l of L) {
      if (!pieces(l)) throw leve('quantites_manquantes', `${l.reference} : saisissez les quantités (couleurs × tailles).`);
      if (!(+l.prix_affiche > 0)) throw leve('prix_manquant', `${l.reference} : le prix est à 0. ${voitPrixLignes(eff) ? 'Saisissez le prix de la ligne' : 'Demandez au commercial de saisir le prix'} (ou complétez le prix du produit dans la Gestion).`);
    }
    // clé déjà passée par ① pour CETTE version de la commande : on reprend ce résultat. Si la commande a changé depuis
    // (panne puis modification), ① est refait : même commande Gestion (retrouvée par studio_commande_id), même numéro (contrôle A6)
    if (op && Number(op.resultat?._version) === Number(b.version)) return { b, L, gestion: op.resultat };
    // même commande, même version, déjà enregistrée dans la Gestion sous une autre clé (poste relancé) : on reprend ce résultat
    const autre = (await cs.query(`select resultat from studio.operations where commande_id = $1 and etape = 'gestion_ok' and (resultat->>'_version')::int = $2 order by cree_le desc limit 1`, [b.id, b.version])).rows[0];
    let gestion = autre?.resultat;
    if (!gestion) {
      // après « Rouvrir » : une ligne encore sur une version figée reçoit une nouvelle version (copie) → nouvelles FC/FF/VC
      for (const l of L) {
        if (!l.version_id || !l.figee) continue;
        const f = (await cs.query('select * from studio.fiches_client where id = $1 for update', [l.fiche_client_id])).rows[0];
        const nv = await nouvelleVersion(cs, req, f, b, l.composition || {}, l.version_vignette || '');
        await cs.query('update studio.commande_lignes set version_id = $2 where id = $1', [l.id, nv.id]);
        Object.assign(l, { version_id: nv.id, version_numero: nv.numero, figee: false });
      }
      const lignesA2 = eclater(L).map(({ l, couleur, detail, comp, couleursComp }) => ({
        produit_id: Number(l.produit_id), reference: l.reference, designation: l.designation, couleur, detail,
        pu: l.prix_affiche === null ? null : Number(l.prix_affiche), remise: Number(l.remise) || 0, staff: comp.staff || '',
        composition: { config: comp.config || {}, vues: comp.vues || {}, marquages: comp.marquages || {}, couleurs: couleursComp, vignette: l.version_vignette || '', commentaire: l.commentaire || comp.commentaire || '' },
        studio_version_id: l.version_id && Number(l.version_id), modele_id: l.modele_id || '', saison_id: l.saison_id && Number(l.saison_id), saison_code: l.saison_code,
      }));
      const A2 = require('./techniques');
      const r = await transaction((c) => A2.enregistrerCommandeStudio(c, req, {
        studio_commande_id: Number(b.id), commande_id: b.commande_id || undefined, client_id: b.client_id, saison_id: b.saison_id && Number(b.saison_id), saison_code: b.saison_code,
        bc_client: b.bc_client, livraison: iso(b.livraison), note: b.note, lignes: lignesA2,
        voitPrix: true }));   // l'id de la FC est conservé dans studio.operations ; la réponse le filtre selon le droit « prix » de l'appelant
      gestion = { ...r, _version: b.version };
    }
    await cs.query(`insert into studio.operations (cle, commande_id, etape, resultat) values ($1,$2,'gestion_ok',$3)
      on conflict (cle) do update set resultat = excluded.resultat where studio.operations.etape = 'gestion_ok'`, [cle, b.id, gestion]);
    return { b, L, gestion };
  });
  if (etape1.fini) return etape1.fini;
  if (_pannes.apresGestion) throw new Error('panne simulée entre la Gestion et le Studio');

  // ② VC (rangé en Gestion, indexé dans la base Studio), versions figées, commande terminée
  return ST.transactionStudio(async (cs) => {
    const b = await lireCommande(cs, id, true);
    const op = (await cs.query('select * from studio.operations where cle = $1 for update', [cle])).rows[0];
    if (!op) throw leve('cle_invalide', 'Opération introuvable : recommencez « Terminer ».', 409);
    if (op.etape === 'fini') return op.resultat;
    exigeStatut(b, ...MODIFIABLES);
    const g = op.resultat;
    const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
    const cl = await ST.client(b.client_id);
    const devise = cl?.donnees?.type_client === 'export' && ['EUR', 'USD'].includes(cl.donnees.devise) ? cl.donnees.devise : 'DT';
    const indice = Number((await cs.query('select count(distinct fichier_id)::int n from studio.documents_vc where commande_id = $1', [b.id])).rows[0].n) + 1;
    const E = eclater(L);
    const lignesVC = E.map(({ l, couleur, detail, comp, couleursComp }) => ({
      fiche_id: l.fiche_client_id && Number(l.fiche_client_id), version: l.version_numero || 1, produit_id: Number(l.produit_id), reference: l.reference, designation: l.designation,
      collection: l.saison_code, saison_code: l.saison_code, staff: comp.staff || '', couleur,
      detail: detail.map((x) => ({ couleur: x.couleur || '', taille: x.taille || '', qte: +x.qte || 0 })),   // 0.21.13 : quantités AFFICHÉES sur le VC
      vues: comp.vues || {}, marquages: comp.marquages || {}, couleurs: couleursComp.length ? couleursComp : (couleur ? [{ nom: couleur }] : []),
      vignette: l.version_vignette || '', commentaire: l.commentaire || '', pu_net: r3((+l.prix_affiche || 0) * (1 - (+l.remise || 0) / 100)), devise,
    }));
    const A2 = require('./techniques');
    const vc = await transaction(async (c) => {
      const r = await A2.produireVC(c, req, {
        entete: { commande: g.numero, client: b.client_nom, bc_client: b.bc_client, saison: b.saison_code, date_creation: jour(), livraison: iso(b.livraison),
          brouillon_id: Number(b.id), studio_commande_id: Number(b.id), indice },
        lignes: lignesVC, nom: `Visuel client ${g.numero} V${indice} - ${b.client_nom}.pdf`, cible_type: 'commande_en_cours', cible_id: b.id });
      return r;
    });
    // index VC (ajout seul) : une page par produit × couleur
    const vcIds = [];
    for (const [i, p] of (vc.pages || []).entries()) {
      const src = E.find((x) => x.l.reference === p.reference && x.couleur === (p.couleur || '')) || E[i] || E[0];
      const d = (await cs.query(`insert into studio.documents_vc (code, version_id, commande_id, numero_cmd, client_id, client_nom, saison_code, reference, couleur, fichier_id, page, vignette, cree_par)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
      [p.code || `VC-${g.numero}-${i + 1}`, src?.l.version_id || null, b.id, g.numero, b.client_id, b.client_nom, src?.l.saison_code || b.saison_code, p.reference || src?.l.reference || '',
        p.couleur ?? src?.couleur ?? '', vc.fichier.id, p.page || i + 1, String(p.vignette || '').slice(0, 400000), req.utilisateur.id])).rows[0];
      vcIds.push(Number(d.id));
    }
    // versions figées (commande_id renseigné AVANT ou EN figeant : une version figée ne change plus)
    await cs.query('update studio.versions set commande_id = $1, figee = true where id = any($2::bigint[]) and not figee', [b.id, L.map((l) => l.version_id).filter(Boolean)]);
    await cs.query(`update studio.commandes set statut = 'terminee', commande_id = $2, numero_cmd = $3, version = version + 1, modifie_le = now() where id = $1`, [b.id, String(g.commande_id), g.numero]);
    // 0.22.17 : les fiches en brouillon de cette commande deviennent de vraies lignes (aucun brouillon orphelin)
    await RB.promouvoirCommande(cs, b.id);
    // 0.21.0 : audit dans la transaction Studio (le statut « terminée » et sa trace sont validés ensemble)
    await ST.auditer(cs, req, 'commande_studio_terminee', { entite: 'commande_studio', entiteId: String(b.id),
      details: { numero: g.numero, commande_id: g.commande_id, client: b.client_nom, produits: L.length, vc: vc.fichier.id, cle } });
    if (_pannes.avantFin) throw new Error('panne simulée avant la fin');
    const resultat = {
      commande: await vueComplete(req.droits, cs, b.id), numero: g.numero, commande_id: g.commande_id,
      documents: { vc: vcIds, ff_commande: g.documents?.ff_commande ?? null, ...(D.voit(eff, 'prix') ? { fc_commande: g.documents?.fc_commande ?? null } : {}) },
    };
    // le résultat enregistré ne contient pas de prix (rejoué par un autre compte : relu avec SES droits)
    await cs.query(`update studio.operations set etape = 'fini', resultat = $2 where cle = $1`, [cle, { numero: g.numero, commande_id: g.commande_id, studio_commande_id: Number(b.id), documents: { vc: vcIds, ff_commande: g.documents?.ff_commande ?? null, fc_commande: g.documents?.fc_commande ?? null } }]);
    return resultat;
  });
}

module.exports = async function routesCommandesStudio(app) {
  // ============================================================ lectures Gestion (le Studio n'écrit ni client ni produit)
  app.get('/api/studio/clients', { preHandler: LECTURE }, async () => ST.clients());
  app.get('/api/studio/produits', { preHandler: LECTURE, schema: { querystring: { type: 'object', additionalProperties: false, properties: { client_id: { type: 'string', maxLength: 40 } } } } }, async (req) => {
    const prix = voitPrixLignes(req.droits);
    return (await ST.produitsPourClient(req.query.client_id)).map(({ prix_ht, catalogue_id, modele_3d, collection, ...p }) => ({
      ...p, collection, catalogue_id, modele_3d, ...(prix ? { prix_ht: prix_ht === null ? null : Number(prix_ht) } : {}) }));
  });

  // ============================================================ liste des commandes (filtres client, saison, n° CMD, statut)
  app.get('/api/studio/commandes', { preHandler: LECTURE, schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    statut: { type: 'string', enum: Object.keys(STATUTS) }, client: { type: 'string', maxLength: 40 }, saison: { type: 'string', maxLength: 20 },
    numero: { type: 'string', maxLength: 40 }, archivees: { type: 'boolean' }, q: { type: 'string', maxLength: 80 } } } } }, async (req) => {
    const q = req.query;
    const r = (await ST.poolStudio.query(`select * from studio.commandes
      where ($1::text is null or statut = $1) and ($2::text is null or client_id = $2) and ($3::text is null or saison_code = $3)
        and ($4::text is null or numero_cmd ilike '%' || $4 || '%')
        and (case when $5::boolean then archive_le is not null else archive_le is null end)
        and ($6::text is null or (client_nom || ' ' || bc_client || ' ' || numero_cmd || ' ' || note) ilike '%' || $6 || '%')
      order by modifie_le desc limit 500`, [q.statut || null, q.client || null, q.saison || null, q.numero || null, !!q.archivees, q.q || null])).rows;
    const L = await lignesDe(ST.poolStudio, r.map((b) => Number(b.id)));
    return r.map((b) => vue(req.droits, b, L.get(Number(b.id))));
  });

  app.get('/api/studio/commandes/:id', { preHandler: LECTURE, schema: { params: ID } }, async (req, reply) =>
    vueComplete(req.droits, ST.poolStudio, req.params.id).catch(capte(reply)));

  // Composition d'une ligne (rouvrir le produit dans le Studio)
  app.get('/api/studio/commandes/:id/lignes/:ligne', { preHandler: LECTURE, schema: { params: IDL } }, async (req, reply) => {
    const l = (await lignesDe(ST.poolStudio, [req.params.id])).get(req.params.id).find((x) => Number(x.id) === req.params.ligne);
    if (!l) return erreur(reply, 404, 'introuvable', 'Ligne introuvable.');
    return { ligne: ligneVue(req.droits, l), config_studio: (l.composition || {}).config || {}, vues: (l.composition || {}).vues || {}, version: l.version_numero, figee: !!l.figee };
  });

  // Réassort : dernière composition de ce client pour ce produit (toutes saisons)
  app.get('/api/studio/fiche-client', { preHandler: LECTURE, schema: { querystring: { type: 'object', required: ['client_id', 'produit_id'], additionalProperties: false, properties: {
    client_id: { type: 'string', maxLength: 40 }, produit_id: { type: 'integer' } } } } }, async (req) => {
    const v = (await ST.poolStudio.query(`select f.id, f.reference, f.saison_code, v.numero, v.composition, v.vignette, v.figee from studio.fiches_client f
      join studio.versions v on v.fiche_client_id = f.id where f.client_id = $1 and f.produit_id = $2 order by v.cree_le desc, v.id desc limit 1`, [req.query.client_id, req.query.produit_id])).rows[0];
    if (!v) return { fiche: null };
    return { fiche: { id: Number(v.id), reference: v.reference, saison_code: v.saison_code, version: v.numero, figee: v.figee, config_studio: (v.composition || {}).config || {}, vignette: v.vignette || '' } };
  });

  // ============================================================ 1. ouvrir une commande (client obligatoire et existant)
  app.post('/api/studio/commandes', { preHandler: CREATION, schema: { body: { type: 'object', additionalProperties: false, properties: {
    client_id: { type: 'string', maxLength: 40 }, saison_id: { type: 'integer', nullable: true }, bc_client: { type: 'string', maxLength: 80 },
    livraison: { type: 'string', format: 'date' }, note: { type: 'string', maxLength: 500 } } } } },
  async (req, reply) => {
    try {
      const cl = await ST.exigerClient(req.body.client_id);
      const sai = await ST.exigerSaison(req.body.saison_id);
      const b = await ST.transactionStudio(async (cs) => {
        const x = (await cs.query(`insert into studio.commandes (client_id, client_nom, saison_id, saison_code, bc_client, livraison, note, cree_par)
          values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [cl.id, cl.nom, sai ? sai.id : null, sai ? sai.code : '', txt(req.body.bc_client, 80), req.body.livraison || null, txt(req.body.note, 500), req.utilisateur.id])).rows[0];
        await ST.auditer(cs, req, 'commande_studio_ouverte', { entite: 'commande_studio', entiteId: String(x.id), details: { client: cl.nom, saison: sai?.code || undefined } });
        return x;
      });
      reply.code(201);
      return vue(req.droits, b, []);
    } catch (e) { return capte(reply)(e); }
  });

  // En-tête (saison, BC client, livraison, note)
  app.put('/api/studio/commandes/:id', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', required: ['version'], additionalProperties: false, properties: {
    version: { type: 'integer' }, saison_id: { type: 'integer', nullable: true }, bc_client: { type: 'string', maxLength: 80 }, livraison: { type: 'string', format: 'date', nullable: true }, note: { type: 'string', maxLength: 500 } } } } },
  async (req, reply) => {
    try {
      const sai = req.body.saison_id ? await ST.exigerSaison(req.body.saison_id) : null;
      return await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeStatut(b, ...MODIFIABLES); exigeVersion(b, req.body.version);
        const B = req.body;
        // 0.21.0 : changement d'en-tête audité (seulement les champs qui changent, avant / après)
        const av = { bc_client: b.bc_client, note: b.note, livraison: iso(b.livraison), saison: b.saison_code };
        const ap = { bc_client: B.bc_client !== undefined ? txt(B.bc_client, 80) : av.bc_client, note: B.note !== undefined ? txt(B.note, 500) : av.note,
          livraison: B.livraison !== undefined ? (B.livraison || '') : av.livraison, saison: B.saison_id !== undefined ? (sai ? sai.code : '') : av.saison };
        const champs = Object.keys(av).filter((k) => av[k] !== ap[k]);
        if (champs.length) await ST.auditer(cs, req, 'commande_studio_modifiee', { entite: 'commande_studio', entiteId: String(b.id),
          avant: Object.fromEntries(champs.map((k) => [k, av[k]])), apres: Object.fromEntries(champs.map((k) => [k, ap[k]])) });
        await cs.query(`update studio.commandes set bc_client = coalesce($2, bc_client), note = coalesce($3, note),
          livraison = case when $4 then $5::date else livraison end, saison_id = case when $6 then $7::bigint else saison_id end, saison_code = case when $6 then $8 else saison_code end,
          version = version + 1, modifie_le = now() where id = $1`,
        [b.id, B.bc_client !== undefined ? txt(B.bc_client, 80) : null, B.note !== undefined ? txt(B.note, 500) : null, B.livraison !== undefined, B.livraison || null, B.saison_id !== undefined, sai ? sai.id : null, sai ? sai.code : '']);
        return vueComplete(req.droits, cs, b.id);
      });
    } catch (e) { return capte(reply)(e); }
  });

  // ============================================================ 2-3. ajouter / remplacer un produit
  app.post('/api/studio/commandes/:id/lignes', { preHandler: COMPOSITION, bodyLimit: 16 * 1024 * 1024, schema: { params: ID, body: { type: 'object', required: ['version', 'produit_id', 'detail'], additionalProperties: false, properties: {
    version: { type: 'integer' }, produit_id: { type: 'integer' }, remplacer_fiche_id: { type: 'integer' }, remplacer_ligne_id: { type: 'integer' }, saison_id: { type: 'integer', nullable: true },
    modele_id: { type: 'string', maxLength: 80 }, config_studio: { type: 'object' }, vignette: { type: 'string', maxLength: 400000 }, staff: { type: 'string', maxLength: 60 },
    commentaire: { type: 'string', maxLength: 1000 }, pu: { type: 'number', minimum: 0, maximum: 1e7 }, detail: DETAIL, vues: { type: 'object' } } } } },
  async (req, reply) => {
    try {
      const B = req.body;
      const p = await ST.produit(B.produit_id);
      if (!p || p.annule) throw leve('produit_introuvable', 'Ce produit n’existe pas dans la Gestion ou a été annulé.', 404);
      const detail = controlerDetail(B.detail, p.taillant, p.reference);
      if (!detail.length) throw leve('quantites_manquantes', `${p.reference} : saisissez au moins une quantité (couleurs × tailles).`);
      const peutPrix = voitPrixLignes(req.droits);
      if (B.pu !== undefined && !peutPrix) throw leve('interdit', 'Modifier le prix d’une ligne demande de voir les prix.', 403);
      const rempId = B.remplacer_ligne_id ?? B.remplacer_fiche_id;
      let audit = null;
      const res = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeStatut(b, ...MODIFIABLES); exigeVersion(b, B.version);
        if (p.client_id && p.client_id !== b.client_id) throw leve('client_different', `Le produit ${p.reference} est réservé à un autre client.`);
        const sai = await saisonLigne(B, b, p);
        const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
        const remp = rempId ? L.find((l) => Number(l.id) === rempId) : null;
        if (rempId && !remp) throw leve('introuvable', 'Ligne à remplacer introuvable.', 404);
        if (remp && Number(remp.produit_id) !== p.id) throw leve('client_different', 'La ligne remplacée ne porte pas sur ce produit.');
        const couleurs = new Set(detail.map((x) => x.couleur));
        for (const l of L) {
          if (l === remp || Number(l.produit_id) !== p.id) continue;
          const dbl = (l.detail || []).find((x) => couleurs.has(x.couleur));
          if (dbl) throw leve('ligne_en_double', `Ce produit dans la couleur « ${dbl.couleur || '—'} » est déjà dans la commande : modifiez la ligne existante.`, 409);
        }
        const f = await ficheClient(cs, b, p, sai);
        const ancienne = remp && remp.version_id ? (await cs.query('select * from studio.versions where id = $1', [remp.version_id])).rows[0] : null;
        const comp = { ...(ancienne?.composition || {}), config: B.config_studio || ancienne?.composition?.config || {}, staff: B.staff !== undefined ? txt(B.staff, 60) : (ancienne?.composition?.staff || ''),
          commentaire: B.commentaire !== undefined ? txt(B.commentaire, 1000) : (ancienne?.composition?.commentaire || '') };
        if (B.vues) Object.assign(comp, { vues: B.vues.vues || {}, marquages: B.vues.marquages || {}, couleurs: B.vues.couleurs || [], trims: B.vues.trims || undefined });
        const vignette = B.vignette ?? ancienne?.vignette ?? '';
        let v;
        if (ancienne && !ancienne.figee && Number(ancienne.fiche_client_id) === Number(f.id)) {
          v = (await cs.query('update studio.versions set composition = $2, vignette = $3, commande_id = $4 where id = $1 returning *', [ancienne.id, comp, txt(vignette, 400000), b.id])).rows[0];
        } else v = await nouvelleVersion(cs, req, f, b, comp, vignette);   // première fois, ou version figée (après « Rouvrir ») → nouvelle version
        // 12.2 : prix initial = prix du produit (Gestion) ; modifiable par l'infographiste et le commercial (tracé)
        const avantPu = remp ? (remp.prix_affiche === null ? null : Number(remp.prix_affiche)) : null;
        const pu = B.pu !== undefined ? r3(B.pu) : (remp && avantPu !== null ? avantPu : r3(p.prix_ht));
        if (B.pu !== undefined && r3(pu) !== r3(remp ? avantPu : p.prix_ht)) audit = { reference: p.reference, avant: remp ? avantPu : r3(p.prix_ht), apres: pu };
        const vals = [b.id, p.id, p.reference, p.designation || p.reference, txt(B.modele_id, 80) || remp?.modele_id || (p.catalogue_id || ''), couleurs.size === 1 ? [...couleurs][0] : '',
          parTaille(detail), JSON.stringify(detail), pu, f.id, v.id, sai ? sai.id : null, sai ? sai.code : '', comp.commentaire];
        let ligneId;
        if (remp) {
          await cs.query(`update studio.commande_lignes set produit_id = $2, reference = $3, designation = $4, modele_id = $5, couleur = $6, quantites = $7, detail = $8, prix_affiche = $9,
            fiche_client_id = $10, version_id = $11, saison_id = $12, saison_code = $13, commentaire = $14 where id = $15 and commande_id = $1`, [...vals, remp.id]);
          ligneId = Number(remp.id);
          // ancienne version non figée d'une autre fiche (changement de saison) : détachée, conservée
          if (ancienne && !ancienne.figee && Number(ancienne.id) !== Number(v.id)) await cs.query('update studio.versions set commande_id = null where id = $1', [ancienne.id]);
        } else {
          const ordre = L.reduce((m, l) => Math.max(m, l.ordre), 0) + 1;
          ligneId = Number((await cs.query(`insert into studio.commande_lignes (commande_id, produit_id, reference, designation, modele_id, couleur, quantites, detail, prix_affiche,
            fiche_client_id, version_id, saison_id, saison_code, commentaire, ordre) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`, [...vals, ordre])).rows[0].id);
        }
        await toucher(cs, b.id);
        // 0.21.0 : audit dans la transaction Studio (table d'attente, recopiée dans noyau.audit après validation)
        if (audit) await ST.auditer(cs, req, 'prix_modifie', { entite: 'commande_studio', entiteId: String(b.id), avant: { pu: audit.avant }, apres: { pu: audit.apres }, details: { reference: audit.reference, ligne: ligneId } });
        await ST.auditer(cs, req, remp ? 'commande_studio_ligne_modifiee' : 'commande_studio_ligne_ajoutee', { entite: 'commande_studio', entiteId: String(b.id),
          details: { reference: p.reference, version: v.numero, saison: sai?.code || undefined, pieces: detail.reduce((s, x) => s + x.qte, 0) } });
        return { id: b.id, remplace: !!remp, ligneId, version: v.numero, saison: sai?.code || '' };
      });
      reply.code(res.remplace ? 200 : 201);
      return vueComplete(req.droits, ST.poolStudio, res.id);
    } catch (e) { return capte(reply)(e); }
  });

  // 0.21.13 : régénérer le visuel client en indice suivant (un PDF déjà généré ne se modifie pas).
  app.post('/api/studio/commandes/:id/vc', { preHandler: COMPOSITION, schema: { params: ID } }, async (req, reply) => {
    try {
      const r = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        if (!b.numero_cmd) throw leve('sans_numero', 'Cette commande n’est pas encore terminée dans la Gestion : terminez-la d’abord.', 409);
        const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
        if (!L.length) throw leve('vide', 'Cette commande n’a aucune ligne à dessiner.', 409);
        const cl = await ST.client(b.client_id);
        const devise = cl?.donnees?.type_client === 'export' && ['EUR', 'USD'].includes(cl.donnees.devise) ? cl.donnees.devise : 'DT';
        const indice = Number((await cs.query('select count(distinct fichier_id)::int n from studio.documents_vc where commande_id = $1', [b.id])).rows[0].n) + 1;
        const E = eclater(L);
        const lignesVC = E.map(({ l, couleur, detail, comp, couleursComp }) => ({
          fiche_id: l.fiche_client_id && Number(l.fiche_client_id), version: l.version_numero || 1, produit_id: Number(l.produit_id), reference: l.reference, designation: l.designation,
          collection: l.saison_code, saison_code: l.saison_code, staff: comp.staff || '', couleur,
          detail: detail.map((x) => ({ couleur: x.couleur || '', taille: x.taille || '', qte: +x.qte || 0 })),
          vues: comp.vues || {}, marquages: comp.marquages || {}, couleurs: couleursComp.length ? couleursComp : (couleur ? [{ nom: couleur }] : []),
          vignette: l.version_vignette || '', commentaire: l.commentaire || '', pu_net: r3((+l.prix_affiche || 0) * (1 - (+l.remise || 0) / 100)), devise,
        }));
        const A2v = require('./techniques');
        const vc = await transaction(async (c) => A2v.produireVC(c, req, {
          entete: { commande: b.numero_cmd, client: b.client_nom, bc_client: b.bc_client, saison: b.saison_code, date_creation: jour(), livraison: iso(b.livraison),
            brouillon_id: Number(b.id), studio_commande_id: Number(b.id), indice },
          lignes: lignesVC, nom: `Visuel client ${b.numero_cmd} V${indice} - ${b.client_nom}.pdf`, cible_type: 'commande_en_cours', cible_id: b.id }));
        const vcIds = [];
        for (const [i, pg] of (vc.pages || []).entries()) {
          const src = E.find((x) => x.l.reference === pg.reference && x.couleur === (pg.couleur || '')) || E[i] || E[0];
          const d = (await cs.query(`insert into studio.documents_vc (code, version_id, commande_id, numero_cmd, client_id, client_nom, saison_code, reference, couleur, fichier_id, page, vignette, cree_par)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
          [pg.code || `VC-${b.numero_cmd}-${i + 1}`, src?.l.version_id || null, b.id, b.numero_cmd, b.client_id, b.client_nom, src?.l.saison_code || b.saison_code, pg.reference || src?.l.reference || '',
            pg.couleur ?? src?.couleur ?? '', vc.fichier.id, pg.page || i + 1, String(pg.vignette || '').slice(0, 400000), req.utilisateur.id])).rows[0];
          vcIds.push(Number(d.id));
        }
        await ST.auditer(cs, req, 'commande_studio_vc_regenere', { entite: 'commande_studio', entiteId: String(b.id), details: { indice, pages: vcIds.length, fichier: vc.fichier.id } });
        return { indice, pages: vcIds.length, documents: vcIds };
      });
      return { ...(await vueComplete(req.droits, ST.poolStudio, req.params.id)), regeneration: r };
    } catch (e) { return capte(reply)(e); }
  });

  // 0.21.10 : les quantités du bon de commande client, saisies côté commercial dans la Gestion, remontent dans le Studio.
  app.post('/api/studio/commandes/:id/quantites-client', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', required: ['version'], additionalProperties: false, properties: { version: { type: 'integer' } } } } },
  async (req, reply) => {
    try {
      const r = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeStatut(b, ...MODIFIABLES); exigeVersion(b, req.body.version);
        if (!b.commande_id) throw leve('sans_commande', 'Cette commande n’est pas encore dans la Gestion : terminez-la une première fois. Le commercial saisira ensuite les quantités du bon de commande client.', 409);
        const o = (await transaction(async (c) => (await c.query(`select donnees from commercial.documents where collection = 'orders' and id = $1`, [b.commande_id])).rows[0]?.donnees || null));
        if (!o) throw leve('commande_absente', 'Commande introuvable dans la Gestion.', 404);
        const lignesG = Array.isArray(o.lines) ? o.lines : [];
        const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
        let n = 0, pieces = 0;
        for (const l of L) {
          const d = [];
          for (const g of lignesG) {
            const memeProduit = g.produit_id !== undefined && g.produit_id !== null ? Number(g.produit_id) === Number(l.produit_id) : String(g.article || g.reference || '') === String(l.reference);
            if (!memeProduit) continue;
            for (const x of Array.isArray(g.detail) ? g.detail : []) { const q = Number(x.qte); if (!(q > 0)) continue; d.push({ couleur: String(x.couleur || ''), taille: String(x.taille || ''), qte: q }); }
          }
          if (!d.length) continue;
          const detail = controlerDetail(d, [], l.reference);
          if (!detail.length || JSON.stringify(detail) === JSON.stringify(l.detail || [])) continue;
          await cs.query('update studio.commande_lignes set detail = $2, quantites = $3 where id = $1', [l.id, JSON.stringify(detail), parTaille(detail)]);
          n++; pieces += detail.reduce((s, x) => s + x.qte, 0);
        }
        if (!n) return { lignes: 0, pieces: 0 };
        await toucher(cs, b.id);
        await ST.auditer(cs, req, 'commande_studio_quantites_client', { entite: 'commande_studio', entiteId: String(b.id), details: { lignes: n, pieces, commande: o.number || '' } });
        return { lignes: n, pieces };
      });
      const v = await vueComplete(req.droits, ST.poolStudio, req.params.id);
      return { ...v, reprise: r };
    } catch (e) { return capte(reply)(e); }
  });

  // Quantités / prix / remise / staff / commentaire d'une ligne
  app.put('/api/studio/commandes/:id/lignes/:ligne', { preHandler: COMPOSITION, schema: { params: IDL, body: { type: 'object', required: ['version'], additionalProperties: false, properties: {
    version: { type: 'integer' }, pu: { type: 'number', minimum: 0, maximum: 1e7 }, remise: { type: 'number', minimum: 0, maximum: 100 }, staff: { type: 'string', maxLength: 60 },
    commentaire: { type: 'string', maxLength: 1000 }, detail: DETAIL } } } },
  async (req, reply) => {
    try {
      const B = req.body;
      if ((B.pu !== undefined || B.remise !== undefined) && !voitPrixLignes(req.droits)) throw leve('interdit', 'Modifier le prix d’une ligne demande de voir les prix.', 403);
      if (B.remise !== undefined && !D.voit(req.droits, 'prix')) throw leve('interdit', 'Les remises sont réservées au commercial.', 403);
      const au = [];
      const id = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeStatut(b, ...MODIFIABLES); exigeVersion(b, B.version);
        const L = (await lignesDe(cs, [b.id])).get(Number(b.id));
        const l = L.find((x) => Number(x.id) === req.params.ligne);
        if (!l) throw leve('introuvable', 'Ligne introuvable.', 404);
        let detail = l.detail;
        if (B.detail !== undefined) {
          const p = await ST.produit(l.produit_id);
          detail = controlerDetail(B.detail, p ? p.taillant : [], l.reference);
          if (!detail.length) throw leve('quantite_nulle', `${l.reference} : une ligne ne peut pas être à 0 pièce. Saisissez au moins 1 pièce, ou retirez la ligne.`);
          if (!detail.length) throw leve('quantites_manquantes', `${l.reference} : saisissez au moins une quantité.`);
          const couleurs = new Set(detail.map((x) => x.couleur));
          for (const o of L) if (o !== l && Number(o.produit_id) === Number(l.produit_id) && (o.detail || []).some((x) => couleurs.has(x.couleur)))
            throw leve('ligne_en_double', 'Ce produit dans cette couleur est déjà dans la commande.', 409);
          if (JSON.stringify(detail) !== JSON.stringify(l.detail)) au.push(['ligne_quantites_modifiees', { detail: l.detail }, { detail }]);
        }
        const pu = B.pu !== undefined ? r3(B.pu) : (l.prix_affiche === null ? null : Number(l.prix_affiche));
        const remise = B.remise !== undefined ? r3(B.remise) : Number(l.remise) || 0;
        if (r3(pu) !== r3(l.prix_affiche) || r3(remise) !== r3(l.remise)) au.push(['prix_modifie', { pu: l.prix_affiche === null ? null : Number(l.prix_affiche), remise: Number(l.remise) || 0 }, { pu, remise }]);
        if ((B.staff !== undefined || B.commentaire !== undefined) && l.version_id) {
          const v = (await cs.query('select * from studio.versions where id = $1 for update', [l.version_id])).rows[0];
          const comp = { ...(v.composition || {}), ...(B.staff !== undefined ? { staff: txt(B.staff, 60) } : {}), ...(B.commentaire !== undefined ? { commentaire: txt(B.commentaire, 1000) } : {}) };
          if (!v.figee) await cs.query('update studio.versions set composition = $2 where id = $1', [v.id, comp]);
          else {   // version figée (après « Rouvrir ») : nouvelle version
            const f = (await cs.query('select * from studio.fiches_client where id = $1 for update', [v.fiche_client_id])).rows[0];
            const nv = await nouvelleVersion(cs, req, f, b, comp, v.vignette);
            await cs.query('update studio.commande_lignes set version_id = $2 where id = $1', [l.id, nv.id]);
          }
        }
        await cs.query(`update studio.commande_lignes set detail = $2, quantites = $3, prix_affiche = $4, remise = $5, commentaire = coalesce($6, commentaire),
          couleur = $7 where id = $1`, [l.id, JSON.stringify(detail), parTaille(detail), pu, remise, B.commentaire !== undefined ? txt(B.commentaire, 1000) : null,
          new Set(detail.map((x) => x.couleur)).size === 1 ? detail[0].couleur : '']);
        await toucher(cs, b.id);
        for (const [action, avant, apres] of au) await ST.auditer(cs, req, action, { entite: 'commande_studio', entiteId: String(b.id), avant, apres, details: { reference: l.reference, ligne: req.params.ligne } });
        return b.id;
      });
      return vueComplete(req.droits, ST.poolStudio, id);
    } catch (e) { return capte(reply)(e); }
  });

  app.delete('/api/studio/commandes/:id/lignes/:ligne', { preHandler: COMPOSITION, schema: { params: IDL,
    querystring: { type: 'object', additionalProperties: false, properties: { version: { type: 'integer' } } } } },
  async (req, reply) => {
    try {
      await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeStatut(b, ...MODIFIABLES); exigeVersionObligatoire(b, req.query.version);
        const l = (await cs.query('select * from studio.commande_lignes where id = $1 and commande_id = $2', [req.params.ligne, b.id])).rows[0];
        if (!l) throw leve('introuvable', 'Ligne introuvable.', 404);
        await cs.query('delete from studio.commande_lignes where id = $1', [l.id]);
        // version non figée : détachée de la commande (conservée, jamais supprimée)
        if (l.version_id) await cs.query('update studio.versions set commande_id = null where id = $1 and not figee', [l.version_id]);
        await toucher(cs, b.id);
        await ST.auditer(cs, req, 'commande_studio_ligne_retiree', { entite: 'commande_studio', entiteId: String(b.id), details: { reference: l.reference } });
        return l.reference;
      });
      return vueComplete(req.droits, ST.poolStudio, req.params.id);
    } catch (e) { return capte(reply)(e); }
  });

  // ============================================================ 4. TERMINER (idempotent par clé d'opération)
  app.post('/api/studio/commandes/:id/terminer', { preHandler: COMPOSITION, bodyLimit: 64 * 1024, schema: { params: ID, body: { type: 'object', required: ['version', 'cle_operation'], additionalProperties: false, properties: {
    version: { type: 'integer' }, cle_operation: { type: 'string', maxLength: 64 } } } } },
  async (req, reply) => {
    if (!CLE.test(req.body.cle_operation || '')) return erreur(reply, 400, 'cle_operation_invalide', 'Clé d’opération invalide (8 à 64 caractères : lettres, chiffres, - ou _). Rechargez le Studio puis recommencez.');
    try {
      const r = await terminer(req, req.params.id, { version: req.body.version, cle: req.body.cle_operation });
      if (r.commande) return r;
      // rejeu d'une opération finie : même résultat, relu avec les droits du compte appelant
      const { fc_commande, ...docs } = r.documents || {};
      return { commande: await vueComplete(req.droits, ST.poolStudio, req.params.id), numero: r.numero, commande_id: r.commande_id, deja_fait: true,
        documents: { ...docs, ...(D.voit(req.droits, 'prix') ? { fc_commande: fc_commande ?? null } : {}) } };
    } catch (e) {
      if (e.statusCode && e.code) return capte(reply)(e);
      req.log.error(e);
      return erreur(reply, 500, 'terminer_interrompu', 'La commande n’a pas pu être terminée complètement (serveur). Recommencez « Terminer » : aucun doublon ne sera créé.');
    }
  });

  // ============================================================ 6. ROUVRIR (terminee → en_modification)
  app.post('/api/studio/commandes/:id/rouvrir', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', required: ['version', 'motif'], additionalProperties: false, properties: {
    version: { type: 'integer' }, motif: { type: 'string', maxLength: 300 } } } } },
  async (req, reply) => {
    try {
      const motif = txt(req.body.motif, 300);
      if (motif.length < 3) throw leve('motif_obligatoire', 'Indiquez le motif de la modification (3 caractères au moins).');
      await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        if (b.statut !== 'terminee') {
          if (MODIFIABLES.includes(b.statut)) throw leve('deja_ouverte', 'Cette commande est déjà modifiable.', 409);
          exigeStatut(b, 'terminee');
        }
        exigeVersion(b, req.body.version);
        const o = await commandeGestion(pool, b.commande_id);
        if (o) {
          if (['annulee', 'annule'].includes(o.status)) throw leve('commande_annulee', `La commande ${o.number} est annulée dans la Gestion : elle ne se rouvre plus.`, 409);
          if (o.status && o.status !== 'attente_accord') {
            if (!D.peut(req.droits, 'commercial.commandes', 'valider')) throw leve('interdit', `La commande ${o.number} est déjà validée : seul le commercial peut la rouvrir.`, 403);
            const e = await engagements(pool, o);
            if (e.bl || e.factures || e.of) throw leve('commande_engagee', `La commande ${o.number} est déjà engagée (${[e.bl && e.bl + ' BL', e.factures && e.factures + ' facture(s)', e.of && e.of + ' OF'].filter(Boolean).join(', ')}) : elle ne peut plus être modifiée depuis le Studio.`, 409);
          }
        }
        const avant = { statut: b.statut, gestion: o?.status || '' };
        await cs.query(`update studio.commandes set statut = 'en_modification', version = version + 1, modifie_le = now() where id = $1`, [b.id]);
        await ST.auditer(cs, req, 'commande_studio_rouverte', { entite: 'commande_studio', entiteId: String(b.id), avant, details: { motif } });
      });
      return vueComplete(req.droits, ST.poolStudio, req.params.id);
    } catch (e) { return capte(reply)(e); }
  });

  // ============================================================ 7. ABANDONNER (jamais terminée seulement)
  app.post('/api/studio/commandes/:id/abandonner', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', required: ['version', 'motif'], additionalProperties: false, properties: {
    version: { type: 'integer' }, motif: { type: 'string', maxLength: 300 } } } } },
  async (req, reply) => {
    try {
      const motif = txt(req.body.motif, 300);
      if (motif.length < 3) throw leve('motif_obligatoire', 'Indiquez le motif de l’abandon (3 caractères au moins).');
      await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        if (b.commande_id || b.numero_cmd) throw leve('commande_dans_gestion', `La commande ${b.numero_cmd || ''} est déjà dans la Gestion : annulez-la dans Gestion › Commandes (elle n’est jamais supprimée).`.replace('  ', ' '), 409);
        exigeStatut(b, 'en_preparation'); exigeVersion(b, req.body.version);
        await cs.query(`update studio.commandes set statut = 'abandonnee', archive_motif = $2, version = version + 1, modifie_le = now() where id = $1`, [b.id, motif]);
        await ST.auditer(cs, req, 'commande_studio_abandonnee', { entite: 'commande_studio', entiteId: String(b.id), details: { motif, statut_avant: b.statut } });
      });
      return { ok: true };
    } catch (e) { return capte(reply)(e); }
  });

  // Suppression : seulement une commande en préparation jamais terminée
  app.delete('/api/studio/commandes/:id', { preHandler: COMPOSITION, schema: { params: ID } }, async (req, reply) => {
    try {
      await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        if (b.statut !== 'en_preparation' || b.commande_id || b.numero_cmd)
          throw leve('suppression_bloquee', 'Suppression impossible : cette commande a été terminée (elle est dans la Gestion) ou n’est plus en préparation. Elle reste dans l’historique.', 409, { archiver: true });
        const n = (await cs.query('select count(*)::int n from studio.commande_lignes where commande_id = $1', [b.id])).rows[0].n;
        await cs.query('update studio.versions set commande_id = null where commande_id = $1 and not figee', [b.id]);
        await cs.query('delete from studio.commandes where id = $1', [b.id]);
        await ST.auditer(cs, req, 'commande_studio_supprimee', { entite: 'commande_studio', entiteId: String(b.id), avant: { client: b.client_nom, produits: n } });
      });
      return { ok: true };
    } catch (e) { return capte(reply)(e); }
  });

  // Archivage (réversible) : abandonnée, terminée ou en préparation. 0.21.0 : version obligatoire (verrou + version) ;
  // l'archivage change la version de la commande (réponse : { ok, version }).
  app.post('/api/studio/commandes/:id/archiver', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', additionalProperties: false, properties: {
    motif: { type: 'string', maxLength: 300 }, version: { type: 'integer' } } } } },
  async (req, reply) => {
    try {
      const version = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeVersionObligatoire(b, req.body?.version);
        if (b.statut === 'en_modification') throw leve('archivage_impossible', 'Une commande en modification se termine d’abord (« Terminer »), puis s’archive.', 409);
        const motif = txt(req.body?.motif, 300);
        const r = (await cs.query('update studio.commandes set archive_le = now(), archive_motif = $2, version = version + 1, modifie_le = now() where id = $1 returning version', [b.id, motif || b.archive_motif])).rows[0];
        await ST.auditer(cs, req, 'commande_studio_archivee', { entite: 'commande_studio', entiteId: String(b.id), details: { motif: motif || undefined } });
        return r.version;
      });
      return { ok: true, version };
    } catch (e) { return capte(reply)(e); }
  });
  app.post('/api/studio/commandes/:id/desarchiver', { preHandler: COMPOSITION, schema: { params: ID, body: { type: 'object', nullable: true, additionalProperties: false, properties: { version: { type: 'integer' } } } } },
  async (req, reply) => {
    try {
      const version = await ST.transactionStudio(async (cs) => {
        const b = await lireCommande(cs, req.params.id, true);
        exigeVersionObligatoire(b, req.body?.version);
        const r = (await cs.query('update studio.commandes set archive_le = null, version = version + 1, modifie_le = now() where id = $1 returning version', [b.id])).rows[0];
        await ST.auditer(cs, req, 'commande_studio_desarchivee', { entite: 'commande_studio', entiteId: String(b.id) });
        return r.version;
      });
      return { ok: true, version };
    } catch (e) { return capte(reply)(e); }
  });

  // ============================================================ PDF : VC (base Studio → fichier Gestion) ; FF / FC de la commande Gestion
  app.get('/api/studio/commandes/:id/visuel/:indice', { preHandler: LECTURE, schema: { params: { type: 'object', properties: { id: { type: 'integer' }, indice: { type: 'integer', minimum: 1 } } } } }, async (req, reply) => {
    if (!voitPrixLignes(req.droits)) return erreur(reply, 403, 'interdit', 'Le visuel client est chiffré : il demande de voir le prix des produits.');
    const f = (await ST.poolStudio.query(`select fichier_id from (select fichier_id, min(cree_le) c, min(id) i from studio.documents_vc where commande_id = $1 group by fichier_id) x
      order by c, i offset $2 limit 1`, [req.params.id, req.params.indice - 1])).rows[0];
    if (!f) return erreur(reply, 404, 'introuvable', 'Visuel client introuvable.');
    const fic = (await pool.query('select chemin, nom from commercial.fichiers where id = $1 and not annule', [f.fichier_id])).rows[0];
    if (!fic) return erreur(reply, 404, 'introuvable', 'Fichier du visuel absent du serveur.');
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(fic.nom)}`);
    return reply.send(require('./routes-fichiers').lireOctets(fic.chemin));
  });
  // Fiches de la commande Gestion : FF (fabrication, AUCUN prix) par défaut ; FC (?type=FC) seulement avec le droit « prix »
  app.get('/api/studio/commandes/:id/fiches.pdf', { preHandler: LECTURE, schema: { params: ID, querystring: { type: 'object', additionalProperties: false, properties: { type: { type: 'string', enum: ['FF', 'FC'] } } } } }, async (req, reply) => {
    const type = req.query.type === 'FC' ? 'FC' : 'FF';
    if (type === 'FC' && !D.voit(req.droits, 'prix')) return erreur(reply, 403, 'interdit', 'La fiche commerciale est chiffrée : elle demande de voir les prix.');
    const b = (await ST.poolStudio.query('select commande_id, numero_cmd from studio.commandes where id = $1', [req.params.id])).rows[0];
    if (!b) return erreur(reply, 404, 'introuvable', 'Commande introuvable.');
    if (!b.commande_id) return erreur(reply, 409, 'pas_encore_terminee', 'Les fiches FF / FC sont produites quand la commande est terminée (« Terminer »).');
    const d = (await pool.query(`select f.chemin, f.nom from techniques.documents d join commercial.fichiers f on f.id = d.fichier_id
      where d.commande_id = $1 and d.type = $2 and not f.annule order by d.cree_le desc, d.id desc limit 1`, [b.commande_id, type])).rows[0];
    if (!d) return erreur(reply, 404, 'introuvable', `Aucune fiche ${type} enregistrée pour la commande ${b.numero_cmd}.`);
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nom)}`);
    return reply.send(require('./routes-fichiers').lireOctets(d.chemin));
  });
};

module.exports.STATUTS = STATUTS;
module.exports._pannes = _pannes;
