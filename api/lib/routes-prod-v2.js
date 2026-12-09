'use strict';
// Production v2 (lot 0.22.0, CDC v1.2 §4.6) : ateliers, postes, patronage des produits, étapes d'un OF par
// ateliers (déclarations commencer / fait / envoyer), paquets QR + étiquettes PDF, file d'un poste (tablette).
// Droits réutilisés : production.of (ateliers, postes, paquets), production.etapes (déclarations),
// commercial.produits_finis ou production.of (patronage). Aucun prix ni montant n'est renvoyé.
const { pool, transaction } = require('./db');
const S = require('./securite');
const D = require('./droits');
const CI = require('./circuit');
const F = require('./routes-fichiers');
const { r3 } = require('./calculs');
const { PDFDocument, rgb } = require('pdf-lib');
const PDFF = require('./pdf-fiches');

const erreur = (reply, code, err, message) => reply.code(code).send({ erreur: err, message });
const exige = (f, a) => S.exigerConnexion({ droit: [f, a] });
const capte = (reply) => (e) => { if (e.statusCode && e.code) return erreur(reply, e.statusCode, e.code, e.message); throw e; };
const txt = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const ID = { type: 'object', properties: { id: { type: 'integer' } } };
const QTES = { type: 'array', maxItems: 200, items: { type: 'object', required: ['qte'], additionalProperties: false,
  properties: { taille: { type: 'string', maxLength: 30 }, couleur: { type: 'string', maxLength: 60 }, qte: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 } } } };

const atelierJSON = (a) => ({ id: Number(a.id), code: a.code, libelle: a.libelle, type: a.type, gestionnaire_id: a.gestionnaire_id, gestionnaire: a.gestionnaire || null,
  taille_paquet_defaut: a.taille_paquet_defaut, hauteur_matelas_max: a.hauteur_matelas_max, longueur_table_m: a.longueur_table_m === null ? null : Number(a.longueur_table_m),
  nb_tablettes: a.nb_tablettes, actif: a.actif, version: a.version,
  a_renseigner: (a.type === 'fabrication' ? ['nb_tablettes'] : []).filter((k) => a[k] === null || a[k] === undefined) });

async function paquetsDe(db, ofId) {
  return (await db.query(`select id, code, numero, taille, couleur, qte::float8 qte, matelas, rouleau, etape_courante, marque, statut
    from prod.paquets where of_id = $1 order by numero`, [ofId])).rows.map((p) => ({ ...p, id: Number(p.id), qte: r3(p.qte) }));
}

/** Vue v2 d'un OF : étapes, déclarations, paquets, patronage. */
async function vueV2(db, ofId) {
  const of = (await db.query(`select o.id, o.numero, o.circuit, o.avec_marquage, o.statut, o.tailles_couleurs, o.commande_numero, o.client_nom, to_char(o.date_livraison, 'YYYY-MM-DD') date_livraison,
      a.id atelier_id, a.code atelier_code, a.libelle atelier, p.reference
    from prod.of o join pf.produits p on p.id = o.produit_id left join prod.ateliers a on a.id = o.atelier_id where o.id = $1`, [ofId])).rows[0];
  if (!of) return null;
  const etapes = of.circuit === 'v2' ? await CI.etapesDe(db, ofId) : [];
  const decl = (await db.query(`select d.id, d.etape, d.action, d.qtes, d.paquets, d.rebuts, d.motif_rebut, d.remarques, d.annule, d.motif, d.horodatage, po.code poste,
      coalesce(u.nom_complet, u.identifiant) utilisateur from prod.of_declarations d left join prod.postes po on po.id = d.poste_id
      left join noyau.utilisateurs u on u.id = d.utilisateur where d.of_id = $1 order by d.horodatage, d.id`, [ofId])).rows.map((d) => ({ ...d, id: Number(d.id) }));
  // 0.22.3 : code produit = référence du patronage (rien à saisir) ; PDF Lectra joint → affiché, sinon patronage manuel = le code
  const pdf = (await db.query(`select id::int, nom from commercial.fichiers where nature = 'patronage' and cible_type = 'produit' and cible_id = $1 and not annule order by cree_le desc, id desc limit 1`, [of.reference])).rows[0] || null;
  for (const e of etapes) if (CI.MARQUAGES.includes(e.etape)) e.lieux = await CI.lieuxMarquage(db, of.atelier_id, e.etape);
  return { ...of, id: Number(of.id), etapes: etapes.map(({ id, ...e }) => e), declarations: decl, paquets: await paquetsDe(db, ofId),
    patronage: { type: pdf ? 'lectra' : 'manuel', nom: of.reference, pdf } };
}

