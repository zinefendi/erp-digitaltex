'use strict';
const {pool,transaction}=require('./db'),S=require('./securite'),D=require('./droits'),M=require('./paie-moteur');
const V=require('./ventes');
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode,code:'rh_paie_invalide'});
const obj=(properties,required=[])=>({type:'object',additionalProperties:false,properties,required});
const text=(maxLength=150)=>({type:'string',maxLength});
const date={type:'string',format:'date'},fin={anyOf:[date,{type:'null'}]},num=(max=1e9)=>({type:'number',minimum:0,maximum:max});
const version={type:'integer',minimum:0},motif={type:'string',minLength:3,maxLength:300};
const params=obj({id:{type:'integer',minimum:1},ligne:{type:'integer',minimum:1},periode:{type:'string',pattern:'^2026-(0[1-9]|1[0-2])$'}});
const dossier=obj({cin:text(30),cnss:text(30),rib:text(40),adresse:text(300),telephone:text(30),naissance:fin,
 situation_familiale:{type:'string',enum:['non_renseignee','celibataire','marie','divorce','veuf']},chef_famille:{type:'boolean'},enfants:{type:'integer',minimum:0,maximum:30}},['situation_familiale','chef_famille','enfants']);
const variables=obj({absence_jours:num(26),conge_jours:num(26),jours_payes:num(31),heures_normales:num(744),heures_payees:num(744),
 hs0:num(744),hs25:num(744),hs50:num(744),hs75:num(744),hs100:num(744),avances:num(),prets:num(),revenus_externes:{type:'boolean'},regime_special:{type:'boolean'},
 rubriques:{type:'array',maxItems:100,items:obj({libelle:{type:'string',minLength:1,maxLength:100},montant:num(),nature:{type:'boolean'},cotisable:{type:'boolean'},imposable:{type:'boolean'}},['libelle','montant','nature','cotisable','imposable'])}});
