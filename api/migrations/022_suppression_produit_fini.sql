-- 0.19.0 (28/10/2026) — Suppression d'un produit fini JAMAIS utilisé + codes-barres dans la fiche produit.
-- Demande de l'utilisateur du 28/10/2026. Idempotent.
-- Règle : un produit fini déjà utilisé (commande, devis, facture, BL, OF, stock, fiche technique, étiquette, visuel,
-- commande Studio, inventaire, article lié) ne se supprime PAS : il s'annule (bouton existant). Le contrôle est fait
-- par l'API ; le trigger reste en place et ne laisse passer que la suppression lancée par l'API dans SA transaction
-- (variable locale erp.suppression_produit = id du produit). Les codes-barres supprimés ne sont jamais réattribués
-- (le compteur n'est pas diminué) ; la référence n'est pas réattribuée non plus.

-- 1. Droit « Supprimer » sur les produits finis (mêmes rôles que « Annuler » : commercial, comptabilité ; super admin par construction)
insert into noyau.fonction_actions (fonction, action) values ('commercial.produits_finis', 'supprimer') on conflict do nothing;
insert into noyau.role_droits (role_id, fonction, action)
  select r.id, 'commercial.produits_finis', 'supprimer' from noyau.roles r where r.code in ('commercial', 'comptabilite')
  on conflict do nothing;
update noyau.fonctions set libelle = 'Produits finis (références, BOM, gamme, codes-barres)' where code = 'commercial.produits_finis';

-- 2. Garde-fou base de données : suppression autorisée seulement pour le produit désigné par l'API, dans la transaction
create or replace function pf.pas_de_suppression() returns trigger language plpgsql as $$
declare
  cible text := current_setting('erp.suppression_produit', true);
begin
  if cible is not null and cible <> '' then
    if tg_table_name = 'produits' and old.id::text = cible then return old; end if;
    if tg_table_name in ('historique', 'codes_barres') and old.produit_id::text = cible then return old; end if;
  end if;
  raise exception 'Suppression interdite : un produit fini se désactive, l''historique est conservé.';
end $$;

insert into noyau.audit (action, entite, entite_id, details) values
  ('migration', 'produits_finis', '022', jsonb_build_object('droit_ajoute', 'commercial.produits_finis:supprimer',
    'roles', jsonb_build_array('commercial', 'comptabilite'), 'regle', 'suppression seulement si jamais utilisé'));
