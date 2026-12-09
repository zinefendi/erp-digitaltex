'use strict';
// Fiches techniques versionnées (lots 0.15.0 → 0.19.x) — HISTORIQUE EN LECTURE SEULE depuis 0.20.0.
// Contrat v2 (28/10/2026) : les schémas Gestion `fiches` et `infographie` ne sont plus écrits par le code.
//   - composition client × produit × saison : base Studio (studio.fiches_client / studio.versions, routes-commandes-studio.js) ;
//   - fiches FC / FF d'une commande : base Gestion, schéma `techniques` (lib/techniques.js, à « Terminer » dans le Studio) ;
//   - validation commerciale : POST /api/commandes/:id/valider-studio (Gestion › Commandes).
// Les anciennes routes de LECTURE restent (consultation de l'historique) ; les routes d'ÉCRITURE répondent
// 410 « remplace_v2 » avec le nouveau chemin.
const { pool } = require('./db');
const S = require('./securite');
const D = require('./droits');
const V = require('./ventes');
const PDF = require('./pdf-fiches');

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const exige = (f, a) => S.exigerConnexion({ droit: [f, a] });
const STATUTS = { brouillon: 'Brouillon', proposee: 'Proposée', validee: 'Validée', en_production: 'En production', archivee: 'Archivée' };

/** Fiche complète : produit, versions (sans la composition 3D, lourde, sauf demande). */
async function lireFiche(db, id, { avecConfig = false } = {}) {
  const f = (await db.query(`select f.*, p.reference ref_produit, p.code_article, p.sexe, p.taillant, p.designation produit_designation,
      p.pieces_par_sachet, p.catalogue_id, p.modele_3d, ca.libelle article
    from fiches.fiches f join pf.produits p on p.id = f.produit_id left join pf.codes_article ca on ca.code = p.code_article where f.id = $1`, [id])).rows[0];
  if (!f) return null;
  const v = (await db.query(`select v.id, v.numero, v.statut, v.vignette, v.pdf_id, v.pdf_valide_id, v.brouillon_id, v.commande_id, v.commande_numero,
      v.motif_modif, v.cree_le, v.propose_le, v.valide_le, v.valide_par_nom, v.version_ligne, v.quantites ${avecConfig ? ', v.config_studio' : ''},
      coalesce(c.nom_complet, c.identifiant) cree_par_nom, coalesce(pp.nom_complet, pp.identifiant) propose_par_nom
    from fiches.versions v left join noyau.utilisateurs c on c.id = v.cree_par left join noyau.utilisateurs pp on pp.id = v.propose_par
    where v.fiche_id = $1 order by v.numero desc`, [id])).rows.map((x) => ({ ...x, id: Number(x.id), pdf_id: x.pdf_id && Number(x.pdf_id), pdf_valide_id: x.pdf_valide_id && Number(x.pdf_valide_id), brouillon_id: x.brouillon_id && Number(x.brouillon_id) }));
  return { ...f, id: Number(f.id), produit_id: Number(f.produit_id), source_fiche_id: f.source_fiche_id && Number(f.source_fiche_id),
    client_libelle: f.client_id ? f.client_nom : 'Client à régulariser', versions: v };
}


/** Brouillon de commande (historique 0.17–0.19) vu par un compte : sans prix si le compte ne voit pas les prix. */
function brouillonVu(eff, b) {
  const x = { ...b, id: Number(b.id) };
  if (!D.voit(eff, 'prix')) x.lignes = (x.lignes || []).map(({ pu, remise, ...l }) => (D.voit(eff, 'prix_produits') ? { ...l, pu } : l));
  return x;
}


