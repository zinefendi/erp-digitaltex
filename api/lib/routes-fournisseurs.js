'use strict';
const {pool,transaction}=require('./db');
const S=require('./securite'),D=require('./droits'),V=require('./ventes'),F=require('./fournisseurs');
const droit='compta_fournisseurs.fournisseurs';
const capte=reply=>e=>{if(e.statusCode)return reply.code(e.statusCode).send({erreur:e.code,message:e.message});if(e.code==='23505')return reply.code(409).send({erreur:'doublon',message:'Ce libellé ou code est déjà utilisé.'});throw e;};
const obj={type:'object'},params={type:'object',required:['id'],properties:{id:{type:'integer',minimum:1}}};
module.exports=async function(app){
 const exige=a=>S.exigerConnexion({droit:[droit,a]});
 app.get('/api/fournisseurs/categories',{preHandler:exige('lire')},async()=> (await pool.query('select * from registres.categories_fournisseurs')).rows.map(x=>({...x,id:Number(x.id)})).sort((a,b)=>a.libelle.localeCompare(b.libelle,'fr')));
 for(const [base,entite,table]of [['/api/fournisseurs/categories','categorie_fournisseur','registres.categories_fournisseurs'],['/api/fournisseurs','fournisseur',null]]){
  const auth=async(req,reply)=>{await S.exigerConnexion()(req,reply);if(reply.sent)return;if(!D.peut(req.droits,droit,'modifier')&&!D.peut(req.droits,droit,'supprimer'))return reply.code(403).send({erreur:'interdit',message:'Vos droits ne permettent pas cette action.'});};
  app.post(base+'/:id/verrou',{preHandler:auth,schema:{params,body:obj}},(req,reply)=>transaction(async c=>{
   await F.verrouCategories(c);
   if(table){if(!(await c.query('select id from '+table+' where id=$1 for update',[req.params.id])).rowCount)throw F.err('introuvable','Catégorie introuvable.',404);}else await F.fiche(c,req.params.id);
   if(await V.prendreVerrou(c,entite,req.params.id,req.utilisateur,req.poste))throw F.err('verrouille','Fiche en cours de modification sur un autre compte.',423);
   return {ok:true,bail_minutes:30};
  }).catch(capte(reply)));
  app.delete(base+'/:id/verrou',{preHandler:auth,schema:{params}},async req=>{await V.libererVerrou(pool,entite,req.params.id,req.utilisateur.id);return {ok:true};});
 }
 app.post('/api/fournisseurs/categories',{preHandler:exige('creer'),schema:{body:obj}},(req,reply)=>transaction(async c=>{
  await F.verrouCategories(c);const libelle=F.alias(F.texte(req.body.libelle,100));
  if(!libelle||['tissu','tissus'].includes(libelle.toLowerCase()))throw F.err('categorie_invalide','Indiquez une catégorie précise, autre que Tissu/Tissus.');
  const x=(await c.query('insert into registres.categories_fournisseurs(libelle) values($1) returning *',[libelle])).rows[0];
  await S.auditer(c,req,'categorie_fournisseur_creee',{entite:'categorie_fournisseur',entiteId:x.id,apres:x});reply.code(201);return {...x,id:Number(x.id)};
 }).catch(capte(reply)));
 app.put('/api/fournisseurs/categories/:id',{preHandler:exige('modifier'),schema:{params,body:obj}},(req,reply)=>transaction(async c=>{
  await F.verrouCategories(c);const id=req.params.id;const av=(await c.query('select * from registres.categories_fournisseurs where id=$1 for update',[id])).rows[0];
  if(!av)throw F.err('introuvable','Catégorie introuvable.',404);await F.exigerBail(c,'categorie_fournisseur',id,req.utilisateur.id);
  if(req.body.version!==av.version)throw F.err('conflit_version','Catégorie modifiée entre-temps. Rechargez.',409);
  const libelle=F.alias(F.texte(req.body.libelle??av.libelle,100));
  if(av.historique||!libelle||['tissu','tissus'].includes(libelle.toLowerCase()))throw F.err('categorie_historique','Cette catégorie historique doit être reclassée fiche par fiche.');
  if(req.body.actif!==undefined&&typeof req.body.actif!=='boolean')throw F.err('valeur_invalide','État actif invalide.');
  const fs=(await c.query("select id,donnees from registres.fiches where registre='fournisseurs' and donnees->>'categorie_id'=$1 order by id for update",[String(id)])).rows;
  for(const f of fs) if(await V.verrouAutre(c,'fournisseur',f.id,req.utilisateur.id))throw F.err('verrouille','Un fournisseur de cette catégorie est en cours de modification. Réessayez plus tard.',423);
  const x=(await c.query('update registres.categories_fournisseurs set libelle=$2,actif=$3,version=version+1,maj_le=now() where id=$1 returning *',[id,libelle,req.body.actif??av.actif])).rows[0];
  for(const f of fs){const d={...f.donnees,categorie:libelle};await c.query('update registres.fiches set donnees=$2,version=version+1,maj_le=now(),maj_par=$3 where id=$1',[f.id,d,req.utilisateur.id]);await S.auditer(c,req,'categorie_fournisseur_repercutee',{entite:'fournisseurs',entiteId:f.id,avant:f.donnees,apres:d});}
  await S.auditer(c,req,'categorie_fournisseur_modifiee',{entite:'categorie_fournisseur',entiteId:id,avant:av,apres:x});return {...x,id:Number(x.id)};
 }).catch(capte(reply)));
 app.delete('/api/fournisseurs/categories/:id',{preHandler:exige('supprimer'),schema:{params,body:obj}},(req,reply)=>transaction(async c=>{
  await F.verrouCategories(c);const id=req.params.id,av=(await c.query('select * from registres.categories_fournisseurs where id=$1 for update',[id])).rows[0];
  if(!av)throw F.err('introuvable','Catégorie introuvable.',404);await F.exigerBail(c,'categorie_fournisseur',id,req.utilisateur.id);
  if(av.version!==req.body.version)throw F.err('conflit_version','Catégorie modifiée entre-temps.',409);
  if(av.historique||(await c.query("select 1 from registres.fiches where registre='fournisseurs' and donnees->>'categorie_id'=$1 limit 1",[String(id)])).rowCount)throw F.err('categorie_utilisee','Catégorie utilisée : désactivez-la pour la retirer des nouveaux choix.',409);
  await c.query('delete from registres.categories_fournisseurs where id=$1',[id]);await S.auditer(c,req,'categorie_fournisseur_supprimee',{entite:'categorie_fournisseur',entiteId:id,avant:av});return {ok:true};
 }).catch(capte(reply)));
 app.get('/api/fournisseurs/:id/usages',{preHandler:exige('lire'),schema:{params}},(req,reply)=>transaction(async c=>{await F.verrouCategories(c);await F.fiche(c,req.params.id);const usages=await F.usages(c,req.params.id);return {utilise:Object.values(usages).some(Boolean),usages};}).catch(capte(reply)));
 app.delete('/api/registres/fournisseurs/:id',{preHandler:exige('supprimer'),schema:{params,body:obj}},(req,reply)=>transaction(async c=>{
  await F.verrouCategories(c);const id=req.params.id,av=await F.fiche(c,id);await F.exigerBail(c,'fournisseur',id,req.utilisateur.id);
  if(av.version!==req.body.version)throw F.err('conflit_version','Fournisseur modifié entre-temps.',409);
  if(req.body.confirmation!==true)throw F.err('confirmation_requise','Confirmez la suppression définitive.');
  const usages=await F.usages(c,id);if(Object.values(usages).some(Boolean))throw F.err('fournisseur_utilise','Ce fournisseur a été utilisé : désactivez-le explicitement. Son historique est conservé.',409);
  await c.query('delete from registres.fiches where id=$1',[id]);await S.auditer(c,req,'fournisseur_supprime',{entite:'fournisseurs',entiteId:id,avant:av.donnees});return {ok:true,supprime:true};
 }).catch(capte(reply)));
};
