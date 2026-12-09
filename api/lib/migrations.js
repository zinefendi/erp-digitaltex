'use strict';
// Applique dans l'ordre les fichiers NNN_*.sql pas encore appliqués.
// Chaque fichier passe dans sa propre transaction ; un verrou empêche deux lancements simultanés.
//  - migrer(pool)              : base Gestion, dossier migrations/
//  - assurerBaseStudio()       : crée la base Studio si elle n'existe pas (0.20.0)
//  - migrerStudio(poolStudio)  : base Studio, dossier migrations-studio/ (table public.migrations DANS la base Studio)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

async function appliquer(pool, dossier, cle, log) {
  const dir = path.join(__dirname, '..', dossier);
  const fichiers = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort() : [];
  const c = await pool.connect();
  try {
    await c.query('select pg_advisory_lock($1)', [cle]);
    await c.query(`create table if not exists public.migrations (
      fichier text primary key, empreinte text not null, appliquee_le timestamptz not null default now())`);
    const deja = new Map((await c.query('select fichier, empreinte from public.migrations')).rows.map((r) => [r.fichier, r.empreinte]));
    const appliquees = [];
    for (const f of fichiers) {
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      const emp = crypto.createHash('sha256').update(sql).digest('hex');
      if (deja.has(f)) {
        if (deja.get(f) !== emp) throw new Error(`Migration ${f} modifiée après application : créer une nouvelle migration au lieu de la changer.`);
        continue;
      }
      await c.query('begin');
      try {
        await c.query(sql);
        await c.query('insert into public.migrations (fichier, empreinte) values ($1, $2)', [f, emp]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw new Error(`Migration ${f} en échec : ${e.message}`);
      }
      appliquees.push(f);
      log.info(`Migration appliquée${dossier === 'migrations' ? '' : ' (' + dossier + ')'} : ${f}`);
    }
    return appliquees;
  } finally {
    try { await c.query('select pg_advisory_unlock($1)', [cle]); } catch (_) { /* ignore */ }
    c.release();
  }
}

/** Base Gestion (inchangé depuis 0.1). */
async function migrer(pool, log = console) {
  return appliquer(pool, 'migrations', 727001, log);
}

/** Base Studio (0.20.0) : même règle d'empreinte, autre verrou. */
async function migrerStudio(poolStudio, log = console) {
  return appliquer(poolStudio, 'migrations-studio', 727002, log);
}

/** Crée la base Studio si elle est absente (connexion à la base Gestion). Renvoie true si elle vient d'être créée. */
async function assurerBaseStudio(log = console) {
  const { pool, nomBaseStudio } = require('./db');
  const nom = nomBaseStudio();
  if (!/^[a-z0-9_]+$/.test(nom) || nom.length > 63) throw new Error(`Nom de base Studio invalide : « ${nom} » (minuscules, chiffres et _ seulement).`);
  const existe = (await pool.query('select 1 from pg_database where datname = $1', [nom])).rowCount > 0;
  if (existe) return false;
  try {
    // « create database » est interdit dans une transaction : requête simple, nom validé ci-dessus
    await pool.query(`create database "${nom}"`);
  } catch (e) {
    if (e.code === '42P04') return false;   // créée entre-temps par un autre processus
    throw new Error(`Création de la base Studio « ${nom} » impossible : ${e.message}`);
  }
  log.info(`Base Studio créée : ${nom}`);
  return true;
}

module.exports = { migrer, migrerStudio, assurerBaseStudio };
