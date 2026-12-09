'use strict';
// 0.22.17 — travail en cours du Studio 3D (fiches en brouillon).
// Base STUDIO (poolStudio). Aucune écriture dans la base Gestion, hors audit (noyau).
// Un brouillon n'a aucun numéro, n'apparaît ni au catalogue, ni dans les PDF, ni dans la Gestion.
//
//   GET    /api/studio/brouillons?commande=<id>   mes brouillons de cette commande
//   PUT    /api/studio/brouillons                 enregistre (upsert idempotent + verrou de version)
//   DELETE /api/studio/brouillons/:id             abandonne (etat = 'abandonne')
//   POST   /api/studio/brouillons/purger          purge R4 (super admin)
const { poolStudio } = require('./db');
const S = require('./securite');
const D = require('./droits');
const ST = require('./studio');

const MAX_CONTENU = 1024 * 1024;   // 1 Mo
const JOURS_PURGE = 30;
const CLE_RE = /^(ligne:[0-9]+|nouvelle:[0-9]{1,3})$/;
const MODIFIABLES = ['en_preparation', 'en_modification'];

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const txt = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const entier = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

const peutComposer = (eff) => D.peut(eff, 'infographie.fiches', 'modifier') || D.peut(eff, 'commercial.commandes', 'modifier');
const peutLire = (eff) => D.peut(eff, 'infographie.fiches', 'lire') || D.peut(eff, 'commercial.commandes', 'lire');
const garde = (test, message) => async (req, reply) => {
  await S.exigerConnexion()(req, reply);
  if (reply.sent) return;
  if (!test(req.droits)) return erreur(reply, 403, 'interdit', message);
};
const LECTURE = garde(peutLire, 'Vos droits ne permettent pas de consulter les commandes du Studio.');
const COMPOSITION = garde(peutComposer, 'Vos droits ne permettent pas de composer une commande.');

/** Commande modifiable, ou refus explicite. */
async function commandeOuverte(cs, id) {
  const c = (await cs.query('select id, statut from studio.commandes where id = $1', [id])).rows[0];
  if (!c) throw ST.leve('introuvable', 'Commande introuvable.', 404);
  if (!MODIFIABLES.includes(c.statut)) {
    throw ST.leve('commande_fermee', 'Cette commande n’est plus modifiable : rouvrez-la depuis la Gestion.', 409, { statut_commande: c.statut });
  }
  return c;
}

/* ---------------------------------------------------------------- promotion (R3)
 * Appelée par la validation de commande (techniques.enregistrerCommandeStudio / « Terminer »),
 * dans sa propre transaction Studio : les brouillons deviennent 'promu' avec la ligne créée. */
async function promouvoirBrouillons(cs, { commande_id, utilisateur_id, ids, lignes } = {}) {
  const cid = entier(commande_id);
  const liste = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
  if (!cid || !liste.length) return 0;
  let n = 0;
  for (const id of liste) {
    const r = await cs.query(`update studio.fiches_brouillon set etat = 'promu', ligne_id = $3, promu_le = now()
      where id = $1 and commande_id = $2 and etat = 'brouillon'
        and ($4::integer is null or utilisateur_id = $4::integer)`,
    [id, cid, entier(lignes?.[id]), entier(utilisateur_id)]);
    n += r.rowCount || 0;
  }
  return n;
}

/** Promotion à la validation de la commande : tous les brouillons de cette commande
 *  deviennent « promu », reliés à leur ligne réelle quand elle existe encore.
 *  Appelée dans la transaction de « Terminer », juste après la création des fiches. */
async function promouvoirCommande(cs, commandeId) {
  const cid = entier(commandeId);
  if (!cid) return 0;
  const r = await cs.query(`update studio.fiches_brouillon b
      set etat = 'promu',
          promu_le = now(),
          ligne_id = coalesce((select l.id from studio.commande_lignes l
                                where l.commande_id = b.commande_id
                                  and b.cle = 'ligne:' || l.id), b.ligne_id)
    where b.commande_id = $1 and b.etat = 'brouillon'
    returning b.id`, [cid]);
  return r.rowCount || 0;
}

/** Purge R4 : abandonne les brouillons non modifiés depuis `jours`. */
async function purgerBrouillonsAnciens(cs, jours) {
  const j = Number.isFinite(+jours) && +jours >= 1 ? Math.floor(+jours) : JOURS_PURGE;
  const r = await cs.query(`update studio.fiches_brouillon set etat = 'abandonne'
    where etat = 'brouillon' and maj_le < now() - make_interval(days => $1)
    returning id, commande_id, utilisateur_id, cle`, [j]);
  return { jours: j, lignes: r.rows };
}

