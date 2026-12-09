'use strict';
const test=require('node:test');
const A=require('node:assert/strict');
const {pool}=require('../lib/db');
const mdp=require('../lib/mdp');
const D=require('../lib/droits');
const {construire}=require('../server');
const M=require('../lib/paie-moteur');
let app;const jetons={};
const appel=(body,role)=>app.inject({method:'POST',url:'/api/paie/simuler',payload:body,headers:role?{authorization:'Bearer '+jetons[role]}:{}});
const saisie=()=>({periode:'2026-11',contrat:{mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,debut:'2026-01-01'},variables:{}});
test.before(async()=>{
  await require('./_base').preparerBases();D._viderCache();
  app=construire({logger:false,limiteConnexion:1000});await app.ready();
  const hash=await mdp.hacher('Simulation-Test-2026');
  for(const role of ['rh_paie','production','direction','super_admin']){
    const id=(await pool.query('insert into noyau.utilisateurs (identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values ($1,$1,$2,false) returning id',['sim.'+role,hash])).rows[0].id;
    await pool.query('insert into noyau.utilisateur_roles select $1,id from noyau.roles where code=$2',[id,role]);
    jetons[role]=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'sim.'+role,mot_de_passe:'Simulation-Test-2026'}})).json().jeton;
  }
});
test.after(async()=>{await app.close();await pool.end();});
test('simulation : authentification et droit de création paie obligatoires',async()=>{
  A.equal((await appel(saisie())).statusCode,401);
  A.equal((await appel(saisie(),'production')).statusCode,403);
  A.equal((await appel(saisie(),'direction')).statusCode,403);
});
test('simulation RH : résultat préliminaire explicite, aucune fiche ni audit salarial écrit',async()=>{
  const avant=(await pool.query('select count(*)::int n from noyau.audit')).rows[0].n;
  const r=await appel(saisie(),'rh_paie');A.equal(r.statusCode,200,r.body);
  const x=r.json();A.equal(x.simulation,true);A.equal(x.definitif_autorise,false);A.equal(x.base,1500);
  A.ok(x.blocages.length);A.equal(r.headers['cache-control'],'no-store');
  A.equal((await pool.query('select count(*)::int n from noyau.audit')).rows[0].n,avant);
});
test('simulation : règles approuvées fournies par le poste non acceptées',async()=>{
  const b=saisie();b.regles=M.proposition2026();b.regles.valide=true;
  const r=await appel(b,'super_admin');A.equal(r.statusCode,400,r.body);
});
test('simulation : données invalides refusées sans erreur interne',async()=>{
  const b=saisie();b.contrat.debut='2026-02-30';let r=await appel(b,'rh_paie');A.equal(r.statusCode,400,r.body);
  b.contrat.debut='2026-01-01';b.variables={hs75:-1};r=await appel(b,'rh_paie');A.equal(r.statusCode,400,r.body);
});
