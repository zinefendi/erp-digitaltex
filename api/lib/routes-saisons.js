'use strict';
// 0.20.0 — Paramètres › Saisons (parametres.saisons, migration 024). Liste choisie à chaque commande / fiche du Studio 3D.
// Droit parametres.saisons (lire / creer / modifier). Pas de suppression : on désactive (la saison reste sur les commandes faites).
// Concurrence : `version` = horodatage de la dernière modification (ms) ; renvoyé tel quel, comparé au PUT → 409 conflit_version.
const { pool, transaction } = require('./db');
const S = require('./securite');

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const exige = (a) => S.exigerConnexion({ droit: ['parametres.saisons', a] });
const leve = (code, message, statusCode = 400) => Object.assign(new Error(message), { statusCode, code });
const capte = (reply) => (e) => {
  if (e.statusCode && e.code) return erreur(reply, e.statusCode, e.code, e.message);
  if (e.code === '23505') return erreur(reply, 409, 'saison_existe', 'Ce code de saison existe déjà.');
  if (e.code === '23514') return erreur(reply, 400, 'saisie_invalide', 'Saison invalide : vérifiez le code (2 à 20 caractères, lettres, chiffres, tiret) et les dates (la fin après le début).');
  throw e;
};
const COLS = `id::int, code, libelle, to_char(debut, 'YYYY-MM-DD') debut, to_char(fin, 'YYYY-MM-DD') fin, active,
  to_char(cree_le, 'YYYY-MM-DD"T"HH24:MI:SS') cree_le, to_char(maj_le, 'YYYY-MM-DD"T"HH24:MI:SS') maj_le, floor(extract(epoch from maj_le) * 1000)::bigint::text version`;
const vue = (r) => r && { ...r, version: Number(r.version) };
const DATE = { type: ['string', 'null'], format: 'date' };
const CHAMPS = { libelle: { type: 'string', maxLength: 80 }, debut: DATE, fin: DATE, active: { type: 'boolean' } };

/** Code normalisé : majuscules, espaces → tiret. */
const normCode = (v) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '-');
function controler(s) {
  if (!/^[A-Z0-9-]{2,20}$/.test(s.code)) throw leve('code_invalide', 'Code de saison : 2 à 20 caractères, lettres, chiffres ou tiret (ex. PE2027).');
  if (s.debut && s.fin && s.fin < s.debut) throw leve('dates_invalides', 'La fin de la saison doit être après son début.');
}

module.exports = async function routesSaisons(app) {
  app.get('/api/saisons', { preHandler: exige('lire'), schema: { querystring: { type: 'object', additionalProperties: false, properties: { active: { type: 'boolean' } } } } },
    async (req) => (await pool.query(`select ${COLS} from parametres.saisons where ($1::boolean is null or active = $1) order by active desc, coalesce(debut, cree_le::date) desc, code`,
      [req.query.active ?? null])).rows.map(vue));

  app.post('/api/saisons', {
    preHandler: exige('creer'),
    schema: { body: { type: 'object', required: ['code'], additionalProperties: false, properties: { code: { type: 'string', minLength: 1, maxLength: 40 }, ...CHAMPS } } },
  }, async (req, reply) => transaction(async (c) => {
    const b = req.body;
    const s = { code: normCode(b.code), libelle: String(b.libelle ?? '').trim().slice(0, 80), debut: b.debut || null, fin: b.fin || null, active: b.active !== false };
    controler(s);
    if ((await c.query('select 1 from parametres.saisons where code = $1', [s.code])).rowCount) throw leve('saison_existe', `La saison ${s.code} existe déjà.`, 409);
    const r = (await c.query(`insert into parametres.saisons (code, libelle, debut, fin, active) values ($1,$2,$3,$4,$5) returning ${COLS}`, [s.code, s.libelle, s.debut, s.fin, s.active])).rows[0];
    await S.auditer(c, req, 'saison_creee', { entite: 'saison', entiteId: s.code, apres: s });
    reply.code(201);
    return vue(r);
  }).catch(capte(reply)));

  app.put('/api/saisons/:id', {
    preHandler: exige('modifier'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: { type: 'object', additionalProperties: false, properties: { version: { type: 'integer' }, code: { type: 'string', maxLength: 40 }, ...CHAMPS } } },
  }, async (req, reply) => transaction(async (c) => {
    const b = req.body;
    const a = (await c.query(`select ${COLS} from parametres.saisons where id = $1 for update`, [req.params.id])).rows[0];
    if (!a) throw leve('introuvable', 'Saison introuvable.', 404);
    if (b.version !== undefined && Number(a.version) !== b.version) throw leve('conflit_version', 'Saison modifiée entre-temps sur un autre poste. Rechargez.', 409);
    // le code ne change pas (il est repris tel quel sur les fiches et commandes déjà faites)
    if (b.code !== undefined && normCode(b.code) !== a.code) throw leve('code_fige', 'Le code d’une saison ne change pas : créez une nouvelle saison et désactivez celle-ci.');
    const s = { code: a.code, libelle: b.libelle !== undefined ? String(b.libelle).trim().slice(0, 80) : a.libelle,
      debut: b.debut !== undefined ? b.debut || null : a.debut, fin: b.fin !== undefined ? b.fin || null : a.fin, active: b.active !== undefined ? b.active : a.active };
    controler(s);
    const r = (await c.query(`update parametres.saisons set libelle = $2, debut = $3, fin = $4, active = $5, maj_le = greatest(now(), maj_le + interval '1 millisecond') where id = $1 returning ${COLS}`,
      [a.id, s.libelle, s.debut, s.fin, s.active])).rows[0];
    const { version, cree_le, maj_le, id, ...avant } = a;
    await S.auditer(c, req, a.active && !s.active ? 'saison_desactivee' : 'saison_modifiee', { entite: 'saison', entiteId: a.code, avant, apres: s });
    return vue(r);
  }).catch(capte(reply)));
};
