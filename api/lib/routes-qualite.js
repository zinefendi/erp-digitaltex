'use strict';
/**
 * ERP DIGITAL-TEX — Module QUALITÉ ISO 9001
 * lib/routes-qualite.js — routes Fastify du module qualité.
 *
 * Montage dans api/server.js :
 *   const routesQualite = require('./lib/routes-qualite');
 *   await app.register(routesQualite, { prefix: '/api/qualite' });
 *
 * Sécurité : TOUTES les routes exigent une session valide (hook `exigerConnexion`)
 * puis un droit explicite de la fonction `etat.qualite` du catalogue noyau :
 *   lire     : consulter documents, NC, actions, risques, fournisseurs, audits,
 *              indicateurs, revue de direction, cartouche, santé du module
 *   creer    : publier un document, ouvrir une NC, une action, un risque,
 *              évaluer un fournisseur, planifier un audit
 *   modifier : mettre à jour une NC
 *   valider  : approuver un document, vérifier l'efficacité d'une action,
 *              fixer un objectif d'indicateur
 * Le super administrateur dispose de tous les droits par construction.
 */
const Q = require('./qualite');
const S = require('./securite');
const { peut } = require('./droits');

module.exports = async function routesQualite(app) {
  const { pool } = require('./db');

  // ---- sécurité du module -------------------------------------------
  // Toutes les routes de ce module exigent une session réelle (cookie signé).
  // Le hook s'exécute avant le garde-fou de droits de chaque route et renseigne
  // req.utilisateur + req.droits (union des droits des rôles du compte).
  app.addHook('preHandler', S.exigerConnexion());

  // Garde-fou de droits : le catalogue noyau (fonction `etat.qualite`, actions
  // lire / creer / modifier / valider). Le super administrateur a tout.
  const exiger = (action) => async (req, rep) => {
    if (!req.droits || !peut(req.droits, 'etat.qualite', action)) {
      return rep.code(403).send({
        erreur: 'droit_insuffisant', droit: 'etat.qualite:' + action,
        message: 'Vos droits ne permettent pas cette action sur le module Qualité.',
      });
    }
  };

  // Auteur réel de l'action (compte de la session), jamais une valeur du corps.
  const qui = (req) => (req && req.utilisateur && (req.utilisateur.nom_complet || req.utilisateur.identifiant)) || null;

  const journal = async (acteur, action, cible, detail) => {
    try {
      await pool.query(
        'INSERT INTO qualite.journal (acteur, action, cible, detail) VALUES ($1,$2,$3,$4)',
        [acteur || null, action, cible || null, detail ? JSON.stringify(detail) : null]
      );
    } catch (e) { app.log.warn('qualite.journal: ' + e.message); }
  };

  // ===================================================================
  //  DOCUMENTS — 7.5.2 / 7.5.3
  // ===================================================================
  app.get('/documents', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(`
      SELECT code, titre, type_doc, domaine, version_majeure, version_mineure,
             statut, niveau_revision, clauses_iso, redacteur, approbateur,
             emis_le, approuve_le, prochaine_revue, empreinte,
             (SELECT count(*) FROM qualite.documents d2 WHERE d2.code = d.code) AS nb_versions
        FROM qualite.documents d
       WHERE statut = 'approuve'
       ORDER BY code`);
    return { documents: rows.map((d) => ({ ...d, cartouche: Q.cartouche(d) })) };
  });

  app.get('/documents/:code', { preHandler: exiger('lire') }, async (req, rep) => {
    const { rows } = await pool.query(
      `SELECT * FROM qualite.documents WHERE code = $1
        ORDER BY version_majeure DESC, version_mineure DESC`, [req.params.code]);
    if (!rows.length) return rep.code(404).send({ erreur: 'document_inconnu' });
    return {
      code: req.params.code,
      courant: rows.find((r) => r.statut === 'approuve') || rows[0],
      cartouche: Q.cartouche(rows[0]),
      versions: rows,
    };
  });

  /** Publication d'une version. Refus si le contenu est identique (empreinte). */
  app.post('/documents/publier', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    const contenu = String(b.contenu == null ? '' : b.contenu);
    if (!contenu.trim()) return rep.code(400).send({ erreur: 'contenu_vide' });
    if (!b.code && !(b.type_doc && b.domaine)) {
      return rep.code(400).send({ erreur: 'code_ou_type_domaine_requis' });
    }
    if (b.code && !Q.codeValide(b.code)) return rep.code(400).send({ erreur: 'code_invalide' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let code = b.code || null;
      if (!code) {
        const p = `${b.type_doc}-${b.domaine}`;
        const { rows } = await client.query('SELECT qualite.prochain_numero($1) AS c', [p]);
        code = rows[0].c;
      }
      const { rows } = await client.query(
        `SELECT * FROM qualite.publier_version($1,$2,$3,$4,$5,$6,$7,$8)`,
        [code, contenu, b.niveau === 'fond' ? 'fond' : 'forme',
         b.auteur || null, b.titre || null,
         b.type_doc || null, b.domaine || null, b.clauses_iso || []]
      );
      await client.query('COMMIT');
      const r = rows[0];
      await journal(qui(req) || b.auteur, 'document_publie', code, { version: r.version, message: r.message });
      return r;
    } catch (e) {
      await client.query('ROLLBACK');
      app.log.error(e);
      return rep.code(500).send({ erreur: 'publication_impossible', message: e.message });
    } finally { client.release(); }
  });

  app.post('/documents/:code/approuver', { preHandler: exiger('valider') }, async (req, rep) => {
    const approbateur = (req.body && req.body.approbateur) || (req.utilisateur && req.utilisateur.nom);
    if (!approbateur) return rep.code(400).send({ erreur: 'approbateur_requis' });
    try {
      const { rows } = await pool.query('SELECT qualite.approuver($1,$2) AS cartouche',
        [req.params.code, approbateur]);
      await journal(qui(req) || approbateur, 'document_approuve', req.params.code, null);
      return { cartouche: rows[0].cartouche, statut: 'approuve' };
    } catch (e) {
      return rep.code(400).send({ erreur: 'approbation_impossible', message: e.message });
    }
  });

  app.get('/cartouche/:code', { preHandler: exiger('lire') }, async (req, rep) => {
    const { rows } = await pool.query('SELECT qualite.cartouche($1) AS cartouche', [req.params.code]);
    if (!rows[0].cartouche) return rep.code(404).send({ erreur: 'document_inconnu' });
    return { cartouche: rows[0].cartouche };
  });

  // ===================================================================
  //  NON-CONFORMITÉS — 8.7
  // ===================================================================
  app.get('/nc', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(`
      SELECT n.*, a.numero AS action_numero, a.efficacite
        FROM qualite.nc n LEFT JOIN qualite.actions a ON a.nc_id = n.id
       ORDER BY n.detectee_le DESC LIMIT 500`);
    return { non_conformites: rows };
  });

  app.post('/nc', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    if (!b.description) return rep.code(400).send({ erreur: 'description_requise' });
    if (!['client', 'production', 'fournisseur', 'audit', 'reclamation'].includes(b.source)) {
      return rep.code(400).send({ erreur: 'source_invalide' });
    }
    if (!['mineure', 'majeure', 'critique'].includes(b.gravite)) {
      return rep.code(400).send({ erreur: 'gravite_invalide' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: num } = await client.query('SELECT qualite.prochain_numero($1) AS c',
        ['NC-' + new Date().getFullYear()]);
      const { rows } = await client.query(`
        INSERT INTO qualite.nc (numero, source, gravite, produit_ref, of_numero, paquet,
                                quantite, description, containment, sort_decision, cout_dt, cree_par)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [num[0].c, b.source, b.gravite, b.produit_ref || null, b.of_numero || null, b.paquet || null,
         b.quantite || null, b.description, b.containment || null, b.sort_decision || null,
         b.cout_dt || 0, b.cree_par || (req.utilisateur && req.utilisateur.nom) || null]);
      await client.query('COMMIT');
      await journal(qui(req) || b.cree_par, 'nc_creee', rows[0].numero, { gravite: b.gravite });
      return rows[0];
    } catch (e) {
      await client.query('ROLLBACK');
      return rep.code(500).send({ erreur: 'creation_nc_impossible', message: e.message });
    } finally { client.release(); }
  });

  app.patch('/nc/:id', { preHandler: exiger('modifier') }, async (req, rep) => {
    const b = req.body || {};
    const champs = [];
    const vals = [];
    const permis = ['statut', 'sort_decision', 'containment', 'cout_dt', 'gravite', 'concession_ok'];
    permis.forEach((k) => { if (b[k] !== undefined) { vals.push(b[k]); champs.push(`${k} = $${vals.length}`); } });
    if (b.statut === 'cloturee') champs.push('cloturee_le = now()');
    if (!champs.length) return rep.code(400).send({ erreur: 'aucun_champ' });
    vals.push(req.params.id);
    const { rows } = await pool.query(
      `UPDATE qualite.nc SET ${champs.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
    if (!rows.length) return rep.code(404).send({ erreur: 'nc_inconnue' });
    await journal(qui(req), 'nc_maj', rows[0].numero, b);
    return rows[0];
  });

  // ===================================================================
  //  ACTIONS CORRECTIVES — 10.2
  // ===================================================================
  app.get('/actions', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(`
      SELECT a.*, n.numero AS nc_numero, n.gravite
        FROM qualite.actions a LEFT JOIN qualite.nc n ON n.id = a.nc_id
       ORDER BY a.echeance NULLS LAST, a.id DESC LIMIT 500`);
    return { actions: rows };
  });

  app.post('/actions', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    if (!b.plan) return rep.code(400).send({ erreur: 'plan_requis' });
    if (!b.responsable) return rep.code(400).send({ erreur: 'responsable_requis' });
    if (!b.echeance) return rep.code(400).send({ erreur: 'echeance_requise' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: num } = await client.query('SELECT qualite.prochain_numero($1) AS c',
        ['AC-' + new Date().getFullYear()]);
      const { rows } = await client.query(`
        INSERT INTO qualite.actions (numero, nature, nc_id, cause_racine, methode, plan,
                                     responsable, echeance)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [num[0].c, b.nature || 'corrective', b.nc_id || null, b.cause_racine || null,
         b.methode || null, b.plan, b.responsable, b.echeance]);
      await client.query('COMMIT');
      await journal(qui(req) || b.responsable, 'action_creee', rows[0].numero, { nc_id: b.nc_id || null });
      return rows[0];
    } catch (e) {
      await client.query('ROLLBACK');
      return rep.code(500).send({ erreur: 'creation_action_impossible', message: e.message });
    } finally { client.release(); }
  });

  /** Vérification d'efficacité : cœur du 10.2. Aucune clôture sans verdict. */
  app.post('/actions/:id/efficacite', { preHandler: exiger('valider') }, async (req, rep) => {
    const b = req.body || {};
    if (!['efficace', 'inefficace'].includes(b.efficacite)) {
      return rep.code(400).send({ erreur: 'efficacite_invalide' });
    }
    const { rows } = await pool.query(`
      UPDATE qualite.actions
         SET efficacite = $1, verifie_le = now(), verifie_par = $2,
             cloturee_le = CASE WHEN $1 = 'efficace' THEN now() ELSE NULL END
       WHERE id = $3 RETURNING *`, [b.efficacite, b.par || null, req.params.id]);
    if (!rows.length) return rep.code(404).send({ erreur: 'action_inconnue' });
    await journal(qui(req) || b.par, 'action_verifiee', rows[0].numero, { efficacite: b.efficacite });
    return rows[0];
  });

  // ===================================================================
  //  RISQUES — 6.1
  // ===================================================================
  app.get('/risques', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(
      'SELECT * FROM qualite.risques ORDER BY criticite DESC, id DESC LIMIT 500');
    return { risques: rows };
  });

  app.post('/risques', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    if (!b.description) return rep.code(400).send({ erreur: 'description_requise' });
    const g = Number(b.gravite), v = Number(b.vraisemblance);
    if (!(g >= 1 && g <= 5 && v >= 1 && v <= 5)) {
      return rep.code(400).send({ erreur: 'cotation_invalide', attendu: '1 a 5' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: num } = await client.query('SELECT qualite.prochain_numero($1) AS c', ['RQ-' + new Date().getFullYear()]);
      const { rows } = await client.query(`
        INSERT INTO qualite.risques (numero, processus, description, nature, gravite,
                                     vraisemblance, action, responsable, date_revue)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [num[0].c, b.processus || null, b.description, b.nature || 'risque', g, v,
         b.action || null, b.responsable || null, b.date_revue || null]);
      await client.query('COMMIT');
      return rows[0];
    } catch (e) {
      await client.query('ROLLBACK');
      return rep.code(500).send({ erreur: 'creation_risque_impossible', message: e.message });
    } finally { client.release(); }
  });

  // ===================================================================
  //  FOURNISSEURS — 8.4
  // ===================================================================
  app.get('/fournisseurs', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(
      'SELECT * FROM qualite.fournisseurs ORDER BY note_globale ASC NULLS LAST, nom');
    const aEvaluer = rows.filter((f) => {
      const d = new Date(f.date_evaluation);
      return (Date.now() - d.getTime()) > 365 * 864e5;
    });
    return { fournisseurs: rows, evaluation_expiree: aEvaluer.map((f) => f.reference) };
  });

  app.post('/fournisseurs/:reference/evaluer', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    const notes = ['note_qualite', 'note_delai', 'note_prix'].map((k) => Number(b[k]));
    if (notes.some((n) => !(n >= 1 && n <= 5))) {
      return rep.code(400).send({ erreur: 'notes_invalides', attendu: '1 a 5 pour qualite, delai, prix' });
    }
    const moyenne = notes.reduce((a, x) => a + x, 0) / 3;
    const statut = b.statut || (moyenne < 2 ? 'retire' : moyenne < 3.5 ? 'sous_surveillance' : 'agree');
    const { rows } = await pool.query(`
      INSERT INTO qualite.fournisseurs (reference, nom, categorie, note_qualite, note_delai,
                                        note_prix, statut, date_evaluation, commentaire)
      VALUES ($1,$2,$3,$4,$5,$6,$7,current_date,$8)
      ON CONFLICT (reference) DO UPDATE
         SET nom = coalesce(excluded.nom, qualite.fournisseurs.nom),
             categorie = coalesce(excluded.categorie, qualite.fournisseurs.categorie),
             note_qualite = excluded.note_qualite,
             note_delai = excluded.note_delai,
             note_prix = excluded.note_prix,
             statut = excluded.statut,
             date_evaluation = current_date,
             commentaire = excluded.commentaire
      RETURNING *`,
      [req.params.reference, b.nom || null, b.categorie || null, notes[0], notes[1], notes[2],
       statut, b.commentaire || null]);
    await journal(qui(req), 'fournisseur_evalue', req.params.reference, { statut, moyenne });
    return rows[0];
  });

  // ===================================================================
  //  AUDITS INTERNES — 9.2
  // ===================================================================
  app.get('/audits', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(
      'SELECT * FROM qualite.audits ORDER BY date_prevue DESC NULLS LAST LIMIT 200');
    return { audits: rows };
  });

  app.post('/audits', { preHandler: exiger('creer') }, async (req, rep) => {
    const b = req.body || {};
    if (!b.auditeur) return rep.code(400).send({ erreur: 'auditeur_requis' });
    if (!b.date_prevue) return rep.code(400).send({ erreur: 'date_requise' });
    if (b.audite && b.auditeur && b.audite.trim().toLowerCase() === b.auditeur.trim().toLowerCase()) {
      return rep.code(400).send({ erreur: 'auditeur_egal_audite', message: 'on n\'audite pas son propre travail' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: num } = await client.query('SELECT qualite.prochain_numero($1) AS c', ['AUD-' + new Date().getFullYear()]);
      const { rows } = await client.query(`
        INSERT INTO qualite.audits (numero, type_audit, processus, clauses, auditeur, audite,
                                    date_prevue, statut)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'planifie') RETURNING *`,
        [num[0].c, b.type_audit || 'interne', b.processus || null, b.clauses || [],
         b.auditeur, b.audite || null, b.date_prevue]);
      await client.query('COMMIT');
      return rows[0];
    } catch (e) {
      await client.query('ROLLBACK');
      return rep.code(500).send({ erreur: 'creation_audit_impossible', message: e.message });
    } finally { client.release(); }
  });

  // ===================================================================
  //  INDICATEURS — 9.1
  // ===================================================================
  app.get('/indicateurs', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query('SELECT * FROM qualite.v_indicateurs');
    const { rows: obj } = await pool.query(
      'SELECT * FROM qualite.objectifs WHERE annee = $1', [new Date().getFullYear()]);
    return { indicateurs: rows, objectifs: obj };
  });

  app.post('/objectifs', { preHandler: exiger('valider') }, async (req, rep) => {
    const b = req.body || {};
    if (!b.indicateur || b.cible === undefined) {
      return rep.code(400).send({ erreur: 'indicateur_et_cible_requis' });
    }
    const { rows } = await pool.query(`
      INSERT INTO qualite.objectifs (annee, processus, indicateur, cible, unite, sens, responsable)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (annee, indicateur) DO UPDATE
         SET cible = excluded.cible, unite = excluded.unite,
             sens = excluded.sens, responsable = excluded.responsable
      RETURNING *`,
      [b.annee || new Date().getFullYear(), b.processus || null, b.indicateur,
       b.cible, b.unite || null, b.sens || 'hausse', b.responsable || null]);
    return rows[0];
  });

  // ===================================================================
  //  REVUE DE DIRECTION — 9.3 (PV assemblé à partir des données réelles)
  // ===================================================================
  app.get('/revue/:annee', { preHandler: exiger('lire') }, async (req) => {
    const annee = Number(req.params.annee) || new Date().getFullYear();
    const [ind, nc, act, ris, fss, aud, docs] = await Promise.all([
      pool.query('SELECT * FROM qualite.v_indicateurs'),
      pool.query(`SELECT gravite, count(*) n, sum(cout_dt) cout FROM qualite.nc
                   WHERE extract(year from detectee_le) = $1 GROUP BY gravite`, [annee]),
      pool.query(`SELECT efficacite, count(*) n FROM qualite.actions GROUP BY efficacite`),
      pool.query(`SELECT numero, description, criticite FROM qualite.risques
                   WHERE criticite >= 15 ORDER BY criticite DESC LIMIT 10`),
      pool.query(`SELECT reference, nom, statut, note_globale FROM qualite.fournisseurs
                   WHERE statut <> 'agree'`),
      pool.query(`SELECT numero, processus, date_realisee, ecarts_majeurs, ecarts_mineurs
                   FROM qualite.audits WHERE extract(year from date_realisee) = $1`, [annee]),
      pool.query(`SELECT count(*) FILTER (WHERE statut='approuve') approuves,
                         count(*) FILTER (WHERE statut='approuve' AND prochaine_revue < current_date) a_revoir
                    FROM qualite.documents`),
    ]);
    const lignes = [
      `# PV-QUA-${annee}-0001 — Revue de direction ${annee}`,
      '',
      `Émis le : ${Q.horodatage(new Date())} · Document à approuver par la direction`,
      '',
      '## 1. Entrées obligatoires (clause 9.3.2)',
      '',
      '### 1.1 Indicateurs qualité',
      '| Indicateur | Valeur | Unité |',
      '|---|---|---|',
      ...ind.rows.map((r) => `| ${r.indicateur} | ${r.valeur} | ${r.unite} |`),
      '',
      '### 1.2 Non-conformités de l\'exercice',
      '| Gravité | Nombre | Coût (DT) |',
      '|---|---|---|',
      ...nc.rows.map((r) => `| ${r.gravite} | ${r.n} | ${r.cout || 0} |`),
      '',
      '### 1.3 Efficacité des actions correctives',
      ...act.rows.map((r) => `- ${r.efficacite} : ${r.n}`),
      '',
      '### 1.4 Risques critiques (criticité ≥ 15)',
      ...(ris.rows.length ? ris.rows.map((r) => `- ${r.numero} (${r.criticite}) : ${r.description}`) : ['- aucun']),
      '',
      '### 1.5 Prestataires sous surveillance ou retirés',
      ...(fss.rows.length ? fss.rows.map((r) => `- ${r.reference} ${r.nom || ''} — ${r.statut}, note ${r.note_globale}`) : ['- aucun']),
      '',
      '### 1.6 Audits internes réalisés',
      ...(aud.rows.length ? aud.rows.map((r) => `- ${r.numero} ${r.processus || ''} : ${r.ecarts_majeurs} majeur(s), ${r.ecarts_mineurs} mineur(s)`) : ['- aucun']),
      '',
      '### 1.7 État de la documentation',
      `- Documents approuvés : ${docs.rows[0].approuves}`,
      `- Documents à revoir (échéance dépassée) : ${docs.rows[0].a_revoir}`,
      '',
      '## 2. Sorties à décider (clause 9.3.3) — À COMPLÉTER PAR LA DIRECTION',
      '',
      '- Opportunités d\'amélioration retenues : ',
      '- Changements du SMQ décidés : ',
      '- Ressources allouées : ',
      '',
      '## 3. Signatures',
      '',
      'Président de séance : ______________________  Date : __________',
      '',
    ];
    return { annee, pv: lignes.join('\n') };
  });

  // ---- santé du module ----------------------------------------------
  app.get('/sante', { preHandler: exiger('lire') }, async (req) => {
    const { rows } = await pool.query(`SELECT
      (SELECT count(*) FROM qualite.documents)::int AS documents,
      (SELECT count(*) FROM qualite.nc)::int AS nc,
      (SELECT count(*) FROM qualite.actions)::int AS actions,
      (SELECT count(*) FROM qualite.risques)::int AS risques,
      (SELECT count(*) FROM qualite.audits)::int AS audits`);
    return { ok: true, ...rows[0] };
  });
};
