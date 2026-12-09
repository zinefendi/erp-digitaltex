-- Correctif du 27/10/2026 : dans fiches.suppression_interdite() (migration 016), la variable locale `v`
-- masquait l'alias de table `v` de la sous-requête → « record "v" is not assigned yet » à chaque suppression.
-- La fonction est réécrite telle quelle, variable renommée ; aucune donnée touchée.
create or replace function fiches.suppression_interdite() returns trigger language plpgsql as $$
declare
  ver record;
  liens text;
begin
  -- versions : jamais de suppression d'une version proposée, validée, en production ou liée à une commande
  if tg_table_name = 'versions' then
    if old.statut <> 'brouillon' or old.commande_id <> '' then
      raise exception 'Suppression interdite : la version % est % et doit rester dans l''historique (archivez la fiche).',
        old.numero, old.statut;
    end if;
    return old;
  end if;

  -- fiche : refus dès qu'un document aval ou une copie l'utilise
  if exists (select 1 from fiches.versions x where x.fiche_id = old.id
              and (x.statut <> 'brouillon' or x.commande_id <> '' or x.brouillon_id is not null))
    then raise exception 'Suppression interdite : cette fiche a une version proposée, validée ou une commande (archivez-la).';
  end if;
  if exists (select 1 from fiches.fiches c where c.source_fiche_id = old.id)
    then raise exception 'Suppression interdite : une fiche copiée en dépend (archivez-la).';
  end if;
  select string_agg(distinct o.numero, ', ') into liens
    from prod.of o join fiches.versions x on x.id = o.fiche_version_id
   where x.fiche_id = old.id;
  if liens is not null
    then raise exception 'Suppression interdite : la fiche est liée aux ordres de fabrication % (archivez-la).', liens;
  end if;
  if exists (select 1 from commercial.documents d where d.collection in ('orders', 'bls', 'invoices')
              and d.donnees::text like '%' || old.reference || '%')
    then raise exception 'Suppression interdite : la fiche apparaît dans une commande, un BL ou une facture (archivez-la).';
  end if;
  return old;
end $$;
