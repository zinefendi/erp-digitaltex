-- Lot ERP 0.22.2 : organisation réelle de la production (décision de l'utilisateur, 31/10/2026).
--   * 2 usines : Bazim (maille : t-shirts, polos — gestion Hajer Krid) et Taourit (chaîne et trame : vestes,
--     pantalons, chemises — gestion Raoudha Ben Youssef). L'ancien « atelier marquage » est désactivé (gardé pour l'historique).
--   * chaque usine a ses unités = postes (coupe, contrôle, marquage, assemblage, finition) ;
--   * un poste de marquage indique ses techniques : broderie et/ou impression (+ procédés d'impression, information) ;
--   * le marquage d'un OF se fait dans son usine si elle a un poste de cette technique, sinon dans une autre usine
--     qui en a un (ex. impression d'un OF de Taourit → Bazim), puis retour au contrôle de l'usine de l'OF ;
--   * produit avec broderie ET impression : broderie puis impression (l'une après l'autre) ;
--   * longueur de table et hauteur max du matelas : sur chaque poste de coupe (plus sur l'usine).
-- Ajout seul ; les OF v2 existants gardent leur étape « marquage » (toujours acceptée).

-- ================================================================ étapes : broderie et impression
alter table prod.of_etapes drop constraint of_etapes_etape_check;
alter table prod.of_etapes add constraint of_etapes_etape_check
  check (etape in ('coupe', 'controle', 'marquage', 'broderie', 'impression', 'controle_marquage', 'assemblage', 'finition'));

-- ================================================================ postes : techniques de marquage, mesures de la table de coupe
alter table prod.postes add column techniques text[] not null default '{}'
  check (techniques <@ array['broderie', 'impression']::text[]);
alter table prod.postes add column procedes text[] not null default '{}'
  check (procedes <@ array['serigraphie', 'transfert', 'dtf', 'sublimation']::text[]);
alter table prod.postes add column longueur_table_m numeric(6,2) check (longueur_table_m > 0 and longueur_table_m <= 200);
alter table prod.postes add column hauteur_matelas_max int check (hauteur_matelas_max between 1 and 500);
alter table prod.postes add column version int not null default 1;

-- mesures déjà saisies sur l'usine → reportées sur ses postes de coupe (sans écraser)
update prod.postes p set longueur_table_m = coalesce(p.longueur_table_m, a.longueur_table_m),
       hauteur_matelas_max = coalesce(p.hauteur_matelas_max, a.hauteur_matelas_max)
  from prod.ateliers a where a.id = p.atelier_id and p.type = 'coupe';
-- anciens postes de marquage : broderie + impression (à ajuster dans l'écran)
update prod.postes set techniques = array['broderie', 'impression'] where type = 'marquage' and techniques = '{}';

-- ================================================================ usines
update prod.ateliers set libelle = 'Bazim — Maille (t-shirts, polos)' where code = 'maille';
update prod.ateliers set libelle = 'Taourit — Chaîne et trame (vestes, pantalons, chemises)' where code = 'chaine_trame';
update prod.ateliers set actif = false, libelle = 'Marquage (ancien atelier, remplacé par les postes de marquage des usines)' where code = 'marquage';
