'use strict';
const { Pool } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');

// Deux bases dans le même PostgreSQL (contrat 0.20.0) :
//  - Gestion = POSTGRES_DB (source de vérité : comptes, droits, audit, commandes, production…)
//  - Studio  = POSTGRES_DB_STUDIO, sinon `${POSTGRES_DB}_studio` (réglages 3D, commandes en préparation, VC)
// Aucune clé étrangère entre les deux : liens par identifiants, contrôlés par l'API.
const commun = () => ({
  host: process.env.PGHOST || 'db',
  port: Number(process.env.PGPORT || 5432),
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
});

/** Nom de la base Studio (lu à chaque appel : les scripts de test peuvent fixer l'environnement avant). */
function nomBaseStudio() {
  return process.env.POSTGRES_DB_STUDIO || `${process.env.POSTGRES_DB || 'erp'}_studio`;
}

const pool = new Pool({ ...commun(), database: process.env.POSTGRES_DB, max: 10 });

// pg ne se connecte qu'à la première requête : créer le pool Studio alors que la base n'existe pas encore
// (elle est créée au démarrage par migrations.assurerBaseStudio) est sans risque. Une connexion inactive
// coupée (base supprimée, redémarrage de PostgreSQL) ne doit pas faire tomber le processus.
const poolStudio = new Pool({ ...commun(), database: nomBaseStudio(), max: 5 });
poolStudio.on('error', (e) => { console.error('Base Studio : connexion inactive perdue —', e.message); });
pool.on('error', (e) => { console.error('Base Gestion : connexion inactive perdue —', e.message); });

// 0.21.0 (B3) — mode dégradé : si la base Studio n'a pas pu être préparée au démarrage (création, migration, bascule),
// l'API tourne quand même pour la Gestion. Tant que la base Studio est « indisponible », toute demande de connexion au
// pool Studio est refusée avec une erreur 503 `studio_indisponible` (convertie par le gestionnaire d'erreurs de server.js),
// sauf pendant les essais de remise en service (contexte `enEssaiStudio`). Par défaut (tests, scripts) : disponible.
const MSG_STUDIO = 'Le Studio 3D est momentanément indisponible. La gestion fonctionne normalement.';
const etatStudio = { disponible: true, raison: '' };
const essai = new AsyncLocalStorage();
const studioDisponible = () => etatStudio.disponible;
function marquerStudio(disponible, raison = '') { etatStudio.disponible = !!disponible; etatStudio.raison = disponible ? '' : String(raison || ''); }
/** Exécute fn en laissant passer les connexions Studio même en mode dégradé (essai de remise en service). */
const enEssaiStudio = (fn) => essai.run(true, fn);
const erreurStudio = () => Object.assign(new Error(MSG_STUDIO), { statusCode: 503, code: 'studio_indisponible' });
const connectStudio = poolStudio.connect.bind(poolStudio);
poolStudio.connect = function connect(cb) {
  if (!etatStudio.disponible && !essai.getStore()) {
    if (typeof cb === 'function') { process.nextTick(() => cb(erreurStudio())); return undefined; }
    return Promise.reject(erreurStudio());
  }
  return connectStudio(cb);
};

// 0.21.0 (B3) — actions après validation / annulation d'une transaction (fichiers PDF : écrits en temporaire, renommés
// seulement si la transaction est validée, supprimés si elle est annulée → aucun fichier orphelin).
/** Programme fn() après le COMMIT de la transaction du client c. Renvoie false si c n'est pas une transaction gérée ici. */
function apresValidation(c, fn) { if (!c || !Array.isArray(c._dtxApres)) return false; c._dtxApres.push(fn); return true; }
/** Programme fn() après l'annulation (ROLLBACK) de la transaction du client c. */
function siAnnulation(c, fn) { if (!c || !Array.isArray(c._dtxAnnul)) return false; c._dtxAnnul.push(fn); return true; }
async function executer(liste) {
  for (const f of liste) { try { await f(); } catch (e) { console.error('Action après transaction en échec —', e.message); } }
}

async function enTransaction(p, fn) {
  const c = await p.connect();
  c._dtxApres = []; c._dtxAnnul = [];
  let r, erreur = null, valide = false;
  try {
    await c.query('begin');
    r = await fn(c);
    await c.query('commit');
    valide = true;
  } catch (e) {
    erreur = e;
    try { await c.query('rollback'); } catch (_) { /* ignore */ }
  }
  const apres = c._dtxApres, annul = c._dtxAnnul;
  delete c._dtxApres; delete c._dtxAnnul; delete c._dtxRecopie;
  c.release();   // connexion rendue AVANT les actions (elles peuvent reprendre une connexion du même pool)
  await executer(valide ? apres : annul);
  if (erreur) throw erreur;
  return r;
}

/** Exécute fn(client) dans une transaction de la base Gestion ; annule tout en cas d'erreur. */
const transaction = (fn) => enTransaction(pool, fn);
/** Exécute fn(client) dans une transaction de la base Studio ; annule tout en cas d'erreur. */
const transactionStudio = (fn) => enTransaction(poolStudio, fn);

/** Ferme les deux pools (idempotent). */
async function fermerTout() {
  await Promise.all([
    pool.ending ? null : finGestion(),
    poolStudio.ending ? null : poolStudio.end(),
  ]);
}

// Les tests (et dev/serveur-dev.js) ferment la base par `pool.end()` : on ferme aussi le pool Studio à ce
// moment-là, sinon ses connexions ouvertes empêcheraient `node --test` de terminer le fichier de test.
const finGestion = pool.end.bind(pool);
pool.end = function end(cb) {
  const p = Promise.all([finGestion(), poolStudio.ending ? null : poolStudio.end()]).then(() => undefined);
  if (typeof cb === 'function') { p.then(() => cb(), cb); return undefined; }
  return p;
};

module.exports = { pool, transaction, poolStudio, transactionStudio, nomBaseStudio, fermerTout,
  studioDisponible, marquerStudio, enEssaiStudio, MSG_STUDIO, apresValidation, siAnnulation };
