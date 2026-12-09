-- Schémas créés à la main en production, versés en migration (idempotent).
-- Constat de l'audit du 09/12/2026 : ni le schéma `qualite` (module ISO 9001), ni les
-- tables `reprise.enregistrements` / `reprise.imports`, ni les colonnes PIN et rebuts
-- n'étaient dans une migration. Une base reconstruite depuis api/migrations perdait
-- donc le module qualité, l'import de reprise et la déclaration de rebut.
-- Tout est rejouable : IF NOT EXISTS / CREATE OR REPLACE partout. Sur la base de
-- production, qui possède déjà ces objets, cette migration ne modifie rien.

begin;

-- ---------------------------------------------------------------------------
-- 1. Colonnes appliquées à la main sur la base de production
-- ---------------------------------------------------------------------------
alter table noyau.utilisateurs add column if not exists pin_maj_le timestamptz;
alter table noyau.utilisateurs add column if not exists pin_maj_par text;

-- Déclaration de rebut à la tablette (0.22.18-bis, 08/12/2026)
alter table prod.of_declarations add column if not exists rebuts jsonb not null default '[]'::jsonb;
alter table prod.of_declarations add column if not exists motif_rebut text;
do $do$ begin
  if not exists (select 1 from pg_constraint where conname = 'of_declarations_rebut_motif') then
    alter table prod.of_declarations add constraint of_declarations_rebut_motif
      check (coalesce(jsonb_array_length(rebuts),0) = 0 or (motif_rebut is not null and length(btrim(motif_rebut)) >= 3));
  end if;
end $do$;
create index if not exists idx_of_decl_rebuts on prod.of_declarations using gin (rebuts)
  where coalesce(jsonb_array_length(rebuts),0) > 0;

-- ---------------------------------------------------------------------------
-- 2. Tables d'import de la reprise
-- ---------------------------------------------------------------------------
create schema if not exists reprise;

