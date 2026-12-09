'use strict';
const test=require('node:test'),A=require('node:assert/strict'),fs=require('node:fs');
const {pool}=require('../lib/db'),D=require('../lib/droits'),mdp=require('../lib/mdp');
const {construire}=require('../server');
let app,id,poste,uid,ouvrier,bulletin;const tokens={};
const base=()=>`/api/paie/salaries/${id}`;
const call=(method,url,payload,role='rh_paie')=>app.inject({method,url,payload,headers:tokens[role]?{authorization:'Bearer '+tokens[role]}:{}});
async function ok(method,url,payload,status=200,role){const r=await call(method,url,payload,role);A.equal(r.statusCode,status,r.body);return r.json();}
async function version(){return (await ok('GET',base())).version;}
test.before(async()=>{
 await require('./_base').preparerBases();D._viderCache();app=construire({logger:false,limiteConnexion:1000});await app.ready();
 const hash=await mdp.hacher('Essai-Fictif-032');
 for(const role of ['rh_paie','production','direction','super_admin']){
  const u=(await pool.query('insert into noyau.utilisateurs(identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values($1,$1,$2,false) returning id',['prep-test.'+role,hash])).rows[0].id;if(role==='rh_paie')uid=u;
  await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[u,role]);
  tokens[role]=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'prep-test.'+role,mot_de_passe:'Essai-Fictif-032'}})).json().jeton;
 }
 id=(await pool.query("insert into rh.personnes(matricule,nom,prenom) values('FICTIF-032','Essai préparatoire','Sans identité réelle') returning id")).rows[0].id;
 poste=(await pool.query("insert into prod.postes(atelier_id,code,libelle,type) select id,'FICTIF032','Assemblage fictif','assemblage' from prod.ateliers where code='maille' returning id")).rows[0].id;
 ouvrier=(await pool.query("insert into prod.ouvriers(nom,poste,personne_id) values('Ouvrier fictif 032','Ancien poste',$1) returning id",[id])).rows[0].id;
});
test.after(async()=>{await app.close();await pool.end();});
test('pont RH explicite : droits, bail et version puis réutilisation sans doublon',async()=>{
 const url=base()+'/pont-atelier',body={version:0,ouvrier_id:Number(ouvrier),motif:'Liaison fictive contrôlée'};
 A.equal((await call('POST',url,body,'production')).statusCode,403);
 A.equal((await call('POST',url,body)).statusCode,423);
 await ok('POST',base()+'/verrou',{});
 const x=await ok('POST',url,body,201);A.equal(x.pont_atelier.ouvrier_id,ouvrier);
 A.equal((await call('POST',url,body)).statusCode,409);
 A.equal((await pool.query('select count(*)::int n from prod.ouvriers where personne_id=$1',[id])).rows[0].n,1);
});
test('pont daté : dates inclusives, futur, inactivité et aucun salaire dans atelier',async()=>{
 await ok('POST',base()+'/affectations',{version:await version(),poste_id:Number(poste),debut:'2026-11-05',fin:'2026-11-20',motif:'Poste daté fictif'},201);
 for(const [date,actif,posteAttendu] of [['2026-11-04',false,''],['2026-11-05',true,'Assemblage fictif'],['2026-11-20',true,'Assemblage fictif'],['2026-11-21',false,'']]){
  const x=(await pool.query('select * from prod.ouvriers_a_date($1) where id=$2',[date,ouvrier])).rows[0];A.equal(x.actif,actif,date);A.equal(x.poste,posteAttendu,date);A.equal(x.salaire,undefined);
 }
 await pool.query('update rh.personnes set actif=false where id=$1',[id]);
 A.equal((await pool.query("select actif from prod.ouvriers_a_date('2026-11-10') where id=$1",[ouvrier])).rows[0].actif,false);
 await pool.query('update rh.personnes set actif=true where id=$1',[id]);
 A.equal((await call('PATCH',`/api/prod/ouvriers/${ouvrier}`,{poste:'Contournement'},'super_admin')).statusCode,409);
 const atelier=await ok('GET','/api/prod/ouvriers',undefined,200,'production');A.ok(!JSON.stringify(atelier).includes('salaire'));A.ok(!JSON.stringify(atelier).includes('rib'));
 A.equal((await pool.query('select poste from prod.ouvriers where id=$1',[ouvrier])).rows[0].poste,'Ancien poste');
});
test('pont : refus personne tierce, ambiguïté historique et création sans rapprochement par nom',async()=>{
 const tiers=(await pool.query("insert into rh.personnes(matricule,nom) values('FICTIF-TIERS','Essai tiers') returning id")).rows[0].id;
 await ok('POST',`/api/paie/salaries/${tiers}/verrou`,{});
 A.equal((await call('POST',`/api/paie/salaries/${tiers}/pont-atelier`,{version:0,ouvrier_id:Number(ouvrier),motif:'Liaison interdite'})).statusCode,409);
 const x=await ok('POST',`/api/paie/salaries/${tiers}/pont-atelier`,{version:0,ouvrier_id:null,motif:'Création volontaire fictive'},201);A.ok(x.pont_atelier.ouvrier_id);A.notEqual(x.pont_atelier.ouvrier_id,ouvrier);
 const ambigu=(await pool.query("insert into rh.personnes(matricule,nom) values('FICTIF-AMB','Essai ambigu') returning id")).rows[0].id;
 for(const nom of ['Ambigu fictif A','Ambigu fictif B'])await pool.query('insert into prod.ouvriers(nom,personne_id) values($1,$2)',[nom,ambigu]);
 await ok('POST',`/api/paie/salaries/${ambigu}/verrou`,{});
 A.equal((await call('POST',`/api/paie/salaries/${ambigu}/pont-atelier`,{version:0,ouvrier_id:null,motif:'Ambiguïté à résoudre'})).statusCode,409);
});
test('pont : intégrité protégée en base contre changement de personne ou second ouvrier',async()=>{
 const tiers=(await pool.query("select id from rh.personnes where matricule='FICTIF-TIERS'")).rows[0].id;
 await A.rejects(pool.query('update prod.ouvriers set personne_id=$2 where id=$1',[ouvrier,tiers]),/pont|RH/i);
 await A.rejects(pool.query("insert into prod.ouvriers(nom,personne_id) values('Doublon pont fictif',$1)",[id]),/pont|RH/i);
});
test('pont : ouvrier inactif refusé sans mutation, réactivation Atelier puis liaison permises',async()=>{
 const p=(await pool.query("insert into rh.personnes(matricule,nom) values('FICTIF-INACTIF','Essai inactif') returning id")).rows[0].id;
 const o=(await pool.query("insert into prod.ouvriers(nom,actif) values('Ouvrier inactif fictif',false) returning id")).rows[0].id;
 const url=`/api/paie/salaries/${p}`;await ok('POST',url+'/verrou',{});
 const b={version:0,ouvrier_id:Number(o),motif:'Liaison fictive contrôlée'};
 const r=await call('POST',url+'/pont-atelier',b);A.equal(r.statusCode,409,r.body);A.match(r.json().message,/réactiv.*atelier/i);
 A.equal((await ok('GET',url)).version,0);A.equal((await ok('GET',url)).pont_atelier,null);
 A.equal((await pool.query('select personne_id from prod.ouvriers where id=$1',[o])).rows[0].personne_id,null);
 await ok('PATCH',`/api/prod/ouvriers/${o}`,{actif:true},200,'super_admin');
 A.equal((await ok('POST',url+'/pont-atelier',b,201)).pont_atelier.ouvrier_id,o);
});
test('préparatoire : absence de contrat ou de variables refuse la création, aucune écriture partielle',async()=>{
 const url=base()+'/preparatoires/2026-11';
 A.equal((await call('POST',url,{version:await version(),motif:'Essai sans contrat'})).statusCode,400);
 await ok('POST',base()+'/contrats',{version:await version(),type:'CDI',debut:'2026-01-01',fin:null,mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,motif:'Contrat fictif'},201);
 A.equal((await call('POST',url,{version:await version(),motif:'Essai sans variables'})).statusCode,400);
 A.equal((await pool.query('select count(*)::int n from rh.bulletins_preparatoires')).rows[0].n,0);
});
test('préparatoire figé : données exclusivement serveur, révisions immuables et sans CIN/RIB',async()=>{
 await ok('PUT',base()+'/variables/2026-11',{version:await version(),variables:{avances:10,prets:20},note:'Données fictives'});
 const v=await version(),url=base()+'/preparatoires/2026-11';
 A.equal((await call('POST',url,{version:v,motif:'Injection résultat',resultat:{net:9999}})).statusCode,400);
 const x=await ok('POST',url,{version:v,motif:'Premier état fictif'},201);bulletin=x.id;
 A.equal(x.revision,1);A.equal(x.statut,'preparatoire');A.equal(x.instantane.resultat.definitif_autorise,false);A.equal(x.instantane.regles.valide,false);A.equal(x.instantane.contrat.salaire,1500);A.equal(x.instantane.variables.avances,10);A.equal(x.instantane.salarie.dossier,undefined);
 A.equal((await call('POST',url,{version:v,motif:'Rejeu périmé'})).statusCode,409);
 await ok('PUT',base()+'/variables/2026-11',{version:await version(),variables:{avances:50},note:'Nouvelle saisie fictive'});
 const y=await ok('POST',url,{version:await version(),motif:'Deuxième état fictif'},201);A.equal(y.revision,2);
 const ancien=await ok('GET',base()+`/preparatoires/2026-11/${bulletin}`);A.equal(ancien.instantane.variables.avances,10);A.equal(ancien.instantane.resultat.net,x.instantane.resultat.net);
 A.equal((await ok('GET',url)).length,2);
 for(const sql of ['update rh.bulletins_preparatoires set motif=\'altéré\' where id=$1','delete from rh.bulletins_preparatoires where id=$1'])await A.rejects(pool.query(sql,[bulletin]),/immuable|ajout seul/i);
});
test('préparatoires concurrents : une même version ne peut produire deux révisions',async()=>{
 const v=await version(),url=base()+'/preparatoires/2026-11';
 const rs=await Promise.all([call('POST',url,{version:v,motif:'Concurrence fictive A'}),call('POST',url,{version:v,motif:'Concurrence fictive B'})]);
 A.deepEqual(rs.map(r=>r.statusCode).sort(),[201,409]);
 A.equal((await ok('GET',url)).length,3);
});
test('bulletins seuls : bail autorisé sans accès au dossier confidentiel',async()=>{
 await ok('DELETE',base()+'/verrou');
 await pool.query("delete from noyau.role_droits where role_id=(select id from noyau.roles where code='rh_paie') and fonction in ('paie.salaries','paie.elements')");
 await ok('POST',base()+'/verrou',{});
 A.equal((await call('GET',base())).statusCode,403);
 const etat=await ok('GET',base()+'/version-preparatoire');A.deepEqual(Object.keys(etat),['version']);A.equal(typeof etat.version,'number');
 A.equal((await call('POST',base()+'/preparatoires/2026-11',{version:0,motif:'Version ancienne'})).statusCode,409);
});
test('PDF et état : instantané, dernière révision seulement, droits distincts et audit discret',async()=>{
 const url=base()+`/preparatoires/2026-11/${bulletin}`;
 for(const role of ['production','direction','aucun'])for(const cible of [url,url+'.pdf',base()+'/preparatoires/2026-11','/api/paie/etat-preparatoire?periode=2026-11'])A.equal((await call('GET',cible,undefined,role)).statusCode,role==='aucun'?401:403,cible);
 const pdf=await call('GET',url+'.pdf');A.equal(pdf.statusCode,200,pdf.body);A.match(pdf.headers['content-type'],/application\/pdf/);A.equal(pdf.headers['cache-control'],'no-store');
 const doc=await require('pdf-lib').PDFDocument.load(pdf.rawPayload);A.ok(doc.getPageCount()>=1);A.match(doc.getTitle(),/PRÉPARATOIRE/);
 const etat=await ok('GET','/api/paie/etat-preparatoire?periode=2026-11');A.equal(etat.definitif_autorise,false);A.equal(etat.salaries.length,1);A.equal(etat.salaries[0].revision,3);A.equal(etat.totaux.brut,1500);A.equal(etat.totaux.avances,50);
 const audit=JSON.stringify((await pool.query("select avant,apres,details from noyau.audit where entite='rh_salarie'")).rows);A.ok(!audit.includes('1500'));A.ok(!audit.includes('Données fictives'));
 await pool.query("delete from noyau.role_visibilites where role_id=(select id from noyau.roles where code='rh_paie') and visibilite='salaires'");A.equal((await call('GET',url)).statusCode,403);A.equal((await call('GET',url+'.pdf')).statusCode,403);
});
test('migration 032 rejouable sans altération des instantanés',async()=>{
 const sql=fs.readFileSync(require('node:path').join(__dirname,'../migrations/032_rh_preparatoires.sql'),'utf8');await pool.query(sql);await pool.query(sql);
 A.equal((await pool.query('select count(*)::int n from rh.bulletins_preparatoires')).rows[0].n,3);
});
test('base : un instantané sans refus explicite du définitif est interdit',async()=>{
 await A.rejects(pool.query("insert into rh.bulletins_preparatoires(personne_id,periode,revision,version_source,instantane,motif,cree_par) values($1,'2026-12-01',1,0,'{}','Essai JSON incomplet',$2)",[id,uid]),e=>e.code==='23514');
});
