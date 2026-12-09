-- 0.20.0 (28/10/2026) — Base STUDIO (contrat dev/CONTRAT-V2-0.20.0.md, validé le 28/10/2026).
-- Réglages 3D (catalogue, modèles ↔ références) et commandes en préparation du Studio 3D, fiches client versionnées, VC.
-- Aucune clé étrangère vers la base Gestion : produit_id, client_id, saison_id, fichier_id, cree_par sont des identifiants
-- de la base Gestion, contrôlés par l'API. Idempotente.

-- ================================================================ réglages 3D
create schema if not exists reglages3d;
create table if not exists reglages3d.catalogue (
  id      integer primary key default 1 check (id = 1),
  donnees jsonb not null,
  version integer not null default 1,
  maj_le  timestamptz not null default now(),
  maj_par integer
);  -- copie conforme de infographie.catalogue
create table if not exists reglages3d.modeles_references (
  modele_id text not null,
  produit_id bigint not null,
  reference text not null,
  cree_le   timestamptz not null default now(),
  cree_par  integer,
  primary key (modele_id, produit_id)
);  -- un modèle sert plusieurs références
create index if not exists modeles_references_produit_idx on reglages3d.modeles_references (produit_id);

-- ================================================================ Studio : commandes, fiches client, versions
create schema if not exists studio;
create table if not exists studio.commandes (
  id                  bigserial primary key,
  client_id           text not null,
  client_nom          text not null default '',
  saison_id           bigint,
  saison_code         text not null default '',
  bc_client           text not null default '',
  livraison           date,
  note                text not null default '' check (length(note) <= 500),
  statut              text not null default 'en_preparation' check (statut in ('en_preparation', 'terminee', 'en_modification', 'abandonnee')),
  commande_id         text not null default '',
  numero_cmd          text not null default '',
  version             integer not null default 1,
  ancien_brouillon_id bigint unique,      -- traçabilité de la bascule depuis fiches.brouillons
  archive_le          timestamptz,
  archive_motif       text not null default '',
  cree_par            integer,
  cree_le             timestamptz not null default now(),
  modifie_le          timestamptz not null default now()
);
create index if not exists commandes_client_saison_num_idx on studio.commandes (client_id, saison_code, numero_cmd);
create index if not exists commandes_commande_idx on studio.commandes (commande_id) where commande_id <> '';

create table if not exists studio.fiches_client (
  id                bigserial primary key,
  client_id         text not null,
  client_nom        text not null default '',
  produit_id        bigint not null,
  reference         text not null,
  designation       text not null default '',
  saison_id         bigint,
  saison_code       text not null default '',
  derniere_version  integer not null default 0,
  ancienne_fiche_id bigint unique,
  archive_le        timestamptz,
  cree_le           timestamptz not null default now(),
  unique (client_id, produit_id, saison_code)
);
create index if not exists fiches_client_produit_idx on studio.fiches_client (produit_id);

create table if not exists studio.versions (
  id                  bigserial primary key,
  fiche_client_id     bigint not null references studio.fiches_client(id),
  numero              integer not null,
  composition         jsonb not null default '{}',   -- config_studio (logos, textes, marquages, couleurs) + vues 4 faces + vignette
  vignette            text not null default '' check (length(vignette) <= 400000),
  figee               boolean not null default false,
  commande_id         bigint references studio.commandes(id),
  ancienne_version_id bigint unique,
  cree_par            integer,
  cree_le             timestamptz not null default now(),
  unique (fiche_client_id, numero)
);
create index if not exists versions_commande_idx on studio.versions (commande_id);

-- Une version figée ne change plus (seul le passage non figée → figée, avec sa dernière composition, est permis).
create or replace function studio.version_figee() returns trigger language plpgsql as $$
begin
  if old.figee then
    if new.composition is distinct from old.composition or new.vignette is distinct from old.vignette or not new.figee
       or new.numero <> old.numero or new.fiche_client_id <> old.fiche_client_id or new.commande_id is distinct from old.commande_id then
      raise exception 'Version figée : la composition d''une version terminée ne change plus (créez une nouvelle version).';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists versions_figees on studio.versions;
