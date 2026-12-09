'use strict';
const Fastify = require('fastify');
const { pool, poolStudio, fermerTout, studioDisponible, marquerStudio, enEssaiStudio, MSG_STUDIO } = require('./lib/db');
const { migrer, assurerBaseStudio, migrerStudio } = require('./lib/migrations');
const VERSION = require('./package.json').version;

function construire(opts = {}) {
  const app = Fastify({
    logger: opts.logger ?? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    trustProxy: ['127.0.0.1', '172.16.0.0/12'], // relais de confiance : Nginx sur le réseau Docker interne
    bodyLimit: 2 * 1024 * 1024,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: true, useDefaults: true } },
  });
  app.register(require('@fastify/cookie'));
  // Limite globale par session (plusieurs postes peuvent partager la même IP publique), sinon par IP.
  app.register(require('@fastify/rate-limit'), { global: true, max: 1200, timeWindow: '1 minute',
    keyGenerator: (req) => { const j = require('./lib/securite').jetonDe(req); return j ? 's:' + require('crypto').createHash('sha256').update(j).digest('hex').slice(0, 24) : 'ip:' + req.ip; } });

  app.setErrorHandler((err, req, reply) => {
    // 0.21.0 : base Studio indisponible (mode dégradé) → 503 clair, la Gestion continue
    if (err.code === 'studio_indisponible') return reply.code(503).send({ erreur: 'studio_indisponible', message: MSG_STUDIO });
    if (err.validation) return reply.code(400).send({ erreur: 'requete_invalide', message: 'Requête invalide : ' + err.message });
    if (typeof err.code === 'string' && err.code.startsWith('FST_ERR_CTP_')) return reply.code(400).send({ erreur: 'requete_invalide', message: 'Requête invalide : contenu illisible.' });
    if (err.statusCode === 429) return reply.code(429).send({ erreur: 'trop_de_requetes', message: 'Trop de tentatives. Patientez une minute.' });
    if (err.statusCode && err.statusCode < 500 && err.expose !== false && typeof err.code === 'string' && /^[a-z_]+$/.test(err.code)) {
      return reply.code(err.statusCode).send({ erreur: err.code, message: err.message });
    }
    req.log.error(err); if (process.env.ERP_DEBUG_ERR) console.error('ERREUR_SERVEUR_BRUTE:', err);
    return reply.code(500).send({ erreur: 'serveur', message: 'Erreur du serveur. Si elle se répète, prévenez l’administrateur.' });
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ erreur: 'introuvable', message: 'Adresse inconnue.' }));

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  // 0.21.0 (B3) : mode dégradé — les routes du Studio répondent 503 tant que la base Studio est indisponible (les autres
  // routes qui lisent la base Studio reçoivent la même erreur par le pool Studio, voir lib/db.js).
  app.addHook('onRequest', async (req, reply) => {
    if (!studioDisponible() && /^\/api\/(studio|modeles-3d)(\/|\?|$)/.test(req.url)) {
      return reply.code(503).send({ erreur: 'studio_indisponible', message: MSG_STUDIO });
    }
  });

  // 0.22.36 : endpoint PUBLIC de surveillance — il ne dit plus QUE l'etat des bases.
  // La version de l'API et celle de PostgreSQL ont ete retirees : elles renseignaient un
  // visiteur sans compte sur la pile et ses mises a jour. La version reste dans les journaux
  // de demarrage et dans NOTES-VERSIONS.md.
  app.get('/api/sante', async (req, reply) => {
    try {
      await pool.query('select 1');
      // 0.20.0 : base Studio — son absence n'empêche pas la Gestion de répondre (statut 200)
      // 0.21.0 : mode dégradé (préparation de la base Studio en échec) → statut 'degrade', base_studio 'indisponible'
      let baseStudio = 'ok';
      if (!studioDisponible()) baseStudio = 'indisponible';
      else { try { await poolStudio.query('select 1'); } catch (e) { baseStudio = 'injoignable'; req.log.error(e); } }
      return { statut: baseStudio === 'ok' ? 'ok' : 'degrade', service: 'erp-digitaltex-api', base: 'ok', base_studio: baseStudio };
    } catch (e) {
      req.log.error(e);
      reply.code(503);
      return { statut: 'erreur', base: 'injoignable' };
    }
  });

  app.register(require('./lib/routes-auth'), { limiteConnexion: opts.limiteConnexion ?? 10 });
  app.register(require('./lib/routes-utilisateurs'));
  app.register(require('./lib/routes-roles'));
  app.register(require('./lib/routes-parametres'));
  app.register(require('./lib/routes-metier'));
  app.register(require('./lib/routes-compta'));
  app.register(require('./lib/routes-produits-finis'));
  app.register(require('./lib/routes-ventes'));
  app.register(require('./lib/routes-stocks'));
  app.register(require('./lib/routes-prod'));
  app.register(require('./lib/routes-atelier'));
  app.register(require('./lib/routes-prod-v2'));          // 0.22.0 : ateliers, postes, étapes, paquets QR, patronage
  app.register(require('./lib/routes-fichiers'));
  // 0.15.0 : fiches techniques versionnées, commandes à compléter, codes-barres, étiquettes, traçabilité
  app.register(require('./lib/routes-fiches'));
  app.register(require('./lib/routes-commandes-studio'));
  app.register(require('./lib/routes-studio-brouillons'));   // 0.22.17 : fiches en brouillon
  app.register(require('./lib/routes-codes-barres'));
  app.register(require('./lib/routes-etiquettes'));
  app.register(require('./lib/fiches-uniques').routes);   // 0.18.0 : parcours des visuels (fiche technique unique)
  // 0.20.0 : routes v2 (A2/A3)
  app.register(require('./lib/routes-qualite'), { prefix: '/api/qualite' });   // ISO 9001 : module qualite
  app.register(require('./lib/routes-saisons'));            // A2 : Paramètres › Saisons
  app.register(require('./lib/routes-rh'));                 // A2 : RH › Personnes
  app.register(require('./lib/routes-paie-simulation'));    // RH/Paie : simulation préliminaire, sans écriture
  app.register(require('./lib/routes-rh-paie'));            // RH confidentiel et préparation de paie
  app.register(require('./lib/techniques').routes);         // A2 : valider-studio, fiches.pdf de commande
  return app;
}