CREATE TABLE IF NOT EXISTS reprise.enregistrements (
    id bigint NOT NULL,
    collection text NOT NULL,
    id_origine text NOT NULL,
    numero text,
    donnees jsonb NOT NULL,
    empreinte text NOT NULL,
    importe_le timestamp with time zone DEFAULT now() NOT NULL,
    maj_le timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS reprise.imports (
    id bigint NOT NULL,
    importe_le timestamp with time zone DEFAULT now() NOT NULL,
    fichiers jsonb NOT NULL,
    rapport jsonb NOT NULL
);

-- Tables d'une base reprise ancienne créées par l'application 3.3.0 (sans `numero` ni
-- `empreinte`) : on complète les colonnes manquantes avant les index.
alter table reprise.enregistrements add column if not exists numero text;
alter table reprise.enregistrements add column if not exists empreinte text;
alter table reprise.enregistrements add column if not exists importe_le timestamptz not null default now();
alter table reprise.enregistrements add column if not exists maj_le timestamptz not null default now();
alter table reprise.imports add column if not exists importe_le timestamptz not null default now();
alter table reprise.imports add column if not exists fichiers jsonb;
alter table reprise.imports add column if not exists rapport jsonb;

CREATE SEQUENCE IF NOT EXISTS reprise.enregistrements_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS reprise.imports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE reprise.enregistrements_id_seq OWNED BY reprise.enregistrements.id;

ALTER SEQUENCE reprise.imports_id_seq OWNED BY reprise.imports.id;

ALTER TABLE ONLY reprise.enregistrements ALTER COLUMN id SET DEFAULT nextval('reprise.enregistrements_id_seq'::regclass);

ALTER TABLE ONLY reprise.imports ALTER COLUMN id SET DEFAULT nextval('reprise.imports_id_seq'::regclass);

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enregistrements_collection_id_origine_key' AND conrelid = 'reprise.enregistrements'::regclass) THEN
    ALTER TABLE ONLY reprise.enregistrements ADD CONSTRAINT enregistrements_collection_id_origine_key UNIQUE (collection, id_origine);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enregistrements_pkey' AND conrelid = 'reprise.enregistrements'::regclass) THEN
    ALTER TABLE ONLY reprise.enregistrements ADD CONSTRAINT enregistrements_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imports_pkey' AND conrelid = 'reprise.imports'::regclass) THEN
    ALTER TABLE ONLY reprise.imports ADD CONSTRAINT imports_pkey PRIMARY KEY (id);
  END IF;
END $do$;

CREATE INDEX IF NOT EXISTS enregistrements_numero_idx ON reprise.enregistrements USING btree (numero);


-- ---------------------------------------------------------------------------
-- 3. Module Qualité ISO 9001 (schéma complet : tables, séquences, vues, fonctions)
-- ---------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS qualite;

CREATE TABLE IF NOT EXISTS qualite.actions (
    id integer NOT NULL,
    numero text NOT NULL,
    nature text DEFAULT 'corrective'::text NOT NULL,
    nc_id integer,
    cause_racine text,
    methode text,
    plan text NOT NULL,
    responsable text,
    echeance date,
    cloturee_le timestamp with time zone,
    efficacite text DEFAULT 'a_verifier'::text NOT NULL,
    verifie_le timestamp with time zone,
    verifie_par text,
    CONSTRAINT actions_eff_ck CHECK ((efficacite = ANY (ARRAY['a_verifier'::text, 'efficace'::text, 'inefficace'::text])))
);

CREATE TABLE IF NOT EXISTS qualite.audits (
    id integer NOT NULL,
    numero text NOT NULL,
    type_audit text DEFAULT 'interne'::text NOT NULL,
    processus text,
    clauses text[] DEFAULT '{}'::text[],
    auditeur text,
    audite text,
    date_prevue date,
    date_realisee date,
    statut text DEFAULT 'planifie'::text NOT NULL,
    ecarts_majeurs integer DEFAULT 0,
    ecarts_mineurs integer DEFAULT 0,
    rapport_code text
);

CREATE TABLE IF NOT EXISTS qualite.compteurs (
    prefixe text NOT NULL,
    dernier integer DEFAULT 0 NOT NULL
);

CREATE TABLE IF NOT EXISTS qualite.documents (
    id integer NOT NULL,
    code text NOT NULL,
    titre text NOT NULL,
    type_doc character(3) NOT NULL,
    domaine character(3) NOT NULL,
    version_majeure integer NOT NULL,
    version_mineure integer NOT NULL,
    statut text DEFAULT 'projet'::text NOT NULL,
    niveau_revision text DEFAULT 'forme'::text NOT NULL,
    clauses_iso text[] DEFAULT '{}'::text[],
    redacteur text,
    approbateur text,
    emis_le timestamp with time zone DEFAULT now() NOT NULL,
    approuve_le timestamp with time zone,
    prochaine_revue date,
    chemin_fichier text,
    contenu text,
    empreinte text NOT NULL,
    version_precedente integer,
    cree_le timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT documents_dom_ck CHECK ((domaine = ANY (ARRAY['QUA'::bpchar, 'PRO'::bpchar, 'COM'::bpchar, 'ACH'::bpchar, 'RH'::bpchar, 'SI'::bpchar]))),
    CONSTRAINT documents_statut_ck CHECK ((statut = ANY (ARRAY['projet'::text, 'approuve'::text, 'obsolete'::text, 'archive'::text]))),
    CONSTRAINT documents_type_ck CHECK ((type_doc = ANY (ARRAY['MAN'::bpchar, 'POL'::bpchar, 'PRO'::bpchar, 'INS'::bpchar, 'FOR'::bpchar, 'ENR'::bpchar])))
);

CREATE TABLE IF NOT EXISTS qualite.fournisseurs (
    id integer NOT NULL,
    reference text NOT NULL,
    nom text,
    categorie text,
    note_qualite integer,
    note_delai integer,
    note_prix integer,
    note_globale numeric(3,2) GENERATED ALWAYS AS (round(((((COALESCE(note_qualite, 0) + COALESCE(note_delai, 0)) + COALESCE(note_prix, 0)))::numeric / (3)::numeric), 2)) STORED,
    statut text DEFAULT 'agree'::text NOT NULL,
    date_evaluation date DEFAULT CURRENT_DATE NOT NULL,
    commentaire text,
    CONSTRAINT fournisseurs_note_delai_check CHECK (((note_delai >= 1) AND (note_delai <= 5))),
    CONSTRAINT fournisseurs_note_prix_check CHECK (((note_prix >= 1) AND (note_prix <= 5))),
    CONSTRAINT fournisseurs_note_qualite_check CHECK (((note_qualite >= 1) AND (note_qualite <= 5)))
);

CREATE TABLE IF NOT EXISTS qualite.journal (
    id bigint NOT NULL,
    quand timestamp with time zone DEFAULT now() NOT NULL,
    acteur text,
    action text NOT NULL,
    cible text,
    detail jsonb
);

CREATE TABLE IF NOT EXISTS qualite.nc (
    id integer NOT NULL,
    numero text NOT NULL,
    detectee_le timestamp with time zone DEFAULT now() NOT NULL,
    source text NOT NULL,
    gravite text NOT NULL,
    produit_ref text,
    of_numero text,
    paquet text,
    quantite numeric(12,3),
    description text NOT NULL,
    containment text,
    sort_decision text,
    concession_ok boolean DEFAULT false,
    cout_dt numeric(12,3) DEFAULT 0,
    statut text DEFAULT 'ouverte'::text NOT NULL,
    cloturee_le timestamp with time zone,
    cree_par text,
    CONSTRAINT nc_grav_ck CHECK ((gravite = ANY (ARRAY['mineure'::text, 'majeure'::text, 'critique'::text]))),
    CONSTRAINT nc_source_ck CHECK ((source = ANY (ARRAY['client'::text, 'production'::text, 'fournisseur'::text, 'audit'::text, 'reclamation'::text]))),
    CONSTRAINT nc_statut_ck CHECK ((statut = ANY (ARRAY['ouverte'::text, 'en_cours'::text, 'cloturee'::text])))
);

CREATE TABLE IF NOT EXISTS qualite.objectifs (
    id integer NOT NULL,
    annee integer NOT NULL,
    processus text,
    indicateur text NOT NULL,
    cible numeric(12,3),
    unite text,
    sens text DEFAULT 'hausse'::text,
    responsable text
);

CREATE TABLE IF NOT EXISTS qualite.risques (
    id integer NOT NULL,
    numero text NOT NULL,
    processus text,
    description text NOT NULL,
    nature text DEFAULT 'risque'::text NOT NULL,
    gravite integer NOT NULL,
    vraisemblance integer NOT NULL,
    criticite integer GENERATED ALWAYS AS ((gravite * vraisemblance)) STORED,
    action text,
    responsable text,
    date_revue date,
    statut text DEFAULT 'ouvert'::text NOT NULL,
    CONSTRAINT risques_gravite_check CHECK (((gravite >= 1) AND (gravite <= 5))),
    CONSTRAINT risques_vraisemblance_check CHECK (((vraisemblance >= 1) AND (vraisemblance <= 5)))
);

CREATE SEQUENCE IF NOT EXISTS qualite.actions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.audits_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.documents_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.fournisseurs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.journal_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.nc_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.objectifs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE SEQUENCE IF NOT EXISTS qualite.risques_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE qualite.actions_id_seq OWNED BY qualite.actions.id;

ALTER SEQUENCE qualite.audits_id_seq OWNED BY qualite.audits.id;

ALTER SEQUENCE qualite.documents_id_seq OWNED BY qualite.documents.id;

ALTER SEQUENCE qualite.fournisseurs_id_seq OWNED BY qualite.fournisseurs.id;

ALTER SEQUENCE qualite.journal_id_seq OWNED BY qualite.journal.id;

ALTER SEQUENCE qualite.nc_id_seq OWNED BY qualite.nc.id;

ALTER SEQUENCE qualite.objectifs_id_seq OWNED BY qualite.objectifs.id;

ALTER SEQUENCE qualite.risques_id_seq OWNED BY qualite.risques.id;

ALTER TABLE ONLY qualite.actions ALTER COLUMN id SET DEFAULT nextval('qualite.actions_id_seq'::regclass);

ALTER TABLE ONLY qualite.audits ALTER COLUMN id SET DEFAULT nextval('qualite.audits_id_seq'::regclass);

ALTER TABLE ONLY qualite.documents ALTER COLUMN id SET DEFAULT nextval('qualite.documents_id_seq'::regclass);

ALTER TABLE ONLY qualite.fournisseurs ALTER COLUMN id SET DEFAULT nextval('qualite.fournisseurs_id_seq'::regclass);

ALTER TABLE ONLY qualite.journal ALTER COLUMN id SET DEFAULT nextval('qualite.journal_id_seq'::regclass);

ALTER TABLE ONLY qualite.nc ALTER COLUMN id SET DEFAULT nextval('qualite.nc_id_seq'::regclass);

ALTER TABLE ONLY qualite.objectifs ALTER COLUMN id SET DEFAULT nextval('qualite.objectifs_id_seq'::regclass);

ALTER TABLE ONLY qualite.risques ALTER COLUMN id SET DEFAULT nextval('qualite.risques_id_seq'::regclass);

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'actions_numero_key' AND conrelid = 'qualite.actions'::regclass) THEN
    ALTER TABLE ONLY qualite.actions ADD CONSTRAINT actions_numero_key UNIQUE (numero);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'actions_pkey' AND conrelid = 'qualite.actions'::regclass) THEN
    ALTER TABLE ONLY qualite.actions ADD CONSTRAINT actions_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audits_numero_key' AND conrelid = 'qualite.audits'::regclass) THEN
    ALTER TABLE ONLY qualite.audits ADD CONSTRAINT audits_numero_key UNIQUE (numero);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audits_pkey' AND conrelid = 'qualite.audits'::regclass) THEN
    ALTER TABLE ONLY qualite.audits ADD CONSTRAINT audits_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compteurs_pkey' AND conrelid = 'qualite.compteurs'::regclass) THEN
    ALTER TABLE ONLY qualite.compteurs ADD CONSTRAINT compteurs_pkey PRIMARY KEY (prefixe);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_pkey' AND conrelid = 'qualite.documents'::regclass) THEN
    ALTER TABLE ONLY qualite.documents ADD CONSTRAINT documents_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fournisseurs_pkey' AND conrelid = 'qualite.fournisseurs'::regclass) THEN
    ALTER TABLE ONLY qualite.fournisseurs ADD CONSTRAINT fournisseurs_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fournisseurs_reference_key' AND conrelid = 'qualite.fournisseurs'::regclass) THEN
    ALTER TABLE ONLY qualite.fournisseurs ADD CONSTRAINT fournisseurs_reference_key UNIQUE (reference);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'journal_pkey' AND conrelid = 'qualite.journal'::regclass) THEN
    ALTER TABLE ONLY qualite.journal ADD CONSTRAINT journal_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nc_numero_key' AND conrelid = 'qualite.nc'::regclass) THEN
    ALTER TABLE ONLY qualite.nc ADD CONSTRAINT nc_numero_key UNIQUE (numero);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nc_pkey' AND conrelid = 'qualite.nc'::regclass) THEN
    ALTER TABLE ONLY qualite.nc ADD CONSTRAINT nc_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'objectifs_annee_indicateur_key' AND conrelid = 'qualite.objectifs'::regclass) THEN
    ALTER TABLE ONLY qualite.objectifs ADD CONSTRAINT objectifs_annee_indicateur_key UNIQUE (annee, indicateur);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'objectifs_pkey' AND conrelid = 'qualite.objectifs'::regclass) THEN
    ALTER TABLE ONLY qualite.objectifs ADD CONSTRAINT objectifs_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'risques_numero_key' AND conrelid = 'qualite.risques'::regclass) THEN
    ALTER TABLE ONLY qualite.risques ADD CONSTRAINT risques_numero_key UNIQUE (numero);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'risques_pkey' AND conrelid = 'qualite.risques'::regclass) THEN
    ALTER TABLE ONLY qualite.risques ADD CONSTRAINT risques_pkey PRIMARY KEY (id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'actions_nc_id_fkey' AND conrelid = 'qualite.actions'::regclass) THEN
    ALTER TABLE ONLY qualite.actions ADD CONSTRAINT actions_nc_id_fkey FOREIGN KEY (nc_id) REFERENCES qualite.nc(id);
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_version_precedente_fkey' AND conrelid = 'qualite.documents'::regclass) THEN
    ALTER TABLE ONLY qualite.documents ADD CONSTRAINT documents_version_precedente_fkey FOREIGN KEY (version_precedente) REFERENCES qualite.documents(id);
  END IF;
