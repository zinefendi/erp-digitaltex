-- 032 uniquement : aucune reprise des OF/pointages, aucun taux validé.
create table if not exists rh.ponts_atelier (
 personne_id bigint primary key references rh.personnes(id),
 ouvrier_id bigint not null unique references prod.ouvriers(id),
 motif text not null check(length(trim(motif)) between 3 and 300),
 cree_par int not null references noyau.utilisateurs(id), cree_le timestamptz not null default now()
);
create or replace function prod.ouvriers_a_date(jour date)
returns table(id bigint,nom text,poste text,actif boolean,cree_le timestamptz,maj_le timestamptz,personne_id bigint,poste_id bigint,pont_rh boolean)
language sql stable as $$
 select o.id,o.nom,
 case when b.personne_id is null then o.poste else coalesce(po.libelle,'') end,
 case when b.personne_id is null then o.actif else o.actif and p.actif and coalesce(po.actif and a.actif,false) end,
 o.cree_le,o.maj_le,o.personne_id,po.id,b.personne_id is not null
 from prod.ouvriers o left join rh.ponts_atelier b on b.ouvrier_id=o.id
 left join rh.personnes p on p.id=b.personne_id
 left join rh.affectations_postes af on af.personne_id=b.personne_id and jour>=af.debut and (af.fin is null or jour<=af.fin)
 left join prod.postes po on po.id=af.poste_id left join prod.ateliers a on a.id=po.atelier_id
$$;
create or replace view prod.ouvriers_effectifs as select * from prod.ouvriers_a_date((now() at time zone 'Africa/Tunis')::date);
create table if not exists rh.bulletins_preparatoires (
 id bigserial primary key, personne_id bigint not null references rh.personnes(id),
 periode date not null check(extract(day from periode)=1 and extract(year from periode)=2026),
 revision integer not null check(revision>0), statut text not null default 'preparatoire' check(statut='preparatoire'),
 version_source integer not null check(version_source>=0),
 instantane jsonb not null check((jsonb_typeof(instantane)='object' and instantane->'resultat'->'definitif_autorise'='false'::jsonb) is true),
 motif text not null check(length(trim(motif)) between 3 and 300),
 cree_par int not null references noyau.utilisateurs(id), cree_le timestamptz not null default now(),
 unique(personne_id,periode,revision)
);
create index if not exists bulletins_preparatoires_periode on rh.bulletins_preparatoires(periode,personne_id,revision desc);
create or replace function rh.preparatoire_immuable() returns trigger language plpgsql as $$
begin raise exception 'Préparatoire immuable : ajout seul'; end $$;
drop trigger if exists preparatoire_immuable on rh.bulletins_preparatoires;
create trigger preparatoire_immuable before update or delete on rh.bulletins_preparatoires for each row execute function rh.preparatoire_immuable();
drop trigger if exists pont_atelier_immuable on rh.ponts_atelier;
create trigger pont_atelier_immuable before update or delete on rh.ponts_atelier for each row execute function rh.preparatoire_immuable();
create or replace function rh.proteger_pont_ouvrier() returns trigger language plpgsql as $$
begin
 if TG_OP='UPDATE' and new.personne_id is distinct from old.personne_id and exists(select 1 from rh.ponts_atelier where ouvrier_id=old.id) then
  raise exception using errcode='23514',message='Pont RH immuable : personne de l’ouvrier protégée';
 end if;
 if new.personne_id is not null then
  perform 1 from rh.personnes where id=new.personne_id for update;
  if exists(select 1 from rh.ponts_atelier where personne_id=new.personne_id and ouvrier_id<>new.id) then
   raise exception using errcode='23514',message='Pont RH : un seul ouvrier par personne';
  end if;
 end if;
 return new;
end $$;
drop trigger if exists ouvrier_pont_rh on prod.ouvriers;
create trigger ouvrier_pont_rh before insert or update of personne_id on prod.ouvriers for each row execute function rh.proteger_pont_ouvrier();
create or replace function rh.verifier_pont_atelier() returns trigger language plpgsql as $$
begin
 perform 1 from rh.personnes where id=new.personne_id for update;
 perform 1 from prod.ouvriers where id=new.ouvrier_id for update;
 if not exists(select 1 from prod.ouvriers where id=new.ouvrier_id and personne_id=new.personne_id)
  or (select count(*) from prod.ouvriers where personne_id=new.personne_id)<>1 then
  raise exception using errcode='23514',message='Pont RH incohérent ou ambigu';
 end if;
 return new;
end $$;
drop trigger if exists pont_atelier_coherent on rh.ponts_atelier;
create trigger pont_atelier_coherent before insert on rh.ponts_atelier for each row execute function rh.verifier_pont_atelier();

