'use strict';
// Remise à zéro des bases de TEST (jamais utilisée sur le serveur).
//  - viderBase()      : vide la base Gestion (sans la migrer : chaque test appelle migrer(pool) ensuite, comme avant)
//                       ET remet à neuf la base Studio (créée si besoin, vidée puis migrée : elle ne dépend pas de la base
//                       Gestion) → les tests existants ont une base Studio prête sans être modifiés.
//  - preparerBases()  : viderBase + migrer (Gestion) + migrerStudio — raccourci pour les nouveaux tests.
// Fermeture : `await pool.end()` en fin de test ferme AUSSI le pool Studio (voir lib/db.js) ; ne pas appeler poolStudio.end() en plus.
const { pool, poolStudio, nomBaseStudio } = require('../lib/db');
const SILENCE = { info: () => {}, warn: () => {}, error: () => {} };

function garde() {
  const local = /^(\/tmp|localhost|127\.0\.0\.1)$/.test(process.env.PGHOST || '') && process.env.PGPORT === '5433';
  // sur le serveur : uniquement une base dont le nom finit par « _test » (jamais la base de production)
  const serveur = (process.env.PGHOST || '') === 'db';
  const dediee = /_test$/.test(process.env.POSTGRES_DB || '') && serveur;
  if (!local && !dediee) throw new Error('Tests réservés à la base locale de test (PGHOST=/tmp PGPORT=5433) ou à une base dédiée dont le nom finit par _test');
  const studio = nomBaseStudio();
  if (!local && !(serveur && /_test(_studio)?$/.test(studio))) throw new Error('Tests : la base Studio doit finir par _test ou _test_studio sur le serveur');
  if (studio === process.env.POSTGRES_DB) throw new Error('Tests : la base Studio doit être distincte de la base Gestion');
}

async function viderBase() {
  garde();
  await pool.query('drop schema if exists techniques cascade; drop schema if exists rh cascade; drop schema if exists fiches cascade; drop schema if exists stocks cascade; drop schema if exists prod cascade; drop schema if exists ventes cascade; drop schema if exists compta cascade; drop schema if exists pf cascade; drop schema if exists infographie cascade; drop schema if exists commercial cascade; drop schema if exists registres cascade; drop schema if exists parametres cascade; drop schema if exists noyau cascade; drop schema if exists reprise cascade; drop schema if exists qualite cascade; drop table if exists public.migrations; drop table if exists public.bascule_v2');
  await require('../lib/migrations').assurerBaseStudio(SILENCE);
  await poolStudio.query('drop schema if exists reglages3d cascade; drop schema if exists studio cascade; drop table if exists public.migrations');
  await require('../lib/migrations').migrerStudio(poolStudio, SILENCE);
}

/** Bases vides puis migrées (Gestion + Studio). Ne lance PAS la bascule (les tests la lancent s'ils en ont besoin). */
async function preparerBases() {
  const { migrer, migrerStudio } = require('../lib/migrations');
  await viderBase();
  await migrer(pool, SILENCE);
  await migrerStudio(poolStudio, SILENCE);   // déjà fait par viderBase : renvoie []
}

module.exports = { viderBase, preparerBases };
