-- Lot ERP 0.17.0 : flux Studio 3D → Catalogue 3D → Gestion commerciale (SPEC-FLUX-STUDIO-3D v1.0, validée le 27/10/2026)
--   * une commande = un client, choisi à l'OUVERTURE ; plusieurs produits (fiches) ; quantités couleur × taille saisies
--     dans le Studio, une seule fois ;
--   * statuts de la commande en cours : en_preparation → envoyee_client → acceptee_client → validee (ou abandonnee) ;
--   * visuel client (PDF chiffré, SANS quantités) numéroté par indice V1, V2… ; accord du client tracé ;
--   * décision 12.1 : une fiche par couple client × produit (réutilisée aux réassorts, versionnée) ;
--   * décision 12.6 : les OF ne sont PLUS lancés à la validation ; le commercial les lance ensuite (action explicite).
-- Conservatrice : aucune ligne supprimée. Les commandes « à compléter » existantes (déjà chez le commercial) deviennent
-- « acceptée par le client ». Migration idempotente et tracée dans noyau.audit.

-- ================================================================ 1. Statuts de la commande en cours
alter table fiches.brouillons drop constraint if exists brouillons_statut_check;
alter table fiches.brouillons drop constraint if exists fiches_brouillons_statut_check;

do $$
declare n int;
begin
  select count(*) into n from fiches.brouillons where statut = 'a_completer';
  if n > 0 then
    update fiches.brouillons set statut = 'acceptee_client' where statut = 'a_completer';
    insert into noyau.audit (action, entite, entite_id, details)
    values ('migration', 'commande_brouillon', '018', jsonb_build_object('a_completer_vers_acceptee_client', n,
      'motif', 'Commandes déjà transmises au commercial : considérées acceptées par le client (spec flux Studio 3D § 11.1).'));
  end if;
end $$;

alter table fiches.brouillons alter column statut set default 'en_preparation';
alter table fiches.brouillons add constraint brouillons_statut_check
  check (statut in ('en_preparation', 'envoyee_client', 'acceptee_client', 'validee', 'abandonnee'));

alter table fiches.brouillons drop constraint if exists brouillons_origine_check;
alter table fiches.brouillons drop constraint if exists fiches_brouillons_origine_check;
alter table fiches.brouillons add constraint brouillons_origine_check
  check (origine in ('infographie', 'duplication', 'studio'));

-- ================================================================ 2. Accord du client et visuels
alter table fiches.brouillons add column if not exists accord_le      timestamptz;
alter table fiches.brouillons add column if not exists accord_par     int references noyau.utilisateurs(id);
alter table fiches.brouillons add column if not exists accord_mode    text not null default '';
alter table fiches.brouillons add column if not exists accord_note    text not null default '';
alter table fiches.brouillons add column if not exists accord_visuel  int;                         -- indice du visuel accepté
alter table fiches.brouillons add column if not exists visuel_indice  int not null default 0;      -- dernier indice envoyé
alter table fiches.brouillons add column if not exists envoye_le      timestamptz;
alter table fiches.brouillons add column if not exists envoye_par     int references noyau.utilisateurs(id);
alter table fiches.brouillons add column if not exists archive_le     timestamptz;
alter table fiches.brouillons add column if not exists archive_par    int references noyau.utilisateurs(id);
alter table fiches.brouillons add column if not exists archive_motif  text not null default '';
alter table fiches.brouillons add column if not exists rouvert_motif  text not null default '';   -- motif du dernier « Modifier »

alter table fiches.brouillons drop constraint if exists brouillons_accord_mode_check;
alter table fiches.brouillons add constraint brouillons_accord_mode_check
  check (accord_mode in ('', 'telephone', 'email', 'signature', 'visite', 'autre'));
alter table fiches.brouillons drop constraint if exists brouillons_accord_note_check;
alter table fiches.brouillons add constraint brouillons_accord_note_check check (length(accord_note) <= 500);

comment on column fiches.brouillons.statut is
  'en_preparation (Studio) → envoyee_client (visuel figé) → acceptee_client (À valider) → validee (CMD) ; abandonnee.';

-- Visuels client : PDF rangés dans commercial.fichiers, nature « visuel_client », cible « commande_en_cours ».
create table if not exists fiches.visuels (
  id           bigserial primary key,
  brouillon_id bigint not null references fiches.brouillons(id),
  indice       int not null check (indice between 1 and 999),
  fichier_id   bigint not null references commercial.fichiers(id),
  lignes       jsonb not null default '[]'::jsonb,       -- [{fiche_version_id, reference, version, pu}] figés à l'envoi
  cree_le      timestamptz not null default now(),
  cree_par     int references noyau.utilisateurs(id),
  unique (brouillon_id, indice)
);
create or replace function fiches.visuel_intouchable() returns trigger language plpgsql as $$
begin raise exception 'Un visuel envoyé au client est conservé tel quel (historique des indices).'; end $$;
drop trigger if exists visuels_intouchables on fiches.visuels;
create trigger visuels_intouchables before update or delete on fiches.visuels
  for each row execute function fiches.visuel_intouchable();

