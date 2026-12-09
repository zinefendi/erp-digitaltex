'use strict';
const {transaction}=require('./db'),R=require('./rh-registres'),M=require('./paie-moteur');
module.exports=async function(app,H){
 const {obj,version,motif,params,exige,coherent,verrouiller,trace,capte,preparer,jour}=H;
 const date={type:'string',format:'date'},montant={type:'number',exclusiveMinimum:0,maximum:1e9},periode=params.properties.periode;
 const base='/api/paie/salaries/:id';
 const get=(url,fn)=>app.get(base+url,{preHandler:exige('paie.elements','lire'),schema:{params}},(req,reply)=>coherent(c=>fn(c,req)).catch(capte(reply)));
 const post=(url,properties,required,fn,action='modifier')=>app.post(base+url,{preHandler:exige('paie.elements',action),schema:{params,body:obj({version,motif,...properties},['version','motif',...required])}},(req,reply)=>transaction(async c=>{
  await verrouiller(c,req);const x=await fn(c,req);return {...x,version:(await c.query('select version from rh.salaries where personne_id=$1',[req.params.id])).rows[0].version};
 }).then(x=>reply.code(201).send(x)).catch(capte(reply)));
 get('/registres/:periode',async(c,req)=>{
  const p=(await c.query('select p.id,coalesce(s.version,0) version from rh.personnes p left join rh.salaries s on s.personne_id=p.id where p.id=$1',[req.params.id])).rows[0];if(!p)throw R.erreur('Personne introuvable.',404);
  return {...p,presences:await R.presences(c,p.id,req.params.periode),conges:await R.conges(c,p.id,R.finM(req.params.periode)),financements:await R.financements(c,p.id),retenues:await R.retenues(c,p.id,req.params.periode)};
 });
 post('/presences',{date,etat:{type:'string',enum:['presence','absence','repos']},heures:{type:'number',minimum:0,maximum:24}},['date','etat','heures'],async(c,req)=>{
  const b=req.body;jour(b.date);if(!b.date.startsWith('2026-'))throw R.erreur('Registre limité à 2026.');if(b.etat!=='presence'&&b.heures!==0)throw R.erreur('Heures nulles requises hors présence.');
  const avant=(await c.query('select * from rh.presences where personne_id=$1 and jour=$2',[req.params.id,b.date])).rows[0];
  await c.query("insert into rh.presences(personne_id,jour,etat,heures,source,motif,maj_par) values($1,$2,$3,$4,'manuel',$5,$6) on conflict(personne_id,jour) do update set etat=excluded.etat,heures=excluded.heures,source='manuel',sources='[]',motif=excluded.motif,maj_par=excluded.maj_par,maj_le=now()",[req.params.id,b.date,b.etat,b.heures,b.motif,req.utilisateur.id]);
  await trace(c,req,'presence_saisie',avant,b);return {enregistre:true};
 });
 get('/presences/:periode/import-atelier',(c,req)=>R.importAtelier(c,req.params.id,req.params.periode));
 const confirmation={confirmer:{const:true,type:'boolean'},empreinte:{type:'string',pattern:'^[a-f0-9]{64}$'}};
 post('/presences/:periode/import-atelier',confirmation,['confirmer','empreinte'],async(c,req)=>{
  const x=await R.importAtelier(c,req.params.id,req.params.periode,true);if(x.empreinte!==req.body.empreinte)throw R.erreur('Pointages modifiés depuis l’aperçu. Rechargez.',409);if(x.blocages.length)throw R.erreur(x.blocages.join(' '),409);
  const avant=await R.presences(c,req.params.id,req.params.periode);
  for(const j of x.jours)await c.query("insert into rh.presences(personne_id,jour,etat,heures,source,sources,motif,maj_par) values($1,$2,'presence',$3,'atelier',$4,$5,$6) on conflict(personne_id,jour) do update set heures=excluded.heures,sources=excluded.sources,motif=excluded.motif,maj_par=excluded.maj_par,maj_le=now()",[req.params.id,j.date,j.heures,JSON.stringify(j.sources),req.body.motif,req.utilisateur.id]);
  await trace(c,req,'presences_importees',{presences:avant},x);return {enregistre:true,jours:x.jours.length};
 });
 post('/conges/credits',{date,jours:{type:'number',exclusiveMinimum:0,maximum:366},source:{type:'string',minLength:3,maxLength:300}},['date','jours','source'],async(c,req)=>{
  const b=req.body;jour(b.date);if(!b.source.trim()||!b.date.startsWith('2026-'))throw R.erreur('Source et date 2026 requises.');
  const x=(await c.query('insert into rh.conges_credits(personne_id,date_effet,jours,source,motif,cree_par) values($1,$2,$3,$4,$5,$6) returning id',[req.params.id,b.date,b.jours,b.source,b.motif,req.utilisateur.id])).rows[0];await trace(c,req,'conge_credite',null,{...b,id:x.id});return x;
 },'valider');
 post('/conges/demandes',{jours:{type:'array',minItems:1,maxItems:366,items:obj({date,quotite:{type:'number',enum:[0.5,1]}},['date','quotite'])}},['jours'],async(c,req)=>{
  const b=req.body;const dates=new Set();for(const j of b.jours){jour(j.date);if(!j.date.startsWith('2026-')||dates.has(j.date))throw R.erreur('Dates distinctes de 2026 requises.');dates.add(j.date);}
  const x=(await c.query('insert into rh.conges_demandes(personne_id,motif,cree_par) values($1,$2,$3) returning id',[req.params.id,b.motif,req.utilisateur.id])).rows[0];
  for(const j of b.jours)await c.query('insert into rh.conges_jours(demande_id,jour,quotite) values($1,$2,$3)',[x.id,j.date,j.quotite]);await trace(c,req,'conge_demande',null,{...b,id:x.id});return x;
 });
 post('/conges/demandes/:ligne/decision',{decision:{type:'string',enum:['valider','refuser','annuler']}},['decision'],async(c,req)=>{
  const d=(await c.query('select * from rh.conges_demandes where id=$1 and personne_id=$2 for update',[req.params.ligne,req.params.id])).rows[0];if(!d)throw R.erreur('Demande introuvable.',404);
  const decision=req.body.decision;if(decision==='annuler'?!['demandee','validee'].includes(d.statut):d.statut!=='demandee')throw R.erreur('Transition de demande impossible.',409);
  if(decision==='valider'){
   const jours=(await c.query("select to_char(jour,'YYYY-MM-DD') date,quotite::float8 from rh.conges_jours where demande_id=$1 order by jour",[d.id])).rows;
   if((await c.query("select 1 from rh.conges_jours j join rh.conges_demandes d on d.id=j.demande_id where d.personne_id=$1 and d.statut='validee' and j.jour in (select jour from rh.conges_jours where demande_id=$2) limit 1",[req.params.id,d.id])).rowCount)throw R.erreur('Chevauchement avec un congé validé.',409);
   const solde=await R.conges(c,req.params.id,jours[0].date),total=jours.reduce((s,j)=>s+j.quotite,0);if(solde.solde<total)throw R.erreur('Solde crédité disponible insuffisant au début du congé.',409);
  }
  const statut={valider:'validee',refuser:'refusee',annuler:'annulee'}[decision];await c.query('update rh.conges_demandes set statut=$2 where id=$1',[d.id,statut]);await trace(c,req,'conge_'+decision,d,{statut,motif:req.body.motif});return {id:d.id,statut};
 },'valider');
 post('/financements',{nature:{type:'string',enum:['avance','pret']},capital:montant,echeances:{type:'array',minItems:1,maxItems:12,items:obj({periode,montant},['periode','montant'])}},['nature','capital','echeances'],async(c,req)=>{
  const b=req.body,periodes=new Set();let somme=0;for(const x of b.echeances){if(periodes.has(x.periode))throw R.erreur('Mois dupliqué.');periodes.add(x.periode);somme+=R.millimes(x.montant);if((await c.query('select 1 from rh.retenues_applications where personne_id=$1 and periode=$2',[req.params.id,x.periode+'-01'])).rowCount)throw R.erreur('Échéances de ce mois déjà appliquées.',409);}
  if(somme!==R.millimes(b.capital))throw R.erreur('La somme exacte des échéances doit égaler le capital.');
  const f=(await c.query('insert into rh.financements(personne_id,nature,capital,motif,cree_par) values($1,$2,$3,$4,$5) returning id',[req.params.id,b.nature,b.capital,b.motif,req.utilisateur.id])).rows[0];
  for(const x of b.echeances)await c.query('insert into rh.financement_echeances(financement_id,periode,montant) values($1,$2,$3)',[f.id,x.periode+'-01',x.montant]);await trace(c,req,'financement_enregistre',null,{...b,id:f.id});return f;
 });
 post('/financements/:ligne/annuler',{},[],async(c,req)=>{
  const f=(await c.query('select * from rh.financements where id=$1 and personne_id=$2 for update',[req.params.ligne,req.params.id])).rows[0];if(!f)throw R.erreur('Financement introuvable.',404);if(f.annule)throw R.erreur('Financement déjà annulé.',409);
  if((await c.query('select 1 from rh.financement_echeances e join rh.retenues_applications a on a.periode=e.periode and a.personne_id=$2 where e.financement_id=$1 limit 1',[f.id,req.params.id])).rowCount)throw R.erreur('Une échéance est déjà appliquée : annulation globale interdite.',409);
  await c.query('update rh.financements set annule=true where id=$1',[f.id]);await trace(c,req,'financement_annule',f,{motif:req.body.motif});return {id:f.id,annule:true};
 });
 get('/retenues/:periode',(c,req)=>R.retenues(c,req.params.id,req.params.periode));
 post('/retenues/:periode',confirmation,['confirmer','empreinte'],async(c,req)=>{
  const x=await R.retenues(c,req.params.id,req.params.periode);if(x.empreinte!==req.body.empreinte)throw R.erreur('Échéancier modifié depuis l’aperçu.',409);
  if(x.deja_applique)return {deja_applique:true};if(x.blocages.length)throw R.erreur(x.blocages.join(' '),409);
  const p=await preparer(c,req.params.id,req.params.periode);if(!p.contrat||!p.saisie)throw R.erreur('Contrat unique et variables enregistrées requis.');
  const variables={...p.variables,avances:x.avances,prets:x.prets};try{M.calculer(p.contrat,variables,M.proposition2026(),req.params.periode);}catch(e){throw R.erreur(e.message);}
  await c.query('insert into rh.retenues_applications(personne_id,periode,empreinte,details,avances,prets,cree_par) values($1,$2,$3,$4,$5,$6,$7)',[req.params.id,req.params.periode+'-01',x.empreinte,JSON.stringify(x.lignes),x.avances,x.prets,req.utilisateur.id]);
  await c.query('update rh.paie_variables set variables=$3,maj_par=$4,maj_le=now() where personne_id=$1 and periode=$2',[req.params.id,req.params.periode+'-01',variables,req.utilisateur.id]);
  await trace(c,req,'retenues_appliquees',{variables:p.variables},{periode:req.params.periode,variables,echeances:x.lignes});return {deja_applique:false,avances:x.avances,prets:x.prets};
 });
};