create trigger versions_figees before update on studio.versions
  for each row execute function studio.version_figee();
create or replace function studio.pas_de_suppression() returns trigger language plpgsql as $$
begin raise exception 'Suppression interdite : les versions d''une fiche client sont conservées (historique).'; end $$;
drop trigger if exists versions_pas_de_suppression on studio.versions;
create trigger versions_pas_de_suppression before delete on studio.versions
  for each row execute function studio.pas_de_suppression();

create table if not exists studio.commande_lignes (
  id              bigserial primary key,
  commande_id     bigint not null references studio.commandes(id) on delete cascade,
  ordre           integer not null default 1,
  produit_id      bigint not null,
  reference       text not null,
  designation     text not null default '',
  modele_id       text not null default '',
  couleur         text not null default '',
  quantites       jsonb not null default '{}',     -- {"S": 10, "M": 5}
  detail          jsonb not null default '[]',     -- [{couleur,taille,qte}] (format actuel, gardé pour la grille)
  prix_affiche    numeric(14,3),                   -- instantané ; NULL si non autorisé
  remise          numeric(6,3) not null default 0,
  fiche_client_id bigint references studio.fiches_client(id),
  version_id      bigint references studio.versions(id),
  saison_id       bigint,
  saison_code     text not null default '',
  commentaire     text not null default ''
);
create index if not exists commande_lignes_commande_idx on studio.commande_lignes (commande_id, ordre);
create index if not exists commande_lignes_fiche_idx on studio.commande_lignes (fiche_client_id);
create index if not exists commande_lignes_version_idx on studio.commande_lignes (version_id);

create table if not exists studio.visuels (
  id         bigserial primary key,
  version_id bigint not null references studio.versions(id),
  face       text not null,
  image      text not null,
  cree_le    timestamptz not null default now()
);
create index if not exists visuels_version_idx on studio.visuels (version_id);

create table if not exists studio.documents_vc (
  id          bigserial primary key,
  code        text not null,
  version_id  bigint references studio.versions(id),
  commande_id bigint references studio.commandes(id),
  numero_cmd  text not null default '',
  client_id   text not null default '',
  client_nom  text not null default '',
  saison_code text not null default '',
  reference   text not null default '',
  couleur     text not null default '',
  fichier_id  bigint not null,     -- → commercial.fichiers de la base Gestion (le PDF reste rangé par routes-fichiers)
  page        integer not null default 1,
  vignette    text not null default '',
  cree_le     timestamptz not null default now(),
  cree_par    integer
);
create index if not exists documents_vc_rangement_idx on studio.documents_vc (numero_cmd, client_id, saison_code);
create index if not exists documents_vc_commande_idx on studio.documents_vc (commande_id);
create index if not exists documents_vc_version_idx on studio.documents_vc (version_id);
create index if not exists documents_vc_client_idx on studio.documents_vc (client_id, cree_le desc);
create or replace function studio.document_ajout_seul() returns trigger language plpgsql as $$
begin raise exception 'Visuel client en ajout seul : % interdit (historique conservé tel quel).', tg_op; end $$;
drop trigger if exists documents_vc_ajout_seul on studio.documents_vc;
create trigger documents_vc_ajout_seul before update or delete on studio.documents_vc
  for each row execute function studio.document_ajout_seul();

-- Clé d'opération de « Terminer » : si l'étape Studio échoue après la transaction Gestion, le nouvel appel
-- relit le résultat ici au lieu de recréer la commande (aucun doublon de numéro).
create table if not exists studio.operations (
  cle         text primary key,
  commande_id bigint not null,
  etape       text not null default 'gestion_ok',
  resultat    jsonb not null default '{}',
  cree_le     timestamptz not null default now()
);
create index if not exists operations_commande_idx on studio.operations (commande_id);