/** Routes d'écriture retirées en 0.20.0 : 410 + chemin de remplacement (aucune écriture dans `fiches`). */
const REMPLACEES = [
  ['POST', '/api/fiches', 'Une fiche se compose maintenant dans une commande du Studio 3D : POST /api/studio/commandes puis POST /api/studio/commandes/:id/lignes.'],
  ['PUT', '/api/fiches/versions/:vid', 'La composition se modifie dans la commande du Studio 3D : POST /api/studio/commandes/:id/lignes (remplacer_ligne_id).'],
  ['POST', '/api/fiches/:id/versions', 'Une nouvelle version se crée en rouvrant la commande dans le Studio 3D : POST /api/studio/commandes/:id/rouvrir puis « Terminer ».'],
  ['POST', '/api/fiches/:id/dupliquer', 'Pour réutiliser une composition, ouvrez une commande du client dans le Studio 3D (réassort : GET /api/studio/fiche-client).'],
  ['POST', '/api/fiches/:id/verrou', 'Les anciennes fiches sont en lecture seule : aucun verrou n’est nécessaire.'],
  ['POST', '/api/fiches/:id/client', 'Les anciennes fiches sont en lecture seule : composez la commande du client dans le Studio 3D (POST /api/studio/commandes).'],
  ['POST', '/api/fiches/:id/archiver', 'Les anciennes fiches sont en lecture seule (historique) ; archivez la commande du Studio : POST /api/studio/commandes/:id/archiver.'],
  ['POST', '/api/fiches/:id/desarchiver', 'Les anciennes fiches sont en lecture seule (historique) : POST /api/studio/commandes/:id/desarchiver.'],
  ['DELETE', '/api/fiches/:id', 'Les anciennes fiches sont conservées en lecture seule (historique) : rien n’est supprimé.'],
  ['POST', '/api/fiches/versions/:vid/proposer', 'La commande part dans la Gestion par « Terminer » dans le Studio 3D : POST /api/studio/commandes/:id/terminer.'],
  ['PUT', '/api/commandes-a-completer/:id', 'Les commandes du Studio arrivent dans Gestion › Commandes (« En attente accord client ») : elles se complètent dans la Gestion.'],
  ['POST', '/api/commandes-a-completer/:id/valider', 'La validation se fait dans Gestion › Commandes : POST /api/commandes/:id/valider-studio.'],
  ['POST', '/api/commandes-a-completer/:id/abandonner', 'Abandonnez la commande dans le Studio 3D (POST /api/studio/commandes/:id/abandonner) ou annulez-la dans Gestion › Commandes.'],
  ['POST', '/api/commandes/:id/dupliquer', 'Pour refaire une commande, ouvrez une nouvelle commande du client dans le Studio 3D (POST /api/studio/commandes).'],
  ['POST', '/api/fiches/versions/:vid/valider-modification', 'Rouvrez la commande dans le Studio 3D (POST /api/studio/commandes/:id/rouvrir) puis « Terminer » ; le commercial valide dans Gestion › Commandes.'],
];

