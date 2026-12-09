'use strict';
const {transaction}=require('./db'),I=require('./import-presences-xlsx'),R=require('./rh-registres'),V=require('./ventes'),S=require('./securite');
const modele=require('node:fs').readFileSync(require('node:path').join(__dirname,'../assets/modele-presences.xlsx'));
module.exports=async function(app,H){
 const {exige,obj,params,coherent,capte,trace}=H;
 const fichier={nom:{type:'string',minLength:1,maxLength:160},contenu:{type:'string',minLength:4,maxLength:Math.ceil(I.MAX/3)*4,pattern:'^[A-Za-z0-9+/]+={0,2}$'}};
 function lire(req){const b=Buffer.from(req.body.contenu,'base64');if(b.toString('base64')!==req.body.contenu)throw R.erreur('Encodage du fichier invalide.');return I.lire(b,req.body.nom,req.params.periode);}
 async function preparer(c,req,lu,lock=false){
  const matricules=[...new Set(lu.lignes.map(x=>x.matricule))];
  // Tous les écrivains RH verrouillent d’abord la personne. Ordre stable collectif.
  const personnes=(await c.query(`select id,matricule,actif,maj_le from rh.personnes where matricule=any($1::text[]) order by id ${lock?'for update':''}`,[matricules])).rows;
  const ids=personnes.map(p=>p.id),versions=(await c.query('select personne_id,version from rh.salaries where personne_id=any($1::bigint[]) order by personne_id',[ids])).rows;
  const presences=(await c.query("select personne_id,to_char(jour,'YYYY-MM-DD') date,etat,heures::float8,source,sources,motif,maj_par,maj_le from rh.presences where personne_id=any($1::bigint[]) and jour between $2 and $3 order by personne_id,jour",[ids,req.params.periode+'-01',R.finM(req.params.periode)])).rows;
  const erreurs=[...lu.erreurs],lignes=[];let nouvelles=0,corrections=0,identiques=0;
  const index=new Map();for(const p of personnes){const ps=index.get(p.matricule)||[];ps.push(p);index.set(p.matricule,ps);}
  const dates=new Map(presences.map(x=>[x.personne_id+':'+x.date,x]));
  for(const l of lu.lignes){
   const ps=index.get(l.matricule)||[];
   if(ps.length!==1||!ps[0].actif){erreurs.push({ligne:l.ligne,message:ps.length>1?'Matricule ambigu : plusieurs personnes.':ps.length?'Matricule inactif.':'Matricule inconnu (correspondance texte exacte requise).'});continue;}
   const p=ps[0],avant=dates.get(p.id+':'+l.date)??null;
   const identique=avant&&avant.etat===l.etat&&avant.heures===l.heures&&avant.motif===l.motif;
   const action=identique?'identique':avant?'correction':'nouvelle';if(identique)identiques++;else if(avant)corrections++;else nouvelles++;
   lignes.push({...l,personne_id:p.id,action,avant});
  }
  erreurs.sort((a,b)=>a.ligne-b.ligne);
  const empreinte=R.empreinte({periode:req.params.periode,lignes:lu.lignes,erreurs:lu.erreurs,personnes,versions,presences});
  return {empreinte,erreurs,lignes,nouvelles,corrections,identiques};
 }
 app.get('/api/paie/presences/modele.xlsx',{preHandler:exige('paie.elements','modifier')},async(req,reply)=>reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition','attachment; filename="modele-presences.xlsx"').send(modele));
 const root='/api/paie/presences/import-excel/:periode';
 app.post(root+'/apercu',{bodyLimit:3*1024*1024,preHandler:exige('paie.elements','modifier'),schema:{params:obj({periode:params.properties.periode},['periode']),body:obj(fichier,['nom','contenu'])}},async(req,reply)=>{
  try{const lu=lire(req);return await coherent(c=>preparer(c,req,lu));}catch(e){return capte(reply)(e);}
 });
 app.post(root+'/confirmer',{bodyLimit:3*1024*1024,preHandler:exige('paie.elements','modifier'),schema:{params:obj({periode:params.properties.periode},['periode']),body:obj({...fichier,empreinte:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmer:{type:'boolean',const:true},remplacer:{type:'boolean'}},['nom','contenu','empreinte','confirmer','remplacer'])}},async(req,reply)=>{
  try{
   const lu=lire(req);
   return await transaction(async c=>{
    const p=await preparer(c,req,lu,true);
    if(p.erreurs.length)throw R.erreur('Fichier invalide : corrigez toutes les erreurs de l’aperçu.');
    if(p.empreinte!==req.body.empreinte)throw R.erreur('Fichier ou données RH modifiés depuis l’aperçu. Recommencez l’aperçu.',409);
    if(p.corrections&&!req.body.remplacer)throw R.erreur('Le remplacement des présences existantes doit être explicitement confirmé.',409);
    const ids=[...new Set(p.lignes.map(l=>l.personne_id))].sort((a,b)=>Number(a)-Number(b));
    // Vérifier et sérialiser les baux ; conserver ceux déjà détenus par ce compte.
    const temporaires=[];
    for(const id of ids){
     const ancien=(await c.query("select utilisateur_id,expire_le>now() actif from noyau.verrous where entite='rh_salarie' and entite_id=$1 for update",[String(id)])).rows[0];
     if(ancien?.actif&&ancien.utilisateur_id!==req.utilisateur.id)throw R.erreur('Un salarié est déjà en modification par un autre compte. Aucun import effectué.',423);
     if(await V.prendreVerrou(c,'rh_salarie',id,req.utilisateur,S.contexte(req).poste))throw R.erreur('Bail de modification indisponible.',423);
     if(!ancien?.actif)temporaires.push(id);
    }
    let enregistrees=0;
    for(const id of ids){
     const changements=p.lignes.filter(l=>l.personne_id===id&&l.action!=='identique');if(!changements.length)continue;
     await c.query('insert into rh.salaries(personne_id) values($1) on conflict do nothing',[id]);
     for(const l of changements){
      // Source manuelle afin que l'import atelier ne puisse pas écraser ce fichier.
      await c.query("insert into rh.presences(personne_id,jour,etat,heures,source,sources,motif,maj_par) values($1,$2,$3,$4,'manuel','[]',$5,$6) on conflict(personne_id,jour) do update set etat=excluded.etat,heures=excluded.heures,source='manuel',sources='[]',motif=excluded.motif,maj_par=excluded.maj_par,maj_le=now()",[id,l.date,l.etat,l.heures,l.motif,req.utilisateur.id]);enregistrees++;
     }
     const cible=Object.create(req);cible.params={...req.params,id};
     await trace(c,cible,'presences_excel_importees',{presences:changements.map(l=>l.avant)},{origine:'excel',periode:req.params.periode,empreinte:p.empreinte,lignes:changements.map(({avant,...l})=>l)});
    }
    for(const id of temporaires)await V.libererVerrou(c,'rh_salarie',id,req.utilisateur.id);
    return {enregistre:true,enregistrees,identiques:p.identiques,salaries_modifies:new Set(p.lignes.filter(l=>l.action!=='identique').map(l=>l.personne_id)).size};
   });
  }catch(e){return capte(reply)(e);}
 });
};
