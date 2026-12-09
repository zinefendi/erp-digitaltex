-- 0.17.1 (27/10/2026) : « Catalogue et modèles 3D » et « Produits du catalogue 3D » ne font plus qu'un écran, « Produits 3D ».
-- Le droit reste infographie.catalogue (aucun rôle ne change) ; seul son libellé change. Idempotent.
update noyau.fonctions set libelle = 'Produits 3D' where code = 'infographie.catalogue' and libelle <> 'Produits 3D';
