-- 0.17.2 (27/10/2026) : fiche client — adresse du siège social et adresse de livraison (dans le document jsonb du client,
-- aucune colonne nouvelle), scan de la patente rattaché au client. Seules les contraintes de commercial.fichiers changent.
-- Idempotent.
alter table commercial.fichiers drop constraint if exists fichiers_nature_check;
alter table commercial.fichiers add constraint fichiers_nature_check
  check (nature = any (array['scan_paiement', 'fiche_technique', 'photo_atelier', 'etiquettes', 'visuel_client', 'patente']));
alter table commercial.fichiers drop constraint if exists fichiers_cible_type_check;
alter table commercial.fichiers add constraint fichiers_cible_type_check
  check (cible_type = any (array['commande', 'produit', 'reglement', 'of', 'fiche_version', 'commande_en_cours', 'client']));
