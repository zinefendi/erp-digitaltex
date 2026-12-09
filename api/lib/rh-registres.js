'use strict';
const crypto=require('node:crypto');
const erreur=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode,code:'registre_invalide'});
const empreinte=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const finM=p=>new Date(Date.UTC(+p.slice(0,4),+p.slice(5),0)).toISOString().slice(0,10);
function millimes(x){const n=Math.round(x*1000);if(!Number.isFinite(x)||x<0||Math.abs(x*1000-n)>0.00001)throw erreur('Montant à trois décimales au plus requis.');return n;}
async function presences(c,id,p){return (await c.query("select to_char(jour,'YYYY-MM-DD') date,etat,heures::float8,source,sources,motif from rh.presences where personne_id=$1 and jour between $2 and $3 order by jour",[id,p+'-01',finM(p)])).rows;}
async function conges(c,id,date){
 const credits=(await c.query("select id,to_char(date_effet,'YYYY-MM-DD') date,jours::float8,source,motif from rh.conges_credits where personne_id=$1 order by date_effet,id",[id])).rows;
 const demandes=(await c.query("select d.id,d.statut,d.motif,jsonb_agg(jsonb_build_object('date',to_char(j.jour,'YYYY-MM-DD'),'quotite',j.quotite) order by j.jour) jours from rh.conges_demandes d join rh.conges_jours j on j.demande_id=d.id where d.personne_id=$1 group by d.id order by d.id desc",[id])).rows;
 const credites=credits.filter(x=>x.date<=date).reduce((s,x)=>s+x.jours,0);
 // Les congés validés futurs sont réservés immédiatement : pas de dépense double du solde.
 const debites=demandes.filter(x=>x.statut==='validee').reduce((s,x)=>s+x.jours.reduce((n,j)=>n+Number(j.quotite),0),0);
 return {date_solde:date,credites,debites,solde:Math.round((credites-debites)*1000)/1000,credits,demandes,avertissement:'Crédits explicites seulement ; congés validés futurs réservés. Aucune acquisition légale calculée.'};
}
async function financements(c,id){return (await c.query("select f.id,f.nature,f.capital::float8,f.annule,f.motif,jsonb_agg(jsonb_build_object('periode',to_char(e.periode,'YYYY-MM'),'montant',e.montant,'applique',a.personne_id is not null) order by e.periode) echeances from rh.financements f join rh.financement_echeances e on e.financement_id=f.id left join rh.retenues_applications a on a.personne_id=f.personne_id and a.periode=e.periode and not f.annule where f.personne_id=$1 group by f.id order by f.id desc",[id])).rows;}
async function importAtelier(c,id,p,verrou=false){
 const lien=(await c.query('select ouvrier_id from rh.ponts_atelier where personne_id=$1',[id])).rows[0];
 if(!lien)return {empreinte:empreinte([]),jours:[],blocages:['Pont atelier explicite requis.']};
 const rows=(await c.query(`select id,debut,fin,version,annule from prod.pointages where ouvrier_id=$1 and debut < ($3::date+1)::timestamp at time zone 'Africa/Tunis' and (fin is null or fin > $2::date::timestamp at time zone 'Africa/Tunis') order by debut,id ${verrou?'for share':''}`,[lien.ouvrier_id,p+'-01',finM(p)])).rows;
 const blocages=[],jours=new Map();let precedent=null;
 const debutM=Date.parse(p+'-01T00:00:00+01:00'),finMois=Date.parse(finM(p)+'T00:00:00+01:00')+86400000;
 for(const r of rows){
  if(r.annule)continue;if(!r.fin){blocages.push('Pointage ouvert n° '+r.id+' : clôturer dans Atelier.');continue;}
  const debut=+r.debut,fin=+r.fin;if(precedent!==null&&debut<precedent)blocages.push('Chevauchement de pointages atelier : contrôle requis.');precedent=Math.max(precedent??0,fin);
  for(let t=Math.max(debut,debutM);t<Math.min(fin,finMois);){
   const date=new Date(t+3600000).toISOString().slice(0,10),minuit=Date.parse(date+'T00:00:00+01:00')+86400000,finJour=Math.min(fin,finMois,minuit);
   const j=jours.get(date)||{date,millisecondes:0,sources:[]};j.millisecondes+=finJour-t;j.sources.push({id:r.id,version:r.version,debut:r.debut.toISOString(),fin:r.fin.toISOString()});jours.set(date,j);t=finJour;
  }
 }
 const existants=await presences(c,id,p);
 const propose=[...jours.values()].map(j=>({date:j.date,heures:Math.round(j.millisecondes/3600)/1000,sources:j.sources}));
 // Une ligne importée disparue du mois est remise à zéro par le prochain import confirmé.
 for(const x of existants)if(x.source==='atelier'&&!jours.has(x.date))propose.push({date:x.date,heures:0,sources:[]});
 for(const j of propose)if(existants.some(x=>x.date===j.date&&x.source==='manuel'))blocages.push('Présence manuelle le '+j.date+' : aucun écrasement automatique.');
 propose.sort((a,b)=>a.date.localeCompare(b.date));
 return {empreinte:empreinte({ouvrier:lien.ouvrier_id,rows}),jours:propose,blocages};
}
async function retenues(c,id,p){
 const application=(await c.query('select empreinte,details,avances::float8,prets::float8 from rh.retenues_applications where personne_id=$1 and periode=$2',[id,p+'-01'])).rows[0];
 const lignes=(await c.query('select f.id,f.nature,e.montant::float8 from rh.financements f join rh.financement_echeances e on e.financement_id=f.id where f.personne_id=$1 and not f.annule and e.periode=$2 order by f.id',[id,p+'-01'])).rows;
 const avances=lignes.filter(x=>x.nature==='avance').reduce((s,x)=>s+millimes(x.montant),0)/1000,prets=lignes.filter(x=>x.nature==='pret').reduce((s,x)=>s+millimes(x.montant),0)/1000;
 const v=(await c.query('select variables from rh.paie_variables where personne_id=$1 and periode=$2',[id,p+'-01'])).rows[0];const blocages=[];
 if(!application&&((v?.variables.avances??0)!==0||(v?.variables.prets??0)!==0))blocages.push('Retenues manuelles existantes : rapprochez-les explicitement avant application, aucun cumul automatique.');
 if(!lignes.length)blocages.push('Aucune échéance active pour ce mois.');
 if(avances>1e9||prets>1e9)blocages.push('Total mensuel hors limites.');
 return {empreinte:application?.empreinte??empreinte(lignes),lignes:application?.details??lignes,avances:application?.avances??avances,prets:application?.prets??prets,deja_applique:!!application,blocages};
}
async function protegerRetenues(c,id,p,v){
 const a=(await c.query('select avances::float8,prets::float8 from rh.retenues_applications where personne_id=$1 and periode=$2',[id,p+'-01'])).rows[0];
 if(a&&((v.avances??0)!==a.avances||(v.prets??0)!==a.prets))throw erreur('Échéances appliquées : retenues protégées contre suppression ou double cumul.',409);
}
module.exports={erreur,empreinte,finM,millimes,presences,conges,financements,importAtelier,retenues,protegerRetenues};