END $do$;

CREATE INDEX IF NOT EXISTS actions_nc_idx ON qualite.actions USING btree (nc_id);

CREATE UNIQUE INDEX IF NOT EXISTS documents_code_approuve_uq ON qualite.documents USING btree (code) WHERE (statut = 'approuve'::text);

CREATE INDEX IF NOT EXISTS documents_code_idx ON qualite.documents USING btree (code);

CREATE UNIQUE INDEX IF NOT EXISTS documents_code_version_uq ON qualite.documents USING btree (code, version_majeure, version_mineure);

CREATE INDEX IF NOT EXISTS journal_quand_idx ON qualite.journal USING btree (quand DESC);

CREATE OR REPLACE FUNCTION qualite.approuver(p_code text, p_approbateur text) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE d qualite.documents;
BEGIN
  SELECT * INTO d FROM qualite.documents
   WHERE qualite.documents.code = p_code AND qualite.documents.statut = 'projet'
   ORDER BY version_majeure DESC, version_mineure DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'aucune version en attente pour %', p_code; END IF;
  UPDATE qualite.documents
     SET statut = 'approuve', approbateur = p_approbateur, approuve_le = now()
   WHERE id = d.id;
  RETURN qualite.cartouche(p_code);
END $$;

CREATE OR REPLACE FUNCTION qualite.cartouche(p_code text) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE d qualite.documents;
BEGIN
  SELECT * INTO d FROM qualite.documents
   WHERE code = p_code AND statut = 'approuve'
   ORDER BY version_majeure DESC, version_mineure DESC LIMIT 1;
  IF NOT FOUND THEN
    SELECT * INTO d FROM qualite.documents
     WHERE code = p_code ORDER BY version_majeure DESC, version_mineure DESC LIMIT 1;
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN d.code || ' · ' || qualite.version_txt(d.version_majeure, d.version_mineure)
      || ' · ' || to_char(coalesce(d.approuve_le, d.emis_le), 'DD/MM/YYYY HH24:MI')
      || ' · ' || left(d.empreinte, 12);
