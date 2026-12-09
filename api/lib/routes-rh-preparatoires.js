'use strict';
const {pool,transaction}=require('./db'),M=require('./paie-moteur');
const e=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode,code:'preparatoire_invalide'});
const periode={type:'string',pattern:'^2026-(0[1-9]|1[0-2])$'};
const moteur='rh-preparatoire-v1';
module.exports=async function(app,H){
 const {exige,obj,version,motif,coherent,verrouiller,trace,preparer,lire,capte}=H;
 const params=obj({...H.params.properties,bulletin:{type:'integer',minimum:1}});
 const get=(url,fn,schema={params})=>app.get(url,{preHandler:exige('paie.bulletins','lire'),schema},(req,reply)=>fn(req,reply).catch(capte(reply)));
 app.get('/api/paie/salaries/:id/version-preparatoire',{preHandler:exige('paie.bulletins','creer'),schema:{params}},(req,reply)=>coherent(async c=>{
  const p=(await c.query('select coalesce(s.version,0) version from rh.personnes p left join rh.salaries s on s.personne_id=p.id where p.id=$1',[req.params.id])).rows[0];if(!p)throw e('Personne introuvable.',404);return p;
 }).catch(capte(reply)));
 app.post('/api/paie/salaries/:id/pont-atelier',{preHandler:exige('paie.salaries','modifier'),schema:{params,body:obj({version,motif,ouvrier_id:{anyOf:[{type:'integer',minimum:1},{type:'null'}]}},['version','motif','ouvrier_id'])}},(req,reply)=>transaction(async c=>{
  await verrouiller(c,req);const id=req.params.id;
  if((await c.query('select 1 from rh.ponts_atelier where personne_id=$1',[id])).rowCount)throw e('Pont déjà enregistré ; aucune réaffectation silencieuse.',409);
  const existants=(await c.query('select id from prod.ouvriers where personne_id=$1 order by id for update',[id])).rows;
  if(existants.length>1)throw e('Plusieurs ouvriers liés à cette personne : reprise manuelle requise.',409);
  let ouvrier=req.body.ouvrier_id;
  if(ouvrier){
    const o=(await c.query('select personne_id,actif from prod.ouvriers where id=$1 for update',[ouvrier])).rows[0];
    if(!o)throw e('Ouvrier introuvable.',404);
    if(!o.actif)throw e('Ouvrier inactif : réactivez-le dans Atelier avant de créer le pont RH.',409);
   if(o.personne_id&&String(o.personne_id)!==String(id)||existants.length&&String(existants[0].id)!==String(ouvrier))throw e('Ouvrier lié à une autre personne ou lien ambigu.',409);
   await c.query('update prod.ouvriers set personne_id=$2,maj_le=now() where id=$1',[ouvrier,id]);
  }else{
   if(existants.length)throw e('Un ouvrier existe déjà : indiquez explicitement son identifiant.',409);
   // Identifiant technique unique ; pas de rapprochement risqué par nom et pas d'identité confidentielle.
   ouvrier=(await c.query("insert into prod.ouvriers(nom,personne_id) values($1,$2) returning id",['RH #'+id,id])).rows[0].id;
  }
  await c.query('insert into rh.ponts_atelier(personne_id,ouvrier_id,motif,cree_par) values($1,$2,$3,$4)',[id,ouvrier,req.body.motif,req.utilisateur.id]);
  await trace(c,req,'pont_atelier_cree',null,{ouvrier_id:ouvrier,motif:req.body.motif});return lire(c,id);
 }).then(x=>reply.code(201).send(x)).catch(capte(reply)));

 app.post('/api/paie/salaries/:id/preparatoires/:periode',{preHandler:exige('paie.bulletins','creer'),schema:{params,body:obj({version,motif},['version','motif'])}},(req,reply)=>transaction(async c=>{
  await verrouiller(c,req);
  const x=await preparer(c,req.params.id,req.params.periode);
  if(!x.saisie||!x.contrat||!x.resultat)throw e('Contrat unique, variables enregistrées et calcul possible requis. '+x.controles.join(' '));
  const p=(await c.query('select id,matricule,nom,prenom from rh.personnes where id=$1',[req.params.id])).rows[0];
  const instantane={moteur,version_api:require('../package.json').version,salarie:p,contrat:x.contrat,variables:x.variables,note:x.note,regles:M.proposition2026(),resultat:{...x.resultat,blocages:x.controles},avertissement:'PRÉPARATOIRE — NON VALABLE POUR PAIEMENT OU DÉCLARATION'};
  const revision=(await c.query('select coalesce(max(revision),0)+1 n from rh.bulletins_preparatoires where personne_id=$1 and periode=$2',[req.params.id,req.params.periode+'-01'])).rows[0].n;
  const r=(await c.query('insert into rh.bulletins_preparatoires(personne_id,periode,revision,version_source,instantane,motif,cree_par) values($1,$2,$3,$4,$5,$6,$7) returning id,revision,statut,instantane,version_source,cree_le',[req.params.id,req.params.periode+'-01',revision,req.body.version,instantane,req.body.motif,req.utilisateur.id])).rows[0];
  await trace(c,req,'bulletin_preparatoire_fige',null,{id:r.id,periode:req.params.periode,revision});return {...r,version:req.body.version+1};
 }).then(x=>reply.code(201).send(x)).catch(capte(reply)));
 const charger=async(req)=>coherent(async c=>{
  const x=(await c.query('select id,revision,statut,instantane,version_source,motif,cree_le from rh.bulletins_preparatoires where id=$1 and personne_id=$2 and periode=$3',[req.params.bulletin,req.params.id,req.params.periode+'-01'])).rows[0];
  if(!x)throw e('Préparatoire introuvable.',404);return x;
 });
 get('/api/paie/salaries/:id/preparatoires/:periode',req=>coherent(async c=>(await c.query('select id,revision,statut,version_source,motif,cree_le from rh.bulletins_preparatoires where personne_id=$1 and periode=$2 order by revision desc',[req.params.id,req.params.periode+'-01'])).rows));
 get('/api/paie/salaries/:id/preparatoires/:periode/:bulletin',charger);
 get('/api/paie/salaries/:id/preparatoires/:periode/:bulletin.pdf',async(req,reply)=>{
  const x=await charger(req),octets=await require('./pdf-paie-preparatoire').generer(x);
  return reply.type('application/pdf').header('Content-Disposition',`attachment; filename="preparatoire-${req.params.periode}-${x.id}.pdf"`).send(Buffer.from(octets));
 });
 get('/api/paie/etat-preparatoire',req=>coherent(async c=>{
  const rows=(await c.query('select distinct on(personne_id) id,personne_id,revision,instantane from rh.bulletins_preparatoires where periode=$1 order by personne_id,revision desc',[req.query.periode+'-01'])).rows;
  const salaries=rows.map(x=>({id:x.id,personne_id:x.personne_id,revision:x.revision,salarie:x.instantane.salarie,resultat:x.instantane.resultat}));
  const totaux={};for(const cle of ['brut','net','cnss','fonds','irpp','css','avances','prets','charges','cout'])totaux[cle]=M.arrondi(salaries.reduce((s,x)=>s+x.resultat[cle],0));
  return {periode:req.query.periode,statut:'preparatoire',definitif_autorise:false,base:'Dernière révision figée par personne, sans recalcul ; personnes non préparées exclues.',salaries,totaux};
 }),{querystring:obj({periode},['periode'])});
};
