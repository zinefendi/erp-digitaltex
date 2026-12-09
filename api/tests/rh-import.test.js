'use strict';
const test=require('node:test'),A=require('node:assert/strict'),X=require('../lib/xlsx');
const {pool}=require('../lib/db'),{construire}=require('../server');
let app,id,autre;const tokens={},users={};const root='/api/paie/presences/import-excel/2026-11';
const fichier=(rows)=>({nom:'presences.xlsx',contenu:X.classeur([{nom:'Presences',lignes:[['Matricule','Date','Etat','Heures','Motif'],...rows]}]).toString('base64')});
const ligne=(mat='0002',date='2026-11-02',h=7.5)=>[mat,date,'Présence',h,'Saisie fictive vérifiée'];
const call=(url,payload,role='rh_paie',method='POST')=>app.inject({method,url,payload,headers:tokens[role]?{authorization:'Bearer '+tokens[role]}:{}});
async function ok(url,payload,status=200,role){const r=await call(url,payload,role);A.equal(r.statusCode,status,r.body);return r.json();}
const apercu=f=>ok(root+'/apercu',f);
const confirmer=(f,p,extra={})=>call(root+'/confirmer',{...f,empreinte:p.empreinte,confirmer:true,remplacer:false,...extra});
test.before(async()=>{
 await require('./_base').preparerBases();app=construire({logger:false,limiteConnexion:1000});await app.ready();
 const hash=await require('../lib/mdp').hacher('Import-Fictif-2026');
 for(const role of ['rh_paie','super_admin','production','direction']){
  users[role]=(await pool.query('insert into noyau.utilisateurs(identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values($1,$1,$2,false) returning id',['import-fictif.'+role,hash])).rows[0].id;
  await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[users[role],role]);
  tokens[role]=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'import-fictif.'+role,mot_de_passe:'Import-Fictif-2026'}})).json().jeton;
 }
 id=(await pool.query("insert into rh.personnes(matricule,nom) values('0002','Fictif zéro') returning id")).rows[0].id;
 autre=(await pool.query("insert into rh.personnes(matricule,nom) values('2','Fictif deux') returning id")).rows[0].id;
});
test.after(async()=>{await app?.close();await pool.end();});
test('import Excel : droits sur aperçu, confirmation et modèle',async()=>{
 const f=fichier([ligne()]);for(const role of ['aucun','production','direction']){
  A.equal((await call(root+'/apercu',f,role)).statusCode,role==='aucun'?401:403);
  A.equal((await call('/api/paie/presences/modele.xlsx',undefined,role,'GET')).statusCode,role==='aucun'?401:403);
 }
 const r=await call('/api/paie/presences/modele.xlsx',undefined,'rh_paie','GET');A.equal(r.statusCode,200);A.ok(r.rawPayload.length>1000);A.equal(r.headers['cache-control'],'no-store');
});
test('import Excel : aperçu sans écriture, correspondance exacte, confirmation et réimport idempotent',async()=>{
 const f=fichier([ligne(),ligne('2')]),p=await apercu(f);A.deepEqual(p.erreurs,[]);A.equal(p.nouvelles,2);
 A.equal((await pool.query('select count(*)::int n from rh.presences')).rows[0].n,0);
 A.equal((await confirmer(f,p,{confirmer:false})).statusCode,400);
 let r=await confirmer(f,p);A.equal(r.statusCode,200,r.body);A.equal(r.json().enregistrees,2);
 const versions=JSON.stringify((await pool.query('select personne_id,version from rh.salaries order by personne_id')).rows);
 r=await confirmer(f,await apercu(f));A.equal(r.statusCode,200,r.body);A.equal(r.json().enregistrees,0);
 A.equal(JSON.stringify((await pool.query('select personne_id,version from rh.salaries order by personne_id')).rows),versions);
 A.equal((await pool.query('select count(*)::int n from rh.presences')).rows[0].n,2);
});
test('import Excel : remplacement manuel/atelier explicite, jours omis intacts et aperçu périmé',async()=>{
 await pool.query("update rh.presences set source='atelier',sources='[{\"id\":999}]' where personne_id=$1",[id]);
 const f=fichier([ligne('0002','2026-11-02',8),ligne('0002','2026-11-03',6)]),p=await apercu(f);A.equal(p.corrections,1);A.equal(p.lignes[0].avant.source,'atelier');
 A.equal((await confirmer(f,p)).statusCode,409);A.equal((await pool.query('select count(*)::int n from rh.presences')).rows[0].n,2);
 const r=await confirmer(f,p,{remplacer:true});A.equal(r.statusCode,200,r.body);
 A.equal((await pool.query('select heures::float8 h from rh.presences where personne_id=$1',[autre])).rows[0].h,7.5);
 A.equal((await confirmer(f,p,{remplacer:true})).statusCode,409);
 const p2=await apercu(f);await pool.query('update rh.salaries set version=version+1 where personne_id=$1',[id]);A.equal((await confirmer(f,p2,{remplacer:true})).statusCode,409);
});
test('import Excel : erreur tardive bloque toutes les lignes, inconnu/inactif et fichier modifié',async()=>{
 await pool.query('update rh.personnes set actif=false where id=$1',[autre]);
 const f=fichier([ligne('0002','2026-11-04'),ligne('2','2026-11-04'),ligne('INCONNU','2026-11-04')]),p=await apercu(f);
 A.equal(p.erreurs.length,2);A.deepEqual(p.erreurs.map(x=>x.ligne),[3,4]);A.equal((await confirmer(f,p)).statusCode,400);
 A.equal((await pool.query("select count(*)::int n from rh.presences where jour='2026-11-04'")).rows[0].n,0);
 await pool.query('update rh.personnes set actif=true where id=$1',[autre]);
 const f2=fichier([ligne('0002','2026-11-04')]),p2=await apercu(f2);A.equal((await confirmer(fichier([ligne('0002','2026-11-04',9)]),p2)).statusCode,409);
});
test('import Excel : bail autre compte non volé, bail personnel préservé, concurrence atomique',async()=>{
 await call(`/api/paie/salaries/${autre}/verrou`,{},'super_admin');
 const f=fichier([ligne('0002','2026-11-05'),ligne('2','2026-11-05')]),p=await apercu(f);
 A.equal((await confirmer(f,p)).statusCode,423);
 A.equal((await pool.query("select count(*)::int n from rh.presences where jour='2026-11-05'")).rows[0].n,0);
 A.equal((await pool.query("select utilisateur_id from noyau.verrous where entite='rh_salarie' and entite_id=$1",[String(autre)])).rows[0].utilisateur_id,users.super_admin);
 await call(`/api/paie/salaries/${autre}/verrou`,undefined,'super_admin','DELETE');
 await call(`/api/paie/salaries/${id}/verrou`,{});
 const rs=await Promise.all([confirmer(f,p),confirmer(f,p)]);A.deepEqual(rs.map(x=>x.statusCode).sort(),[200,409]);
 A.equal((await pool.query("select utilisateur_id from noyau.verrous where entite='rh_salarie' and entite_id=$1",[String(id)])).rows[0].utilisateur_id,users.rh_paie);
 A.equal((await pool.query('select count(*)::int n from rh.paie_variables')).rows[0].n,0);
 A.equal((await pool.query('select count(*)::int n from prod.pointages')).rows[0].n,0);
});
test('import Excel : historique confidentiel, audit discret et visibilité requise',async()=>{
 A.ok((await pool.query("select 1 from rh.historique_confidentiel where action='presences_excel_importees'")).rowCount);
 const audit=JSON.stringify((await pool.query("select avant,apres,details from noyau.audit where action='presences_excel_importees'")).rows);A.ok(!audit.includes('Saisie fictive'));A.ok(!audit.includes('0002'));
 await pool.query("delete from noyau.role_visibilites where role_id=(select id from noyau.roles where code='rh_paie') and visibilite='salaires'");
 A.equal((await call(root+'/apercu',fichier([ligne()]))).statusCode,403);
});
test('import Excel : rollback réel après écriture du premier salarié puis erreur du second',async()=>{
 // La recette précédente retire la visibilité : la rétablir avant de libérer son bail.
 await pool.query("insert into noyau.role_visibilites select id,'salaires' from noyau.roles where code='rh_paie' on conflict do nothing");
 const libere=await call(`/api/paie/salaries/${id}/verrou`,undefined,'rh_paie','DELETE');A.equal(libere.statusCode,200,libere.body);
 const f=fichier([ligne('0002','2026-11-08'),ligne('2','2026-11-08')]);
 const r=await call(root+'/apercu',f,'super_admin');A.equal(r.statusCode,200,r.body);const p=r.json();
 const avant=JSON.stringify((await pool.query('select personne_id,version from rh.salaries order by personne_id')).rows);
 await pool.query("create function rh.test_import_refus() returns trigger language plpgsql as $$ begin if new.jour='2026-11-08'::date and new.personne_id="+Number(autre)+" then raise exception using errcode='23514',message='Erreur tardive fictive'; end if;return new;end $$; create trigger test_import_refus before insert on rh.presences for each row execute function rh.test_import_refus()");
 try{
  const e=await call(root+'/confirmer',{...f,empreinte:p.empreinte,confirmer:true,remplacer:false},'super_admin');A.equal(e.statusCode,400,e.body);
  A.equal((await pool.query("select count(*)::int n from rh.presences where jour='2026-11-08'")).rows[0].n,0);
  A.equal(JSON.stringify((await pool.query('select personne_id,version from rh.salaries order by personne_id')).rows),avant);
 }finally{await pool.query('drop trigger test_import_refus on rh.presences;drop function rh.test_import_refus()');}
});
test('import Excel : version personne RH changée depuis aperçu, même matricule, refusée',async()=>{
 const f=fichier([ligne('0002','2026-11-09')]),r=await call(root+'/apercu',f,'super_admin');A.equal(r.statusCode,200,r.body);
 await pool.query("update rh.personnes set nom='Identité fictive corrigée',maj_le=maj_le+interval '1 second' where id=$1",[id]);
 const x=await call(root+'/confirmer',{...f,empreinte:r.json().empreinte,confirmer:true,remplacer:false},'super_admin');A.equal(x.statusCode,409,x.body);
});
