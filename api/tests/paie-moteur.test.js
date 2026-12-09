'use strict';
const test = require('node:test');
const A = require('node:assert/strict');
const M = require('../lib/paie-moteur');
const regles = () => M.proposition2026();
const contrat = (extra={}) => ({mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,debut:'2026-01-01',fin:null,...extra});
const calc=(c={},v={},r=regles())=>M.calculer(contrat(c),v,r,'2026-11');
test('profils distincts : 26/208 et 22/176, calendrier réel sans week-end',()=>{
  A.equal(M.PROFILS['26j'].heures,208); A.equal(M.PROFILS['22j'].heures,176);
  const j=M.calendrier('2026-11','22j'); A.equal(j.filter(x=>x.travaille).length,21);
  A.equal(j.find(x=>x.date==='2026-11-07').travaille,false);
});
test('mensuel complet : identique sur les deux profils, même si novembre a 21 jours ouvrés',()=>{
  A.equal(calc().base,1500);A.equal(calc({profil:'22j',regime:40,diviseur_hs:173.333333}).base,1500);
});
test('absence : retenue 1 jour de 26 ou 22 selon le profil',()=>{
  A.equal(calc({}, {absence_jours:1}).base,1442.308);
  A.equal(calc({profil:'22j'}, {absence_jours:1}).base,1431.818);
});
test('horaire : heures normales et congés payés distincts, sans double retenue',()=>{
  A.equal(calc({mode:'horaire',salaire:3.5},{heures_normales:160,heures_payees:8,absence_jours:1}).base,588);
  A.throws(()=>calc({mode:'horaire',salaire:3.5},{}),/heures normales/i);
});
test('HS 48 h : dix heures majorées 75 %',()=>{
  A.equal(calc({}, {hs75:10}).hs,126.202);
});
test('classification hebdomadaire régime 40h et temps partiel',()=>{
  A.deepEqual(M.classerHeures(50,40,false),{normales:40,hs25:8,hs50:2,hs75:0});
  A.deepEqual(M.classerHeures(50,48,false),{normales:48,hs25:0,hs50:0,hs75:2});
  A.equal(M.classerHeures(24,20,true).hs50,4);
});
test('barème progressif 2025+ : frontières et exemple revenu 25000',()=>{
  A.equal(M.impotAnnuel(5000,regles()),0); A.equal(M.impotAnnuel(10000,regles()),750);
  A.equal(M.impotAnnuel(25000,regles()),4750); A.equal(M.impotAnnuel(70000,regles()),20750);
});
test('net 1000 standard : frais professionnels, prélèvements séparés, coût incluant AT/TFP/FOPROLOS',()=>{
  const r=regles();r.at=0.5;const x=calc({salaire:1000},{},r);
  A.equal(x.cnss,91.8); A.equal(x.fonds,5); A.equal(x.irpp,59.432); A.equal(x.css,4.064);
  A.equal(x.net,839.704); A.equal(x.charges,195.7); A.equal(x.cout,1195.7);
});
test('avantage en nature : soumis mais pas versé en espèces ; remboursement hors assiette',()=>{
  const x=calc({salaire:1000},{rubriques:[{libelle:'Logement',montant:100,nature:true,cotisable:true,imposable:true},{libelle:'Frais justifiés',montant:30,nature:false,cotisable:false,imposable:false}]});
  A.equal(x.brut,1130);A.equal(x.assiette_cnss,1100);A.equal(x.nature,100);
  A.equal(x.net,M.arrondi(x.brut-x.cnss-x.fonds-x.irpp-x.css-x.nature));
});
test('règles sans date applicable, nombres négatifs et année non couverte refusés',()=>{
  A.throws(()=>calc({}, {absence_jours:27}),/absence/i);
  A.throws(()=>calc({}, {hs75:-1}),/hs75/i);
  A.throws(()=>M.calculer(contrat(),{},regles(),'2027-01'),/période/i);
  A.throws(()=>calc({mode:'SIVP'}),/mode/i);
});
test('congé payé ne diminue pas le mensuel et arrondi millime déterministe',()=>{
  A.equal(calc({}, {conge_jours:2}).base,1500);A.equal(M.arrondi('1.2345'),1.235);
});
test('définitif bloqué par règles non validées ou AT absent',()=>{
  const x=calc();A.ok(x.blocages.some(x=>x.includes('valid')));A.ok(x.blocages.some(x=>x.includes('accident')));
});
test('même des règles approuvées ne rendent pas ce moteur préliminaire définitif',()=>{
  const r=regles();r.valide=true;r.at=0.5;
  const x=calc({}, {}, r);A.equal(x.definitif_autorise,false);
  A.ok(x.blocages.some(x=>x.includes('régularisation annuelle')));
});
test('contrat hors mois refusé et entrée en cours de mois bloquée',()=>{
  A.throws(()=>calc({debut:'2026-12-01'}),/contrat.*période/i);
  A.throws(()=>calc({fin:'2026-10-31'}),/contrat.*période/i);
  A.ok(calc({debut:'2026-11-15'}).blocages.some(x=>x.includes('Entrée')));
});
test('net négatif bloqué au lieu de constituer une paie payable',()=>{
  const x=calc({}, {avances:2000});A.ok(x.net<0);
  A.ok(x.blocages.some(x=>x.includes('Net négatif')));
});
test('dates inexistantes et taux invalides refusés',()=>{
  A.throws(()=>calc({debut:'2026-02-30'}),/date/i);
  const r=regles();r.cnss_salarie=-1;A.throws(()=>calc({}, {}, r),/cnss_salarie/);
  const s=regles();s.bareme=[[5000,0],[4000,15],[null,40]];A.throws(()=>calc({}, {}, s),/bornes/);
});
