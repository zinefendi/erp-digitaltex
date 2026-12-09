-- Lot ERP 0.22.0 : production v2 (CDC v1.2 §4.6) — ateliers, postes, circuit d'OF par étapes,
-- paquets avec QR, patronage (Lectra = PDF sur tablette ; manuel = nom seul).
-- Décisions de l'utilisateur (31/10/2026) :
--   * 3 ateliers : maille, chaîne et trame, marquage (partagé) ; gestionnaire 1 = maille, gestionnaire 2 = C&T ;
--   * circuit : coupe → contrôle après coupe (paquets) → [marquage → contrôle du marquage] → assemblage → finition ;
--   * celui qui exécute choisit l'OF et déclare en cours / fait / envoyé ;
--   * hauteur de matelas, longueur de table, nombre de tablettes : PARAMÈTRES (non fournis → nuls, « à renseigner ») ;
--   * taille de paquet par défaut : 20.
-- Ajout seul. Les OF existants (et ceux d'un produit sans atelier) restent sur le circuit v1 (3 parties).

-- ================================================================ ateliers
create table prod.ateliers (
  id                   bigserial primary key,
  code                 text not null unique check (code ~ '^[a-z_]{2,30}$'),
  libelle              text not null check (length(trim(libelle)) between 2 and 80),
  type                 text not null check (type in ('fabrication', 'marquage')),
  gestionnaire_id      int references noyau.utilisateurs(id),
  taille_paquet_defaut int not null default 20 check (taille_paquet_defaut between 1 and 500),
  hauteur_matelas_max  int check (hauteur_matelas_max between 1 and 500),        -- plis ; null = à renseigner
  longueur_table_m     numeric(6,2) check (longueur_table_m > 0 and longueur_table_m <= 200),
  nb_tablettes         int check (nb_tablettes between 0 and 100),
  actif                boolean not null default true,
  version              int not null default 1,
  maj_le               timestamptz not null default now()
);
insert into prod.ateliers (code, libelle, type) values
  ('maille', 'Maille (polos, t-shirts, sweats, pantalons)', 'fabrication'),
  ('chaine_trame', 'Chaîne et trame (pantalons, vestes de cuisine, dos élastique)', 'fabrication'),
  ('marquage', 'Marquage (broderie, impression)', 'marquage');
create trigger ateliers_pas_de_suppression before delete on prod.ateliers for each row execute function prod.pas_de_suppression();

-- ================================================================ postes (tablettes / emplacements)
create table prod.postes (
  id         bigserial primary key,
  atelier_id bigint not null references prod.ateliers(id),
  code       text not null unique check (code ~ '^[A-Z0-9-]{2,20}$'),
  libelle    text not null check (length(trim(libelle)) between 2 and 80),
  type       text not null check (type in ('coupe', 'controle', 'marquage', 'assemblage', 'finition')),
  actif      boolean not null default true,
  cree_le    timestamptz not null default now(),
  maj_le     timestamptz not null default now()
);
create trigger postes_pas_de_suppression before delete on prod.postes for each row execute function prod.pas_de_suppression();

-- ================================================================ produit : atelier + patronage
alter table pf.produits add column atelier_code text references prod.ateliers(code);
alter table pf.produits add column patronage_type text check (patronage_type in ('lectra', 'manuel'));
alter table pf.produits add column patronage_nom text not null default '';

-- ================================================================ OF : circuit
alter table prod.of add column circuit text not null default 'v1' check (circuit in ('v1', 'v2'));
alter table prod.of add column atelier_id bigint references prod.ateliers(id);
alter table prod.of add column avec_marquage boolean not null default false;

-- Étapes d'un OF v2 : quantités FAITES et ENVOYÉES (cumul) par taille/couleur.
create table prod.of_etapes (
  id             bigserial primary key,
  of_id          bigint not null references prod.of(id),
  etape          text not null check (etape in ('coupe', 'controle', 'marquage', 'controle_marquage', 'assemblage', 'finition')),
  ordre          int not null,
  etat           text not null default 'en_attente' check (etat in ('en_attente', 'en_cours', 'terminee')),
  qtes_faites    jsonb not null default '[]'::jsonb,
  qtes_envoyees  jsonb not null default '[]'::jsonb,
  commence_le    timestamptz,
  termine_le     timestamptz,
  unique (of_id, etape)
);
create trigger of_etapes_pas_de_suppression before delete on prod.of_etapes for each row execute function prod.pas_de_suppression();

-- Déclarations : ajout seul ; annulation par un responsable (motif), effets de stock inversés.
create table prod.of_declarations (
  id          bigserial primary key,
  of_id       bigint not null references prod.of(id),
  etape       text not null,
  action      text not null check (action in ('commencer', 'fait', 'envoyer')),
  qtes        jsonb not null default '[]'::jsonb,
  sorties     jsonb not null default '[]'::jsonb,   -- coupe : sorties MP [{article_id, lot_id, qte}]
  paquets     jsonb not null default '[]'::jsonb,   -- envoi : codes des paquets déplacés
  poste_id    bigint references prod.postes(id),
  remarques   text not null default '',
  annule      boolean not null default false,
  motif       text not null default '',
  annule_le   timestamptz,
  annule_par  int references noyau.utilisateurs(id),
  horodatage  timestamptz not null default now(),
  utilisateur int references noyau.utilisateurs(id)
);
create index of_declarations_of_idx on prod.of_declarations (of_id, etape, horodatage);
create trigger of_declarations_pas_de_suppression before delete on prod.of_declarations for each row execute function prod.pas_de_suppression();

-- ================================================================ paquets (QR) et mouvements
create table prod.paquets (
  id              bigserial primary key,
  code            text not null unique,              -- OF-AAAA-NNNN-001
  of_id           bigint not null references prod.of(id),
  numero          int not null,
  commande_numero text not null default '',
  taille          text not null default '',
  couleur         text not null default '',
  qte             numeric(12,3) not null check (qte > 0),
  matelas         text not null default '',
  rouleau         text not null default '',
  etape_courante  text not null default 'controle',
  statut          text not null default 'actif' check (statut in ('actif', 'annule')),
  marque          boolean not null default false,     -- revenu du marquage et contrôlé
  cree_le         timestamptz not null default now(),
  cree_par        int references noyau.utilisateurs(id),
  unique (of_id, numero)
);
create index paquets_of_idx on prod.paquets (of_id, statut);
create trigger paquets_pas_de_suppression before delete on prod.paquets for each row execute function prod.pas_de_suppression();

create table prod.paquet_mouvements (
  id          bigserial primary key,
  paquet_id   bigint not null references prod.paquets(id),
  de          text not null default '',
  vers        text not null,
  poste_id    bigint references prod.postes(id),
  horodatage  timestamptz not null default now(),
  utilisateur int references noyau.utilisateurs(id)
);
create index paquet_mouvements_idx on prod.paquet_mouvements (paquet_id, horodatage);
create trigger paquet_mouvements_pas_de_suppression before delete on prod.paquet_mouvements for each row execute function prod.pas_de_suppression();

-- ================================================================ fichier : PDF du patronage Lectra (sur le produit fini)
alter table commercial.fichiers drop constraint if exists fichiers_nature_check;
alter table commercial.fichiers add constraint fichiers_nature_check
  check (nature in ('scan_paiement', 'fiche_technique', 'photo_atelier', 'etiquettes', 'visuel_client', 'fiche_commerciale', 'patente', 'patronage'));
