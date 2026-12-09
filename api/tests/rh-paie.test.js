'use strict';
const test=require('node:test'),A=require('node:assert/strict');
const {pool}=require('../lib/db'),D=require('../lib/droits'),mdp=require('../lib/mdp');
const {construire}=require('../server');
let app,id,poste,version=0,contratId,affectationId;const tokens={};
const call=(method,url,payload,role='rh_paie')=>app.inject({method,url,payload,headers:tokens[role]?{authorization:'Bearer '+tokens[role]}:{}});
const base=()=>`/api/paie/salaries/${id}`;
const contrat=()=>({version,type:'CDI',debut:'2026-01-01',fin:null,mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,justification:'',convention:'À valider',categorie:'',echelon:'',motif:'Embauche fictive pour test'});
async function ok(method,url,payload,status=200,role='rh_paie'){const r=await call(method,url,payload,role);A.equal(r.statusCode,status,r.body);return r.json();}
test.before(async()=>{
 await require('./_base').preparerBases();D._viderCache();app=construire({logger:false,limiteConnexion:1000});await app.ready();
 const hash=await mdp.hacher('Essai-Rh-Paie-2026');
 for(const role of ['rh_paie','production','commercial','direction','super_admin']){
  const uid=(await pool.query('insert into noyau.utilisateurs (identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values ($1,$1,$2,false) returning id',['rh-test.'+role,hash])).rows[0].id;
  await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[uid,role]);
  tokens[role]=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'rh-test.'+role,mot_de_passe:'Essai-Rh-Paie-2026'}})).json().jeton;
 }
 id=(await pool.query("insert into rh.personnes(matricule,nom,prenom) values ('RH-TEST','Salarié fictif','Test') returning id")).rows[0].id;
 poste=(await pool.query("insert into prod.postes(atelier_id,code,libelle,type) select id,'RH-POSTE','Poste fictif','assemblage' from prod.ateliers where code='maille' returning id")).rows[0].id;
});
test.after(async()=>{await app.close();await pool.end();});
test('listes RH et paie : matricule numérique croissant, avant nom et statut',async()=>{
 const matricules=['100','12','2','1','99999999999999999999'];
 for(const [i,m] of matricules.entries())await pool.query('insert into rh.personnes(matricule,nom,actif) values($1,$2,$3)',[m,['A','B','C','Z','D'][i]+' fictif',m!=='1']);
 const attendu=['1','2','12','100','99999999999999999999'];
 for(const url of ['/api/rh/personnes','/api/paie/salaries']){
  const rows=await ok('GET',url,undefined,200,'super_admin');
  A.deepEqual(rows.filter(p=>matricules.includes(p.matricule)).map(p=>p.matricule),attendu,url);
 }
 const prep=await ok('GET','/api/paie/preparation?periode=2026-11',undefined,200,'super_admin');
 A.deepEqual(prep.salaries.filter(p=>matricules.includes(p.matricule)).map(p=>p.matricule),attendu.slice(1));
});
test('RH confidentiel : session et droits salaires obligatoires, listes atelier inchangées',async()=>{
 A.equal((await call('GET','/api/paie/salaries',undefined,'aucun')).statusCode,401);
 for(const role of ['production','commercial','direction'])for(const url of ['/api/paie/salaries',base(),'/api/paie/preparation?periode=2026-11'])A.equal((await call('GET',url,undefined,role)).statusCode,403);
 const x=await ok('GET',base());A.equal(x.version,0);A.equal(x.dossier,null);
});
test('dossier salarié : bail requis, version obligatoire, confidentialité et conflit',async()=>{
 const dossier={cin:'TEST-CIN',cnss:'TEST-CNSS',rib:'TEST-RIB',adresse:'Adresse fictive',telephone:'',naissance:'1990-02-01',situation_familiale:'celibataire',chef_famille:false,enfants:0};
 A.equal((await call('PUT',base()+'/dossier',{version,dossier})).statusCode,423);
 await ok('POST',base()+'/verrou',{});
 const x=await ok('PUT',base()+'/dossier',{version,dossier});version=x.version;A.equal(x.dossier.cin,'TEST-CIN');
 A.equal((await call('PUT',base()+'/dossier',{version:0,dossier})).statusCode,409);
 A.equal((await call('PUT',base()+'/dossier',{dossier})).statusCode,400);
 A.equal((await call('POST',base()+'/verrou',{},'super_admin')).statusCode,423);
 const people=await ok('GET','/api/rh/personnes',undefined,200,'production');A.ok(!JSON.stringify(people).includes('TEST-CIN'));
 const audit=(await pool.query("select avant,apres,details from noyau.audit where entite='rh_salarie'")).rows;
 A.ok(audit.length);A.ok(!JSON.stringify(audit).includes('TEST-CIN'));A.ok(!JSON.stringify(audit).includes('TEST-RIB'));
});
test('contrat daté : enregistrement, refus chevauchement et dates impossibles',async()=>{
 const x=await ok('POST',base()+'/contrats',contrat(),201);version=x.version;contratId=x.contrats[0].id;A.equal(+x.contrats[0].salaire,1500);A.equal(x.contrats[0].debut,'2026-01-01');
 A.equal((await call('POST',base()+'/contrats',contrat())).statusCode,409);
 const b=contrat();b.debut='2026-02-30';A.equal((await call('POST',base()+'/contrats',b)).statusCode,400);
 b.debut='2027-01-01';b.regime=40;b.diviseur_hs=208;A.equal((await call('POST',base()+'/contrats',b)).statusCode,400);
});
test('affectations : poste actif, historique daté et refus chevauchement',async()=>{
 const b={version,poste_id:Number(poste),debut:'2026-01-01',fin:null,motif:'Affectation fictive'};
 const x=await ok('POST',base()+'/affectations',b,201);version=x.version;affectationId=x.affectations[0].id;
 b.version=version;A.equal((await call('POST',base()+'/affectations',b)).statusCode,409);
 await pool.query('update prod.postes set actif=false where id=$1',[poste]);b.debut='2027-01-01';A.equal((await call('POST',base()+'/affectations',b)).statusCode,400);
 await pool.query('update prod.postes set actif=true where id=$1',[poste]);
});
test('préparation mensuelle : variables persistées, simulation sans validation ni salaire dans audit',async()=>{
 const variables={absence_jours:1,conge_jours:2,hs75:10,avances:50,prets:0,rubriques:[{libelle:'Prime test',montant:80,nature:false,cotisable:true,imposable:true}]};
 let x=await ok('PUT',base()+'/variables/2026-11',{version,variables,note:'Saisie fictive à contrôler'});version=x.version;
 x=await ok('GET',base()+'/variables/2026-11');A.equal(x.variables.hs75,10);A.equal(x.note,'Saisie fictive à contrôler');
 const sim=await ok('POST',base()+'/simuler/2026-11',{});A.equal(sim.simulation,true);A.equal(sim.definitif_autorise,false);A.equal(sim.avances,50);A.ok(sim.hs>0);A.ok(sim.blocages.length);
 const prep=await ok('GET','/api/paie/preparation?periode=2026-11');const row=prep.salaries.find(s=>s.id===Number(id));A.equal(row.saisie,true);A.equal(row.controles.length,sim.blocages.length);
 const audit=(await pool.query("select avant,apres,details from noyau.audit where entite='rh_salarie'")).rows;A.ok(!JSON.stringify(audit).includes('1500'));A.ok(!JSON.stringify(audit).includes('Prime test'));
});
test('variables : erreurs refusées, conservation de la dernière version',async()=>{
 for(const variables of [{hs75:-1},{hs75:800},{conge_jours:26,absence_jours:26},{rubriques:[{libelle:'Prime',montant:2}]},{deductions_annuelles:300}])A.equal((await call('PUT',base()+'/variables/2026-11',{version,variables,note:''})).statusCode,400);
 A.equal((await ok('GET',base()+'/variables/2026-11')).variables.hs75,10);
 A.equal((await call('POST',base()+'/simuler/2026-11',{regles:{valide:true}})).statusCode,400);
});
test('préparation : simulation et sauvegarde refusent les mêmes cumuls incohérents',async()=>{
 const b={periode:'2026-11',contrat:{mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,debut:'2026-01-01'},variables:{absence_jours:20,conge_jours:20}};
 A.equal((await call('POST','/api/paie/simuler',b)).statusCode,400);
 b.variables={heures_normales:500,hs75:300};A.equal((await call('POST','/api/paie/simuler',b)).statusCode,400);
});
test('contrat : raccourcissement effaçant la couverture d’un mois saisi refusé',async()=>{
 A.equal((await call('POST',base()+`/contrats/${contratId}/cloturer`,{version,fin:'2026-10-31',motif:'Clôture rétroactive fictive'})).statusCode,409);
});
test('historique : clôture puis contrat et poste suivants, conflits conservés',async()=>{
 let x=await ok('POST',base()+`/contrats/${contratId}/cloturer`,{version,fin:'2026-11-30',motif:'Évolution fictive'});version=x.version;
 const b=contrat();b.debut='2026-12-01';b.salaire=1600;x=await ok('POST',base()+'/contrats',b,201);version=x.version;A.equal(x.contrats.length,2);
 x=await ok('POST',base()+`/affectations/${affectationId}/cloturer`,{version,fin:'2026-11-30',motif:'Fin affectation fictive'});version=x.version;
 A.equal((await call('POST',base()+`/contrats/${contratId}/cloturer`,{version:0,fin:'2026-10-31',motif:'Ancienne fiche'})).statusCode,409);
 await ok('DELETE',base()+'/verrou');await ok('POST',base()+'/verrou',{},200,'super_admin');
});
test('préparation séparée : droits éléments seuls, aucun dossier identité renvoyé',async()=>{
 await pool.query("delete from noyau.role_droits where role_id=(select id from noyau.roles where code='rh_paie') and fonction='paie.salaries'");
 A.equal((await call('GET',base())).statusCode,403);
 await ok('DELETE',base()+'/verrou',undefined,200,'super_admin');await ok('POST',base()+'/verrou',{});
 const x=await ok('GET',base()+'/variables/2026-11');
 const y=await ok('PUT',base()+'/variables/2026-11',{version:x.version,variables:x.variables,note:'Contrôle des droits séparés'});
 A.equal(y.dossier,undefined);A.equal(y.contrats,undefined);A.ok(!JSON.stringify(y).includes('TEST-CIN'));
});
test('visibilité salaire : retrait indépendant des droits fonctionnels',async()=>{
 await pool.query("delete from noyau.role_visibilites where role_id=(select id from noyau.roles where code='rh_paie') and visibilite='salaires'");
 A.equal((await call('GET',base())).statusCode,403);A.equal((await call('GET','/api/paie/salaries')).statusCode,403);
});
