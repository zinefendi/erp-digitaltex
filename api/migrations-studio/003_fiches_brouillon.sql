-- 003_fiches_brouillon.sql — ERP DIGITAL-TEX 0.22.17 (08/12/2026)
-- Base STUDIO. Additif et idempotent. Aucune table métier modifiée.
--
-- But : conserver le travail en cours du Studio 3D (une ligne par fiche de la
-- commande) sans le faire apparaître dans le catalogue, les PDF ou la Gestion.
-- Un brouillon n'a AUCUN numéro de document et n'est visible que par son auteur.

create table if not exists studio.fiches_brouillon (
  id             bigserial primary key,
  commande_id    bigint  not null references studio.commandes(id) on delete cascade,
  utilisateur_id integer not null,                                   -- noyau.utilisateurs (base Gestion, pas de FK entre bases)
  cle            text    not null check (cle ~ '^(ligne:[0-9]+|nouvelle:[0-9]{1,3})$'),
  position       integer not null default 1 check (position between 1 and 999),
  libelle        text    not null default '' check (length(libelle) <= 200),
  contenu        jsonb   not null default '{}'::jsonb,               -- composition 3D (vignette exclue)
  version        integer not null default 1 check (version between 1 and 100000),
  etat           text    not null default 'brouillon'
                         check (etat in ('brouillon','promu','abandonne')),
  ligne_id       bigint  references studio.commande_lignes(id),      -- rempli à la promotion
  cree_le        timestamptz not null default now(),
  maj_le         timestamptz not null default now(),
  promu_le       timestamptz
);

comment on table  studio.fiches_brouillon is
  'Travail en cours du Studio 3D (0.22.17) : une ligne par fiche et par auteur. Invisible du catalogue, des PDF et de la Gestion. Aucun numéro.';
comment on column studio.fiches_brouillon.cle is
  'Identité de la fiche dans la commande : ligne:<commande_lignes.id> si la fiche existe, nouvelle:<n> pour une fiche non encore créée.';
comment on column studio.fiches_brouillon.contenu is
  'Composition 3D sérialisée (couleurs, logos, marquages, quantités, tailles, remarques). Plafond 1 Mo côté API ; la vignette n''est pas stockée ici.';

-- R5 : un seul brouillon actif par (commande, auteur, fiche).
create unique index if not exists fiches_brouillon_actif
  on studio.fiches_brouillon (commande_id, utilisateur_id, cle)
  where etat = 'brouillon';

-- Reprise à l'ouverture : lecture ordonnée des brouillons d'un auteur.
create index if not exists fiches_brouillon_reprise
  on studio.fiches_brouillon (commande_id, utilisateur_id, position)
  where etat = 'brouillon';

-- Purge R4 : balayage des brouillons anciens.
create index if not exists fiches_brouillon_purge
  on studio.fiches_brouillon (maj_le)
  where etat = 'brouillon';

-- Historique d'une fiche promue.
create index if not exists fiches_brouillon_ligne
  on studio.fiches_brouillon (ligne_id)
  where ligne_id is not null;

-- maj_le tenu par la base (la version est incrémentée par l'API, jamais ici).
create or replace function studio.fiches_brouillon_maj() returns trigger
language plpgsql as $$
begin
  new.maj_le := now();
  if new.version is null or new.version < 1 then
    new.version := 1;
  end if;
  return new;
end $$;

drop trigger if exists fiches_brouillon_maj on studio.fiches_brouillon;
create trigger fiches_brouillon_maj
  before update on studio.fiches_brouillon
  for each row execute function studio.fiches_brouillon_maj();

-- Pas de suppression physique : on abandonne (etat = 'abandonne').
-- Seule exception voulue : la suppression d'une commande en préparation emporte
-- ses brouillons par la clé étrangère (on delete cascade).

-- Contrôle de bon fonctionnement après migration :
--   select count(*) filter (where etat = 'brouillon') as actifs,
--          count(*) filter (where etat = 'promu')     as promus
--     from studio.fiches_brouillon;
