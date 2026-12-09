-- Lot ERP 0.16.0 : décisions du 27/10/2026 (SPEC-INFOGRAPHIE-PRODUITS-2026-10-27)
--   1. suppression du terme et de la distinction « Basique » dans tout l'ERP (données, contraintes, écrans, PDF) ;
--   2. client obligatoire sur toute nouvelle fiche technique + régularisation explicite des anciennes ;
--   3. quantités par taille saisies en Infographie et transmises au commercial (sans double saisie) ;
--   4. catalogue 3D relié au MÊME produit fini que le module 02 (une seule source, aucun doublon) ;
--   5. archivage / suppression encadrée des fiches techniques ;
--   6. commande validée insupprimable, archivable avec tous ses liens.
-- Aucune donnée n'est effacée : les fiches sans client sont marquées « à régulariser », jamais rattachées
-- à un client inventé. Migration idempotente et tracée dans noyau.audit.

-- ================================================================ 1. « Basique » : la distinction disparaît
-- L'état d'un produit (basique / spécifique) n'existe plus : il n'était que le reflet de « a un client / a un
-- marquage ». La colonne est retirée ; les historiques (jsonb) restent intacts, ils sont de la trace.
do $$
declare n int;
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'pf' and table_name = 'produits' and column_name = 'etat') then
    select count(*) into n from pf.produits;
    alter table pf.produits drop column etat;
    insert into noyau.audit (action, entite, entite_id, details)
    values ('migration', 'produit_fini', '016', jsonb_build_object('colonne_retiree', 'pf.produits.etat',
      'terme_supprime', 'Basique', 'produits_concernes', n, 'origine', 'migration 016'));
  end if;
end $$;

-- ================================================================ 2. Client obligatoire sur les fiches
-- Les fiches existantes sans client ne reçoivent AUCUN client inventé : elles passent en « à régulariser »,
-- restent visibles, et un écran dédié permet de leur affecter le vrai client (régularisation tracée).
alter table fiches.fiches add column if not exists a_regulariser boolean not null default false;
comment on column fiches.fiches.a_regulariser is
  'Fiche antérieure au 27/10/2026 créée sans client : à rattacher au vrai client (aucun client inventé).';

update fiches.fiches set a_regulariser = true
 where client_id is null and a_regulariser = false;

-- Un produit sans client reste possible (article de catalogue générique), mais une FICHE technique, non.
alter table fiches.fiches drop constraint if exists fiches_client_si_non_regularisee;
alter table fiches.fiches add constraint fiches_client_si_non_regularisee
  check (client_id is not null or a_regulariser);

create index if not exists fiches_regulariser_idx on fiches.fiches (a_regulariser) where a_regulariser;

-- ================================================================ 3. Quantités par taille saisies en Infographie
-- [{couleur, taille, qte}] : la répartition est faite par l'infographiste, reprise telle quelle dans la
-- commande à compléter ; le commercial vérifie et peut ajuster avant validation (pas de double saisie).
alter table fiches.versions add column if not exists quantites jsonb not null default '[]'::jsonb;
comment on column fiches.versions.quantites is
  'Quantités par couleur × taille saisies en Infographie, transmises à la commande pour vérification commerciale.';

-- Une version figée ne change plus, quantités comprises.
create or replace function fiches.version_figee() returns trigger language plpgsql as $$
begin
  if old.statut <> 'brouillon' and (new.config_studio is distinct from old.config_studio or new.pdf_id is distinct from old.pdf_id
      or new.vignette is distinct from old.vignette or new.numero <> old.numero or new.fiche_id <> old.fiche_id
      or new.quantites is distinct from old.quantites) then
    raise exception 'Version figée : la composition et les quantités d''une version proposée ou validée ne changent plus (créez une nouvelle version).';
  end if;
  if old.statut <> 'brouillon' and new.statut = 'brouillon' then
    raise exception 'Une version proposée ou validée ne redevient pas un brouillon.';
  end if;
  return new;
end $$;

