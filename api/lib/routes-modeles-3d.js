'use strict';
// 0.21.0 — « Paramètres produit 3D » : liaison modèle 3D ↔ références (produits finis EXISTANTS).
// Une référence se crée uniquement dans Commercial › Produits finis ; ici on relie / délie seulement.
// Liaisons : base STUDIO (reglages3d.modeles_references, lib/catalogue-3d.js). Produits : base GESTION (pf.produits),
// lus sans aucun prix ni coût (colonnes choisies une à une). Indicateur pf.produits.modele_3d tenu à jour.
// Enregistré depuis routes-produits-finis.js (pas depuis server.js).
const { pool, transaction } = require('./db');
const S = require('./securite');
const K3 = require('./catalogue-3d');

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const exige = (f, a) => S.exigerConnexion({ droit: [f, a] });
const ID_MODELE = '^[A-Za-z0-9_-]{1,60}$';
const pModele = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', pattern: ID_MODELE } } };
const pLien = { type: 'object', required: ['id', 'produit_id'], additionalProperties: false,
  properties: { id: { type: 'string', pattern: ID_MODELE }, produit_id: { type: 'integer', minimum: 1, maximum: 2147483647 } } };
const leve = (code, err, msg) => Object.assign(new Error(msg), { reponse: [code, err, msg] });

/** Vue « référence » d'un produit fini : jamais de prix. */
const vue = (p) => ({ produit_id: Number(p.id), reference: p.reference, designation: p.designation || '', client: p.client_nom || '', taillant: p.taillant || [] });

/** Références (non annulées) reliées à un modèle, triées par référence. */
async function referencesDe(modeleId, db = pool) {
  const ids = (await K3.modelesReferences()).filter((x) => x.modele_id === modeleId).map((x) => x.produit_id);
  if (!ids.length) return [];
  return (await db.query(`select id, reference, designation, client_nom, taillant from pf.produits
    where id = any($1::bigint[]) and not annule order by reference`, [ids])).rows.map(vue);
}

/** Le modèle existe-t-il dans les réglages 3D ? → { id, nom } ou null. */
async function modeleDuCatalogue(id) {
  const e = ((await K3.lire())?.donnees?.catalog || []).find((x) => x && x.id === id);
  return e ? { id: e.id, nom: String(e.name || e.id) } : null;
}

module.exports = async function routesModeles3d(app) {
  // Références reliées à un modèle
  app.get('/api/modeles-3d/:id/references', { preHandler: exige('infographie.catalogue', 'lire'), schema: { params: pModele } },
    async (req) => ({ modele_id: req.params.id, references: await referencesDe(req.params.id) }));

  // Produits finis proposables (non annulés), 200 max, recherche référence / désignation / client
  app.get('/api/modeles-3d/references-disponibles', {
    preHandler: exige('infographie.catalogue', 'lire'),
    schema: { querystring: { type: 'object', additionalProperties: false, properties: { q: { type: 'string', maxLength: 80 } } } },
  }, async (req) => {
    const q = String(req.query.q || '').trim();
    const motif = q ? '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%' : null;
    const r = (await pool.query(`select id, reference, designation, client_nom, taillant from pf.produits
      where not annule and ($1::text is null or reference ilike $1 or designation ilike $1 or client_nom ilike $1)
      order by reference limit 200`, [motif])).rows;
    if (!r.length) return [];
    const mods = new Map();
    for (const x of (await K3.modelesReferences())) { if (!mods.has(x.produit_id)) mods.set(x.produit_id, []); mods.get(x.produit_id).push(x.modele_id); }
    return r.map((p) => { const { produit_id: id, ...v } = vue(p); return { id, ...v, modeles: mods.get(id) || [] }; });
  });

  // Relier (idempotent)
  app.post('/api/modeles-3d/:id/references', {
    preHandler: exige('infographie.catalogue', 'modifier'),
    schema: { params: pModele, body: { type: 'object', required: ['produit_id'], additionalProperties: false,
      properties: { produit_id: { type: 'integer', minimum: 1, maximum: 2147483647 } } } },
  }, async (req, reply) => {
    const id = req.params.id;
    if (!(await modeleDuCatalogue(id))) return erreur(reply, 404, 'modele_introuvable', 'Ce modèle 3D n’existe pas dans les Paramètres produit 3D (enregistrez d’abord le modèle).');
    try {
      return await transaction(async (c) => {
        const p = (await c.query('select id, reference, annule from pf.produits where id = $1 for update', [req.body.produit_id])).rows[0];
        if (!p) throw leve(404, 'produit_introuvable', 'Référence introuvable : elle a peut-être été supprimée. Rechargez la liste.');
        if (p.annule) throw leve(400, 'produit_annule', `La référence ${p.reference} est annulée : elle ne peut plus recevoir de modèle 3D.`);
        const deja = (await K3.modelesReferences({ produit_id: Number(p.id) })).some((x) => x.modele_id === id);
        await c.query('update pf.produits set modele_3d = true where id = $1 and modele_3d is distinct from true', [p.id]);
        if (!deja) await S.auditer(c, req, 'produit_modele_lie', { entite: 'produit_fini', entiteId: p.id, details: { reference: p.reference, modele: id } });
        // base Studio en dernière étape : une erreur ici annule la transaction Gestion
        await K3.relierModele({ modele_id: id, produit_id: Number(p.id), reference: p.reference }, req.utilisateur.id);
        return { references: await referencesDe(id, c) };
      });
    } catch (e) { if (e.reponse) return erreur(reply, ...e.reponse); throw e; }
  });

  // Délier (sans erreur si la liaison n'existe pas)
  app.delete('/api/modeles-3d/:id/references/:produit_id', {
    preHandler: exige('infographie.catalogue', 'modifier'), schema: { params: pLien },
  }, async (req) => {
    const id = req.params.id, pid = req.params.produit_id;
    return transaction(async (c) => {
      const avant = await K3.modelesReferences({ produit_id: pid });
      const lien = avant.find((x) => x.modele_id === id);
      if (lien) {
        if (!avant.some((x) => x.modele_id !== id)) await c.query('update pf.produits set modele_3d = false where id = $1', [pid]);
        await S.auditer(c, req, 'produit_modele_delie', { entite: 'produit_fini', entiteId: pid, details: { reference: lien.reference, modele: id } });
        await K3.delierModele({ modele_id: id, produit_id: pid });   // base Studio, dernière étape
      }
      return { references: await referencesDe(id, c) };
    });
  });

  // Usages d'un modèle (avant suppression dans l'écran)
  app.get('/api/modeles-3d/:id/utilisations', { preHandler: exige('infographie.catalogue', 'lire'), schema: { params: pModele } }, async (req) => {
    const u = (await K3.utilisationsModeles([req.params.id])).get(req.params.id);
    return { lignes: u.lignes, commandes: u.commandes, vc: u.vc, references: u.references, supprimable: u.lignes === 0 && u.vc === 0 };
  });
};