END $$;

CREATE OR REPLACE FUNCTION qualite.empreinte(p_contenu text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT encode(sha256(convert_to(coalesce(p_contenu,''), 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION qualite.prochain_numero(p_prefixe text) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE n integer;
BEGIN
  INSERT INTO qualite.compteurs(prefixe, dernier)
       VALUES (p_prefixe, 1)
  ON CONFLICT (prefixe)
       DO UPDATE SET dernier = qualite.compteurs.dernier + 1
  RETURNING dernier INTO n;
  RETURN p_prefixe || '-' || lpad(n::text, 4, '0');
END $$;

CREATE OR REPLACE FUNCTION qualite.publier_version(p_code text, p_contenu text, p_niveau text DEFAULT 'forme'::text, p_auteur text DEFAULT NULL::text, p_titre text DEFAULT NULL::text, p_type character DEFAULT NULL::bpchar, p_domaine character DEFAULT NULL::bpchar, p_clauses text[] DEFAULT '{}'::text[]) RETURNS TABLE(id integer, code text, version text, empreinte text, statut text, message text)
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_courant  qualite.documents;
  v_empreinte text := qualite.empreinte(p_contenu);
  v_maj integer := 1;
  v_min integer := 0;
  v_id  integer;
  v_type char(3) := p_type;
  v_dom  char(3) := p_domaine;
BEGIN
  SELECT * INTO v_courant FROM qualite.documents
   WHERE qualite.documents.code = p_code AND qualite.documents.statut = 'approuve';
  IF FOUND THEN
    -- Contenu identique : on refuse de fabriquer une version fantôme
    IF v_courant.empreinte = v_empreinte THEN
      RETURN QUERY SELECT v_courant.id, p_code,
        qualite.version_txt(v_courant.version_majeure, v_courant.version_mineure),
        v_empreinte, v_courant.statut,
        'REFUS: contenu inchangé, aucune nouvelle version publiée'::text;
      RETURN;
    END IF;
    IF p_niveau = 'fond' THEN
      v_maj := v_courant.version_majeure + 1; v_min := 0;
    ELSE
      v_maj := v_courant.version_majeure;     v_min := v_courant.version_mineure + 1;
    END IF;
    -- l'ancienne version passe à obsolète et reste consultable (preuve)
    UPDATE qualite.documents SET statut = 'obsolete'
     WHERE documents.id = v_courant.id;
    v_type := coalesce(v_type, v_courant.type_doc);
    v_dom  := coalesce(v_dom,  v_courant.domaine);
  ELSE
    v_maj := 1; v_min := 0;
  END IF;
  IF v_type IS NULL OR v_dom IS NULL THEN
    RAISE EXCEPTION 'type_doc et domaine sont obligatoires pour une première version';
  END IF;
  INSERT INTO qualite.documents(
    code, titre, type_doc, domaine, version_majeure, version_mineure,
    statut, niveau_revision, clauses_iso, redacteur, emis_le,
    contenu, empreinte, version_precedente
  ) VALUES (
    p_code, coalesce(p_titre, v_courant.titre, p_code), v_type, v_dom, v_maj, v_min,
    'projet', p_niveau, coalesce(p_clauses, '{}'), p_auteur, now(),
    p_contenu, v_empreinte, v_courant.id
  ) RETURNING qualite.documents.id INTO v_id;
  RETURN QUERY SELECT v_id, p_code,
    qualite.version_txt(v_maj, v_min), v_empreinte, 'projet'::text,
    'OK: version publiée en attente d''approbation'::text;
END $$;

CREATE OR REPLACE FUNCTION qualite.version_txt(p_maj integer, p_min integer) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT 'v' || p_maj || '.' || p_min
$$;

CREATE OR REPLACE VIEW qualite.v_indicateurs_prod AS
 WITH d12 AS (
         SELECT d.etape,
            d.qtes,
            d.rebuts,
            d.of_id
           FROM prod.of_declarations d
          WHERE ((NOT d.annule) AND (d.action = 'fait'::text) AND (d.horodatage > (CURRENT_DATE - '1 year'::interval)))
        ), coupe AS (
         SELECT COALESCE(sum(((x.value ->> 'qte'::text))::numeric), (0)::numeric) AS pcs
           FROM (d12 d
             LEFT JOIN LATERAL jsonb_array_elements(COALESCE(d.qtes, '[]'::jsonb)) x(value) ON (true))
          WHERE (d.etape = 'coupe'::text)
        ), fin AS (
         SELECT COALESCE(sum(((x.value ->> 'qte'::text))::numeric), (0)::numeric) AS pcs
           FROM (d12 d
             LEFT JOIN LATERAL jsonb_array_elements(COALESCE(d.qtes, '[]'::jsonb)) x(value) ON (true))
          WHERE (d.etape = 'finition'::text)
        ), reb AS (
         SELECT COALESCE(sum(((x.value ->> 'qte'::text))::numeric), (0)::numeric) AS pcs,
            count(DISTINCT d.of_id) AS nb_of
           FROM (d12 d
             LEFT JOIN LATERAL jsonb_array_elements(COALESCE(d.rebuts, '[]'::jsonb)) x(value) ON (true))
          WHERE (COALESCE(jsonb_array_length(d.rebuts), 0) > 0)
        ), otd AS (
         SELECT COALESCE(round(((100.0 * (count(*) FILTER (WHERE ((o.termine_le)::date <= o.date_livraison)))::numeric) / (NULLIF(count(*), 0))::numeric), 1), (0)::numeric) AS pct,
            count(*) AS nb
           FROM prod.of o
          WHERE ((o.statut = 'termine'::text) AND (o.termine_le > (CURRENT_DATE - '1 year'::interval)))
        )
 SELECT 'Taux de rebut (%)'::text AS indicateur,
    (COALESCE(round(((100.0 * ( SELECT reb.pcs
           FROM reb)) / NULLIF(( SELECT coupe.pcs
           FROM coupe), (0)::numeric)), 2), (0)::numeric))::numeric(12,3) AS valeur,
    '%'::text AS unite
UNION ALL
 SELECT 'Pièces rebutées (12 mois)'::text AS indicateur,
    (( SELECT reb.pcs
           FROM reb))::numeric(12,3) AS valeur,
    'nb'::text AS unite
UNION ALL
 SELECT 'OF avec rebut (12 mois)'::text AS indicateur,
    (( SELECT reb.nb_of
           FROM reb))::numeric(12,3) AS valeur,
    'nb'::text AS unite
UNION ALL
 SELECT 'Pièces lancées en coupe (12 mois)'::text AS indicateur,
    (( SELECT coupe.pcs
           FROM coupe))::numeric(12,3) AS valeur,
    'nb'::text AS unite
UNION ALL
 SELECT 'Pièces déclarées en finition (12 mois)'::text AS indicateur,
    (( SELECT fin.pcs
           FROM fin))::numeric(12,3) AS valeur,
    'nb'::text AS unite
UNION ALL
 SELECT 'Taux de livraison à l''heure — OTD (%)'::text AS indicateur,
    (( SELECT otd.pct
           FROM otd))::numeric(12,3) AS valeur,
    '%'::text AS unite
UNION ALL
 SELECT 'OF terminés sur 12 mois (base OTD)'::text AS indicateur,
    (( SELECT otd.nb
           FROM otd))::numeric(12,3) AS valeur,
    'nb'::text AS unite
UNION ALL
 SELECT 'OF en retard (livraison dépassée)'::text AS indicateur,
    (count(*))::numeric(12,3) AS valeur,
    'nb'::text AS unite
   FROM prod.of
  WHERE ((of.statut = ANY (ARRAY['cree'::text, 'en_cours'::text])) AND (of.date_livraison < CURRENT_DATE))
UNION ALL
 SELECT 'Retouches / signalements ouverts'::text AS indicateur,
    (count(*))::numeric(12,3) AS valeur,
    'nb'::text AS unite
   FROM prod.signalements
  WHERE (signalements.resolu_le IS NULL)
UNION ALL
 SELECT 'OF actifs'::text AS indicateur,
    (count(*))::numeric(12,3) AS valeur,
    'nb'::text AS unite
   FROM prod.of
  WHERE (of.statut = ANY (ARRAY['cree'::text, 'en_cours'::text]));

CREATE OR REPLACE VIEW qualite.v_indicateurs AS
 SELECT q0.indicateur,
    q0.valeur,
    q0.unite
   FROM ( SELECT 'Coût de non-qualité (DT)'::text AS indicateur,
            (COALESCE(sum(COALESCE(nc.cout_dt, (0)::numeric)), (0)::numeric))::numeric(12,3) AS valeur,
            'DT'::text AS unite
           FROM qualite.nc
        UNION ALL
         SELECT 'Non-conformités ouvertes'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.nc
          WHERE (nc.statut <> 'cloturee'::text)
        UNION ALL
         SELECT 'Délai moyen de clôture NC (jours)'::text AS indicateur,
            COALESCE(round(avg((EXTRACT(epoch FROM (nc.cloturee_le - nc.detectee_le)) / (86400)::numeric)), 1), (0)::numeric) AS valeur,
            'j'::text AS unite
           FROM qualite.nc
          WHERE (nc.cloturee_le IS NOT NULL)
        UNION ALL
         SELECT 'Actions correctives en retard'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.actions
          WHERE ((actions.efficacite = 'a_verifier'::text) AND (actions.echeance < CURRENT_DATE))
        UNION ALL
         SELECT 'Taux d''efficacité des actions (%)'::text AS indicateur,
            COALESCE(round(((100.0 * (count(*) FILTER (WHERE (actions.efficacite = 'efficace'::text)))::numeric) / (NULLIF(count(*) FILTER (WHERE (actions.efficacite <> 'a_verifier'::text)), 0))::numeric), 1), (0)::numeric) AS valeur,
            '%'::text AS unite
           FROM qualite.actions
        UNION ALL
         SELECT 'Risques critiques (criticité >= 15)'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.risques
          WHERE ((risques.criticite >= 15) AND (risques.statut = 'ouvert'::text))
        UNION ALL
         SELECT 'Fournisseurs sous surveillance ou retirés'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.fournisseurs
          WHERE (fournisseurs.statut <> 'agree'::text)
        UNION ALL
         SELECT 'Documents approuvés'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.documents
          WHERE (documents.statut = 'approuve'::text)
        UNION ALL
         SELECT 'Documents à revoir (échéance dépassée)'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.documents
          WHERE ((documents.statut = 'approuve'::text) AND (documents.prochaine_revue < CURRENT_DATE))
        UNION ALL
         SELECT 'Audits internes réalisés sur 12 mois'::text AS indicateur,
            (count(*))::numeric AS valeur,
            'nb'::text AS unite
           FROM qualite.audits
          WHERE (audits.date_realisee > (CURRENT_DATE - '1 year'::interval))) q0
UNION ALL
 SELECT v_indicateurs_prod.indicateur,
    v_indicateurs_prod.valeur,
    v_indicateurs_prod.unite
   FROM qualite.v_indicateurs_prod;

commit;