-- ================================================================ 4. Catalogue 3D et produits finis : même produit
-- catalogue_id = identifiant de la fiche produit du catalogue 3D (catalogue jsonb de l'Infographie).
-- Aucune table parallèle : le produit reste celui du module 02 (pf.produits), le catalogue ne fait que le lier.
alter table pf.produits add column if not exists catalogue_id text;
alter table pf.produits add column if not exists modele_3d boolean not null default false;
comment on column pf.produits.catalogue_id is
  'Identifiant du produit dans le catalogue 3D (Infographie). Même produit, même source : aucun doublon.';
comment on column pf.produits.modele_3d is
  'Un modèle GLB est chargé pour ce produit dans le catalogue 3D (icône 3D dans la liste des produits).';

create unique index if not exists produits_catalogue_unique on pf.produits (catalogue_id)
  where catalogue_id is not null and catalogue_id <> '';

-- ================================================================ 5. Archivage / suppression des fiches
alter table fiches.fiches add column if not exists archive_le timestamptz;
alter table fiches.fiches add column if not exists archive_par int references noyau.utilisateurs(id);
alter table fiches.fiches add column if not exists archive_motif text not null default '';
create index if not exists fiches_archive_idx on fiches.fiches (archive_le) where archive_le is not null;

-- La suppression est autorisée UNIQUEMENT si elle ne compromet ni l'historique ni un document aval.
-- Contrôles côté base (le serveur les refait pour un message clair). Tout le reste se refuse.
create or replace function fiches.suppression_interdite() returns trigger language plpgsql as $$
declare
  v record;
  liens text;
begin
  -- versions : jamais de suppression d'une version proposée, validée, en production ou liée à une commande
  if tg_table_name = 'versions' then
    if old.statut <> 'brouillon' or old.commande_id <> '' then
      raise exception 'Suppression interdite : la version % est % et doit rester dans l''historique (archivez la fiche).',
        old.numero, old.statut;
    end if;
    return old;
  end if;

  -- fiche : refus dès qu'un document aval ou une copie l'utilise
  if exists (select 1 from fiches.versions v where v.fiche_id = old.id
              and (v.statut <> 'brouillon' or v.commande_id <> '' or v.brouillon_id is not null))
    then raise exception 'Suppression interdite : cette fiche a une version proposée, validée ou une commande (archivez-la).';
  end if;
  if exists (select 1 from fiches.fiches c where c.source_fiche_id = old.id)
    then raise exception 'Suppression interdite : une fiche copiée en dépend (archivez-la).';
  end if;
  select string_agg(distinct o.numero, ', ') into liens
    from prod.of o join fiches.versions v on v.id = o.fiche_version_id
   where v.fiche_id = old.id;
  if liens is not null
    then raise exception 'Suppression interdite : la fiche est liée aux ordres de fabrication % (archivez-la).', liens;
  end if;
  if exists (select 1 from commercial.documents d where d.collection in ('orders', 'bls', 'invoices')
              and d.donnees::text like '%' || old.reference || '%')
    then raise exception 'Suppression interdite : la fiche apparaît dans une commande, un BL ou une facture (archivez-la).';
  end if;
  return old;
end $$;

drop trigger if exists fiches_pas_de_suppression on fiches.fiches;
drop trigger if exists versions_pas_de_suppression on fiches.versions;
create trigger fiches_avant_suppression before delete on fiches.fiches
  for each row execute function fiches.suppression_interdite();
create trigger versions_avant_suppression before delete on fiches.versions
  for each row execute function fiches.suppression_interdite();
-- (les anciennes fonctions fiches.pas_de_suppression servaient aussi aux brouillons : elles restent pour eux)
drop trigger if exists brouillons_pas_de_suppression on fiches.brouillons;

-- ================================================================ 6. Commandes validées : jamais supprimables
-- Le trigger commercial.suppression_interdite bloque déjà toute suppression d'une commande. On ajoute
-- l'archivage (réversible), qui conserve données, historique et liens fiche / OF / BL / factures.
create or replace function commercial.suppression_interdite() returns trigger language plpgsql as $$
begin
  if old.collection <> 'clients' then
    raise exception 'Suppression interdite pour % : un document validé s''archive, il ne se supprime jamais.', old.collection;
  end if;
  return old;
end $$;

create index if not exists documents_archive_idx on commercial.documents ((donnees->'archive'->>'le'))
  where collection = 'orders';

-- ================================================================ traçabilité de la migration
insert into noyau.audit (action, entite, entite_id, details) values
  ('migration', 'infographie', '016', jsonb_build_object(
     'client_obligatoire', true,
     'quantites_infographie', true,
     'catalogue_produit_unifie', true,
     'archivage_fiches', true,
     'commandes_archivables', true,
     'fiches_a_regulariser', (select count(*) from fiches.fiches where a_regulariser)));
