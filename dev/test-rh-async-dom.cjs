'use strict';
// Réponses volontairement différées : aucun salarié réel, aucun réseau.
const test=require('node:test'),A=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require(process.env.JSDOM_MODULE||'jsdom');
const code=fs.readFileSync(require('node:path').join(__dirname,'../web/erp-rh-paie.js'),'utf8');
const s={id:1,matricule:'FICTIF',nom:'Fictif',prenom:'Essai',version:1,contrats:[],affectations:[],dossier:null};
const variables={salarie:s,contrat:{mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,debut:'2026-01-01'},variables:{},note:''};
const resultat={brut:98765,net:87654,cout:99999,blocages:[]};
const registre={version:1,presences:[],conges:{date_solde:'2026-11-30',credites:0,debites:0,solde:0,avertissement:'Fictif',credits:[],demandes:[]},financements:[]};
function environnement(){
 const dom=new JSDOM('<main id="m"></main><dialog id="fen"><form id="fen-form"></form></dialog>',{runScripts:'outside-only'}),w=dom.window,$=q=>w.document.querySelector(q);
 let soumettre,attente=null;const erreurs=[],appels=[];
 const api=async(method,url,payload)=>{appels.push({method,url,payload});if(attente&&attente.pred(method,url)){const a=attente;attente=null;a.entree();return a.promesse;}
  if(method==='DELETE'||url.endsWith('/verrou'))return {};
  if(url==='/api/paie/salaries')return [s];if(url===`/api/paie/salaries/1`)return s;
  if(url.startsWith('/api/paie/preparation?'))return {salaries:[{...s,profil:'26j',controles:[]}]};
  if(url.includes('/variables/'))return variables;if(url.endsWith('/version-preparatoire'))return {version:1};
  if(url==='/api/paie/postes')return [{id:1,usine:'Fictive',libelle:'Poste fictif'}];
  if(url.includes('/registres/'))return registre;
  if(url.endsWith('/import-atelier')||url.includes('/retenues/'))return {jours:[],blocages:[],avances:0,prets:0};
  if(url.includes('/etat-preparatoire'))return {base:'Fictif',salaries:[],totaux:{brut:0,net:0,cout:0}};
  if(/preparatoires\/2026-11$/.test(url))return [{id:1,revision:1,motif:'Fictif',cree_le:'2026-11-01'}];
  if(url.endsWith('/preparatoires/2026-11/1'))return {revision:1,instantane:{resultat}};
  return resultat;
 };
 Object.assign(w,{ECRANS:{},$:q=>$(q),api,voit:()=>true,peut:()=>true,iso:()=> '2026-11-01',esc:v=>String(v??'').replace(/</g,'&lt;'),md:v=>String(v),entete:(t,s,a='')=>`<h1>${t}</h1>${a}`,rechercheHtml:()=>'<input id="recherche">',toast:(t,e)=>{if(e)erreurs.push(t);},route:()=>{},grandeFenetre:(html,fn)=>{$('#fen-form').innerHTML=html;$('#fen').open=true;soumettre=fn;}});
 $('#fen').close=()=>{$('#fen').open=false;$('#fen').dispatchEvent(new w.Event('close'));};w.eval(code);
 const tick=()=>new Promise(r=>setImmediate(r));
 const pause=pred=>{let resolve,entree;const promesse=new Promise(r=>resolve=r),commence=new Promise(r=>entree=r);attente={pred,promesse,entree};return {commence,resolve};};
 const preparation=async()=>{await w.ECRANS.preparationPaie($('#m'));};
 const clic=async sel=>{A.ok($(sel),sel);$(sel).click();await tick();};
 const remplacer=()=>w.grandeFenetre('<h3>NOUVELLE FENÊTRE</h3><div id="rp-resultat"></div><div id="rp-instantane"></div>',()=>true);
 return {w,$,dom,tick,pause,preparation,clic,remplacer,erreurs,appels,soumettre:()=>soumettre($('#fen-form'))};
}
for(const nettoyage of [false,true]){
 test(`affectation tardive ignorée après ${nettoyage?'déconnexion':'remplacement du formulaire'}`,async()=>{
  const e=environnement();try{await e.w.ECRANS.salariesRh(e.$('#m'));await e.clic('[data-salarie]');const p=e.pause((m,u)=>u==='/api/paie/postes');await e.clic('#rp-affectation');await p.commence;
   if(nettoyage)e.w.nettoyerRhPaie();else e.remplacer();p.resolve([{id:1,usine:'Fictive',libelle:'Poste fictif'}]);await e.tick();await e.tick();
   A.equal(e.$('#rp-poste_id'),null);if(nettoyage)A.equal(e.$('#fen-form').textContent,'');else A.match(e.$('#fen-form').textContent,/NOUVELLE FENÊTRE/);
  }finally{e.dom.window.close();}
 });
 test(`simulation tardive n'injecte aucun montant après ${nettoyage?'déconnexion et nouvelle fenêtre':'nouvelle fenêtre de même identifiant'}`,async()=>{
  const e=environnement();try{await e.preparation();await e.clic('[data-variables]');const p=e.pause((m,u)=>u==='/api/paie/simuler');await e.clic('#rp-simuler');await p.commence;if(nettoyage)e.w.nettoyerRhPaie();e.remplacer();p.resolve(resultat);await e.tick();A.equal(e.$('#rp-resultat').textContent,'');A.deepEqual(e.erreurs,[]);
  }finally{e.dom.window.close();}
 });
}
for(const type of ['registres','preparatoires','etat','import','retenues','instantane','variables']){
 test(`réponse ${type} tardive isolée du dialogue suivant`,async()=>{
  const e=environnement();try{await e.preparation();
   if(type==='import'||type==='retenues')await e.clic('[data-registres]');if(type==='instantane')await e.clic('[data-preparatoires]');
   const suffix={registres:'/registres/2026-11',preparatoires:'/preparatoires/2026-11',etat:'/etat-preparatoire?periode=2026-11',import:'/import-atelier',retenues:'/retenues/2026-11',instantane:'/preparatoires/2026-11/1',variables:'/variables/2026-11'}[type];
   const p=e.pause((m,u)=>u.endsWith(suffix));const selecteur={registres:'[data-registres]',preparatoires:'[data-preparatoires]',etat:null,import:'[data-rg-action="import"]',retenues:'[data-rg-action="retenues"]',instantane:'[data-instantane]',variables:'[data-variables]'}[type];
   if(type==='etat'){[...e.w.document.querySelectorAll('button')].find(b=>b.textContent==='État préparatoire du mois').click();}else await e.clic(selecteur);
   await p.commence;e.remplacer();p.resolve(type==='registres'?registre:type==='variables'?variables:type==='preparatoires'?[]:type==='instantane'?{revision:1,instantane:{resultat}}:type==='etat'?{base:'Fictif',salaries:[],totaux:{}}:{jours:[],blocages:[],avances:99,prets:99});await e.tick();await e.tick();
   A.match(e.$('#fen-form').textContent,/NOUVELLE FENÊTRE/);A.equal(e.$('#rp-instantane').textContent,'');A.deepEqual(e.erreurs,[]);
  }finally{e.dom.window.close();}
 });
}
test('simulation fermée puis rouverte sans remplacement : réponse ignorée',async()=>{
 const e=environnement();try{await e.preparation();await e.clic('[data-variables]');const p=e.pause((m,u)=>u==='/api/paie/simuler');await e.clic('#rp-simuler');await p.commence;e.$('#fen').close();e.$('#fen').open=true;p.resolve(resultat);await e.tick();A.equal(e.$('#rp-resultat').textContent,'');}finally{e.dom.window.close();}
});
for(const etape of ['verrou','version','ecriture'])test(`création préparatoire différée à ${etape} : pas de suite après déconnexion`,async()=>{
 const e=environnement();try{await e.preparation();await e.clic('[data-preparatoires]');e.$('#rp-motif').value='Motif fictif';
  const p=e.pause((m,u)=>etape==='verrou'?m==='POST'&&u.endsWith('/verrou'):etape==='version'?u.endsWith('/version-preparatoire'):m==='POST'&&u.endsWith('/preparatoires/2026-11'));
  const soumission=e.soumettre();await p.commence;e.w.nettoyerRhPaie();e.remplacer();const n=e.appels.length;p.resolve(etape==='version'?{version:1}:{});A.equal(await soumission,false);await e.tick();
  A.match(e.$('#fen-form').textContent,/NOUVELLE FENÊTRE/);A.ok(!e.appels.slice(n).some(x=>x.method==='POST'));A.deepEqual(e.erreurs,[]);
 }finally{e.dom.window.close();}
});
function choisirFichier(e,nom='presences.xlsx'){
 const input=e.$('#ri-fichier');A.ok(input,'champ fichier');Object.defineProperty(input,'files',{value:[new e.w.File(['fictif'],nom)],configurable:true});
 e.w.FileReader=class{readAsDataURL(){this.result='data:application/octet-stream;base64,ZmljdGlm';this.onload();}};
 input.dispatchEvent(new e.w.Event('change'));
}
const importValide={empreinte:'a'.repeat(64),erreurs:[],nouvelles:1,corrections:0,identiques:0,lignes:[{ligne:2,matricule:'FICTIF',date:'2026-11-01',etat:'presence',heures:8,motif:'Fictif',action:'nouvelle',avant:null}]};
test('import Excel : boutons, aperçu obligatoire et confirmation explicite',async()=>{
 const e=environnement();try{await e.preparation();A.ok(e.$('#ri-modele'));await e.clic('#ri-importer');
 A.equal(e.$('#ri-confirmer'),null);choisirFichier(e);const p=e.pause((m,u)=>u.endsWith('/apercu'));const soumission=e.soumettre();await p.commence;p.resolve(importValide);await soumission;
 A.ok(e.$('#ri-confirmer'));A.equal(e.$('#ri-remplacer'),null);A.match(e.$('#fen-form').textContent,/FICTIF/);
 A.equal(await e.soumettre(),false);e.$('#ri-confirmer').checked=true;await e.soumettre();
 const c=e.appels.find(x=>x.url.endsWith('/confirmer'));A.ok(c);A.equal(c.payload.remplacer,false);A.equal(c.payload.confirmer,true);
 }finally{e.dom.window.close();}
});
for(const nettoyage of [false,true])test(`aperçu Excel tardif ignoré après ${nettoyage?'déconnexion':'remplacement'}`,async()=>{
 const e=environnement();try{await e.preparation();await e.clic('#ri-importer');choisirFichier(e);const p=e.pause((m,u)=>u.endsWith('/apercu'));const soumission=e.soumettre();await p.commence;
 if(nettoyage)e.w.nettoyerRhPaie();e.remplacer();p.resolve(importValide);await soumission;A.equal(e.$('#ri-confirmer'),null);A.match(e.$('#fen-form').textContent,/NOUVELLE FENÊTRE/);
 }finally{e.dom.window.close();}
});
test('import Excel : erreurs bloquantes par ligne et nom fichier échappé',async()=>{
 const e=environnement();try{await e.preparation();await e.clic('#ri-importer');choisirFichier(e,'<img src=x>.xlsx');const p=e.pause((m,u)=>u.endsWith('/apercu'));const soumission=e.soumettre();await p.commence;p.resolve({...importValide,erreurs:[{ligne:3,message:'Matricule inconnu'}]});await soumission;
 A.equal(e.$('#ri-confirmer'),null);A.equal(e.$('#fen-form img'),null);A.match(e.$('#fen-form').textContent,/Ligne 3/);A.match(e.$('#fen-form').textContent,/Matricule inconnu/);
 }finally{e.dom.window.close();}
});
test('import Excel : remplacement explicite obligatoire et envoyé au serveur',async()=>{
 const e=environnement();try{await e.preparation();await e.clic('#ri-importer');choisirFichier(e);const p=e.pause((m,u)=>u.endsWith('/apercu'));const s=e.soumettre();await p.commence;p.resolve({...importValide,corrections:1,nouvelles:0,lignes:[{...importValide.lignes[0],action:'correction',avant:{etat:'absence',heures:0,source:'manuel',motif:'Fictif'}}]});await s;
 e.$('#ri-confirmer').checked=true;A.equal(await e.soumettre(),false);A.ok(!e.appels.some(x=>x.url.endsWith('/confirmer')));
 e.$('#ri-remplacer').checked=true;await e.soumettre();A.equal(e.appels.find(x=>x.url.endsWith('/confirmer')).payload.remplacer,true);
 }finally{e.dom.window.close();}
});
test('lecture fichier tardive après fermeture : aucun aperçu réseau',async()=>{
 const e=environnement();try{await e.preparation();await e.clic('#ri-importer');choisirFichier(e);let reader;
 e.w.FileReader=class{readAsDataURL(){reader=this;}};
 const s=e.soumettre();e.$('#fen').close();e.remplacer();reader.result='data:;base64,ZmljdGlm';reader.onload();await s;
 A.ok(!e.appels.some(x=>x.url.endsWith('/apercu')));A.match(e.$('#fen-form').textContent,/NOUVELLE FENÊTRE/);
 }finally{e.dom.window.close();}
});
test('changement de fichier pendant aperçu : résultat précédent ignoré',async()=>{
 const e=environnement();try{await e.preparation();await e.clic('#ri-importer');choisirFichier(e);const p=e.pause((m,u)=>u.endsWith('/apercu'));const s=e.soumettre();await p.commence;choisirFichier(e,'autre.xlsx');p.resolve(importValide);await s;
 A.equal(e.$('#ri-confirmer'),null);A.ok(e.$('#ri-fichier'));
 }finally{e.dom.window.close();}
});
