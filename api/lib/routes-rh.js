'use strict';
// 0.20.0 — RH › Personnes (rh.personnes, migration 024) : salariés et ouvriers, un matricule unique par personne.
// Droit rh.personnes (lire / creer / modifier). Pas de suppression (trigger en base) : une personne sortie passe actif = false.
// Aucun salaire ici (lot 9 paie). Concurrence : `version` = horodatage de la dernière modification (ms) → 409 conflit_version.
const { pool, transaction } = require('./db');
const S = require('./securite');

const erreur = (reply, code, err, message, extra) => reply.code(code).send({ erreur: err, message, ...extra });
const exige = (a) => S.exigerConnexion({ droit: ['rh.personnes', a] });
const leve = (code, message, statusCode = 400) => Object.assign(new Error(message), { statusCode, code });
const capte = (reply) => (e) => {
  if (e.statusCode && e.code) return erreur(reply, e.statusCode, e.code, e.message);
  if (e.code === '23505') return erreur(reply, 409, 'matricule_existe', 'Ce matricule est déjà attribué à une autre personne.');
  if (e.code === '23514') return erreur(reply, 400, 'saisie_invalide', 'Saisie invalide : matricule (1 à 20 caractères) et nom (2 à 80 caractères) obligatoires.');
  throw e;
};
const COLS = `p.id::int, p.matricule, p.nom, p.prenom, p.fonction, to_char(p.date_entree, 'YYYY-MM-DD') date_entree, p.actif,
  to_char(p.cree_le, 'YYYY-MM-DD"T"HH24:MI:SS') cree_le, floor(extract(epoch from p.maj_le) * 1000)::bigint::text version`;
const vue = (r) => r && { ...r, version: Number(r.version), ouvrier_id: r.ouvrier_id === undefined ? undefined : (r.ouvrier_id && Number(r.ouvrier_id)) };
const DATE = { type: ['string', 'null'], format: 'date' };
const CHAMPS = { matricule: { type: 'string', maxLength: 20 }, nom: { type: 'string', maxLength: 80 }, prenom: { type: 'string', maxLength: 80 },
  fonction: { type: 'string', maxLength: 80 }, date_entree: DATE, actif: { type: 'boolean' } };
const t = (v, n) => String(v ?? '').trim().slice(0, n);

function controler(p) {
  if (!p.matricule) throw leve('matricule_obligatoire', 'Indiquez le matricule (1 à 20 caractères).');
  if (!/^[A-Za-z0-9._\/-]{1,20}$/.test(p.matricule)) throw leve('matricule_invalide', 'Matricule : lettres, chiffres, point, tiret ou barre (20 caractères au plus).');
  if (p.nom.length < 2) throw leve('nom_obligatoire', 'Indiquez le nom (2 caractères au moins).');
}
const lire = async (db, id) => (await db.query(`select ${COLS}, (select min(o.id) from prod.ouvriers o where o.personne_id = p.id) ouvrier_id from rh.personnes p where p.id = $1`, [id])).rows[0];

module.exports = async function routesRh(app) {
  app.get('/api/rh/personnes', { preHandler: exige('lire'), schema: { querystring: { type: 'object', additionalProperties: false, properties: { actif: { type: 'boolean' }, q: { type: 'string', maxLength: 80 } } } } },
    async (req) => (await pool.query(`select ${COLS}, (select min(o.id) from prod.ouvriers o where o.personne_id = p.id) ouvrier_id from rh.personnes p
      where ($1::boolean is null or p.actif = $1) and ($2::text is null or p.matricule ilike $2 or p.nom ilike $2 or p.prenom ilike $2 or p.fonction ilike $2)
       order by case when p.matricule ~ '^[0-9]+$' then p.matricule::numeric end asc nulls last, p.matricule, p.id limit 2000`, [req.query.actif ?? null, req.query.q ? '%' + req.query.q + '%' : null])).rows.map(vue));

  app.post('/api/rh/personnes', {
    preHandler: exige('creer'),
    schema: { body: { type: 'object', required: ['matricule', 'nom'], additionalProperties: false, properties: CHAMPS } },
  }, async (req, reply) => transaction(async (c) => {
    const b = req.body;
    const p = { matricule: t(b.matricule, 20).toUpperCase(), nom: t(b.nom, 80), prenom: t(b.prenom, 80), fonction: t(b.fonction, 80), date_entree: b.date_entree || null, actif: b.actif !== false };
    controler(p);
    if ((await c.query('select 1 from rh.personnes where upper(matricule) = $1', [p.matricule])).rowCount) throw leve('matricule_existe', `Le matricule ${p.matricule} est déjà attribué.`, 409);
    const r = (await c.query(`insert into rh.personnes (matricule, nom, prenom, fonction, date_entree, actif) values ($1,$2,$3,$4,$5,$6) returning id`,
      [p.matricule, p.nom, p.prenom, p.fonction, p.date_entree, p.actif])).rows[0];
    await S.auditer(c, req, 'personne_creee', { entite: 'personne', entiteId: p.matricule, apres: p });
    reply.code(201);
    return vue(await lire(c, r.id));
  }).catch(capte(reply)));

  app.put('/api/rh/personnes/:id', {
    preHandler: exige('modifier'),
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } }, body: { type: 'object', additionalProperties: false, properties: { version: { type: 'integer' }, ...CHAMPS } } },
  }, async (req, reply) => transaction(async (c) => {
    const b = req.body;
    const a = (await c.query(`select ${COLS} from rh.personnes p where p.id = $1 for update`, [req.params.id])).rows[0];
    if (!a) throw leve('introuvable', 'Personne introuvable.', 404);
    if (b.version !== undefined && Number(a.version) !== b.version) throw leve('conflit_version', 'Fiche modifiée entre-temps sur un autre poste. Rechargez.', 409);
    const p = { matricule: b.matricule !== undefined ? t(b.matricule, 20).toUpperCase() : a.matricule, nom: b.nom !== undefined ? t(b.nom, 80) : a.nom,
      prenom: b.prenom !== undefined ? t(b.prenom, 80) : a.prenom, fonction: b.fonction !== undefined ? t(b.fonction, 80) : a.fonction,
      date_entree: b.date_entree !== undefined ? b.date_entree || null : a.date_entree, actif: b.actif !== undefined ? b.actif : a.actif };
    controler(p);
    if (p.matricule !== a.matricule && (await c.query('select 1 from rh.personnes where upper(matricule) = $1 and id <> $2', [p.matricule, a.id])).rowCount)
      throw leve('matricule_existe', `Le matricule ${p.matricule} est déjà attribué.`, 409);
    await c.query(`update rh.personnes set matricule = $2, nom = $3, prenom = $4, fonction = $5, date_entree = $6, actif = $7, maj_le = greatest(now(), maj_le + interval '1 millisecond') where id = $1`,
      [a.id, p.matricule, p.nom, p.prenom, p.fonction, p.date_entree, p.actif]);
    const { version, cree_le, id, ...avant } = a;
    await S.auditer(c, req, a.actif && !p.actif ? 'personne_desactivee' : 'personne_modifiee', { entite: 'personne', entiteId: p.matricule, avant, apres: p });
    return vue(await lire(c, a.id));
  }).catch(capte(reply)));
};
