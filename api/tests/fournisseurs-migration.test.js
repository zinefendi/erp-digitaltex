'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const {pool}=require('../lib/db');
test.after(()=>pool.end());
test('033 : contacts legacy sans perte, alias uniques, tissus historiques, codes réservés et migration rejouable',async()=>{
 await require('./_base').preparerBases();
 const c=await pool.connect();
 try{
  await c.query('begin');
  // Reconstituer le schéma 032 dans une transaction de la seule base jetable.
  await c.query('drop trigger fournisseurs_code_reserve on registres.fiches;drop function registres.garder_code_fournisseur();drop table registres.categories_fournisseurs,registres.fournisseurs_compteur,registres.fournisseurs_codes,registres.fournisseurs_noms;alter table stocks.receptions_mp drop column fournisseur_id;drop index registres.articles_fournisseur_idx');
  const originaux=[{nom:'Fixture ancien 1',code:'F042',categorie:'Services',contact:'Ancien contact',telephone:'123 / 456',email:'historique brut',note:'Note conservée'},
   {nom:'Fixture ancien 2',code:'F008',categorie:'TEINTURIER',contact:'Contact 2'},
   {nom:'Fixture ancien 3',code:'X999',categorie:'Tissus'},
   {nom:'Fixture ancien 4',categorie:'Tissu'}];
  for(const d of originaux)await c.query("insert into registres.fiches(registre,donnees) values('fournisseurs',$1)",[d]);
  await c.query(fs.readFileSync(path.join(__dirname,'../migrations/033_fournisseurs.sql'),'utf8'));
  const rows=(await c.query("select donnees from registres.fiches where registre='fournisseurs' order by id")).rows.map(x=>x.donnees);
  assert.equal(rows.length,4);assert.equal(rows[0].categorie,'Service');assert.equal(rows[1].categorie,'Teinturier');assert.equal(rows[2].categorie,'Tissus');assert.equal(rows[3].categorie,'Tissu');
  assert.deepEqual(rows[0].contacts,[{nom:'Ancien contact',poste:'',telephone:'123 / 456',email:'historique brut',principal:true}]);
  for(let i=0;i<4;i++)for(const k of Object.keys(originaux[i]).filter(x=>x!=='categorie'))assert.deepEqual(rows[i][k],originaux[i][k]);
  assert.equal((await c.query('select dernier from registres.fournisseurs_compteur')).rows[0].dernier,'42');
  assert.equal((await c.query("select count(*)::int n from registres.categories_fournisseurs where lower(libelle)='service'")).rows[0].n,1);
  assert.equal((await c.query("select count(*)::int n from registres.categories_fournisseurs where historique and not actif")).rows[0].n,2);
  await c.query('delete from registres.fiches where donnees->>\'code\'=\'F042\'');
  await c.query('savepoint reserve');
  await assert.rejects(c.query("insert into registres.fiches(registre,donnees) values('fournisseurs',$1)",[{nom:'Code repris',code:'f042'}]),e=>e.code==='23505');
  await c.query('rollback to savepoint reserve');
  await c.query('rollback');
 }finally{await c.query('rollback');c.release();}
 const r=await require('../lib/migrations').migrer(pool,{info:()=>{}});assert.deepEqual(r,[]);
});
