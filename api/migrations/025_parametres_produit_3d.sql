-- 0.21.0 (28/10/2026) — « Paramètres produit 3D » remplace « Produits 3D ». Décisions de l'utilisateur du 28/10/2026 :
--  - une référence (produit fini) se crée UNIQUEMENT dans Commercial › Produits finis ;
--  - création et modification des produits finis réservées au commercial (et à la comptabilité, super admin implicite) ;
--  - l'infographiste garde la LECTURE des produits finis (pour relier un modèle 3D à une référence).
-- Idempotente : rejouée, elle ne retire rien de plus et n'écrit pas une deuxième ligne d'audit.
-- Ne touche QUE le rôle fourni « infographie » et les trois actions creer / modifier / supprimer de commercial.produits_finis.
-- Droits individuels par utilisateur : il n'existe pas de table de ce type (droits = rôles seulement, noyau.utilisateur_roles) ;
-- les rôles personnalisés copiés de l'infographie ne sont pas modifiés (ils restent sous la responsabilité du super admin).

do $$
declare
  retires jsonb;
begin
  -- 1. droits retirés au rôle infographie (on note ce qui était présent, pour le rapport d'audit)
  with sup as (
    delete from noyau.role_droits d
     using noyau.roles r
     where r.id = d.role_id and r.code = 'infographie'
       and d.fonction = 'commercial.produits_finis' and d.action in ('creer', 'modifier', 'supprimer')
    returning d.action)
  select coalesce(jsonb_agg(action order by action), '[]'::jsonb) into retires from sup;

  -- 2. version du rôle + audit : seulement si quelque chose a réellement changé
  if jsonb_array_length(retires) > 0 then
    update noyau.roles set version = version + 1, maj_le = now() where code = 'infographie';
    insert into noyau.audit (action, entite, entite_id, details)
    values ('role_droits_modifies', 'role', 'infographie', jsonb_build_object('origine', 'migration 025',
      'retires', (select jsonb_agg('commercial.produits_finis:' || x) from jsonb_array_elements_text(retires) x),
      'motif', 'les références se créent et se modifient dans Commercial › Produits finis (décision du 28/10/2026)'));
  end if;
end $$;

-- 3. l'infographiste garde la lecture des produits finis (déjà présente ; rétablie si elle manquait)
insert into noyau.role_droits (role_id, fonction, action)
  select r.id, 'commercial.produits_finis', 'lire' from noyau.roles r where r.code = 'infographie'
  on conflict do nothing;

-- 4. libellé du droit des réglages 3D
update noyau.fonctions set libelle = 'Paramètres produit 3D (modèles 3D, zones, couleurs, sections, tarifs)'
 where code = 'infographie.catalogue' and libelle is distinct from 'Paramètres produit 3D (modèles 3D, zones, couleurs, sections, tarifs)';

-- 5. trace de la migration (une seule fois)
insert into noyau.audit (action, entite, entite_id, details)
select 'migration', 'droits', '025', jsonb_build_object('fonction', 'commercial.produits_finis', 'role', 'infographie',
  'reste', 'lire', 'libelle_infographie_catalogue', 'Paramètres produit 3D (modèles 3D, zones, couleurs, sections, tarifs)')
 where not exists (select 1 from noyau.audit where action = 'migration' and entite = 'droits' and entite_id = '025');