module.exports = async function routesProdV2(app) {
  // corps brut (PDF du patronage) : le parseur de routes-fichiers est propre à son plugin
  for (const m of ['application/pdf', 'application/octet-stream']) app.addContentTypeParser(m, { parseAs: 'buffer', bodyLimit: 15 * 1024 * 1024 }, (req, body, done) => done(null, body));
  // ================================================================ ATELIERS
  app.get('/api/prod/ateliers', { preHandler: S.exigerConnexion() }, async (req, reply) => {
    if (!D.peut(req.droits, 'production.of', 'lire') && !D.peut(req.droits, 'production.etapes', 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter les ateliers.');
    const r = await pool.query(`select a.*, coalesce(u.nom_complet, u.identifiant) gestionnaire from prod.ateliers a left join noyau.utilisateurs u on u.id = a.gestionnaire_id order by a.id`);
    return r.rows.map(atelierJSON);
  });

  app.patch('/api/prod/ateliers/:id', {
    preHandler: exige('production.of', 'modifier'),
    schema: { params: ID, body: { type: 'object', additionalProperties: false, required: ['version'], properties: {
      version: { type: 'integer' }, libelle: { type: 'string', minLength: 2, maxLength: 80 }, gestionnaire_id: { type: 'integer', nullable: true },
      taille_paquet_defaut: { type: 'integer', minimum: 1, maximum: 500 }, hauteur_matelas_max: { type: 'integer', minimum: 1, maximum: 500, nullable: true },
      longueur_table_m: { type: 'number', exclusiveMinimum: 0, maximum: 200, nullable: true }, nb_tablettes: { type: 'integer', minimum: 0, maximum: 100, nullable: true },
      actif: { type: 'boolean' } } } },
  }, async (req, reply) => transaction(async (c) => {
    const a = (await c.query('select * from prod.ateliers where id = $1 for update', [req.params.id])).rows[0];
    if (!a) return erreur(reply, 404, 'introuvable', 'Atelier introuvable.');
    if (a.version !== req.body.version) return erreur(reply, 409, 'version', 'Cet atelier a été modifié entre-temps : rechargez.');
    const b = req.body;
    if (b.gestionnaire_id) {
      const u = (await c.query('select id from noyau.utilisateurs where id = $1 and actif', [b.gestionnaire_id])).rows[0];
      if (!u) return erreur(reply, 400, 'gestionnaire_inconnu', 'Utilisateur gestionnaire introuvable ou désactivé.');
    }
    const champs = ['libelle', 'gestionnaire_id', 'taille_paquet_defaut', 'hauteur_matelas_max', 'longueur_table_m', 'nb_tablettes', 'actif'];
    const apres = { ...a };
    for (const k of champs) if (b[k] !== undefined) apres[k] = k === 'libelle' ? txt(b[k], 80) : b[k];
    await c.query(`update prod.ateliers set libelle = $2, gestionnaire_id = $3, taille_paquet_defaut = $4, hauteur_matelas_max = $5, longueur_table_m = $6,
      nb_tablettes = $7, actif = $8, version = version + 1, maj_le = now() where id = $1`,
    [a.id, apres.libelle, apres.gestionnaire_id, apres.taille_paquet_defaut, apres.hauteur_matelas_max, apres.longueur_table_m, apres.nb_tablettes, apres.actif]);
    await S.auditer(c, req, 'atelier_modifie', { entite: 'atelier', entiteId: a.code,
      avant: Object.fromEntries(champs.map((k) => [k, a[k]])), apres: Object.fromEntries(champs.map((k) => [k, apres[k]])) });
    const r = (await c.query(`select a.*, coalesce(u.nom_complet, u.identifiant) gestionnaire from prod.ateliers a left join noyau.utilisateurs u on u.id = a.gestionnaire_id where a.id = $1`, [a.id])).rows[0];
    return atelierJSON(r);
  }));

  // ================================================================ POSTES
  app.get('/api/prod/postes', { preHandler: S.exigerConnexion() }, async (req, reply) => {
    if (!D.peut(req.droits, 'production.of', 'lire') && !D.peut(req.droits, 'production.etapes', 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter les postes.');
    const r = await pool.query(`select p.id, p.code, p.libelle, p.type, p.actif, p.atelier_id, p.techniques, p.procedes, p.longueur_table_m::float8 longueur_table_m, p.hauteur_matelas_max, p.version,
        a.code atelier_code, a.libelle atelier from prod.postes p join prod.ateliers a on a.id = p.atelier_id order by a.id, array_position(array['coupe','controle','marquage','assemblage','finition'], p.type), p.code`);
    return r.rows.map((p) => ({ ...p, id: Number(p.id), atelier_id: Number(p.atelier_id), etapes: CI.etapesDuPoste(p),
      a_renseigner: p.type === 'coupe' ? ['longueur_table_m', 'hauteur_matelas_max'].filter((k) => p[k] === null) : [] }));
  });

  // 0.22.2 : un poste appartient à une usine ; marquage = techniques (broderie / impression) ; coupe = mesures de la table.
  const CHAMPS_POSTE = { techniques: { type: 'array', maxItems: 2, uniqueItems: true, items: { type: 'string', enum: ['broderie', 'impression'] } },
    procedes: { type: 'array', maxItems: 4, uniqueItems: true, items: { type: 'string', enum: ['serigraphie', 'transfert', 'dtf', 'sublimation'] } },
    longueur_table_m: { type: 'number', exclusiveMinimum: 0, maximum: 200, nullable: true }, hauteur_matelas_max: { type: 'integer', minimum: 1, maximum: 500, nullable: true } };
  const controlePoste = (type, v) => {
    if (type === 'marquage' && !(v.techniques || []).length) return 'Un poste de marquage fait de la broderie, de l’impression ou les deux : cochez au moins une technique.';
    if (type !== 'marquage' && ((v.techniques || []).length || (v.procedes || []).length)) return 'Seul un poste de marquage a des techniques de marquage.';
    if ((v.procedes || []).length && !(v.techniques || []).includes('impression')) return 'Les procédés (sérigraphie, transfert, DTF, sublimation) concernent l’impression.';
    if (type !== 'coupe' && (v.longueur_table_m != null || v.hauteur_matelas_max != null)) return 'La longueur de table et la hauteur du matelas concernent les postes de coupe.';
    return null;
  };
  app.post('/api/prod/postes', {
    preHandler: exige('production.of', 'creer'),
    schema: { body: { type: 'object', required: ['atelier_id', 'code', 'libelle', 'type'], additionalProperties: false, properties: {
      atelier_id: { type: 'integer' }, code: { type: 'string', pattern: '^[A-Za-z0-9-]{2,20}$' }, libelle: { type: 'string', minLength: 2, maxLength: 80 },
      type: { type: 'string', enum: ['coupe', 'controle', 'marquage', 'assemblage', 'finition'] }, ...CHAMPS_POSTE } } },
  }, async (req, reply) => transaction(async (c) => {
    const b = req.body;
    const a = (await c.query('select id, code, type, actif from prod.ateliers where id = $1', [b.atelier_id])).rows[0];
    if (!a) return erreur(reply, 404, 'atelier_introuvable', 'Usine introuvable.');
    if (!a.actif || a.type !== 'fabrication') return erreur(reply, 400, 'usine_inactive', 'Les postes se créent dans une usine active (Bazim ou Taourit).');
    const pb = controlePoste(b.type, b); if (pb) return erreur(reply, 400, 'saisie_invalide', pb);
    const v = { techniques: b.techniques || [], procedes: b.procedes || [], longueur_table_m: b.longueur_table_m ?? null, hauteur_matelas_max: b.hauteur_matelas_max ?? null };
    try {
      const r = (await c.query('insert into prod.postes (atelier_id, code, libelle, type, techniques, procedes, longueur_table_m, hauteur_matelas_max) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
        [a.id, b.code.toUpperCase(), txt(b.libelle, 80), b.type, v.techniques, v.procedes, v.longueur_table_m, v.hauteur_matelas_max])).rows[0];
      await S.auditer(c, req, 'poste_cree', { entite: 'poste', entiteId: b.code.toUpperCase(), details: { usine: a.code, type: b.type, ...v } });
      reply.code(201);
      return { id: Number(r.id), code: b.code.toUpperCase(), libelle: txt(b.libelle, 80), type: b.type, atelier_id: Number(a.id), actif: true, ...v };
    } catch (e) { if (e.code === '23505') return erreur(reply, 409, 'code_pris', 'Ce code de poste existe déjà.'); throw e; }
  }));

  app.patch('/api/prod/postes/:id', {
    preHandler: exige('production.of', 'modifier'),
    schema: { params: ID, body: { type: 'object', additionalProperties: false, properties: { libelle: { type: 'string', minLength: 2, maxLength: 80 }, actif: { type: 'boolean' }, ...CHAMPS_POSTE } } },
  }, async (req, reply) => transaction(async (c) => {
    const p = (await c.query('select * from prod.postes where id = $1 for update', [req.params.id])).rows[0];
    if (!p) return erreur(reply, 404, 'introuvable', 'Poste introuvable.');
    const b = req.body, ap = { libelle: b.libelle !== undefined ? txt(b.libelle, 80) : p.libelle, actif: b.actif ?? p.actif };
    for (const k of ['techniques', 'procedes', 'longueur_table_m', 'hauteur_matelas_max']) ap[k] = b[k] !== undefined ? b[k] : (k === 'longueur_table_m' && p[k] !== null ? Number(p[k]) : p[k]);
    if (b.techniques !== undefined && !(b.techniques || []).includes('impression') && b.procedes === undefined) ap.procedes = [];
    const pb = controlePoste(p.type, ap); if (pb) return erreur(reply, 400, 'saisie_invalide', pb);
    await c.query('update prod.postes set libelle = $2, actif = $3, techniques = $4, procedes = $5, longueur_table_m = $6, hauteur_matelas_max = $7, version = version + 1, maj_le = now() where id = $1',
      [p.id, ap.libelle, ap.actif, ap.techniques, ap.procedes, ap.longueur_table_m, ap.hauteur_matelas_max]);
    await S.auditer(c, req, 'poste_modifie', { entite: 'poste', entiteId: p.code,
      avant: { libelle: p.libelle, actif: p.actif, techniques: p.techniques, procedes: p.procedes, longueur_table_m: p.longueur_table_m, hauteur_matelas_max: p.hauteur_matelas_max }, apres: ap });
    return { ok: true, ...ap };
  }));

  // ================================================================ PRODUITS : usine (lecture, se saisit sur la fiche produit) + PDF Lectra
  app.get('/api/prod/produits-ateliers', { preHandler: exige('production.of', 'lire') }, async () => {
    const r = await pool.query(`select p.id, p.reference, coalesce(p.designation, '') designation, p.atelier_code,
        (select count(*)::int from commercial.fichiers f where f.nature = 'patronage' and f.cible_type = 'produit' and f.cible_id = p.reference and not f.annule) pdf
      from pf.produits p where not p.annule order by p.reference`);
    return r.rows.map((p) => ({ ...p, id: Number(p.id), pdf: p.pdf > 0 }));
  });

  app.put('/api/pf/produits/:id/production', {
    preHandler: exige('production.of', 'modifier'),
    schema: { params: ID, body: { type: 'object', additionalProperties: false, properties: {
      atelier_code: { type: 'string', nullable: true, enum: ['maille', 'chaine_trame', null] } } } },
  }, async (req, reply) => transaction(async (c) => {
    // 0.22.3 : plus de nom de patronage (code produit = référence du patronage) ; l'usine se choisit normalement sur la fiche produit
    const p = (await c.query('select id, reference, atelier_code from pf.produits where id = $1 and not annule for update', [req.params.id])).rows[0];
    if (!p) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
    const b = req.body;
    const apres = { atelier_code: b.atelier_code !== undefined ? b.atelier_code : p.atelier_code };
    await c.query('update pf.produits set atelier_code = $2 where id = $1', [p.id, apres.atelier_code]);
    await S.auditer(c, req, 'produit_production_modifie', { entite: 'produit_fini', entiteId: p.reference, avant: { atelier_code: p.atelier_code }, apres });
    return { id: Number(p.id), reference: p.reference, ...apres };
  }));

  // PDF du patronage Lectra (corps = PDF brut), rangé sur le produit fini (code produit = référence du patronage).
  app.post('/api/pf/produits/:id/patronage', {
    preHandler: exige('production.of', 'modifier'), bodyLimit: 15 * 1024 * 1024,
    schema: { params: ID, querystring: { type: 'object', additionalProperties: false, properties: { nom: { type: 'string', maxLength: 160 } } } },
  }, async (req, reply) => {
    const b = req.body;
    if (!Buffer.isBuffer(b) || !b.length) return erreur(reply, 400, 'fichier_vide', 'Aucun fichier reçu.');
    if (F.mimeDe(b) !== 'application/pdf') return erreur(reply, 400, 'fichier_invalide', 'Le patronage Lectra se joint en PDF.');
    return transaction(async (c) => {
      const p = (await c.query('select id, reference from pf.produits where id = $1 and not annule', [req.params.id])).rows[0];
      if (!p) return erreur(reply, 404, 'introuvable', 'Produit fini introuvable.');
      const anciens = (await c.query(`update commercial.fichiers set annule = true where nature = 'patronage' and cible_type = 'produit' and cible_id = $1 and not annule returning id`, [p.reference])).rowCount;
      const f = await F.enregistrerFichier(c, req.utilisateur, { nature: 'patronage', cible_type: 'produit', cible_id: p.reference, nom: txt(req.query.nom, 160) || `Patronage ${p.reference}.pdf`, mime: 'application/pdf', octets: b });
      await S.auditer(c, req, 'patronage_pdf_ajoute', { entite: 'produit_fini', entiteId: p.reference, details: { fichier: f.id, remplace: anciens } });
      reply.code(201);
      return { fichier_id: f.id, nom: f.nom, remplace: anciens };
    });
  });

  app.get('/api/prod/patronage/:fid.pdf', { preHandler: S.exigerConnexion(), schema: { params: { type: 'object', properties: { fid: { type: 'integer' } } } } }, async (req, reply) => {
    if (!D.peut(req.droits, 'production.of', 'lire') && !D.peut(req.droits, 'production.etapes', 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas d’ouvrir le patronage.');
    const f = (await pool.query(`select nom, chemin from commercial.fichiers where id = $1 and nature = 'patronage' and not annule`, [req.params.fid])).rows[0];
    if (!f) return erreur(reply, 404, 'introuvable', 'Patronage introuvable.');
    reply.header('content-type', 'application/pdf').header('Cache-Control', 'private, max-age=3600')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.nom)}`);
    return reply.send(F.lireOctets(f.chemin));
  });

  // ================================================================ OF v2 : vue, déclarations
  app.get('/api/prod/of/:id/v2', { preHandler: S.exigerConnexion(), schema: { params: ID } }, async (req, reply) => {
    if (!D.peut(req.droits, 'production.of', 'lire') && !D.peut(req.droits, 'production.etapes', 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter cet OF.');
    const v = await vueV2(pool, req.params.id);
    if (!v) return erreur(reply, 404, 'introuvable', 'Ordre de fabrication introuvable.');
    return v;
  });

  app.post('/api/prod/of/:id/etapes/:etape/:action', {
    preHandler: exige('production.etapes', 'valider'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' }, etape: { type: 'string', enum: CI.ETAPES }, action: { type: 'string', enum: ['commencer', 'fait', 'envoyer'] } } },
      body: { type: 'object', additionalProperties: false, nullable: true, properties: {
        qtes: QTES, poste_id: { type: 'integer' }, remarques: { type: 'string', maxLength: 500 },
        rebuts: QTES, motif_rebut: { type: 'string', maxLength: 200 },
        paquets: { type: 'array', maxItems: 500, items: { type: 'string', maxLength: 40 } },
        sorties: { type: 'array', maxItems: 300, items: { type: 'object', required: ['article_id', 'qte'], additionalProperties: false,
          properties: { article_id: { type: 'integer' }, lot_id: { type: 'integer' }, qte: { type: 'number', exclusiveMinimum: 0, maximum: 1e7 } } } } } } },
  }, async (req, reply) => transaction(async (c) => {
    const { etape, action } = req.params;
    const r = await CI.declarer(c, req.utilisateur, req.params.id, etape, action, req.body || {});
    await S.auditer(c, req, 'of_etape_' + action, { entite: 'of', entiteId: r.of.numero,
      details: { etape, qtes: (req.body || {}).qtes, rebuts: (req.body || {}).rebuts, motif_rebut: (req.body || {}).motif_rebut, paquets: r.paquets.length || undefined, poste: (req.body || {}).poste_id, sorties_mp: r.sorties_mp || undefined } });
    reply.code(201);
    return { ok: true, declaration_id: r.declaration_id, statut: r.statut, paquets: r.paquets, of: await vueV2(c, req.params.id) };
  }).catch(capte(reply)));

  app.post('/api/prod/of/:id/declarations/:did/annuler', {
    preHandler: exige('production.etapes', 'annuler'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' }, did: { type: 'integer' } } },
      body: { type: 'object', required: ['motif'], additionalProperties: false, properties: { motif: { type: 'string', minLength: 3, maxLength: 300 } } } },
  }, async (req, reply) => transaction(async (c) => {
    const motif = txt(req.body.motif, 300);
    const r = await CI.annulerDeclaration(c, req.utilisateur, req.params.id, req.params.did, motif);
    await S.auditer(c, req, 'of_declaration_annulee', { entite: 'of', entiteId: r.of.numero, details: { declaration: Number(r.declaration.id), etape: r.declaration.etape, action: r.declaration.action, motif } });
    return { ok: true, statut: r.statut };
  }).catch(capte(reply)));

  // ================================================================ PAQUETS
  app.post('/api/prod/of/:id/paquets', {
    preHandler: exige('production.etapes', 'valider'),
    schema: { params: ID, body: { type: 'object', additionalProperties: false, nullable: true, properties: {
      taille_paquet: { type: 'integer', minimum: 1, maximum: 500 },
      lignes: { type: 'array', maxItems: 200, items: { type: 'object', required: ['qte'], additionalProperties: false, properties: {
        taille: { type: 'string', maxLength: 30 }, couleur: { type: 'string', maxLength: 60 }, qte: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 },
        matelas: { type: 'string', maxLength: 40 }, rouleau: { type: 'string', maxLength: 40 } } } } } } },
  }, async (req, reply) => transaction(async (c) => {
    const r = await CI.genererPaquets(c, req.utilisateur, req.params.id, req.body || {});
    await S.auditer(c, req, 'paquets_crees', { entite: 'of', entiteId: r.of.numero, details: { nombre: r.paquets.length, taille_paquet: r.taille_paquet } });
    reply.code(201);
    return { paquets: r.paquets };
  }).catch(capte(reply)));

  app.get('/api/prod/paquets/:code', { preHandler: S.exigerConnexion(), schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 40 } } } } }, async (req, reply) => {
    if (!D.peut(req.droits, 'production.of', 'lire') && !D.peut(req.droits, 'production.etapes', 'lire')) return erreur(reply, 403, 'interdit', 'Vos droits ne permettent pas de consulter les paquets.');
    const code = String(req.params.code).trim().toUpperCase();
    const p = (await pool.query(`select k.id, k.code, k.of_id, k.taille, k.couleur, k.qte::float8 qte, k.etape_courante, k.marque, k.statut, k.matelas, k.rouleau, o.numero of_numero, pr.reference
      from prod.paquets k join prod.of o on o.id = k.of_id join pf.produits pr on pr.id = o.produit_id where k.code = $1`, [code])).rows[0];
    if (!p) return erreur(reply, 404, 'paquet_inconnu', `Paquet ${code} inconnu.`);
    const mvts = (await pool.query(`select m.de, m.vers, m.horodatage, po.code poste, coalesce(u.nom_complet, u.identifiant) utilisateur from prod.paquet_mouvements m
      left join prod.postes po on po.id = m.poste_id left join noyau.utilisateurs u on u.id = m.utilisateur where m.paquet_id = $1 order by m.horodatage, m.id`, [p.id])).rows;
    return { ...p, id: Number(p.id), of_id: Number(p.of_id), qte: r3(p.qte), mouvements: mvts };
  });

  // Étiquettes QR des paquets : une par page, 50 × 30 mm (imprimante d'étiquettes existante). ?codes=A,B pour une sélection.
  app.get('/api/prod/of/:id/paquets/etiquettes.pdf', { preHandler: exige('production.of', 'lire'),
    schema: { params: ID, querystring: { type: 'object', additionalProperties: false, properties: { codes: { type: 'string', maxLength: 20000 } } } } }, async (req, reply) => {
    const of = (await pool.query(`select o.numero, o.client_nom, p.reference from prod.of o join pf.produits p on p.id = o.produit_id where o.id = $1`, [req.params.id])).rows[0];
    if (!of) return erreur(reply, 404, 'introuvable', 'Ordre de fabrication introuvable.');
    let L = (await paquetsDe(pool, req.params.id)).filter((p) => p.statut === 'actif');
    if (req.query.codes) { const s = new Set(req.query.codes.split(',').map((x) => x.trim().toUpperCase())); L = L.filter((p) => s.has(p.code)); }
    if (!L.length) return erreur(reply, 404, 'aucun_paquet', 'Aucun paquet à étiqueter pour cet OF.');
    const doc = await PDFDocument.create();
    const fo = await PDFF.polices(doc), mm = PDFF.MM;
    const W = 50 * mm, H = 30 * mm;
    for (const p of L) {
      const pg = doc.addPage([W, H]);
      PDFF.dessinerQR(pg, p.code, 1.5 * mm, 3 * mm, 24 * mm);
      const x = 27 * mm;
      const ligne = (t, y, size, g) => pg.drawText(String(t).slice(0, 22), { x, y, size, font: g ? fo.g : fo.r, color: rgb(0, 0, 0) });
      ligne(p.code.replace(of.numero + '-', 'Paquet '), H - 6 * mm, 8, true);
      ligne(of.numero, H - 10 * mm, 6.5);
      ligne(of.reference, H - 13.5 * mm, 6.5);
      ligne(`T. ${p.taille || '—'}`, H - 17.5 * mm, 8, true);
      ligne(p.couleur || '—', H - 21 * mm, 6.5);
      ligne(`${p.qte} pièce(s)`, H - 25 * mm, 8, true);
      if (p.matelas || p.rouleau) ligne([p.matelas && 'M ' + p.matelas, p.rouleau && 'R ' + p.rouleau].filter(Boolean).join(' · '), 1.5 * mm, 5.5);
    }
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="paquets-${of.numero}.pdf"`);
    return reply.send(Buffer.from(await doc.save()));
  });

  // ================================================================ FILE D'UN POSTE (tablette)
  // OF v2 ouverts dont une étape du poste a quelque chose à faire ou à envoyer. Marquage : tous les ateliers.
  app.get('/api/atelier/poste/:id/file', { preHandler: exige('production.etapes', 'lire'), schema: { params: ID } }, async (req, reply) => {
    const po = (await pool.query(`select p.*, a.code atelier_code, a.libelle usine, a.type atelier_type from prod.postes p join prod.ateliers a on a.id = p.atelier_id where p.id = $1`, [req.params.id])).rows[0];
    if (!po) return erreur(reply, 404, 'introuvable', 'Poste introuvable.');
    if (!po.actif) return erreur(reply, 400, 'poste_inactif', 'Ce poste est désactivé.');
    const etapesPoste = CI.etapesDuPoste(po);
    // 0.22.2 : OF de l'usine du poste ; un poste de marquage voit aussi les OF des autres usines dont le marquage lui revient
    const L = (await pool.query(`select o.id, o.numero, o.statut, o.tailles_couleurs, o.client_nom, o.commande_numero, to_char(o.date_livraison, 'YYYY-MM-DD') date_livraison,
        p.reference, a.id atelier_id, a.code atelier_code, a.libelle usine
      from prod.of o join pf.produits p on p.id = o.produit_id join prod.ateliers a on a.id = o.atelier_id
      where o.circuit = 'v2' and o.statut in ('cree', 'en_cours') and ($1::text = 'marquage' or o.atelier_id = $2)
      order by o.date_livraison nulls last, o.id`, [po.type, po.atelier_id])).rows;
    const out = [];
    for (const o of L) {
      const etapes = await CI.etapesDe(pool, o.id);
      for (const e of etapes.filter((x) => etapesPoste.includes(x.etape))) {
        if (CI.MARQUAGES.includes(e.etape)) { const lx = await CI.lieuxMarquage(pool, o.atelier_id, e.etape); if (lx.length && !lx.some((l) => l.id === Number(po.atelier_id))) continue; }
        else if (Number(o.atelier_id) !== Number(po.atelier_id)) continue;
        const recu = CI.total(CI.versTab(CI.recues(o, etapes, e.etape)));
        const a_faire = r3(recu - e.faites), a_envoyer = e.etape === 'finition' ? 0 : r3(e.faites - e.envoyees);
        if (recu <= 0.0005 || (a_faire <= 0.0005 && a_envoyer <= 0.0005)) continue;
        out.push({ of_id: Number(o.id), numero: o.numero, reference: o.reference, client_nom: o.client_nom, commande_numero: o.commande_numero, date_livraison: o.date_livraison,
          atelier_code: o.atelier_code, usine: String(o.usine).split(' — ')[0], autre_usine: Number(o.atelier_id) !== Number(po.atelier_id), etape: e.etape, nom_etape: e.nom, etat: e.etat, recu, faites: e.faites, envoyees: e.envoyees, a_faire, a_envoyer,
          patronage: { nom: o.reference } });
      }
    }
    return { poste: { id: Number(po.id), code: po.code, libelle: po.libelle, type: po.type, atelier_code: po.atelier_code, usine: String(po.usine).split(' — ')[0], techniques: po.techniques, etapes: etapesPoste }, file: out };
  });
};
module.exports.vueV2 = vueV2;
