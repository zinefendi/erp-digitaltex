-- 0.21.0 (28/10/2026, B3 — cahier partie B point 2) — audit du Studio sans trou.
-- Les lignes d'audit du Studio arrivent de la table d'attente studio.audit_attente (base Studio) avec leur identifiant
-- unique : cle_studio. L'index unique garantit qu'une ligne recopiée deux fois (panne entre les deux bases) n'est
-- enregistrée qu'une fois. Ajout seul (noyau.audit reste en ajout seul). Idempotente.
alter table noyau.audit add column if not exists cle_studio uuid;
create unique index if not exists audit_cle_studio_idx on noyau.audit (cle_studio) where cle_studio is not null;
comment on column noyau.audit.cle_studio is 'Identifiant de la ligne d''audit écrite dans studio.audit_attente (base Studio) ; null pour les audits de la Gestion.';