module.exports = async function routesFiches(app) {
  // ============================================================ BIBLIOTHÈQUE
  // Bibliothèque : les fiches archivées sont masquées par défaut (archivees: true pour les consulter).
  // Filtre client « a_regulariser » : anciennes fiches sans client, à rattacher au vrai client.
  app.get('/api/fiches', { preHandler: exige('infographie.fiches', 'lire'), schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    client: { type: 'string', maxLength: 40 }, statut: { type: 'string', enum: Object.keys(STATUTS) }, q: { type: 'string', maxLength: 80 },
    archivees: { type: 'boolean' } } } } }, async (req) => {
    const q = req.query;
    const r = await pool.query(`select f.id, f.reference, f.client_id, f.client_nom, f.designation, f.version_courante, f.source_fiche_id, f.maj_le,
        f.a_regulariser, f.archive_le, p.code_article, p.sexe, p.catalogue_id, p.modele_3d, ca.libelle article,
        v.statut, v.vignette, v.numero, v.valide_par_nom, v.valide_le, v.commande_numero
      from fiches.fiches f join pf.produits p on p.id = f.produit_id left join pf.codes_article ca on ca.code = p.code_article
      left join fiches.versions v on v.fiche_id = f.id and v.numero = f.version_courante
      where not f.annule
        and (case when $4::boolean then f.archive_le is not null else f.archive_le is null end)
        and ($1::text is null or ($1 = 'a_regulariser' and f.client_id is null) or f.client_id = $1)
        and ($2::text is null or v.statut = $2)
        and ($3::text is null or (f.reference || ' ' || f.designation || ' ' || f.client_nom || ' ' || coalesce(ca.libelle, '')) ilike '%' || $3 || '%')
      order by f.client_nom, f.maj_le desc limit 500`, [q.client || null, q.statut || null, q.q || null, !!q.archivees]);
    return r.rows.map((x) => ({ ...x, id: Number(x.id), a_regulariser: x.client_id ? false : x.a_regulariser,
      client_libelle: x.client_id ? x.client_nom : 'Client à régulariser' }));
  });

  // Clients réels uniquement : plus de ligne « Basique » (décision du 27/10/2026).
  app.get('/api/fiches/clients', { preHandler: exige('infographie.fiches', 'lire') }, async () => {
    const r = await pool.query(`select id, donnees->>'name' nom from commercial.documents where collection = 'clients' order by lower(donnees->>'name')`);
    return r.rows;
  });

  app.get('/api/fiches/:id', { preHandler: exige('infographie.fiches', 'lire'), schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } } }, async (req, reply) => {
    const f = await lireFiche(pool, req.params.id);
    if (!f) return erreur(reply, 404, 'introuvable', 'Fiche introuvable.');
    return { ...f, verrou: await V.verrouAutre(pool, 'fiche', f.id, req.utilisateur.id) };
  });
  app.get('/api/fiches/versions/:vid', { preHandler: exige('infographie.fiches', 'lire'), schema: { params: { type: 'object', properties: { vid: { type: 'integer' } } } } }, async (req, reply) => {
    const v = (await pool.query(`select v.*, f.reference, f.client_nom, f.client_id from fiches.versions v join fiches.fiches f on f.id = v.fiche_id where v.id = $1`, [req.params.vid])).rows[0];
    if (!v) return erreur(reply, 404, 'introuvable', 'Version introuvable.');
    return { ...v, id: Number(v.id), fiche_id: Number(v.fiche_id) };
  });

  // Comparer deux versions : différences de composition (couleurs, logos, emplacements, marquages)
  app.get('/api/fiches/comparer/:a/:b', { preHandler: exige('infographie.fiches', 'lire'), schema: { params: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } } } } }, async (req, reply) => {
    const r = (await pool.query('select id, numero, fiche_id, config_studio, vignette, statut from fiches.versions where id = any($1)', [[req.params.a, req.params.b]])).rows;
    if (r.length !== 2 || r[0].fiche_id !== r[1].fiche_id) return erreur(reply, 400, 'comparaison_impossible', 'Choisissez deux versions de la même fiche.');
    const [A, B] = r[0].id == req.params.a ? r : [r[1], r[0]];
    const diff = [];
    const parcourir = (x, y, chemin) => {
      if (JSON.stringify(x) === JSON.stringify(y)) return;
      if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
        for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) parcourir(x[k], y[k], chemin ? chemin + '.' + k : k);
        return;
      }
      const court = (v) => { const s = JSON.stringify(v ?? null); return s.length > 80 ? s.slice(0, 77) + '…' : s; };
      if (diff.length < 200) diff.push({ champ: chemin, avant: court(x), apres: court(y) });
    };
    parcourir(A.config_studio, B.config_studio, '');
    return { a: { id: Number(A.id), numero: A.numero, statut: A.statut, vignette: A.vignette }, b: { id: Number(B.id), numero: B.numero, statut: B.statut, vignette: B.vignette }, differences: diff };
  });

  // Ouvrir un PDF : lecture de l'identifiant caché DTX-FICHE:<fiche>:v<n>
  app.post('/api/fiches/ouvrir-pdf', { preHandler: exige('infographie.fiches', 'lire'), bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.slice(0, 5).toString() !== '%PDF-') return erreur(reply, 400, 'fichier_invalide', 'Choisissez un fichier PDF.');
    const id = await PDF.lireIdentifiant(b);
    if (!id) return erreur(reply, 404, 'pdf_ancien', 'PDF antérieur au lot 0.15.0 (ou d’une autre origine) : aucune fiche liée. Il reste un simple document.');
    const v = (await pool.query('select v.id, v.fiche_id, v.numero from fiches.versions v where v.fiche_id = $1 and v.numero = $2', [id.fiche, id.version])).rows[0];
    if (!v) return erreur(reply, 404, 'version_introuvable', 'La fiche citée par ce PDF n’existe pas sur ce serveur.');
    return { fiche_id: Number(v.fiche_id), version_id: Number(v.id), numero: v.numero };
  });

  // ============================================================ CRÉATION / VERSIONS

  // ============================================================ COMMANDES À COMPLÉTER (commercial)
  app.get('/api/commandes-a-completer', { preHandler: exige('commercial.commandes', 'lire') }, async (req) => {
    const r = await pool.query(`select b.*, coalesce(u.nom_complet, u.identifiant) cree_par_nom from fiches.brouillons b left join noyau.utilisateurs u on u.id = b.cree_par
      where b.statut = 'acceptee_client' and b.archive_le is null order by b.accord_le desc nulls last, b.cree_le desc limit 300`);
    return r.rows.map((b) => brouillonVu(req.droits, b));
  });
  app.get('/api/commandes-a-completer/:id', { preHandler: exige('commercial.commandes', 'lire'), schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } } }, async (req, reply) => {
    const b = (await pool.query('select * from fiches.brouillons where id = $1', [req.params.id])).rows[0];
    if (!b) return erreur(reply, 404, 'introuvable', 'Commande à compléter introuvable.');
    // versions : la plus récente de chaque fiche (pour signaler une version obsolète)
    const ids = (b.lignes || []).map((l) => l.fiche_id);
    const dern = Object.fromEntries((await pool.query(`select f.id, f.version_courante from fiches.fiches f where f.id = any($1)`, [ids])).rows.map((x) => [Number(x.id), x.version_courante]));
    return { ...brouillonVu(req.droits, b), lignes: brouillonVu(req.droits, b).lignes.map((l) => ({ ...l, derniere_version: dern[l.fiche_id] })) };
  });


  // ============================================================ ÉCRITURES RETIRÉES (0.20.0)
  for (const [method, url, message] of REMPLACEES) {
    app.route({ method, url, preHandler: S.exigerConnexion(), handler: async (req, reply) => erreur(reply, 410, 'remplace_v2', 'Fonction remplacée en 0.20.0. ' + message) });
  }
};
module.exports.lireFiche = lireFiche;
module.exports.REMPLACEES = REMPLACEES;
