-- 0.20.0 (28/10/2026) — Architecture v2 : séparation Gestion / Studio (contrat dev/CONTRAT-V2-0.20.0.md, validé le 28/10/2026).
-- Base GESTION : saisons (Paramètres), RH personnes, fiches techniques de commande (FC/FF) côté Gestion, lien OF → version technique.
-- Idempotente (if not exists / on conflict) ; ajout seul : aucune donnée existante n'est modifiée ni supprimée
-- (seule écriture sur l'existant : prod.ouvriers.personne_id, nouvelle colonne remplie par la reprise).
-- La copie des données vers la base Studio est faite par lib/bascule-v2.js au démarrage (rapport public.bascule_v2).

-- ================================================================ droits (format des migrations 015 / 022)
insert into noyau.modules (code, numero, libelle) values ('rh', 12, 'Ressources humaines') on conflict (code) do nothing;
insert into noyau.fonctions (code, module, libelle, ordre) values
  ('parametres.saisons', 'parametres', 'Saisons', 12),
  ('rh.personnes', 'rh', 'Personnes (salariés et ouvriers)', 1)
on conflict (code) do nothing;
insert into noyau.fonction_actions (fonction, action) values
  ('parametres.saisons', 'lire'),
  ('parametres.saisons', 'creer'),
  ('parametres.saisons', 'modifier'),
  ('rh.personnes', 'lire'),
  ('rh.personnes', 'creer'),
  ('rh.personnes', 'modifier')
on conflict do nothing;
-- super_admin : tout par construction (lib/droits.js) ; direction : lecture seule partout.
insert into noyau.role_droits (role_id, fonction, action)
  select r.id, v.f, v.a from noyau.roles r, (values
    ('direction', 'parametres.saisons', 'lire'),
    ('direction', 'rh.personnes', 'lire'),
    ('commercial', 'parametres.saisons', 'lire'),
    ('commercial', 'parametres.saisons', 'creer'),
    ('commercial', 'parametres.saisons', 'modifier'),
    ('infographie', 'parametres.saisons', 'lire'),
    ('rh_paie', 'rh.personnes', 'lire'),
    ('rh_paie', 'rh.personnes', 'creer'),
    ('rh_paie', 'rh.personnes', 'modifier'),
    ('production', 'rh.personnes', 'lire')) v(r, f, a) where r.code = v.r
on conflict do nothing;
-- version des rôles + audit : une seule fois (au premier passage de la migration)
do $$
begin
  if not exists (select 1 from noyau.audit where action = 'role_droits_modifies' and details->>'origine' = 'migration 024') then
    update noyau.roles set version = version + 1, maj_le = now()
     where code in ('direction', 'commercial', 'infographie', 'rh_paie', 'production');
    insert into noyau.audit (action, entite, entite_id, details)
    select 'role_droits_modifies', 'role', r.code, jsonb_build_object('origine', 'migration 024', 'ajoutes',
      (select jsonb_agg(d.fonction || ':' || d.action order by d.fonction, d.action) from noyau.role_droits d
        where d.role_id = r.id and d.fonction in ('parametres.saisons', 'rh.personnes')))
    from noyau.roles r where r.code in ('direction', 'commercial', 'infographie', 'rh_paie', 'production');
  end if;
end $$;

-- ================================================================ saisons (liste gérée en Paramètres)
create table if not exists parametres.saisons (
  id      bigserial primary key,
  code    text not null unique check (code ~ '^[A-Z0-9-]{2,20}$'),
  libelle text not null default '' check (length(libelle) <= 80),
  debut   date,
  fin     date,
  active  boolean not null default true,
  cree_le timestamptz not null default now(),
  maj_le  timestamptz not null default now(),
  check (fin is null or debut is null or fin >= debut)
);
-- Reprise : une saison par valeur distincte non vide de pf.produits.collection
-- (code = majuscules, espaces → « - », tronqué à 20 ; code invalide → ignoré, listé par la bascule dans public.bascule_v2).
insert into parametres.saisons (code, libelle)
select distinct on (x.code) x.code, left(x.libelle, 80)
  from (select left(regexp_replace(upper(btrim(collection)), '\s+', '-', 'g'), 20) as code, btrim(collection) as libelle
          from pf.produits where btrim(collection) <> '') x
 where x.code ~ '^[A-Z0-9-]{2,20}$'
 order by x.code, x.libelle
on conflict (code) do nothing;

-- ================================================================ RH : personnes
create schema if not exists rh;
create table if not exists rh.personnes (
  id          bigserial primary key,
  matricule   text not null unique check (length(matricule) between 1 and 20),
  nom         text not null check (length(trim(nom)) between 2 and 80),
  prenom      text not null default '' check (length(prenom) <= 80),
  fonction    text not null default '' check (length(fonction) <= 80),
  date_entree date,
  actif       boolean not null default true,
  cree_le     timestamptz not null default now(),
  maj_le      timestamptz not null default now()
);
create or replace function rh.pas_de_suppression() returns trigger language plpgsql as $$
begin raise exception 'Suppression interdite : une personne se désactive, son historique est conservé.'; end $$;
drop trigger if exists personnes_pas_de_suppression on rh.personnes;
create trigger personnes_pas_de_suppression before delete on rh.personnes
  for each row execute function rh.pas_de_suppression();

alter table prod.ouvriers add column if not exists personne_id bigint references rh.personnes(id);
create index if not exists ouvriers_personne_idx on prod.ouvriers (personne_id);
-- Reprise : une personne par ouvrier (matricule OUV-<id>)
insert into rh.personnes (matricule, nom, fonction, actif, cree_le)
select 'OUV-' || o.id, o.nom, left(o.poste, 80), o.actif, o.cree_le
  from prod.ouvriers o where o.personne_id is null
on conflict (matricule) do nothing;
update prod.ouvriers o set personne_id = p.id
  from rh.personnes p where o.personne_id is null and p.matricule = 'OUV-' || o.id;

-- ================================================================ fiches techniques de commande (FC/FF) — base Gestion
create schema if not exists techniques;
create table if not exists techniques.fiches (
  id                 bigserial primary key,
  commande_id        text not null,
  commande_numero    text not null default '',
  ligne              integer not null default 1,
  produit_id         bigint not null references pf.produits(id),
  reference          text not null,
  designation        text not null default '',
  couleur            text not null default '',
  client_id          text not null,
  client_nom         text not null default '',
  saison_id          bigint references parametres.saisons(id),
  saison_code        text not null default '',
  studio_commande_id bigint,
  derniere_version   integer not null default 0,
  cree_le            timestamptz not null default now(),
  unique (commande_id, produit_id, couleur)
);
create index if not exists techniques_fiches_produit_idx on techniques.fiches (produit_id);
create index if not exists techniques_fiches_client_idx on techniques.fiches (client_id);
create index if not exists techniques_fiches_saison_idx on techniques.fiches (saison_id);
create index if not exists techniques_fiches_studio_idx on techniques.fiches (studio_commande_id);

create table if not exists techniques.versions (
  id                bigserial primary key,
  fiche_id          bigint not null references techniques.fiches(id),
  numero            integer not null check (numero between 1 and 9999),
  quantites         jsonb not null default '[]',
  pu                numeric(14,3),
  remise            numeric(6,3) not null default 0,
  studio_version_id bigint,
  composition       jsonb not null default '{}',   -- instantané figé (vues, marquages) pour régénérer FF/FC sans la base Studio
  statut            text not null default 'attente_accord' check (statut in ('attente_accord', 'validee', 'en_production', 'archivee')),
  valide_le         timestamptz,
  valide_par        integer references noyau.utilisateurs(id),
  valide_par_nom    text not null default '',
  pdf_ff_id         bigint references commercial.fichiers(id),
  pdf_fc_id         bigint references commercial.fichiers(id),
  motif             text not null default '' check (length(motif) <= 300),
  cree_le           timestamptz not null default now(),
  cree_par          integer references noyau.utilisateurs(id),
  unique (fiche_id, numero)
);
create index if not exists techniques_versions_ff_idx on techniques.versions (pdf_ff_id);
create index if not exists techniques_versions_fc_idx on techniques.versions (pdf_fc_id);

-- Version figée dès qu'elle quitte « attente_accord » : quantités, prix et composition ne changent plus
-- (le statut, la validation et les PDF tamponnés peuvent encore être renseignés).
create or replace function techniques.version_figee() returns trigger language plpgsql as $$
begin
  if old.statut <> 'attente_accord' then
    if new.quantites is distinct from old.quantites or new.pu is distinct from old.pu or new.remise is distinct from old.remise
       or new.composition is distinct from old.composition or new.numero <> old.numero or new.fiche_id <> old.fiche_id then
      raise exception 'Version figée : une fiche technique validée ne change plus (créez une nouvelle version).';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists versions_figees on techniques.versions;
create trigger versions_figees before update on techniques.versions
  for each row execute function techniques.version_figee();
create or replace function techniques.pas_de_suppression() returns trigger language plpgsql as $$
begin raise exception 'Suppression interdite : une version de fiche technique est conservée (historique).'; end $$;
drop trigger if exists versions_pas_de_suppression on techniques.versions;
create trigger versions_pas_de_suppression before delete on techniques.versions
  for each row execute function techniques.pas_de_suppression();

create table if not exists techniques.documents (
  id              bigserial primary key,
  type            text not null check (type in ('FC', 'FF')),
  code            text not null check (length(code) <= 80),
  version_id      bigint references techniques.versions(id),
  fichier_id      bigint not null references commercial.fichiers(id),
  page            integer not null default 1,
  commande_id     text not null default '',
  commande_numero text not null default '',
  client_id       text not null default '',
  client_nom      text not null default '',
  saison_code     text not null default '',
  produit_id      bigint references pf.produits(id),
  reference       text not null default '',
  designation     text not null default '',
  couleur         text not null default '',
  of_id           bigint references prod.of(id),
  of_numero       text not null default '',
  origine         text not null default '',
  vignette        text not null default '' check (length(vignette) <= 400000),
  cree_le         timestamptz not null default now(),
  cree_par        integer references noyau.utilisateurs(id)
);
create index if not exists techniques_documents_commande_idx on techniques.documents (commande_id);
create index if not exists techniques_documents_client_idx on techniques.documents (client_id, cree_le desc);
create index if not exists techniques_documents_type_idx on techniques.documents (type, cree_le desc);
create index if not exists techniques_documents_of_idx on techniques.documents (of_id);
create index if not exists techniques_documents_version_idx on techniques.documents (version_id);
create index if not exists techniques_documents_fichier_idx on techniques.documents (fichier_id);
create or replace function techniques.document_ajout_seul() returns trigger language plpgsql as $$
begin raise exception 'Document de fiche en ajout seul : % interdit (historique conservé tel quel).', tg_op; end $$;
drop trigger if exists documents_ajout_seul on techniques.documents;
create trigger documents_ajout_seul before update or delete on techniques.documents
  for each row execute function techniques.document_ajout_seul();

-- ================================================================ OF → version technique
-- L'ancienne colonne prod.of.fiche_version_id reste (nullable, lecture seule pour l'historique).
alter table prod.of add column if not exists technique_version_id bigint references techniques.versions(id);
create index if not exists of_technique_version_idx on prod.of (technique_version_id);

-- ================================================================ rapport de bascule (rempli par lib/bascule-v2.js)
create table if not exists public.bascule_v2 (
  etape   text primary key,
  source  integer,
  copie   integer,
  ecarts  jsonb,
  fait_le timestamptz
);

-- ================================================================ anciens schémas : lecture seule
comment on schema fiches is 'lecture seule depuis 0.20.0, supprimable après le 01/12/2026';
comment on schema infographie is 'lecture seule depuis 0.20.0, supprimable après le 01/12/2026';
