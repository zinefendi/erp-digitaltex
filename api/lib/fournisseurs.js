'use strict';
const S = require('./securite');
const err=(code,message,statusCode=400)=>Object.assign(new Error(message),{code,statusCode});
const texte=(v,n=300)=>{if(typeof v!=='string')throw err('valeur_invalide','Une valeur texte est attendue.');if(v.length>n)throw err('valeur_invalide',`Texte trop long (${n} caractères maximum).`);return v.trim();};
const key=v=>v.trim().toLocaleLowerCase('fr');
const alias=v=>key(v)==='services'?'Service':key(v)==='teinturier'?'Teinturier':v;
const verrouCategories=c=>c.query('select pg_advisory_xact_lock(727033,1)');
async function fiche(c,id){const f=(await c.query("select * from registres.fiches where registre='fournisseurs' and id=$1 for update",[id])).rows[0];if(!f)throw err('introuvable','Fournisseur introuvable.',404);return f;}
async function exigerBail(c,entite,id,uid){
 const v=(await c.query('select utilisateur_id,expire_le>now() valide from noyau.verrous where entite=$1 and entite_id=$2 for update',[entite,String(id)])).rows[0];
 if(!v||!v.valide||v.utilisateur_id!==uid)throw err('verrouille','Prenez ou renouvelez le verrou de modification (30 minutes).',423);
}
function normaliser(b,avant={}){
 const d={...avant};
 for(const k of ['nom','adresse','ville','mf','conditions','note'])if(b[k]!==undefined)d[k]=texte(b[k]);
 if(!d.nom)throw err('incomplet','La raison sociale est obligatoire.');
 if(b.actif!==undefined&&typeof b.actif!=='boolean')throw err('valeur_invalide','État actif invalide.');
 if(avant.code!==undefined&&b.code!==undefined&&b.code!==avant.code)throw err('code_immuable','Le code fournisseur ne peut pas être modifié.');
 let contacts=b.contacts===undefined?structuredClone(avant.contacts||[]):b.contacts;
 if(!Array.isArray(contacts)||contacts.length>50)throw err('contacts_invalides','Indiquez au plus 50 contacts.');
 if(b.contacts===undefined&&['contact','telephone','email'].some(k=>b[k]!==undefined)){
  if(!contacts.length)contacts.push({nom:'',poste:'',telephone:'',email:'',principal:true});
  const p=contacts.find(x=>x.principal)||contacts[0];
  for(const [src,dst]of [['contact','nom'],['telephone','telephone'],['email','email']])if(b[src]!==undefined)p[dst]=b[src];
 }
 const seen=new Set();let principal=-1;
 contacts=contacts.map((x,i)=>{
  if(!x||typeof x!=='object'||Array.isArray(x))throw err('contacts_invalides','Contact invalide.');
  const z={};for(const k of ['nom','poste','telephone','email'])z[k]=texte(x[k]??'');
  const historiqueInchange=(avant.contacts||[]).some(a=>['nom','poste','telephone','email'].every(k=>(a[k]||'')===z[k]));
  if(z.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(z.email)&&!historiqueInchange)throw err('email_invalide',`Contact ${i+1} : e-mail invalide.`);
  const sig=[z.nom,z.poste,z.telephone,z.email].map(key).join('|');
  if(sig==='|||')throw err('contact_vide','Complétez ou retirez le contact vide.');
  if(seen.has(sig))throw err('contact_double','Ce contact figure plusieurs fois.');seen.add(sig);
  if(x.principal===true){if(principal!==-1)throw err('principal_double','Un seul contact principal est permis.');principal=i;}
  return z;
 });
 if(principal<0&&contacts.length)principal=0;
 contacts.forEach((x,i)=>x.principal=i===principal);
 d.contacts=contacts;const p=contacts[principal]||{};
 d.contact=p.nom||'';d.telephone=p.telephone||'';d.email=p.email||'';
 return d;
}
async function categorie(c,b,av,d){
 const valeur=b.categorie===undefined?(av.categorie||''):texte(b.categorie,100);
 if(!valeur){d.categorie='';delete d.categorie_id;return;}
 const cat=(await c.query('select * from registres.categories_fournisseurs where lower(btrim(libelle))=lower(btrim($1))',[alias(valeur)])).rows[0];
 if(!cat)throw err('categorie_invalide','Choisissez une catégorie existante ou ajoutez-la via « Catégories ».');
 if(!cat.actif&&String(av.categorie_id||'')!==String(cat.id))throw err('categorie_inactive','Cette catégorie est historique ou désactivée. Choisissez une catégorie active.');
 d.categorie=cat.libelle;d.categorie_id=Number(cat.id);
}
async function enregistrer(c,req,id){
 await verrouCategories(c);
 const av=id?await fiche(c,id):null;
 if(av){await exigerBail(c,'fournisseur',id,req.utilisateur.id);if(req.body.version!==av.version)throw err('conflit_version','Fournisseur modifié entre-temps. Rechargez.',409);}
 const d=normaliser(req.body,av?.donnees);await categorie(c,req.body,av?.donnees||{},d);
 if(!av){
  const n=(await c.query('update registres.fournisseurs_compteur set dernier=dernier+1 where id=1 returning dernier')).rows[0].dernier;
  d.code='F'+String(n).padStart(3,'0');
  const f=(await c.query("insert into registres.fiches(registre,donnees,cree_par,maj_par) values('fournisseurs',$1,$2,$2) returning id,version",[d,req.utilisateur.id])).rows[0];
  await S.auditer(c,req,'fiche_creee',{entite:'fournisseurs',entiteId:f.id,apres:d});return {id:Number(f.id),version:f.version,...d};
 }
 await c.query('update registres.fiches set donnees=$2,actif=$3,version=version+1,maj_le=now(),maj_par=$4 where id=$1',[id,d,req.body.actif??av.actif,req.utilisateur.id]);
 await S.auditer(c,req,req.body.actif===false&&av.actif?'fournisseur_desactive':'fiche_modifiee',{entite:'fournisseurs',entiteId:id,avant:{...av.donnees,actif:av.actif},apres:{...d,actif:req.body.actif??av.actif}});
 return {ok:true,id:Number(id),version:av.version+1,...d};
}
async function usages(c,id){
 const count=async(sql,p=[id])=>(await c.query(sql,p)).rows[0].n;
 return {
 factures:await count('select count(*)::int n from compta.factures_fournisseurs where fournisseur_id=$1'),
 reglements:await count('select count(*)::int n from compta.reglements_fournisseurs where fournisseur_id=$1'),
 retenues:await count("select count(*)::int n from compta.retenues where tiers_type='fournisseur' and tiers_id=$1",[String(id)]),
 receptions:await count(`select count(*)::int n from stocks.receptions_mp r where r.fournisseur_id=$1 or lower(btrim(r.fournisseur)) in (select nom from registres.fournisseurs_noms where fournisseur_id=$1)`),
 articles:await count(`select count(*)::int n from registres.fiches a where a.registre='articles_mp' and (a.donnees->>'fournisseur_id'=$1::text or lower(btrim(a.donnees->>'fournisseur')) in (select nom from registres.fournisseurs_noms where fournisseur_id=$1::bigint))`)
 ,historique_articles:await count(`select count(*)::int n from noyau.audit a cross join lateral (values(a.avant),(a.apres)) t(d)
 where a.entite='articles_mp' and (d->>'fournisseur_id'=$1::text or lower(btrim(d->>'fournisseur')) in (select nom from registres.fournisseurs_noms where fournisseur_id=$1::bigint))`)
 };
}
async function choisir(c,id,nom){
 await verrouCategories(c);
 if(id!==undefined&&id!==null&&id!==''){
  if(!Number.isSafeInteger(Number(id))||Number(id)<=0)throw err('fournisseur_invalide','Identifiant fournisseur invalide.');
  const f=await fiche(c,id);if(!f.actif)throw err('fournisseur_inactif','Ce fournisseur est désactivé.');return {id:Number(f.id),nom:f.donnees.nom};
 }
 if(!nom)return {id:null,nom:''};
 const texteNom=texte(nom,300);
 const fs=(await c.query("select id,donnees,actif from registres.fiches where registre='fournisseurs' and (lower(btrim(donnees->>'nom'))=lower(btrim($1)) or id in (select fournisseur_id from registres.fournisseurs_noms where nom=lower(btrim($1)))) order by id for update",[texteNom])).rows;
 if(fs.length>1)throw err('fournisseur_ambigu','Plusieurs fournisseurs portent ce nom : choisissez leur code.');
 if(fs.length===1){if(!fs[0].actif)throw err('fournisseur_inactif','Ce fournisseur est désactivé.');return {id:Number(fs[0].id),nom:fs[0].donnees.nom};}
 return {id:null,nom:texteNom};
}
module.exports={err,texte,alias,normaliser,verrouCategories,fiche,exigerBail,enregistrer,usages,choisir};
