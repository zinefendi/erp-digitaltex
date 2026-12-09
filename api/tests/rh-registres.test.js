'use strict';
const test=require('node:test'),A=require('node:assert/strict'),fs=require('node:fs');
const {pool}=require('../lib/db'),D=require('../lib/droits'),{construire}=require('../server');
let app,id,ouvrier,of,pointage,demande,pret;const tokens={};
const base=()=>`/api/paie/salaries/${id}`;
const call=(method,url,payload,role='rh_paie')=>app.inject({method,url,payload,headers:tokens[role]?{authorization:'Bearer '+tokens[role]}:{}});
async function ok(method,url,payload,status=200,role){const r=await call(method,url,payload,role);A.equal(r.statusCode,status,r.body);return r.json();}
const registre=()=>ok('GET',base()+'/registres/2026-10');
async function ecrire(url,body={},status=201){return ok('POST',base()+url,{version:(await registre()).version,motif:'Essai exclusivement fictif',...body},status);}
test.before(async()=>{
 await require('./_base').preparerBases();D._viderCache();app=construire({logger:false,limiteConnexion:1000});await app.ready();
 const hash=await require('../lib/mdp').hacher('Registres-Fictifs-2026');
 for(const role of ['rh_paie','production','direction','super_admin']){
  const u=(await pool.query('insert into noyau.utilisateurs(identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values($1,$1,$2,false) returning id',['registre-fictif.'+role,hash])).rows[0].id;
  await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[u,role]);
  tokens[role]=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'registre-fictif.'+role,mot_de_passe:'Registres-Fictifs-2026'}})).json().jeton;
 }
 id=(await pool.query("insert into rh.personnes(matricule,nom) values('REG-FICTIF','Registres fictifs') returning id")).rows[0].id;
 ouvrier=(await pool.query("insert into prod.ouvriers(nom,personne_id) values('Ouvrier import fictif',$1) returning id",[id])).rows[0].id;
 const produit=(await pool.query("insert into pf.produits(reference,code_article,numero,annee,sexe) select 'P99926H',code,999,2026,'H' from pf.codes_article where code='P' returning id")).rows[0].id;
 of=(await pool.query("insert into prod.of(numero,produit_id) values('OF-FICTIF-REG',$1) returning id",[produit])).rows[0].id;
 pointage=(await pool.query("insert into prod.pointages(of_id,partie,ouvrier_id,debut,fin) values($1,1,$2,'2026-10-05 22:00Z','2026-10-06 02:00Z') returning id",[of,ouvrier])).rows[0].id;
});
test.after(async()=>{await app.close();await pool.end();});
test('registres : droits, visibilité, bail, version et présence manuelle',async()=>{
 for(const role of ['aucun','production','direction'])A.equal((await call('GET',base()+'/registres/2026-10',undefined,role)).statusCode,role==='aucun'?401:403);
 const b={version:0,motif:'Présence fictive',date:'2026-10-01',etat:'presence',heures:7.5};
 A.equal((await call('POST',base()+'/presences',b)).statusCode,423);await ok('POST',base()+'/verrou',{});
 await ok('POST',base()+'/presences',b,201);
 A.equal((await call('POST',base()+'/presences',b)).statusCode,409);
 A.equal((await call('POST',base()+'/presences',{...b,version:1,date:'2026-02-30'})).statusCode,400);
 const x=await registre();A.equal(x.presences[0].heures,7.5);A.equal(x.presences[0].source,'manuel');A.equal(x.dossier,undefined);
});
test('import : aperçu seul, confirmation obligatoire, découpage civil Tunis et réimport sans doublon',async()=>{
 await ecrire('/pont-atelier',{ouvrier_id:Number(ouvrier)});
 const url=base()+'/presences/2026-10/import-atelier';
 const avant=JSON.stringify((await pool.query('select * from prod.pointages order by id')).rows);
 const apercu=await ok('GET',url);A.equal(apercu.jours.length,2);A.deepEqual(apercu.jours.map(x=>[x.date,x.heures]),[['2026-10-05',1],['2026-10-06',3]]);
 A.equal((await registre()).presences.length,1);
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Sans confirmation',empreinte:apercu.empreinte,confirmer:false})).statusCode,400);
 await ecrire('/presences/2026-10/import-atelier',{confirmer:true,empreinte:apercu.empreinte});
 await ecrire('/presences/2026-10/import-atelier',{confirmer:true,empreinte:apercu.empreinte});
 A.equal((await registre()).presences.length,3);A.equal(JSON.stringify((await pool.query('select * from prod.pointages order by id')).rows),avant);
 const p=await ok('GET',url);await pool.query("update prod.pointages set fin='2026-10-06 03:00Z',version=version+1 where id=$1",[pointage]);
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Aperçu périmé',empreinte:p.empreinte,confirmer:true})).statusCode,409);
});
test('import : pointages ouverts, chevauchements et conflits manuels bloquants',async()=>{
 const url=base()+'/presences/2026-10/import-atelier';
 const autre=(await pool.query("insert into prod.pointages(of_id,partie,ouvrier_id,debut) values($1,1,$2,'2026-10-07 08:00Z') returning id",[of,ouvrier])).rows[0].id;
 A.ok((await ok('GET',url)).blocages.length);let p=await ok('GET',url);
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Import bloqué',empreinte:p.empreinte,confirmer:true})).statusCode,409);
 await pool.query("update prod.pointages set fin='2026-10-07 09:00Z' where id=$1",[autre]);
 const chev=(await pool.query("insert into prod.pointages(of_id,partie,ouvrier_id,debut,fin) values($1,1,$2,'2026-10-07 08:30Z','2026-10-07 10:00Z') returning id",[of,ouvrier])).rows[0].id;
 A.ok((await ok('GET',url)).blocages.some(x=>/chevauche/i.test(x)));
 await pool.query('update prod.pointages set annule=true where id=$1',[chev]);
 await ecrire('/presences',{date:'2026-10-07',etat:'presence',heures:8});
 A.ok((await ok('GET',url)).blocages.some(x=>/manuel/i.test(x)));
});
test('congés : zéro acquis implicite, crédits sourcés, demande explicite et validation sans découvert',async()=>{
 A.equal((await registre()).conges.solde,0);
 const x=await ecrire('/conges/demandes',{jours:[{date:'2026-10-12',quotite:1},{date:'2026-10-13',quotite:0.5}]});demande=x.id;
 A.equal((await call('POST',base()+`/conges/demandes/${demande}/decision`,{version:(await registre()).version,motif:'Solde insuffisant',decision:'valider'})).statusCode,409);
 await ecrire('/conges/credits',{date:'2026-10-01',jours:2,source:'Décision fictive documentée n° 1'});
 await ecrire(`/conges/demandes/${demande}/decision`,{decision:'valider'});
 let c=(await registre()).conges;A.equal(c.credites,2);A.equal(c.debites,1.5);A.equal(c.solde,0.5);
 A.equal((await call('POST',base()+`/conges/demandes/${demande}/decision`,{version:(await registre()).version,motif:'Rejeu de décision',decision:'valider'})).statusCode,409);
 const overlap=await ecrire('/conges/demandes',{jours:[{date:'2026-10-12',quotite:1}]});
 A.equal((await call('POST',base()+`/conges/demandes/${overlap.id}/decision`,{version:(await registre()).version,motif:'Chevauchement',decision:'valider'})).statusCode,409);
 await ecrire(`/conges/demandes/${demande}/decision`,{decision:'annuler'});A.equal((await registre()).conges.solde,2);
});
test('congés : droits de validation séparés, doublons et crédit futur non dépensable',async()=>{
 A.equal((await call('POST',base()+'/conges/demandes',{version:(await registre()).version,motif:'Jour dupliqué',jours:[{date:'2026-10-20',quotite:1},{date:'2026-10-20',quotite:1}]})).statusCode,400);
 await ecrire('/conges/credits',{date:'2026-12-01',jours:10,source:'Crédit futur fictif'});A.equal((await registre()).conges.credites,2);
 await pool.query("delete from noyau.role_droits where role_id=(select id from noyau.roles where code='rh_paie') and fonction='paie.elements' and action='valider'");
 const d=await ecrire('/conges/demandes',{jours:[{date:'2026-10-25',quotite:0.5}]});
 A.equal((await call('POST',base()+`/conges/demandes/${d.id}/decision`,{version:(await registre()).version,motif:'Validation interdite',decision:'valider'})).statusCode,403);
 A.equal((await call('POST',base()+'/conges/credits',{version:(await registre()).version,motif:'Crédit interdit',date:'2026-10-01',jours:1,source:'Source fictive'})).statusCode,403);
 await pool.query("insert into noyau.role_droits select id,'paie.elements','valider' from noyau.roles where code='rh_paie'");
});
test('échéanciers : capital exact, aucun débit implicite, application confirmée sans double retenue',async()=>{
 const b={nature:'pret',capital:100,echeances:[{periode:'2026-10',montant:33.333},{periode:'2026-11',montant:33.333},{periode:'2026-12',montant:33.334}]};
 A.equal((await call('POST',base()+'/financements',{version:(await registre()).version,motif:'Somme incorrecte',...b,capital:101})).statusCode,400);
 const x=await ecrire('/financements',b);pret=x.id;
 await ecrire('/financements',{nature:'avance',capital:20,echeances:[{periode:'2026-10',montant:20}]});
 A.equal((await pool.query('select count(*)::int n from rh.paie_variables where personne_id=$1',[id])).rows[0].n,0);
 await ecrire('/contrats',{type:'CDI',debut:'2026-01-01',mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208});
 await ok('PUT',base()+'/variables/2026-10',{version:(await registre()).version,variables:{avances:0,prets:0,hs75:2},note:'Note fictive'});
 const url=base()+'/retenues/2026-10',p=await ok('GET',url);A.equal(p.avances,20);A.equal(p.prets,33.333);
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Pas confirmé',empreinte:p.empreinte,confirmer:false})).statusCode,400);
 await ecrire('/retenues/2026-10',{empreinte:p.empreinte,confirmer:true});
 const premier=await ok('GET',base()+'/variables/2026-10');A.equal(premier.variables.prets,33.333);A.equal(premier.variables.avances,20);A.equal(premier.variables.hs75,2);
 const r=await ecrire('/retenues/2026-10',{empreinte:p.empreinte,confirmer:true});A.equal(r.deja_applique,true);
 A.equal((await ok('GET',base()+'/variables/2026-10')).variables.prets,33.333);
 A.equal((await pool.query('select count(*)::int n from rh.retenues_applications where personne_id=$1',[id])).rows[0].n,1);
 A.equal((await call('PUT',base()+'/variables/2026-10',{version:(await registre()).version,variables:{avances:0,prets:0},note:'Contournement'})).statusCode,409);
 A.equal((await call('POST',base()+'/financements',{version:(await registre()).version,motif:'Mois verrouillé',nature:'avance',capital:1,echeances:[{periode:'2026-10',montant:1}]})).statusCode,409);
 A.equal((await call('POST',base()+`/financements/${pret}/annuler`,{version:(await registre()).version,motif:'Prêt déjà appliqué'})).statusCode,409);
});
test('retenues : aperçu périmé, retenues manuelles et annulation avant application',async()=>{
 const url=base()+'/retenues/2026-11';const p=await ok('GET',url);
 const x=await ecrire('/financements',{nature:'avance',capital:5,echeances:[{periode:'2026-11',montant:5}]});
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Aperçu ancien',empreinte:p.empreinte,confirmer:true})).statusCode,409);
 await ecrire(`/financements/${x.id}/annuler`,{});
 await ok('PUT',base()+'/variables/2026-11',{version:(await registre()).version,variables:{prets:10},note:'Retenue manuelle fictive'});
 const y=await ok('GET',url);A.ok(y.blocages.length);
 A.equal((await call('POST',url,{version:(await registre()).version,motif:'Double retenue refusée',empreinte:y.empreinte,confirmer:true})).statusCode,409);
});
test('retenues concurrentes : une application unique, variables identiques et ancien préparatoire intact',async()=>{
 await ok('PUT',base()+'/variables/2026-12',{version:(await registre()).version,variables:{avances:0,prets:0},note:'Concurrence fictive'});
 const b=await ecrire('/preparatoires/2026-12',{});
 const p=await ok('GET',base()+'/retenues/2026-12'),v=(await registre()).version;
 const r=await Promise.all([call('POST',base()+'/retenues/2026-12',{version:v,motif:'Concurrence fictive A',confirmer:true,empreinte:p.empreinte}),call('POST',base()+'/retenues/2026-12',{version:v,motif:'Concurrence fictive B',confirmer:true,empreinte:p.empreinte})]);
 A.deepEqual(r.map(x=>x.statusCode).sort(),[201,409]);
 A.equal((await ok('GET',base()+'/variables/2026-12')).variables.prets,33.334);
 A.equal((await ok('GET',base()+`/preparatoires/2026-12/${b.id}`)).instantane.variables.prets,0);
 A.equal((await pool.query("select count(*)::int n from rh.retenues_applications where periode='2026-12-01'")).rows[0].n,1);
});
test('import corrigé : annulations atelier reflétées uniquement après confirmation sans toucher les jours manuels',async()=>{
 // Remplacer explicitement la saisie manuelle en conflit par un autre mois pour exercer un import complet.
 const p=(await pool.query("insert into prod.pointages(of_id,partie,ouvrier_id,debut,fin) values($1,1,$2,'2026-09-10 08:00Z','2026-09-10 12:00Z') returning id",[of,ouvrier])).rows[0].id;
 const url='/presences/2026-09/import-atelier';let a=await ok('GET',base()+url);
 await ecrire(url,{empreinte:a.empreinte,confirmer:true});
 A.equal((await ok('GET',base()+'/registres/2026-09')).presences[0].heures,4);
 await pool.query('update prod.pointages set annule=true,version=version+1 where id=$1',[p]);
 A.equal((await ok('GET',base()+'/registres/2026-09')).presences[0].heures,4);
 a=await ok('GET',base()+url);await ecrire(url,{empreinte:a.empreinte,confirmer:true});
 A.equal((await ok('GET',base()+'/registres/2026-09')).presences[0].heures,0);
 A.equal((await registre()).presences.find(x=>x.date==='2026-10-01').heures,7.5);
});
test('registres : immutabilité des crédits, échéances et applications, refus de suppression des présences et demandes',async()=>{
 for(const sql of ["update rh.conges_credits set jours=100 where personne_id=$1","delete from rh.retenues_applications where personne_id=$1","update rh.financement_echeances set montant=1 where financement_id in (select id from rh.financements where personne_id=$1)","delete from rh.presences where personne_id=$1","delete from rh.conges_demandes where personne_id=$1"]){
  await A.rejects(pool.query(sql,[id]),/ajout seul|suppression|immuable/i);
 }
 await A.rejects(pool.query("update rh.paie_variables set variables='{}' where personne_id=$1 and periode='2026-10-01'",[id]),/retenues|échéances/i);
});
test('registres : salaires retirés, audit discret, historique et rejeu migration',async()=>{
 const audit=JSON.stringify((await pool.query("select avant,apres,details from noyau.audit where entite='rh_salarie'")).rows);A.ok(!audit.includes('33.333'));A.ok(!audit.includes('Décision fictive'));
 A.ok((await pool.query("select 1 from rh.historique_confidentiel where personne_id=$1 and action='retenues_appliquees'",[id])).rowCount);
 await pool.query("delete from noyau.role_visibilites where role_id=(select id from noyau.roles where code='rh_paie') and visibilite='salaires'");
 for(const url of ['/registres/2026-10','/retenues/2026-10','/presences/2026-10/import-atelier'])A.equal((await call('GET',base()+url)).statusCode,403);
 const sql=fs.readFileSync(require('node:path').join(__dirname,'../migrations/032_rh_preparatoires.sql'),'utf8');await pool.query(sql);await pool.query(sql);
 A.equal((await pool.query('select count(*)::int n from rh.retenues_applications')).rows[0].n,2);
});
