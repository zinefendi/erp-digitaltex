'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../lib/db');
const { construire } = require('../server');
let app, jeton, lecteur, fid;
const req = (method, url, body, token = jeton) => app.inject({ method, url, payload: body, headers: token ? { authorization: 'Bearer ' + token } : {} });
const liste = async () => (await req('GET', '/api/registres/fournisseurs')).json();
const create = async b => { const r = await req('POST', '/api/registres/fournisseurs', b); assert.equal(r.statusCode,201,r.body); return r.json(); };
const bail = id => req('POST', `/api/fournisseurs/${id}/verrou`, {});
test.before(async () => {
  await require('./_base').preparerBases();
  app = construire({ logger:false, limiteConnexion:1000 }); await app.ready();
  for (const [nom,role] of [['fourn.admin','super_admin'],['fourn.lecture','infographie']]) {
    const h = await require('../lib/mdp').hacher('Fixture-Fournisseurs-2026');
    const u=(await pool.query('insert into noyau.utilisateurs(identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values($1,$1,$2,false) returning id',[nom,h])).rows[0];
    await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[u.id,role]);
    const t=(await req('POST','/api/auth/connexion',{identifiant:nom,mot_de_passe:'Fixture-Fournisseurs-2026'},null)).json().jeton;
    if(role==='super_admin')jeton=t;else lecteur=t;
  }
});
test.after(async()=>{await app.close();await pool.end();});
test('code serveur F001, contacts principal synchronisé, code client ignoré',async()=>{
  const r=await create({nom:'Fixture fournisseur',code:'USURPE',categorie:'Service',contacts:[{nom:'Alice',poste:'Ventes',telephone:'123',email:'alice@example.test'},{nom:'Bob',poste:'Direction',email:'bob@example.test'}]});
  fid=r.id;const f=(await liste()).find(x=>x.id===fid);
  assert.equal(f.code,'F001');assert.equal(f.contact,'Alice');assert.equal(f.telephone,'123');assert.equal(f.email,'alice@example.test');assert.equal(f.contacts.length,2);assert.equal(f.contacts[0].principal,true);
});
test('emails invalides et contacts dupliqués refusés sans création',async()=>{
  for(const contacts of [[{nom:'A',email:'pas-un-email'}],[{nom:' A ',email:'a@example.test'},{nom:'A',email:'A@EXAMPLE.TEST'}]]){
    const r=await req('POST','/api/registres/fournisseurs',{nom:'Invalide',categorie:'Service',contacts});assert.equal(r.statusCode,400,r.body);
  }
});
test('catégories triées, choix historiques exclus et alias normalisés',async()=>{
 const r=await req('GET','/api/fournisseurs/categories');assert.equal(r.statusCode,200,r.body);
 const l=r.json().filter(x=>x.actif).map(x=>x.libelle);assert.deepEqual(l,['Accessoires','Autre','Emballages','Fils','Machines et accessoires','Service','Sous-traitance','Teinturier','Tissus écru','Tissus finis']);
 for(const categorie of ['Services','TEINTURIER']){const x=await create({nom:'Alias '+categorie,categorie});const f=(await liste()).find(f=>f.id===x.id);assert.equal(f.categorie,categorie==='Services'?'Service':'Teinturier');}
 assert.equal((await req('POST','/api/registres/fournisseurs',{nom:'Historique interdit',categorie:'Tissus'})).statusCode,400);
});
test('bail requis, version obligatoire et édition legacy conserve contacts secondaires',async()=>{
 let f=(await liste()).find(x=>x.id===fid);
 assert.equal((await req('PUT',`/api/registres/fournisseurs/${fid}`,{...f,nom:'Sans bail'})).statusCode,423);
 assert.equal((await bail(fid)).statusCode,200);
 assert.equal((await req('PUT',`/api/registres/fournisseurs/${fid}`,{...f,version:0})).statusCode,409);
 const b={...f,contact:'Alice modifiée'};delete b.contacts;
 let r=await req('PUT',`/api/registres/fournisseurs/${fid}`,b);assert.equal(r.statusCode,200,r.body);
 f=(await liste()).find(x=>x.id===fid);assert.equal(f.contacts[0].nom,'Alice modifiée');assert.equal(f.contacts[1].nom,'Bob');assert.equal(f.code,'F001');
 await bail(fid);r=await req('PUT',`/api/registres/fournisseurs/${fid}`,{...f,code:'F777'});assert.equal(r.statusCode,400,r.body);
});
test('droits catégories, baux et suppression contrôlés côté serveur',async()=>{
 for(const [m,u,b] of [['POST','/api/fournisseurs/categories',{libelle:'Intrus'}],['POST',`/api/fournisseurs/${fid}/verrou`,{}],['DELETE',`/api/registres/fournisseurs/${fid}`,{version:1}]]){
   const r=await req(m,u,b,lecteur);assert.equal(r.statusCode,403,r.body);
 }
 assert.equal((await req('GET','/api/fournisseurs/categories',undefined,null)).statusCode,401);
});
test('catégorie création, renommage, conflit et désactivation si utilisée',async()=>{
 let r=await req('POST','/api/fournisseurs/categories',{libelle:'Transport'});assert.equal(r.statusCode,201,r.body);let c=r.json();
 assert.equal((await req('POST','/api/fournisseurs/categories',{libelle:' transport '})).statusCode,409);
 const f=await create({nom:'Transport fixture',categorie:'Transport'});
 assert.equal((await req('PUT',`/api/fournisseurs/categories/${c.id}`,{libelle:'Transporteurs',version:c.version})).statusCode,423);
 await req('POST',`/api/fournisseurs/categories/${c.id}/verrou`,{});
 r=await req('PUT',`/api/fournisseurs/categories/${c.id}`,{libelle:'Transporteurs',version:c.version});assert.equal(r.statusCode,200,r.body);c=r.json();
 assert.equal((await liste()).find(x=>x.id===f.id).categorie,'Transporteurs');
 r=await req('DELETE',`/api/fournisseurs/categories/${c.id}`,{version:c.version});assert.equal(r.statusCode,409,r.body);
 r=await req('PUT',`/api/fournisseurs/categories/${c.id}`,{libelle:'Transporteurs',actif:false,version:c.version});assert.equal(r.statusCode,200,r.body);
 assert.equal((await req('POST','/api/registres/fournisseurs',{nom:'Nouveau refusé',categorie:'Transporteurs'})).statusCode,400);
});
test('suppression jamais utilisé exige confirmation et réserve définitivement le code',async()=>{
 const n=await create({nom:'À supprimer',categorie:'Autre'});const f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 assert.equal((await req('DELETE',`/api/registres/fournisseurs/${n.id}`,{version:f.version})).statusCode,400);
 let r=await req('DELETE',`/api/registres/fournisseurs/${n.id}`,{version:f.version,confirmation:true});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().supprime,true);
 const suivant=await create({nom:'Après suppression',categorie:'Autre'});assert.notEqual((await liste()).find(x=>x.id===suivant.id).code,f.code);
});
test('créations concurrentes : codes uniques croissants et aucune réattribution',async()=>{
 const rs=await Promise.all(Array.from({length:12},(_,i)=>create({nom:'Concurrent '+i,categorie:'Autre'})));
 const all=await liste(),codes=rs.map(r=>all.find(x=>x.id===r.id).code);assert.equal(new Set(codes).size,12);assert.ok(codes.every(x=>/^F\d{3,}$/.test(x)));
 const n=codes.map(x=>+x.slice(1)).sort((a,b)=>a-b);assert.equal(n[11]-n[0],11);
});
test('usage article empêche suppression, désactivation explicite conserve historique et bloque nouvelles utilisations',async()=>{
 const n=await create({nom:'Fournisseur utilisé',categorie:'Autre'});let f=(await liste()).find(x=>x.id===n.id);
 let a=await req('POST','/api/registres/articles_mp',{designation:'Article fixture',unite:'pièce',fournisseur_id:n.id,fournisseur:f.nom});assert.equal(a.statusCode,201,a.body);
 await bail(n.id);
 let r=await req('DELETE',`/api/registres/fournisseurs/${n.id}`,{version:f.version,confirmation:true});assert.equal(r.statusCode,409,r.body);
 r=await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,nom:'Fournisseur renommé'});assert.equal(r.statusCode,200,r.body);
 f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 r=await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,actif:false});assert.equal(r.statusCode,200,r.body);
 r=await req('POST','/api/registres/articles_mp',{designation:'Interdit fixture',unite:'pièce',fournisseur_id:n.id});assert.equal(r.statusCode,400,r.body);
 const article=(await req('GET','/api/registres/articles_mp')).json().find(x=>x.id===a.json().id);assert.equal(article.fournisseur,'Fournisseur utilisé');assert.equal(article.fournisseur_id,n.id);
 assert.ok((await pool.query("select count(*)::int n from noyau.audit where entite='fournisseurs'")).rows[0].n>0);
});
test('réception liée, fournisseur inactif refusé en stock et en nouvelle facture, instantanés conservés',async()=>{
 const n=await create({nom:'Stock fixture',categorie:'Autre'});let f=(await liste()).find(x=>x.id===n.id);
 const a=await req('POST','/api/registres/articles_mp',{designation:'Fil fixture',unite:'pièce',famille:'Fil'});
 const b={fournisseur_id:n.id,fournisseur:'Texte client ignoré',lignes:[{article_id:a.json().id,qte:2,cout_unitaire:1}]};
 let r=await req('POST','/api/stocks/mp/receptions',b);assert.equal(r.statusCode,201,r.body);const rid=r.json().id;
 let rec=(await req('GET','/api/stocks/mp/receptions')).json().find(x=>x.id===rid);assert.equal(Number(rec.fournisseur_id),n.id);assert.equal(rec.fournisseur,'Stock fixture');
 await bail(n.id);assert.equal((await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,actif:false})).statusCode,200);
 r=await req('POST','/api/stocks/mp/receptions',b);assert.equal(r.statusCode,400,r.body);
 r=await req('POST','/api/compta/fournisseurs/factures',{fournisseur_id:n.id,reference:'FF-fixture',date:'2026-11-16',lignes:[{designation:'Essai',qte:1,pu_ht:1,tva:0}]});assert.equal(r.statusCode,400,r.body);
 rec=(await req('GET','/api/stocks/mp/receptions')).json().find(x=>x.id===rid);assert.equal(rec.fournisseur,'Stock fixture');
});
test('bail concurrent et expiré refusés sans écriture',async()=>{
 const n=await create({nom:'Bail fixture',categorie:'Autre'});const f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 const uid=(await pool.query("select id from noyau.utilisateurs where identifiant='fourn.lecture'")).rows[0].id;
 await pool.query("update noyau.verrous set utilisateur_id=$1 where entite='fournisseur' and entite_id=$2",[uid,String(n.id)]);
 assert.equal((await bail(n.id)).statusCode,423);
 assert.equal((await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,nom:'Interdit'})).statusCode,423);
 await pool.query("update noyau.verrous set expire_le=now()-interval '1 second' where entite='fournisseur' and entite_id=$1",[String(n.id)]);
 assert.equal((await req('PUT',`/api/registres/fournisseurs/${n.id}`,f)).statusCode,423);assert.equal((await bail(n.id)).statusCode,200);
});
test('nom historique inactif et homonymes refusés, identifiant exact accepté',async()=>{
 const n=await create({nom:'Ancien nom fixture',categorie:'Autre'});let f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,nom:'Nouveau nom fixture',actif:false});
 let r=await req('POST','/api/registres/articles_mp',{designation:'Ancien refusé',unite:'m',fournisseur:'Ancien nom fixture'});assert.equal(r.statusCode,400,r.body);
 const a=await create({nom:'Homonyme fixture',categorie:'Autre'});await create({nom:'Homonyme fixture',categorie:'Autre'});
 r=await req('POST','/api/registres/articles_mp',{designation:'Ambigu',unite:'m',fournisseur:'Homonyme fixture'});assert.equal(r.statusCode,400,r.body);
 r=await req('POST','/api/registres/articles_mp',{designation:'Exact',unite:'m',fournisseur_id:a.id});assert.equal(r.statusCode,201,r.body);
});
test('contact principal legacy invalide inchangé conservé sans bloquer une correction de catégorie',async()=>{
 const n=await create({nom:'Ancien email fixture',categorie:'Autre'});
 await pool.query("update registres.fiches set donnees=donnees || $2::jsonb where id=$1",[n.id,JSON.stringify({email:'historique brut',contact:'Ancien',contacts:[{nom:'Ancien',poste:'',telephone:'',email:'historique brut',principal:true}]})]);
 const f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 let r=await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,categorie:'Service'});assert.equal(r.statusCode,200,r.body);assert.equal((await liste()).find(x=>x.id===n.id).email,'historique brut');
 await bail(n.id);const nouveau=(await liste()).find(x=>x.id===n.id);nouveau.contacts[0].email='nouvel email invalide';r=await req('PUT',`/api/registres/fournisseurs/${n.id}`,nouveau);assert.equal(r.statusCode,400,r.body);
});
test('renommage catégorie respecte le bail fournisseur pris par un autre compte',async()=>{
 const cat=(await req('POST','/api/fournisseurs/categories',{libelle:'Catégorie verrou fixture'})).json();
 const n=await create({nom:'Catégorie bail fixture',categorie:cat.libelle});await bail(n.id);
 const uid=(await pool.query("select id from noyau.utilisateurs where identifiant='fourn.lecture'")).rows[0].id;
 await pool.query("update noyau.verrous set utilisateur_id=$1 where entite='fournisseur' and entite_id=$2",[uid,String(n.id)]);
 await req('POST',`/api/fournisseurs/categories/${cat.id}/verrou`,{});
 let r=await req('PUT',`/api/fournisseurs/categories/${cat.id}`,{libelle:'Renommage interdit fixture',version:cat.version});assert.equal(r.statusCode,423,r.body);
 assert.equal((await liste()).find(x=>x.id===n.id).categorie,cat.libelle);
});
test('ancien usage article reste bloquant après retrait de son fournisseur',async()=>{
 const n=await create({nom:'Usage permanent fixture',categorie:'Autre'});
 const a=await req('POST','/api/registres/articles_mp',{designation:'Article ancien usage',unite:'m',fournisseur_id:n.id});assert.equal(a.statusCode,201,a.body);
 const article=(await req('GET','/api/registres/articles_mp')).json().find(x=>x.id===a.json().id);
 const r=await req('PUT',`/api/registres/articles_mp/${article.id}`,{...article,fournisseur:'',fournisseur_id:null});assert.equal(r.statusCode,200,r.body);
 const f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 const del=await req('DELETE',`/api/registres/fournisseurs/${n.id}`,{version:f.version,confirmation:true});assert.equal(del.statusCode,409,del.body);
});
test('versions concurrentes : une seule écriture et conflit explicite pour les autres',async()=>{
 const n=await create({nom:'Version concurrence fixture',categorie:'Autre'}),f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 const rs=await Promise.all(Array.from({length:5},(_,i)=>req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,note:'Poste '+i})));
 assert.equal(rs.filter(r=>r.statusCode===200).length,1);assert.equal(rs.filter(r=>r.statusCode===409).length,4);
 assert.equal((await liste()).find(x=>x.id===n.id).version,f.version+1);
});
test('facture validée nom et MF figés, suppression interdite, règlement dette après désactivation autorisé',async()=>{
 const n=await create({nom:'Compta fixture',mf:'MF-FICTIF',categorie:'Autre'});
 let r=await req('POST','/api/compta/fournisseurs/factures',{fournisseur_id:n.id,reference:'COMPTA-FIXTURE',date:'2026-11-16',lignes:[{designation:'Article fictif',qte:1,pu_ht:10,tva:0}]});assert.equal(r.statusCode,201,r.body);const facture=r.json();
 r=await req('POST',`/api/compta/fournisseurs/factures/${facture.id}/valider`,{version:1});assert.equal(r.statusCode,200,r.body);
 const avant=(await pool.query('select fournisseur_nom,fournisseur_mf,lignes,net,statut from compta.factures_fournisseurs where id=$1',[facture.id])).rows[0];
 let f=(await liste()).find(x=>x.id===n.id);await bail(n.id);
 r=await req('PUT',`/api/registres/fournisseurs/${n.id}`,{...f,nom:'Compta renommé fixture',mf:'MF-FICTIF-2',actif:false});assert.equal(r.statusCode,200,r.body);
 assert.deepEqual((await pool.query('select fournisseur_nom,fournisseur_mf,lignes,net,statut from compta.factures_fournisseurs where id=$1',[facture.id])).rows[0],avant);
 f=(await liste()).find(x=>x.id===n.id);await bail(n.id);assert.equal((await req('DELETE',`/api/registres/fournisseurs/${n.id}`,{version:f.version,confirmation:true})).statusCode,409);
 r=await req('POST','/api/compta/fournisseurs/reglements',{fournisseur_id:n.id,date:'2026-11-16',mode:'Espèces',factures:[{facture_id:facture.id,montant:1}]});assert.equal(r.statusCode,201,r.body);
});
test('libellés spéciaux ne déclenchent pas de propriétés héritées ni erreurs serveur',async()=>{
 for(const libelle of ['constructor','toString','__proto__']){
  const c=await req('POST','/api/fournisseurs/categories',{libelle});assert.equal(c.statusCode,201,c.body);assert.equal(c.json().libelle,libelle);
  const f=await req('POST','/api/registres/fournisseurs',{nom:'Spécial '+libelle,categorie:libelle});assert.equal(f.statusCode,201,f.body);
 }
});