/**
 * 0.21.0 (B3) — préparation de la base Studio : création si absente, migrations Studio, bascule 0.19 → v2, recopie des
 * lignes d'audit restées en attente. Lève une erreur si une étape échoue (l'appelant passe alors en mode dégradé).
 */
async function preparerStudio(log) {
  await enEssaiStudio(async () => {
    await assurerBaseStudio(log);
    await migrerStudio(poolStudio, log);
    await require('./lib/bascule-v2').basculer(log);
  });
  marquerStudio(true);
  try { await require('./lib/studio').recopierAudit(); } catch (e) { log.error(e, 'Audit du Studio : recopie en attente (nouvel essai plus tard)'); }
}

/**
 * Surveillance de la base Studio : nouvel essai toutes les `intervalle` ms tant qu'elle est indisponible, puis recopie
 * périodique des lignes d'audit en attente. Minuterie « unref » (n'empêche pas l'arrêt du processus), arrêtée à app.close().
 */
function surveiller(app, intervalle) {
  let minuterie = null, enCours = false;
  const tour = async () => {
    if (enCours) return;
    enCours = true;
    try {
      if (!studioDisponible()) {
        try { await preparerStudio(app.log); app.log.info('Base Studio : remise en service réussie (fin du mode dégradé).'); }
        catch (e) { app.log.warn(`Base Studio toujours indisponible : ${e.message} — nouvel essai dans ${Math.round(intervalle / 1000)} s.`); }
      } else {
        try { await require('./lib/studio').recopierAudit(); } catch (e) { app.log.warn(`Audit du Studio : recopie différée (${e.message}).`); }
      }
    } finally { enCours = false; }
  };
  const s = {
    demarrer() { if (!minuterie) { minuterie = setInterval(tour, intervalle); minuterie.unref(); } },
    arreter() { if (minuterie) { clearInterval(minuterie); minuterie = null; } },
    active: () => !!minuterie,
    tour,
  };
  app.addHook('onClose', async () => { s.arreter(); });
  return s;
}

/**
 * Démarrage : migrations Gestion (BLOQUANTES : une erreur arrête l'API), puis base Studio (NON bloquante : en cas d'échec,
 * mode dégradé + nouvel essai toutes les 60 s). Options (tests) : app, ecouter (listen), sortie (process.exit sur erreur
 * Gestion et signaux), intervalle (ms).
 */
async function demarrer({ app = construire(), ecouter = true, sortie = true, intervalle = 60000 } = {}) {
  try {
    await migrer(pool, app.log);
  } catch (e) {
    app.log.error(e, 'Migrations Gestion en échec : arrêt');
    if (sortie) process.exit(1);
    throw e;
  }
  // 0.21.0 : PDF temporaires laissés par une panne (entre COMMIT et renommage) → terminés ou effacés (non bloquant)
  try { const r = await require('./lib/fiches-uniques').reparerTemporaires(pool); if (r.renommes || r.effaces) app.log.info(`Fichiers PDF temporaires : ${r.renommes} renommé(s), ${r.effaces} effacé(s).`); }
  catch (e) { app.log.warn(`Fichiers PDF temporaires non vérifiés : ${e.message}`); }
  const surveillance = surveiller(app, intervalle);
  app.decorate('surveillanceStudio', surveillance);
  try {
    await preparerStudio(app.log);
  } catch (e) {
    marquerStudio(false, e.message);
    app.log.error(e, `Base Studio indisponible : démarrage en MODE DÉGRADÉ (Gestion normale, Studio 3D en 503). Nouvel essai toutes les ${Math.round(intervalle / 1000)} s.`);
  }
  surveillance.demarrer();
  if (sortie) {
    const stop = async () => { await app.close(); await fermerTout(); process.exit(0); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  }
  if (ecouter) await app.listen({ host: '0.0.0.0', port: 3000 });
  else await app.ready();
  return app;
}

if (require.main === module) demarrer().catch((e) => { console.error(e); process.exit(1); });
module.exports = { construire, demarrer };
