-- 0.19.1 (28/10/2026) — Bouton « Supprimer les codes-barres » d'un produit fini (demande de l'utilisateur du 28/10/2026).
-- Les codes d'un produit peuvent être effacés de la base puis recréés (« Créer les codes-barres »). Les numéros effacés
-- ne sont JAMAIS réattribués (le compteur ne recule pas) : un ancien code imprimé ne peut pas désigner un autre article.
-- Idempotent. Le trigger anti-suppression reste actif : il ne laisse passer que la suppression lancée par l'API
-- dans SA transaction (variable locale erp.suppression_codes = id du produit).

insert into noyau.fonction_actions (fonction, action) values ('commercial.codes_barres', 'supprimer') on conflict do nothing;
insert into noyau.role_droits (role_id, fonction, action)
  select r.id, 'commercial.codes_barres', 'supprimer' from noyau.roles r where r.code = 'commercial'
  on conflict do nothing;

create or replace function pf.pas_de_suppression() returns trigger language plpgsql as $$
declare
  cible text := current_setting('erp.suppression_produit', true);
  codes text := current_setting('erp.suppression_codes', true);
begin
  -- « if » imbriqués : PL/pgSQL n'évalue pas les « and » en court-circuit ; old.produit_id n'existe pas sur
  -- pf.produits ni old.id sur pf.codes_article (même fonction pour 4 tables) → erreur sans cette précaution.
  if cible is not null and cible <> '' then
    if tg_table_name = 'produits' then
      if old.id::text = cible then return old; end if;
    end if;
    if tg_table_name in ('historique', 'codes_barres') then
      if old.produit_id::text = cible then return old; end if;
    end if;
  end if;
  if codes is not null and codes <> '' and tg_table_name = 'codes_barres' then
    if old.produit_id::text = codes then return old; end if;
  end if;
  raise exception 'Suppression interdite : un produit fini se désactive, l''historique est conservé.';
end $$;

insert into noyau.audit (action, entite, entite_id, details) values
  ('migration', 'codes_barres', '023', jsonb_build_object('droit_ajoute', 'commercial.codes_barres:supprimer',
    'roles', jsonb_build_array('commercial'), 'regle', 'codes effacés jamais réattribués'));