async function routesStudioBrouillons(app) {
  // ---------------------------------------------------------------- lecture
  app.get('/api/studio/brouillons', { preHandler: LECTURE }, async (req, reply) => {
    const cid = entier(req.query?.commande);
    if (!cid) return erreur(reply, 400, 'commande_manquante', 'Indiquez la commande.');
    const r = await poolStudio.query(`select id, commande_id, cle, position, libelle, contenu, version, etat, ligne_id, cree_le, maj_le
      from studio.fiches_brouillon
      where commande_id = $1 and utilisateur_id = $2 and etat = 'brouillon'
      order by position, id`, [cid, req.utilisateur.id]);
    return { commande_id: cid, brouillons: r.rows, jours_purge: JOURS_PURGE };
  });

  // ---------------------------------------------------------------- enregistrement
  app.put('/api/studio/brouillons', { preHandler: COMPOSITION }, async (req, reply) => {
    const b = req.body || {};
    const cid = entier(b.commande_id);
    const cle = txt(b.cle, 60);
    const position = entier(b.position) || 1;
    const libelle = txt(b.libelle, 200);
    const contenu = b.contenu;
    const attendu = b.version == null || b.version === '' ? null : entier(b.version);

    if (!cid) return erreur(reply, 400, 'commande_manquante', 'Indiquez la commande.');
    if (!CLE_RE.test(cle)) return erreur(reply, 400, 'cle_invalide', 'Clé de fiche invalide.');
    if (!contenu || typeof contenu !== 'object' || Array.isArray(contenu)) {
      return erreur(reply, 400, 'contenu_invalide', 'Composition attendue.');
    }
    if (Buffer.byteLength(JSON.stringify(contenu), 'utf8') > MAX_CONTENU) {
      return erreur(reply, 413, 'contenu_trop_gros', 'Composition trop volumineuse.', { max_octets: MAX_CONTENU });
    }
    if (position > 999) return erreur(reply, 400, 'position_invalide', 'Position invalide.');

    const out = await ST.transactionStudio(async (cs) => {
      await commandeOuverte(cs, cid);
      const m = /^ligne:([0-9]+)$/.exec(cle);
      if (m) {
        const l = await cs.query('select 1 from studio.commande_lignes where id = $1 and commande_id = $2', [+m[1], cid]);
        if (!l.rowCount) throw ST.leve('ligne_inconnue', 'Cette ligne n’appartient pas à la commande.', 404);
      }
      const r = await cs.query(`insert into studio.fiches_brouillon
          (commande_id, utilisateur_id, cle, position, libelle, contenu, version)
        values ($1, $2, $3, $4, $5, $6::jsonb, 1)
        on conflict (commande_id, utilisateur_id, cle) where etat = 'brouillon'
        do update set position = excluded.position, libelle = excluded.libelle,
                      contenu = excluded.contenu,
                      version = studio.fiches_brouillon.version + 1
          where $7::integer is null or studio.fiches_brouillon.version = $7::integer
        returning id, version, maj_le, position`,
      [cid, req.utilisateur.id, cle, position, libelle, JSON.stringify(contenu), attendu]);

      if (!r.rowCount) {
        const cur = (await cs.query(`select id, version, maj_le from studio.fiches_brouillon
          where commande_id = $1 and utilisateur_id = $2 and cle = $3 and etat = 'brouillon'`, [cid, req.utilisateur.id, cle])).rows[0] || null;
        throw ST.leve('version_conflit', 'Cette fiche a été modifiée entre-temps : elle va être rechargée.', 409, { courant: cur });
      }
      const v = r.rows[0];
      await ST.auditer(cs, req, 'fiche_brouillon_enregistree', {
        entite: 'studio.fiches_brouillon', entiteId: v.id,
        apres: { commande_id: cid, cle, position, version: v.version, libelle },
      });
      return v;
    });
    return { id: out.id, version: out.version, maj_le: out.maj_le, position: out.position };
  });

  // ---------------------------------------------------------------- abandon
  app.delete('/api/studio/brouillons/:id', { preHandler: COMPOSITION }, async (req, reply) => {
    const id = entier(req.params?.id);
    if (!id) return erreur(reply, 400, 'id_invalide', 'Identifiant invalide.');
    return ST.transactionStudio(async (cs) => {
      const r = await cs.query(`update studio.fiches_brouillon set etat = 'abandonne'
        where id = $1 and utilisateur_id = $2 and etat = 'brouillon'
        returning id, commande_id, cle`, [id, req.utilisateur.id]);
      if (!r.rowCount) throw ST.leve('introuvable', 'Brouillon introuvable.', 404);
      await ST.auditer(cs, req, 'fiche_brouillon_abandonnee', {
        entite: 'studio.fiches_brouillon', entiteId: id,
        avant: { commande_id: r.rows[0].commande_id, cle: r.rows[0].cle },
      });
      return { id, etat: 'abandonne' };
    });
  });

  // ---------------------------------------------------------------- purge R4
  app.post('/api/studio/brouillons/purger', { preHandler: COMPOSITION }, async (req, reply) => {
    if (!req.utilisateur.roles.includes('super_admin')) {
      return erreur(reply, 403, 'interdit', 'Réservé au super administrateur.');
    }
    const out = await ST.transactionStudio(async (cs) => {
      const p = await purgerBrouillonsAnciens(cs, req.body?.jours);
      await ST.auditer(cs, req, 'fiches_brouillon_purgees', {
        entite: 'studio.fiches_brouillon',
        apres: { jours: p.jours, nombre: p.lignes.length, ids: p.lignes.map((l) => Number(l.id)) },
      });
      return p;
    });
    return { jours: out.jours, nombre: out.lignes.length };
  });
}

module.exports = routesStudioBrouillons;
module.exports.promouvoirBrouillons = promouvoirBrouillons;
module.exports.promouvoirCommande = promouvoirCommande;
module.exports.purgerBrouillonsAnciens = purgerBrouillonsAnciens;
module.exports.JOURS_PURGE = JOURS_PURGE;
