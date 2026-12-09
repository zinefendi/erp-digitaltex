-- Extensions fournisseurs ; aucun document historique réécrit.
create table registres.categories_fournisseurs (
 id bigserial primary key, libelle text not null check(length(libelle) between 1 and 100),
 actif boolean not null default true, historique boolean not null default false,
 version integer not null default 1, maj_le timestamptz not null default now()
);
create unique index categories_fournisseurs_nom on registres.categories_fournisseurs(lower(btrim(libelle)));
insert into registres.categories_fournisseurs(libelle) values
 ('Accessoires'),('Autre'),('Emballages'),('Fils'),('Machines et accessoires'),('Service'),
 ('Sous-traitance'),('Teinturier'),('Tissus écru'),('Tissus finis');
insert into registres.categories_fournisseurs(libelle,actif,historique) values ('Tissu',false,true),('Tissus',false,true);
update registres.fiches set donnees = donnees || jsonb_build_object('categorie_origine',donnees->>'categorie',
 'categorie',case lower(btrim(donnees->>'categorie')) when 'services' then 'Service' when 'teinturier' then 'Teinturier' end)
 where registre='fournisseurs' and lower(btrim(donnees->>'categorie')) in ('services','teinturier');
insert into registres.categories_fournisseurs(libelle)
 select distinct on (lower(btrim(donnees->>'categorie'))) btrim(donnees->>'categorie')
 from registres.fiches where registre='fournisseurs' and coalesce(btrim(donnees->>'categorie'),'')<>'' on conflict do nothing;
update registres.fiches f set donnees = f.donnees || jsonb_build_object('categorie',c.libelle,'categorie_id',c.id)
 from registres.categories_fournisseurs c where f.registre='fournisseurs' and lower(btrim(f.donnees->>'categorie'))=lower(c.libelle);
update registres.fiches set donnees=donnees||jsonb_build_object('contacts',
 case when coalesce(donnees->>'contact','')<>'' or coalesce(donnees->>'telephone','')<>'' or coalesce(donnees->>'email','')<>''
 then jsonb_build_array(jsonb_build_object('nom',coalesce(donnees->>'contact',''),'poste','',
 'telephone',coalesce(donnees->>'telephone',''),'email',coalesce(donnees->>'email',''),'principal',true)) else '[]'::jsonb end)
 where registre='fournisseurs' and not donnees ? 'contacts';
create table registres.fournisseurs_compteur(id integer primary key check(id=1),dernier bigint not null check(dernier>=0));
create table registres.fournisseurs_codes(code text primary key, fournisseur_id bigint not null, reserve_le timestamptz not null default now());
insert into registres.fournisseurs_codes(code,fournisseur_id)
 select lower(donnees->>'code'),id from registres.fiches where registre='fournisseurs' and coalesce(donnees->>'code','')<>'';
insert into registres.fournisseurs_codes(code,fournisseur_id)
 select distinct on (lower(d->>'code')) lower(d->>'code'),0
 from noyau.audit a cross join lateral (values(a.avant),(a.apres)) t(d)
 where a.entite='fournisseurs' and coalesce(d->>'code','')<>'' on conflict do nothing;
insert into registres.fournisseurs_compteur values(1,coalesce((select max(substring(code from 2)::bigint)
 from registres.fournisseurs_codes where code ~ '^f[0-9]{1,15}$'),0));
create table registres.fournisseurs_noms(fournisseur_id bigint not null,nom text not null,primary key(fournisseur_id,nom));
insert into registres.fournisseurs_noms select id,lower(btrim(donnees->>'nom')) from registres.fiches where registre='fournisseurs';
alter table stocks.receptions_mp add column fournisseur_id bigint references registres.fiches(id);
create index receptions_fournisseur_idx on stocks.receptions_mp(fournisseur_id) where fournisseur_id is not null;
create index articles_fournisseur_idx on registres.fiches((donnees->>'fournisseur_id')) where registre='articles_mp';
create function registres.garder_code_fournisseur() returns trigger language plpgsql as $$
declare code_normalise text; proprietaire bigint;
begin
 if new.registre<>'fournisseurs' then return new; end if;
 if tg_op='UPDATE' then
  if old.registre<>new.registre or coalesce(old.donnees->>'code','')<>coalesce(new.donnees->>'code','') then
   raise exception 'Code fournisseur immuable' using errcode='23514';
  end if;
 end if;
 code_normalise=lower(coalesce(new.donnees->>'code',''));
 if code_normalise<>'' then
  insert into registres.fournisseurs_codes(code,fournisseur_id) values(code_normalise,new.id) on conflict do nothing;
  select fournisseur_id into proprietaire from registres.fournisseurs_codes where code=code_normalise;
  if proprietaire<>new.id then raise exception 'Code fournisseur réservé' using errcode='23505'; end if;
  if code_normalise ~ '^f[0-9]{1,15}$' then
   update registres.fournisseurs_compteur set dernier=greatest(dernier,substring(code_normalise from 2)::bigint) where id=1;
  end if;
 end if;
 insert into registres.fournisseurs_noms values(new.id,lower(btrim(new.donnees->>'nom'))) on conflict do nothing;
 return new;
end $$;
create trigger fournisseurs_code_reserve before insert or update on registres.fiches for each row execute function registres.garder_code_fournisseur();