alter table commercial.fichiers drop constraint if exists fichiers_nature_check;
alter table commercial.fichiers drop constraint if exists commercial_fichiers_nature_check;
alter table commercial.fichiers add constraint fichiers_nature_check
  check (nature in ('scan_paiement', 'fiche_technique', 'photo_atelier', 'etiquettes', 'visuel_client'));
alter table commercial.fichiers drop constraint if exists fichiers_cible_type_check;
alter table commercial.fichiers drop constraint if exists commercial_fichiers_cible_type_check;
alter table commercial.fichiers add constraint fichiers_cible_type_check
  check (cible_type in ('commande', 'produit', 'reglement', 'of', 'fiche_version', 'commande_en_cours'));

-- Vues 3D capturées par le Studio pour chaque produit de la commande (devant / dos / manches par couleur, aperçus
-- des marquages). Servent aux deux PDF tirés de la commande ; gardées à part pour ne pas alourdir la liste.
create table if not exists fiches.lignes_vues (
  brouillon_id bigint not null references fiches.brouillons(id),
  fiche_id     bigint not null references fiches.fiches(id),
  donnees      jsonb not null default '{}'::jsonb,
  maj_le       timestamptz not null default now(),
  primary key (brouillon_id, fiche_id)
);

-- ================================================================ 3. Suppression d'une commande en cours
-- Autorisée UNIQUEMENT pour une commande en préparation jamais envoyée au client (spec § 10.2). Tout le reste se refuse.
create or replace function fiches.brouillon_suppression() returns trigger language plpgsql as $$
begin
  if old.statut <> 'en_preparation' or old.visuel_indice > 0 then
    raise exception 'Suppression interdite : une commande envoyée au client, acceptée, validée ou abandonnée est conservée (archivez-la).';
  end if;
  return old;
end $$;
drop trigger if exists brouillons_pas_de_suppression on fiches.brouillons;
drop trigger if exists brouillons_avant_suppression on fiches.brouillons;
create trigger brouillons_avant_suppression before delete on fiches.brouillons
  for each row execute function fiches.brouillon_suppression();

-- ================================================================ 4. Décision 12.1 : une fiche par client × produit
-- L'unicité « une fiche par produit » est remplacée par « une fiche par client et par produit ». Les fiches
-- historiques à régulariser (sans client) restent uniques par produit.
do $$
declare c text;
begin
  select conname into c from pg_constraint
   where conrelid = 'fiches.fiches'::regclass and contype = 'u'
     and conkey = array[(select attnum from pg_attribute where attrelid = 'fiches.fiches'::regclass and attname = 'produit_id')]::int2[];
  if c is not null then
    execute format('alter table fiches.fiches drop constraint %I', c);
    insert into noyau.audit (action, entite, entite_id, details)
    values ('migration', 'fiche', '018', jsonb_build_object('contrainte_retiree', c, 'remplacee_par', 'fiches_client_produit_unique'));
  end if;
end $$;
create unique index if not exists fiches_client_produit_unique on fiches.fiches (client_id, produit_id) where client_id is not null;
create unique index if not exists fiches_sans_client_produit_unique on fiches.fiches (produit_id) where client_id is null;
create index if not exists fiches_produit_idx on fiches.fiches (produit_id);

-- ================================================================ 5. Prix des produits visibles par l'infographiste (spec § 2)
-- Décision du 27/10/2026 : l'infographiste voit le PRIX DE VENTE des produits (il produit le visuel client chiffré),
-- jamais les coûts, le PRI, les marges ni les montants des documents (BL, factures, avances, encours).
insert into noyau.visibilites (code, libelle, description, ordre) values
  ('prix_produits', 'Prix de vente des produits', 'Prix unitaire de vente des produits finis et des lignes de commande en préparation (visuel client), sans coûts, marges ni montants des documents', 7)
on conflict (code) do nothing;
insert into noyau.role_visibilites (role_id, visibilite)
select r.id, 'prix_produits' from noyau.roles r where r.code = 'infographie'
on conflict do nothing;
update noyau.roles set version = version + 1, maj_le = now() where code = 'infographie';

-- ================================================================ 6. Index de navigation (liste des commandes clients)
create index if not exists brouillons_client_idx on fiches.brouillons (client_id, maj_le desc);
create index if not exists brouillons_archive_idx on fiches.brouillons (archive_le) where archive_le is not null;

-- ================================================================ traçabilité de la migration
insert into noyau.audit (action, entite, entite_id, details) values
  ('migration', 'infographie', '018', jsonb_build_object(
     'spec', 'SPEC-FLUX-STUDIO-3D v1.0 validée le 27/10/2026',
     'statuts', 'en_preparation, envoyee_client, acceptee_client, validee, abandonnee',
     'visuels_client', true,
     'fiche_par_client_produit', true,
     'of_a_la_validation', 'manuel (décision 12.6)',
     'commandes_en_cours', (select count(*) from fiches.brouillons where statut in ('en_preparation', 'envoyee_client', 'acceptee_client'))));
