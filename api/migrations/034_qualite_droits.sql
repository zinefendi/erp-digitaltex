-- Module Qualité ISO 9001 : déclaration des droits dans le catalogue noyau.
-- Avant cette migration la fonction `etat.qualite` n'existait pas : les 21 routes
-- /api/qualite/* ne vérifiaient aucun droit et répondaient même sans session.
-- Additif et idempotent : rejouable sans effet de bord. Les attributions reprennent
-- exactement ce que calcule api/lib/droits-catalogue.js (matrice par défaut) —
-- le propriétaire peut ouvrir le module à d'autres rôles depuis Paramètres › Rôles.

begin;

insert into noyau.modules (code, numero, libelle)
values ('etat', 13, 'Qualité (ISO 9001)')
on conflict (code) do nothing;

insert into noyau.fonctions (code, module, libelle, ordre)
values ('etat.qualite', 'etat',
        'Système qualité : documents, non-conformités, actions, risques, fournisseurs, audits, indicateurs', 1)
on conflict (code) do nothing;

insert into noyau.fonction_actions (fonction, action)
values ('etat.qualite','lire'),
       ('etat.qualite','creer'),
       ('etat.qualite','modifier'),
       ('etat.qualite','valider'),
       ('etat.qualite','exporter')
on conflict (fonction, action) do nothing;

-- Matrice par défaut : la direction tient et approuve le système qualité (toutes les
-- actions). Le super administrateur a tout par construction, il n'a pas de ligne ici.
insert into noyau.role_droits (role_id, fonction, action)
select r.id, 'etat.qualite', d.action
  from noyau.roles r
  join (values ('lire'), ('creer'), ('modifier'), ('valider'), ('exporter')) as d(action) on true
 where r.code = 'direction'
on conflict (role_id, fonction, action) do nothing;

commit;
