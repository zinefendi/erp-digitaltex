'use strict';
// Recette DOM + vraies routes/base de test. jsdom est un outil de recette externe,
// pas une dépendance de l'API : JSDOM_MODULE=/chemin/vers/jsdom.
const A=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require(process.env.JSDOM_MODULE||'jsdom');
const {pool}=require('../api/lib/db'),D=require('../api/lib/droits');
const {construire}=require('../api/server');
let app;
(async()=>{
 await require('../api/tests/_base').preparerBases();D._viderCache();app=construire({logger:false,limiteConnexion:1000});await app.ready();
 const hash=await require('../api/lib/mdp').hacher('Recette-DOM-Fictive');
 const uid=(await pool.query("insert into noyau.utilisateurs(identifiant,nom_complet,mot_de_passe_hash,doit_changer_mdp) values('dom-fictif','Recette fictive',$1,false) returning id",[hash])).rows[0].id;
 await pool.query("insert into noyau.utilisateur_roles select $1,id from noyau.roles where code='rh_paie'",[uid]);
 const token=(await app.inject({method:'POST',url:'/api/auth/connexion',payload:{identifiant:'dom-fictif',mot_de_passe:'Recette-DOM-Fictive'}})).json().jeton;
 const id=(await pool.query("insert into rh.personnes(matricule,nom,prenom) values('DOM-FICTIF','Nom fictif <script>','Essai') returning id")).rows[0].id;
 const p=(await pool.query("insert into prod.postes(atelier_id,code,libelle,type) select id,'DOM-FICTIF','Poste fictif','assemblage' from prod.ateliers where code='maille' returning id")).rows[0].id;
 const produit=(await pool.query("insert into pf.produits(reference,code_article,numero,annee,sexe) select 'P99926H',code,999,2026,'H' from pf.codes_article where code='P' returning id")).rows[0].id;
 const of=(await pool.query("insert into prod.of(numero,produit_id) values('OF-DOM-FICTIF',$1) returning id",[produit])).rows[0].id;
 const appels=[];
 const api=async(method,url,payload)=>{appels.push({method,url,payload});const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+token}});if(r.statusCode>=400)throw new Error(r.body);return r.json();};
 await api('POST',`/api/paie/salaries/${id}/verrou`,{});
 await api('POST',`/api/paie/salaries/${id}/contrats`,{version:0,type:'CDI',debut:'2026-01-01',mode:'mensuel',profil:'26j',salaire:1500,regime:48,diviseur_hs:208,motif:'Contrat fictif DOM'});
 await api('POST',`/api/paie/salaries/${id}/affectations`,{version:1,poste_id:Number(p),debut:'2026-01-01',motif:'Affectation fictive DOM'});
 await api('PUT',`/api/paie/salaries/${id}/variables/2026-11`,{version:2,variables:{avances:20},note:'Saisie fictive DOM'});
 const dom=new JSDOM('<main id="m"></main><dialog id="fen"><form id="fen-form"></form></dialog>',{runScripts:'outside-only',url:'https://recette.invalid/'}),w=dom.window,$=s=>w.document.querySelector(s);
 let soumettre;const erreurs=[];
 Object.assign(w,{
  ECRANS:{},$:s=>$(s),api,voit:()=>true,peut:()=>true,iso:()=> '2026-11-01',md:v=>Number(v).toFixed(3),
  esc:v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
  entete:(t,s,actions='')=>`<h1>${t}</h1><p>${s}</p>${actions}`,
  rechercheHtml:()=>'<input id="recherche">',toast:(t,err)=>{if(err)erreurs.push(t);},route:()=>{},
  grandeFenetre:(html,fn)=>{$('#fen-form').innerHTML=html;$('#fen').open=true;soumettre=fn;}
 });
 $('#fen').close=()=>{$('#fen').open=false;$('#fen').dispatchEvent(new w.Event('close'));};
 w.eval(fs.readFileSync(require('node:path').join(__dirname,'../web/erp-rh-paie.js'),'utf8'));
 const attendre=()=>new Promise(r=>setTimeout(r,30));
 await w.ECRANS.salariesRh($('#m'));$('#m [data-salarie]').click();await attendre();
 A.ok($('#fen-form').textContent.includes('Aucun pont atelier'));A.equal($('#fen-form script'),null,'nom échappé');
 [...w.document.querySelectorAll('button')].find(b=>b.textContent==='Lier au registre atelier').click();await attendre();
 $('#rp-motif').value='Liaison fictive DOM';A.equal(await soumettre($('#fen-form')),true);
 A.equal((await pool.query('select count(*)::int n from rh.ponts_atelier')).rows[0].n,1);
 const ouvrier=(await pool.query('select ouvrier_id from rh.ponts_atelier where personne_id=$1',[id])).rows[0].ouvrier_id;
 await pool.query("insert into prod.pointages(of_id,partie,ouvrier_id,debut,fin) values($1,1,$2,'2026-11-05 08:00Z','2026-11-05 12:00Z')",[of,ouvrier]);
 const sourceAtelier=JSON.stringify((await pool.query('select * from prod.pointages')).rows);
 $('#fen').close();await attendre();
 await w.ECRANS.preparationPaie($('#m'));
 A.ok($('#m [data-registres]'),'entrée registres intégrée');
 const bouton=(sel)=>{const b=$(sel);A.ok(b,sel);b.click();};
 const ouvrirReg=async()=>{bouton('#m [data-registres]');await attendre();};
 const action=async nom=>{bouton(`[data-rg-action="${nom}"]`);await attendre();};
 const envoyer=async()=>{A.equal(await soumettre($('#fen-form')),true);$('#fen').close();await attendre();};
 await ouvrirReg();await action('presence');$('#rg-date').value='2026-11-02';$('#rg-heures').value='8';$('#rg-motif').value='Présence fictive DOM';await envoyer();
 await ouvrirReg();A.match($('#fen-form').textContent,/2026-11-02/);await action('credit');$('#rg-date').value='2026-11-01';$('#rg-jours').value='2';$('#rg-source').value='Décision fictive DOM';$('#rg-motif').value='Crédit fictif DOM';await envoyer();
 await ouvrirReg();await action('demande');$('#rg-lignes').value='2026-11-03;1\n2026-11-04;0.5';$('#rg-motif').value='Demande fictive DOM';await envoyer();
 await ouvrirReg();bouton('[data-rg-decision="valider"]');await attendre();$('#rg-motif').value='Validation fictive DOM';await envoyer();
 await ouvrirReg();A.match($('#rg-solde').textContent,/0\.500/);await action('financement');$('#rg-nature').value='pret';$('#rg-capital').value='100';$('#rg-lignes').value='2026-11;50\n2026-12;50';$('#rg-motif').value='Prêt fictif DOM';await envoyer();
 await ouvrirReg();await action('retenues');A.match($('#fen-form').textContent,/Retenues manuelles/);$('#fen').close();
 // Rapprochement explicite d'une retenue manuelle avant application de l'échéancier.
 await api('POST',`/api/paie/salaries/${id}/verrou`,{});let v=(await api('GET',`/api/paie/salaries/${id}`)).version;
 await api('PUT',`/api/paie/salaries/${id}/variables/2026-11`,{version:v,variables:{avances:0,prets:0},note:'Rapprochement fictif'});await api('DELETE',`/api/paie/salaries/${id}/verrou`);
 await ouvrirReg();await action('retenues');$('#rg-confirmer').checked=true;$('#rg-motif').value='Application explicite fictive DOM';await envoyer();
 A.equal((await api('GET',`/api/paie/salaries/${id}/variables/2026-11`)).variables.prets,50);
 await ouvrirReg();await action('retenues');A.match($('#fen-form').textContent,/déjà appliqu/i);$('#fen').close();
 await ouvrirReg();await action('import');A.match($('#fen-form').textContent,/2026-11-05/);$('#rg-confirmer').checked=true;$('#rg-motif').value='Copie atelier fictive DOM';await envoyer();
 await ouvrirReg();A.match($('#fen-form').textContent,/4\.000/);await action('import');$('#rg-confirmer').checked=true;$('#rg-motif').value='Réimport fictif DOM';await envoyer();
 A.equal((await api('GET',`/api/paie/salaries/${id}/registres/2026-11`)).presences.length,2);
 A.equal(JSON.stringify((await pool.query('select * from prod.pointages')).rows),sourceAtelier);
 A.ok($('#m [data-preparatoires]'));$('#m [data-preparatoires]').click();await attendre();
 $('#rp-motif').value='Premier préparatoire DOM';A.equal(await soumettre($('#fen-form')),true);
 const creation=appels.filter(x=>x.method==='POST'&&/preparatoires\/2026-11$/.test(x.url)).at(-1);A.deepEqual(Object.keys(creation.payload).sort(),['motif','version']);
 $('#fen').close();await attendre();$('#m [data-preparatoires]').click();await attendre();
 A.ok($('#rp-historique a[href$=".pdf"]'));$('#rp-historique [data-instantane]').click();await attendre();A.match($('#rp-instantane').textContent,/Net indicatif/);
 const href=$('#rp-historique a').getAttribute('href');const pdf=await app.inject({method:'GET',url:href,headers:{authorization:'Bearer '+token}});A.equal(pdf.statusCode,200);fs.writeFileSync('/tmp/opencode/rh-preparatoire-recette.pdf',pdf.rawPayload);
 // Une erreur de création après prise du bail ne doit pas laisser le verrou détenu.
 $('#rp-motif').value='Erreur fictive contrôlée';
 const ancienApi=w.api;w.api=async(method,url,payload)=>{if(method==='POST'&&/preparatoires\/2026-11$/.test(url))throw new Error('Échec fictif attendu');return ancienApi(method,url,payload);};
 await A.rejects(soumettre($('#fen-form')),/Échec fictif attendu/);w.api=ancienApi;
 $('#fen').close();await attendre();
 A.equal((await pool.query("select count(*)::int n from noyau.verrous where entite='rh_salarie' and entite_id=$1",[String(id)])).rows[0].n,0);
 $('#fen').close();[...w.document.querySelectorAll('button')].find(b=>b.textContent==='État préparatoire du mois').click();await attendre();A.match($('#fen-form').textContent,/1500\.000/);
  $('#fen').close();$('#ri-importer').click();await attendre();
  const excel=require('../api/lib/xlsx').classeur([{nom:'Presences',lignes:[['Matricule','Date','Etat','Heures','Motif'],['DOM-FICTIF','2026-11-12','Présence',7.5,'Présence collective fictive']]}]);
  Object.defineProperty($('#ri-fichier'),'files',{value:[new w.File([excel],'presences-fictives.xlsx')],configurable:true});$('#ri-fichier').dispatchEvent(new w.Event('change'));
  A.equal(await soumettre($('#fen-form')),false);A.ok($('#ri-confirmer'));A.match($('#fen-form').textContent,/DOM-FICTIF/);$('#ri-confirmer').checked=true;
  A.equal(await soumettre($('#fen-form')),true);A.equal((await pool.query("select heures::float8 h from rh.presences where personne_id=$1 and jour='2026-11-12'",[id])).rows[0].h,7.5);
  A.equal(JSON.stringify((await pool.query('select * from prod.pointages')).rows),sourceAtelier);
  w.nettoyerRhPaie();A.equal($('#fen-form').textContent,'');A.equal($('#rp-preparation').textContent,'');A.deepEqual(erreurs,[]);
 console.log('Recette DOM réelle : dossier, pont, présences, crédit sourcé, demande/validation/solde, échéancier, aperçu bloquant, application/rejeu, aperçu atelier, préparatoire/PDF/état, échappement et nettoyage : OK.');
 dom.window.close();
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();await pool.end();});
