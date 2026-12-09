-- 0.21.0 (28/10/2026, B3 — cahier partie B point 2) — audit du Studio sans trou.
-- Une écriture Studio place sa ligne d'audit ICI, dans la MÊME transaction que l'écriture (base Studio). Après la
-- validation, l'API la recopie dans noyau.audit (base Gestion, colonne cle_studio unique) puis l'efface d'ici.
-- Lignes restées en attente (panne entre les deux bases) : recopiées au démarrage et à chaque essai périodique.
-- `cle` = identifiant unique : une ligne recopiée deux fois n'entre qu'une fois dans noyau.audit. Idempotente.
create table if not exists studio.audit_attente (
  id             bigserial primary key,
  cle            uuid not null default gen_random_uuid() unique,
  horodatage     timestamptz not null default now(),
  utilisateur_id integer,          -- noyau.utilisateurs(id) de la base Gestion (pas de clé étrangère entre les bases)
  identifiant    text,
  poste          text,
  ip             text,
  action         text not null,
  entite         text,
  entite_id      text,
  avant          jsonb,
  apres          jsonb,
  details        jsonb
);
comment on table studio.audit_attente is 'Lignes d''audit du Studio en attente de recopie dans noyau.audit (base Gestion). Vide en temps normal.';