-- Extension locale 0.22.6 : registres préparatoires, aucune acquisition légale implicite.
create table if not exists rh.presences (
 personne_id bigint not null references rh.personnes(id), jour date not null,
 etat text not null check(etat in ('presence','absence','repos')),
 heures numeric(7,3) not null check(heures between 0 and 24),
 source text not null check(source in ('manuel','atelier')),
 sources jsonb not null default '[]', motif text not null,
 maj_par int not null references noyau.utilisateurs(id), maj_le timestamptz not null default now(),
 primary key(personne_id,jour),check(etat='presence' or heures=0)
);
create table if not exists rh.conges_credits (
 id bigserial primary key,personne_id bigint not null references rh.personnes(id),date_effet date not null,
 jours numeric(9,3) not null check(jours>0 and jours<=366),source text not null check(length(trim(source)) between 3 and 300),
 motif text not null,cree_par int not null references noyau.utilisateurs(id),cree_le timestamptz not null default now()
);
create index if not exists conges_credits_personne on rh.conges_credits(personne_id,date_effet);
create table if not exists rh.conges_demandes (
 id bigserial primary key,personne_id bigint not null references rh.personnes(id),
 statut text not null default 'demandee' check(statut in ('demandee','validee','refusee','annulee')),
 motif text not null,cree_par int not null references noyau.utilisateurs(id),cree_le timestamptz not null default now()
);
create index if not exists conges_demandes_personne on rh.conges_demandes(personne_id);
create table if not exists rh.conges_jours (
 demande_id bigint not null references rh.conges_demandes(id),jour date not null,
 quotite numeric(2,1) not null check(quotite in (0.5,1)),primary key(demande_id,jour)
);
create table if not exists rh.financements (
 id bigserial primary key,personne_id bigint not null references rh.personnes(id),
 nature text not null check(nature in ('avance','pret')),capital numeric(15,3) not null check(capital>0 and capital<=1000000000),
 annule boolean not null default false,motif text not null,
 cree_par int not null references noyau.utilisateurs(id),cree_le timestamptz not null default now()
);
create index if not exists financements_personne on rh.financements(personne_id);
create table if not exists rh.financement_echeances (
 financement_id bigint not null references rh.financements(id),periode date not null,
 montant numeric(15,3) not null check(montant>0 and montant<=1000000000),
 primary key(financement_id,periode),check(extract(day from periode)=1 and extract(year from periode)=2026)
);
create table if not exists rh.retenues_applications (
 personne_id bigint not null references rh.personnes(id),periode date not null,
 empreinte text not null,details jsonb not null,avances numeric(15,3) not null,prets numeric(15,3) not null,
 cree_par int not null references noyau.utilisateurs(id),cree_le timestamptz not null default now(),
 primary key(personne_id,periode),check(extract(day from periode)=1)
);
-- Historique complet géré par les mêmes transactions API que chaque changement de registre.
-- Crédit, jours d'une demande et échéances : on corrige par nouvelle opération, pas en écrasant.
do $$ declare t text; begin
 foreach t in array array['conges_credits','conges_jours','financement_echeances','retenues_applications'] loop
  execute format('drop trigger if exists registre_immuable on rh.%I',t);
  execute format('create trigger registre_immuable before update or delete on rh.%I for each row execute function rh.preparatoire_immuable()',t);
 end loop;
end $$;
drop trigger if exists presences_conservees on rh.presences;
create trigger presences_conservees before delete on rh.presences for each row execute function rh.preparatoire_immuable();
drop trigger if exists conges_demandes_conservees on rh.conges_demandes;
create trigger conges_demandes_conservees before delete on rh.conges_demandes for each row execute function rh.preparatoire_immuable();
drop trigger if exists financements_conserves on rh.financements;
create trigger financements_conserves before delete on rh.financements for each row execute function rh.preparatoire_immuable();
create or replace function rh.proteger_variables_retenues() returns trigger language plpgsql as $$
declare a rh.retenues_applications;
begin
 select * into a from rh.retenues_applications where personne_id=old.personne_id and periode=old.periode;
 if found then
  if TG_OP='DELETE' then raise exception using errcode='23514',message='Retenues appliquées : variables conservées'; end if;
  if new.personne_id<>old.personne_id or new.periode<>old.periode
   or coalesce((new.variables->>'avances')::numeric,0)<>a.avances
   or coalesce((new.variables->>'prets')::numeric,0)<>a.prets then
   raise exception using errcode='23514',message='Retenues appliquées : montants protégés';
  end if;
 end if;
 return case when TG_OP='DELETE' then old else new end;
end $$;
drop trigger if exists variables_retenues_protegees on rh.paie_variables;
create trigger variables_retenues_protegees before update or delete on rh.paie_variables for each row execute function rh.proteger_variables_retenues();