const contrat=obj({version,type:{type:'string',enum:['CDI','CDD','autre']},debut:date,fin,mode:{type:'string',enum:['mensuel','journalier','horaire']},profil:{type:'string',enum:['26j','22j']},salaire:num(),regime:{type:'number',exclusiveMinimum:0,maximum:48},diviseur_hs:{type:'number',exclusiveMinimum:0,maximum:744},justification:text(300),convention:text(),categorie:text(80),echelon:text(80),motif},['version','type','debut','mode','profil','salaire','regime','diviseur_hs','motif']);
function exige(f,a){const auth=S.exigerConnexion({droit:[f,a]});return async(req,reply)=>{reply.header('Cache-Control','no-store');await auth(req,reply);if(!reply.sent&&!D.voit(req.droits,'salaires'))return reply.code(403).send({erreur:'interdit',message:'Accès aux données salariales individuelles requis.'});};}
function jour(x){if(!/^\d{4}-\d{2}-\d{2}$/.test(x)||new Date(x+'T00:00:00Z').toISOString().slice(0,10)!==x)throw err('Date inexistante.');}
// PostgreSQL DATE is a civil date, not an instant: never shift it through UTC.
const iso=x=>x?`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`:null;
const coherent=fn=>transaction(async c=>{await c.query('set transaction isolation level repeatable read, read only');return fn(c);});
const dates=r=>({...r,debut:iso(r.debut),fin:iso(r.fin),salaire:r.salaire===undefined?undefined:Number(r.salaire),regime:r.regime===undefined?undefined:Number(r.regime),diviseur_hs:r.diviseur_hs===undefined?undefined:Number(r.diviseur_hs)});
async function lire(c,id){
 const p=(await c.query('select id::int,matricule,nom,prenom,actif from rh.personnes where id=$1',[id])).rows[0];if(!p)throw err('Personne introuvable.',404);
 const s=(await c.query('select dossier,version from rh.salaries where personne_id=$1',[id])).rows[0];
 const contrats=(await c.query('select * from rh.contrats where personne_id=$1 order by debut desc,id desc',[id])).rows.map(dates);
 const affectations=(await c.query('select a.*,p.libelle poste,p.type,p.atelier_id,u.libelle usine from rh.affectations_postes a join prod.postes p on p.id=a.poste_id join prod.ateliers u on u.id=p.atelier_id where a.personne_id=$1 order by a.debut desc,a.id desc',[id])).rows.map(dates);
 const pont=(await c.query('select ouvrier_id from rh.ponts_atelier where personne_id=$1',[id])).rows[0]??null;
 return {...p,dossier:s?.dossier??null,version:s?.version??0,contrats,affectations,pont_atelier:pont};
}
async function verrouiller(c,req){
 const id=req.params.id;const p=(await c.query('select id from rh.personnes where id=$1 for update',[id])).rows[0];if(!p)throw err('Personne introuvable.',404);
 const lock=(await c.query("select utilisateur_id from noyau.verrous where entite='rh_salarie' and entite_id=$1 and expire_le>now()",[String(id)])).rows[0];
 if(!lock||lock.utilisateur_id!==req.utilisateur.id)throw err('Prenez ou renouvelez le verrou de modification (30 minutes).',423);
 await c.query('insert into rh.salaries(personne_id) values($1) on conflict do nothing',[id]);
 const s=(await c.query('select version from rh.salaries where personne_id=$1 for update',[id])).rows[0];
 if(s.version!==req.body.version)throw err('Fiche modifiée entre-temps. Rechargez avant de saisir.',409);
 await V.prendreVerrou(c,'rh_salarie',id,req.utilisateur,S.contexte(req).poste);
}
async function trace(c,req,action,avant,apres){
 await c.query('insert into rh.historique_confidentiel(personne_id,utilisateur_id,action,avant,apres) values($1,$2,$3,$4,$5)',[req.params.id,req.utilisateur.id,action,avant??null,apres??null]);
 await c.query('update rh.salaries set version=version+1,maj_le=now() where personne_id=$1',[req.params.id]);
 await S.auditer(c,req,action,{entite:'rh_salarie',entiteId:req.params.id,details:{confidentiel:true}});
}
const capte=reply=>e=>{if(['23P01','23505'].includes(e.code))return reply.code(409).send({erreur:'chevauchement',message:'Une période existante chevauche ces dates.'});if(e.statusCode)return reply.code(e.statusCode).send({erreur:e.code,message:e.message});if(['23514','22008','22007','23503'].includes(e.code))return reply.code(400).send({erreur:'saisie_invalide',message:'Dates, référence ou valeurs invalides.'});throw e;};
async function preparer(c,id,periode){
 const s=await lire(c,id),finM=new Date(Date.UTC(+periode.slice(0,4),+periode.slice(5),0)).toISOString().slice(0,10);
 const cs=s.contrats.filter(x=>x.debut<=finM&&(!x.fin||x.fin>=periode+'-01'));
 const v=(await c.query('select variables,note from rh.paie_variables where personne_id=$1 and periode=$2',[id,periode+'-01'])).rows[0];
 if(cs.length!==1)return {saisie:!!v,contrat:null,variables:v?.variables??{},note:v?.note??'',resultat:null,controles:[cs.length?'Plusieurs contrats couvrent le mois : ventilation requise.':'Aucun contrat couvrant le mois.']};
 const ct=cs[0];let resultat=null,controles=[];
 try{resultat=M.calculer(ct,v?.variables??{},M.proposition2026(),periode);controles=resultat.blocages;}catch(e){controles=[e.message];}
 if(!v)controles=[...controles,'Variables du mois non saisies.'];
 return {version:s.version,saisie:!!v,contrat:ct,variables:v?.variables??{},note:v?.note??'',resultat,controles};
}
module.exports=async function(app){
  await require('./routes-rh-import')(app,{exige,params,obj,coherent,trace,capte});
  await require('./routes-rh-preparatoires')(app,{exige,params,obj,version,motif,coherent,verrouiller,trace,preparer,lire,capte});
 await require('./routes-rh-registres')(app,{exige,params,obj,version,motif,coherent,verrouiller,trace,preparer,jour,capte});
 const get=(url,f,fn,schema={params})=>app.get(url,{preHandler:exige(f,'lire'),schema},(req,reply)=>fn(req,reply).catch(capte(reply)));
 const write=(method,url,f,a,body,fn)=>app[method](url,{preHandler:exige(f,a),schema:{params,body}},(req,reply)=>transaction(async c=>{await verrouiller(c,req);await fn(c,req);if(f==='paie.elements')return {enregistre:true,version:(await c.query('select version from rh.salaries where personne_id=$1',[req.params.id])).rows[0].version};return lire(c,req.params.id);}).then(x=>reply.code(method==='post'&&!url.endsWith('cloturer')?201:200).send(x)).catch(capte(reply)));
  get('/api/paie/salaries','paie.salaries',async()=> (await pool.query("select p.id::int,p.matricule,p.nom,p.prenom,p.actif,coalesce(s.version,0) version,(s.dossier is not null) dossier_renseigne from rh.personnes p left join rh.salaries s on s.personne_id=p.id order by case when p.matricule ~ '^[0-9]+$' then p.matricule::numeric end asc nulls last,p.matricule,p.id limit 2000")).rows);
 get('/api/paie/postes','paie.salaries',async()=> (await pool.query('select p.id::int,p.libelle,p.type,p.atelier_id::int,a.libelle usine from prod.postes p join prod.ateliers a on a.id=p.atelier_id where p.actif and a.actif order by a.libelle,p.libelle')).rows);
 get('/api/paie/salaries/:id','paie.salaries',req=>coherent(c=>lire(c,req.params.id)));
  const authBail=async(req,reply)=>{await S.exigerConnexion()(req,reply);reply.header('Cache-Control','no-store');if(!reply.sent&&(!D.voit(req.droits,'salaires')||!([['paie.salaries','modifier'],['paie.salaries','creer'],['paie.elements','modifier'],['paie.bulletins','creer']].some(([f,a])=>D.peut(req.droits,f,a)))))return reply.code(403).send({erreur:'interdit',message:'Droit de modification RH ou paie requis.'});};
 app.post('/api/paie/salaries/:id/verrou',{preHandler:authBail,schema:{params,body:obj({})}},(req,reply)=>transaction(async c=>{
  if(!(await c.query('select id from rh.personnes where id=$1 for update',[req.params.id])).rowCount)throw err('Personne introuvable.',404);
  const autre=await V.prendreVerrou(c,'rh_salarie',req.params.id,req.utilisateur,S.contexte(req).poste);if(autre)throw err('Fiche déjà en modification par un autre compte.',423);return {accorde:true,duree_minutes:30};
 }).catch(capte(reply)));
 app.delete('/api/paie/salaries/:id/verrou',{preHandler:authBail,schema:{params}},async req=>{await V.libererVerrou(pool,'rh_salarie',req.params.id,req.utilisateur.id);return {libere:true};});
 write('put','/api/paie/salaries/:id/dossier','paie.salaries','modifier',obj({version,dossier},['version','dossier']),async(c,req)=>{
  const b=req.body.dossier;if(b.naissance){jour(b.naissance);if(b.naissance>new Date().toISOString().slice(0,10))throw err('Date de naissance future.');}
  const avant=(await c.query('select dossier from rh.salaries where personne_id=$1',[req.params.id])).rows[0].dossier;
  await c.query('update rh.salaries set dossier=$2 where personne_id=$1',[req.params.id,b]);await trace(c,req,'dossier_salarie_modifie',avant,b);
 });
 write('post','/api/paie/salaries/:id/contrats','paie.salaries','creer',contrat,async(c,req)=>{
  const b=req.body;jour(b.debut);if(b.fin)jour(b.fin);if(b.fin&&b.fin<b.debut)throw err('Dates inversées.');if(b.type==='CDD'&&!b.fin)throw err('Indiquez la fin du CDD.');
  const normal=b.regime*52/12;if(Math.abs(b.diviseur_hs-normal)>0.001&&!b.justification?.trim())throw err('Justifiez le diviseur HS différent du régime hebdomadaire.');
  const keys=['type','debut','fin','mode','profil','salaire','regime','diviseur_hs','justification','convention','categorie','echelon','motif'];
  const vals=keys.map(k=>b[k]??(k==='fin'?null:''));
  if((await c.query("select 1 from rh.paie_variables where personne_id=$1 and periode=date_trunc('month',$2::date)::date limit 1",[req.params.id,b.debut])).rowCount&&(await c.query("select 1 from rh.contrats where personne_id=$1 and daterange(debut,fin,'[]') && daterange(date_trunc('month',$2::date)::date,(date_trunc('month',$2::date)+interval '1 month - 1 day')::date,'[]') limit 1",[req.params.id,b.debut])).rowCount)throw err('Mois déjà saisi : ventilation de contrats requise avant cette évolution.',409);
  await c.query(`insert into rh.contrats(personne_id,${keys.join(',')},cree_par) values(${[req.params.id,...vals,req.utilisateur.id].map((_,i)=>'$'+(i+1)).join(',')})`,[req.params.id,...vals,req.utilisateur.id]);await trace(c,req,'contrat_salarie_ajoute',null,b);
 });
 write('post','/api/paie/salaries/:id/affectations','paie.salaries','modifier',obj({version,poste_id:{type:'integer',minimum:1},debut:date,fin,motif},['version','poste_id','debut','motif']),async(c,req)=>{
  const b=req.body;jour(b.debut);if(b.fin)jour(b.fin);if(b.fin&&b.fin<b.debut)throw err('Dates inversées.');
  if(!(await c.query('select p.id from prod.postes p join prod.ateliers a on a.id=p.atelier_id where p.id=$1 and p.actif and a.actif for share of p,a',[b.poste_id])).rowCount)throw err('Poste ou usine inactif ou introuvable.');
  await c.query('insert into rh.affectations_postes(personne_id,poste_id,debut,fin,motif,cree_par) values($1,$2,$3,$4,$5,$6)',[req.params.id,b.poste_id,b.debut,b.fin??null,b.motif,req.utilisateur.id]);await trace(c,req,'affectation_salarie_ajoutee',null,b);
 });
 for(const [part,table] of [['contrats','contrats'],['affectations','affectations_postes']])write('post',`/api/paie/salaries/:id/${part}/:ligne/cloturer`,'paie.salaries','modifier',obj({version,fin:date,motif},['version','fin','motif']),async(c,req)=>{
  jour(req.body.fin);const a=(await c.query(`select * from rh.${table} where id=$1 and personne_id=$2 for update`,[req.params.ligne,req.params.id])).rows[0];if(!a)throw err('Ligne introuvable.',404);
  if(req.body.fin<iso(a.debut))throw err('La fin précède le début.');if(a.fin&&req.body.fin>iso(a.fin))throw err('Une période clôturée ne peut pas être prolongée.');
  if(part==='contrats'&&(await c.query("select 1 from rh.paie_variables where personne_id=$1 and periode>date_trunc('month',$2::date)::date and daterange(periode,(periode+interval '1 month - 1 day')::date,'[]') && daterange($3::date,$4::date,'[]') limit 1",[req.params.id,req.body.fin,iso(a.debut),iso(a.fin)])).rowCount)throw err('Des variables existent après cette fin. Résolvez ces mois avant de raccourcir le contrat.',409);
  await c.query(`update rh.${table} set fin=$2 where id=$1`,[req.params.ligne,req.body.fin]);await trace(c,req,part+'_cloture',a,req.body);
 });
 get('/api/paie/salaries/:id/variables/:periode','paie.elements',req=>coherent(async c=>{const s=(await c.query('select p.id::int,p.matricule,p.nom,p.prenom,coalesce(s.version,0) version from rh.personnes p left join rh.salaries s on s.personne_id=p.id where p.id=$1',[req.params.id])).rows[0];if(!s)throw err('Personne introuvable.',404);return {...await preparer(c,req.params.id,req.params.periode),salarie:s,version:s.version};}));
 write('put','/api/paie/salaries/:id/variables/:periode','paie.elements','modifier',obj({version,variables,note:text(500)},['version','variables','note']),async(c,req)=>{
  const x=await preparer(c,req.params.id,req.params.periode),b=req.body;if(!x.contrat)throw err(x.controles[0]);
   const v=b.variables,p=M.PROFILS[x.contrat.profil];if((v.absence_jours??0)+(v.conge_jours??0)>p.jours)throw err('Absences et congés dépassent le profil mensuel.');
   await require('./rh-registres').protegerRetenues(c,req.params.id,req.params.periode,v);
  if((v.heures_normales??0)+(v.heures_payees??0)+['hs0','hs25','hs50','hs75','hs100'].reduce((s,k)=>s+(v[k]??0),0)>744)throw err('Total des heures du mois excessif.');
  try{M.calculer(x.contrat,v,M.proposition2026(),req.params.periode);}catch(e){throw err(e.message);}
  await c.query('insert into rh.paie_variables(personne_id,periode,variables,note,maj_par) values($1,$2,$3,$4,$5) on conflict(personne_id,periode) do update set variables=excluded.variables,note=excluded.note,maj_par=excluded.maj_par,maj_le=now()',[req.params.id,req.params.periode+'-01',v,b.note,req.utilisateur.id]);
  await trace(c,req,'variables_paie_modifiees',{variables:x.variables,note:x.note},{periode:req.params.periode,variables:v,note:b.note});
 });
 app.post('/api/paie/salaries/:id/simuler/:periode',{preHandler:exige('paie.bulletins','creer'),schema:{params,body:obj({})}},async(req,reply)=>{
  const x=await coherent(c=>preparer(c,req.params.id,req.params.periode));if(!x.resultat)return reply.code(400).send({erreur:'simulation_impossible',message:x.controles.join(' ')});
  return {...x.resultat,blocages:x.controles,simulation:true,avertissement:'Simulation préparatoire non validée. Aucun bulletin enregistré.'};
 });
 get('/api/paie/preparation','paie.elements',async req=>{
   const ids=(await pool.query("select id::int,matricule,nom,prenom from rh.personnes where actif order by case when matricule ~ '^[0-9]+$' then matricule::numeric end asc nulls last,matricule,id limit 2000")).rows;const salaries=[];
  for(const p of ids){const x=await preparer(pool,p.id,req.query.periode);salaries.push({...p,saisie:x.saisie,controles:x.controles,profil:x.contrat?.profil??null});}
  return {periode:req.query.periode,definitif_autorise:false,salaries};
 },{querystring:obj({periode:{type:'string',pattern:'^2026-(0[1-9]|1[0-2])$'}},['periode'])});
};
