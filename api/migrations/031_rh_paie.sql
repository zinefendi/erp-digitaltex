-- Incrément local RH/PAIE. 030 reste réservée à la coupe non déployée.
-- Aucun barème validé ni bulletin définitif ; toutes les données ci-dessous sont préparatoires.
create table rh.salaries (
 personne_id bigint primary key references rh.personnes(id),
 dossier jsonb check (dossier is null or jsonb_typeof(dossier)='object'),
 version integer not null default 0 check(version>=0),
 maj_le timestamptz not null default now()
);
create table rh.contrats (
 id bigserial primary key, personne_id bigint not null references rh.personnes(id),
 type text not null check(type in ('CDI','CDD','autre')),
 debut date not null, fin date check(fin>=debut),
 mode text not null check(mode in ('mensuel','journalier','horaire')),
 profil text not null check(profil in ('26j','22j')),
 salaire numeric(15,3) not null check(salaire>=0 and salaire<=1000000000),
 regime numeric(8,6) not null check(regime>0 and regime<=48),
 diviseur_hs numeric(10,6) not null check(diviseur_hs>0 and diviseur_hs<=744),
 justification text not null default '', convention text not null default '',
 categorie text not null default '', echelon text not null default '', motif text not null,
 cree_par int not null references noyau.utilisateurs(id), cree_le timestamptz not null default now()
);
create index contrats_personne_dates on rh.contrats(personne_id,debut,fin);
create table rh.affectations_postes (
 id bigserial primary key, personne_id bigint not null references rh.personnes(id),
 poste_id bigint not null references prod.postes(id), debut date not null, fin date check(fin>=debut),
 motif text not null, cree_par int not null references noyau.utilisateurs(id),cree_le timestamptz not null default now()
);
create index affectations_personne_dates on rh.affectations_postes(personne_id,debut,fin);
create index affectations_poste on rh.affectations_postes(poste_id);
create table rh.paie_variables (
 personne_id bigint not null references rh.personnes(id), periode date not null check(extract(day from periode)=1),
 variables jsonb not null check(jsonb_typeof(variables)='object'), note text not null default '',
 maj_par int not null references noyau.utilisateurs(id),maj_le timestamptz not null default now(),
 primary key(personne_id,periode)
);
create table rh.historique_confidentiel (
 id bigserial primary key, personne_id bigint not null references rh.personnes(id),
 utilisateur_id int not null references noyau.utilisateurs(id),action text not null,
 avant jsonb,apres jsonb,cree_le timestamptz not null default now()
);
create index historique_confidentiel_personne on rh.historique_confidentiel(personne_id,id);
create function rh.proteger_historique_paie() returns trigger language plpgsql as $$
begin raise exception 'Historique RH/paie en ajout seul'; end $$;
create trigger historique_immuable before update or delete on rh.historique_confidentiel for each row execute function rh.proteger_historique_paie();
-- Sérialiser sur la personne protège aussi les insertions concurrentes hors de l'API.
create function rh.verifier_periode_unique() returns trigger language plpgsql as $$
declare conflit boolean;
begin
 perform 1 from rh.personnes where id=new.personne_id for update;
 execute format('select exists(select 1 from %I.%I where personne_id=$1 and id<>$2 and daterange(debut,fin,''[]'') && daterange($3,$4,''[]''))',TG_TABLE_SCHEMA,TG_TABLE_NAME)
 into conflit using new.personne_id,new.id,new.debut,new.fin;
 if conflit then raise exception using errcode='23P01',message='Chevauchement des périodes RH'; end if;
 return new;
end $$;
create trigger contrats_periode before insert or update on rh.contrats for each row execute function rh.verifier_periode_unique();
create trigger affectations_periode before insert or update on rh.affectations_postes for each row execute function rh.verifier_periode_unique();
create trigger contrats_conserves before delete on rh.contrats for each row execute function prod.pas_de_suppression();
create trigger affectations_conservees before delete on rh.affectations_postes for each row execute function prod.pas_de_suppression();
