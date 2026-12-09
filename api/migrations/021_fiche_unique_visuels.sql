-- 0.18.0 (27/10/2026) — Fiche technique UNIQUE (A4 paysage) déclinée en VC / FC / FF + parcours des visuels.
-- Spec SPEC-FICHE-UNIQUE-0.18.0 (format validé par l'utilisateur le 27/10/2026 22:50). Ajout seul, idempotent.

-- 1. Collection du produit (ex. « PE 2027 ») : héritée par les fiches au moment de la génération.
alter table pf.produits add column if not exists collection text not null default '';
alter table pf.produits drop constraint if exists produits_collection_check;
alter table pf.produits add constraint produits_collection_check check (length(collection) <= 60);

-- 2. Index des visuels : une ligne par PAGE de fiche générée (produit × couleur). Ajout seul (jamais modifié ni supprimé).
create table if not exists fiches.documents (
  id              bigserial primary key,
  type            text not null check (type in ('VC', 'FC', 'FF')),
  code            text not null check (length(code) <= 80),                 -- VC-P00126H-BLE-v2
  fichier_id      bigint not null references commercial.fichiers(id),
  page            int not null default 1 check (page between 1 and 999),
  client_id       text not null default '',
  client_nom      text not null default '',
  collection      text not null default '',
  produit_id      bigint references pf.produits(id),
  reference       text not null default '',
  designation     text not null default '',
  couleur         text not null default '',
  fiche_id        bigint references fiches.fiches(id),
  version         int not null default 1,
  brouillon_id    bigint references fiches.brouillons(id),
  commande_id     text not null default '',
  commande_numero text not null default '',
  of_id           bigint references prod.of(id),
  of_numero       text not null default '',
  origine         text not null default '' check (length(origine) <= 40),   -- envoi_visuel, apercu, validation, lancement_of, modification
  vignette        text not null default '' check (length(vignette) <= 400000),
  cree_le         timestamptz not null default now(),
  cree_par        int references noyau.utilisateurs(id)
);
create index if not exists documents_type_idx on fiches.documents (type, cree_le desc);
create index if not exists documents_client_idx on fiches.documents (client_id, cree_le desc);
create index if not exists documents_collection_idx on fiches.documents (collection, cree_le desc);
create index if not exists documents_commande_idx on fiches.documents (commande_id);
create index if not exists documents_brouillon_idx on fiches.documents (brouillon_id);
create index if not exists documents_of_idx on fiches.documents (of_id);
create or replace function fiches.document_intouchable() returns trigger language plpgsql as $$
begin raise exception 'Un visuel de fiche généré est conservé tel quel (historique).'; end $$;
drop trigger if exists documents_intouchables on fiches.documents;
create trigger documents_intouchables before update or delete on fiches.documents
  for each row execute function fiches.document_intouchable();

-- 3. Nature de fichier « fiche_commerciale » (FC, avec prix : lecture réservée au droit de visibilité « prix »).
alter table commercial.fichiers drop constraint if exists fichiers_nature_check;
alter table commercial.fichiers add constraint fichiers_nature_check
  check (nature in ('scan_paiement', 'fiche_technique', 'photo_atelier', 'etiquettes', 'visuel_client', 'fiche_commerciale', 'patente'));
