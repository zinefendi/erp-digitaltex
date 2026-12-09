'use strict';
const S=require('./securite');
const M=require('./paie-moteur');
const n={type:'number',minimum:0,maximum:1e9};
const h={type:'number',minimum:0,maximum:744};
const date={type:'string',format:'date'};
module.exports=async function routesPaieSimulation(app){
  app.post('/api/paie/simuler',{
    preHandler:S.exigerConnexion({droit:['paie.bulletins','creer']}),
    schema:{body:{type:'object',additionalProperties:false,required:['periode','contrat','variables'],properties:{
      periode:{type:'string',pattern:'^2026-(0[1-9]|1[0-2])$'},
      contrat:{type:'object',additionalProperties:false,required:['mode','profil','salaire','regime','diviseur_hs','debut'],properties:{
        mode:{type:'string',enum:['mensuel','journalier','horaire']},profil:{type:'string',enum:['26j','22j']},salaire:n,
        regime:{type:'number',exclusiveMinimum:0,maximum:48},diviseur_hs:{type:'number',exclusiveMinimum:0,maximum:744},debut:date,fin:{anyOf:[date,{type:'null'}]}
      }},
      variables:{type:'object',additionalProperties:false,properties:{
        absence_jours:{type:'number',minimum:0,maximum:26},conge_jours:{type:'number',minimum:0,maximum:26},jours_payes:{type:'number',minimum:0,maximum:31},
        heures_normales:h,heures_payees:h,hs0:h,hs25:h,hs50:h,hs75:h,hs100:h,avances:n,prets:n,deductions_annuelles:n,
        revenus_externes:{type:'boolean'},regime_special:{type:'boolean'},
        rubriques:{type:'array',maxItems:100,items:{type:'object',additionalProperties:false,required:['libelle','montant','nature','cotisable','imposable'],properties:{libelle:{type:'string',minLength:1,maxLength:100},montant:n,nature:{type:'boolean'},cotisable:{type:'boolean'},imposable:{type:'boolean'}}}}
      }}
    }}}
  },async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      // Never accept "approved" rates from the caller; never write this simulation.
      return {...M.calculer(req.body.contrat,req.body.variables,M.proposition2026(),req.body.periode),simulation:true,
        avertissement:'Simulation préliminaire, paramètres non validés. Ne constitue ni un bulletin ni une déclaration.'};
    }catch(e){
      if(e instanceof TypeError||e instanceof RangeError)throw e;
      return reply.code(400).send({erreur:'simulation_invalide',message:e.message});
    }
  });
};
