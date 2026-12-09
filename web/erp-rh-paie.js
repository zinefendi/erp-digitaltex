'use strict';
// Écrans intégrés à la coquille existante. Aucun stockage navigateur de données RH.
(() => {
 let generation=0,bail=null,revision=0,dialogue=0;
 $('#fen')?.addEventListener('close',()=>{dialogue++;});
 const obsolete='Opération RH obsolète';
 // Le formulaire partagé reste le même nœud DOM : son contenu et sa révision
 // identifient la fenêtre, même si une autre fenêtre réutilise les mêmes IDs.
 function contexte(){const g=generation,d=dialogue,f=$('#fen-form'),enfant=f?.firstChild,ouvert=$('#fen')?.open;return ()=>g===generation&&d===dialogue&&f===$('#fen-form')&&enfant===f?.firstChild&&ouvert===$('#fen')?.open;}
 const toast=(message,...suite)=>{if(message!==obsolete)window.toast(message,...suite);};
 const api=async(method,url,body)=>{
  const courant=contexte();let r;
  try{r=await window.api(method,url,body);}catch(e){if(!courant())throw new Error(obsolete);throw e;}
  if(!courant()){
   // Une prise de bail reçue après fermeture/déconnexion doit être libérée,
   // sans libérer un bail du même salarié désormais détenu par une autre fenêtre.
   if(method==='POST'&&url.endsWith('/verrou')&&(!bail||url!==racine(bail.id)+'/verrou'))window.api('DELETE',url).catch(()=>{});
   throw new Error(obsolete);
  }
  return r;
 };
 const grandeFenetre=(html,fn)=>{
  dialogue++;const r=window.grandeFenetre(html,async f=>{const courant=contexte();try{const x=await fn(f);return courant()?x:false;}catch(e){if(!courant()||e.message===obsolete)return false;throw e;}});
  $('#fen-form').onclick=null;
  return r;
 };
 const liberer=(attendu=bail)=>{if(attendu&&bail===attendu){bail=null;window.api('DELETE',racine(attendu.id)+'/verrou').catch(()=>{});}};
 window.nettoyerRhPaie=()=>{generation++;revision++;liberer();const d=$('#fen');if(d?.open)d.close();if($('#fen-form'))$('#fen-form').replaceChildren();$('#fen-mini')?.remove();if(typeof FEN_MINI!=='undefined')FEN_MINI=false;$('#rp-liste')?.replaceChildren();$('#rp-preparation')?.replaceChildren();};
 function suivreBail(proprietaire){const d=$('#fen');d.addEventListener('close',()=>liberer(proprietaire),{once:true});}
 const racine=id=>`/api/paie/salaries/${id}`;
 const champ=(nom,label,val='',type='text',extra='')=>`<div class="champ"><label for="rp-${nom}">${label}</label><input id="rp-${nom}" name="${nom}" type="${type}" value="${esc(val??'')}" ${extra}></div>`;
 const choix=(nom,label,val,options)=>`<div class="champ"><label for="rp-${nom}">${label}</label><select id="rp-${nom}" name="${nom}">${options.map(([v,t])=>`<option value="${esc(v)}" ${String(val)===String(v)?'selected':''}>${esc(t)}</option>`).join('')}</select></div>`;
 const pied=label=>`<div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Fermer</button>${label?`<button class="btn" value="ok">${label}</button>`:''}</div>`;
 const erreur='<div class="msg err" hidden role="alert"></div>';
 const avertissement='<div class="msg info">Préparation uniquement : paramètres non validés, régularisation annuelle absente, aucun bulletin définitif ni déclaration.</div>';
 async function editer(id,ouvrir,preparation=false){
   const courant=contexte(),proprietaire={id};try {await api('POST',racine(id)+'/verrou',{});bail=proprietaire;const s=preparation?{id}:await api('GET',racine(id));if(!courant()){liberer(proprietaire);return;}await ouvrir(s);if(bail===proprietaire)suivreBail(proprietaire);}catch(e){liberer(proprietaire);toast(e.message,true);}
 }
 function apres(id){toast('Enregistrement préparatoire effectué.');route();}
 function formDossier(s){
  const d=s.dossier||{};
  grandeFenetre(`<h3>Dossier confidentiel — ${esc(s.matricule)} · ${esc(s.nom)}</h3>${erreur}<p class="mute">CIN, CNSS et coordonnées bancaires réservées aux comptes habilités. Ces informations ne déclenchent aucune déduction fiscale automatique.</p><div class="grille2">
   ${champ('cin','CIN',d.cin,'text','maxlength="30"')}${champ('cnss','N° CNSS',d.cnss,'text','maxlength="30"')}${champ('naissance','Date de naissance',d.naissance,'date')}${champ('telephone','Téléphone',d.telephone,'text','maxlength="30"')}
   ${champ('rib','RIB',d.rib,'text','maxlength="40"')}${champ('adresse','Adresse',d.adresse,'text','maxlength="300"')}
   ${choix('situation_familiale','Situation familiale',d.situation_familiale||'non_renseignee',[['non_renseignee','Non renseignée'],['celibataire','Célibataire'],['marie','Marié(e)'],['divorce','Divorcé(e)'],['veuf','Veuf / veuve']])}
   ${choix('chef_famille','Chef de famille (à contrôler)',d.chef_famille?'oui':'non',[['non','Non'],['oui','Oui']])}${champ('enfants','Nombre d’enfants déclaré',d.enfants??0,'number','min="0" max="30" step="1" required')}</div>${pied('Enregistrer le dossier')}`,async f=>{
    const dossier={};for(const k of ['cin','cnss','telephone','rib','adresse','situation_familiale'])dossier[k]=f.elements.namedItem(k).value.trim();
    dossier.naissance=f.elements.namedItem('naissance').value||null;dossier.chef_famille=f.elements.namedItem('chef_famille').value==='oui';dossier.enfants=+f.elements.namedItem('enfants').value;
    await api('PUT',racine(s.id)+'/dossier',{version:s.version,dossier});apres(s.id);return true;
  });
 }
 function formContrat(s){
  grandeFenetre(`<h3>Nouveau contrat / nouvelle rémunération — ${esc(s.matricule)}</h3>${erreur}<p class="mute">Clôturez d’abord l’ancienne période si nécessaire. L’historique est conservé. Le montant est le brut mensuel, journalier ou horaire selon le mode choisi.</p><div class="grille2">
   ${choix('type','Type de contrat','CDI',[['CDI','CDI'],['CDD','CDD'],['autre','Autre — régime à contrôler']])}${choix('mode','Mode de rémunération','mensuel',[['mensuel','Mensuel'],['journalier','Journalier'],['horaire','Horaire']])}
   ${champ('debut','Début d’effet *','','date','required')}${champ('fin','Fin prévue','','date')}
   ${choix('profil','Profil de paie','26j',[['26j','26 jours / 208 h — lundi à samedi'],['22j','22 jours / 176 h — lundi à vendredi']])}${champ('salaire','Salaire brut de base (DT) *','','number','min="0" max="1000000000" step="0.001" required')}
   ${choix('regime','Régime hebdomadaire','48',[[48,'48 heures'],[40,'40 heures']])}${champ('diviseur_hs','Diviseur mensuel des HS',208,'number','min="0.000001" max="744" step="0.000001" required')}
   ${champ('justification','Justification du diviseur dérogatoire','','text','maxlength="300"')}${champ('convention','Convention collective (à vérifier)','','text','maxlength="150"')}
   ${champ('categorie','Catégorie','','text','maxlength="80"')}${champ('echelon','Échelon','','text','maxlength="80"')}${champ('motif','Motif de création / évolution *','','text','minlength="3" maxlength="300" required')}</div>
   <p class="mute small">Le profil de jours ne change pas automatiquement le régime hebdomadaire. Un mois complet reste mensualisé malgré le calendrier réel.</p>${pied('Enregistrer la période')}`,async f=>{
    const b={version:s.version};for(const k of ['type','mode','profil','debut','justification','convention','categorie','echelon','motif'])b[k]=f.elements.namedItem(k).value.trim();
    b.fin=f.elements.namedItem('fin').value||null;for(const k of ['salaire','regime','diviseur_hs'])b[k]=+f.elements.namedItem(k).value;
    await api('POST',racine(s.id)+'/contrats',b);apres(s.id);return true;
   });
  $('#rp-regime').onchange=()=>{$('#rp-diviseur_hs').value=(+$('#rp-regime').value*52/12).toFixed(6);};
 }
  async function formAffectation(s){
  const postes=await api('GET','/api/paie/postes');if(!postes.length)return toast('Aucun poste actif. Créez-le dans Production › Usines et postes.',true);
   grandeFenetre(`<h3>Affectation au poste — ${esc(s.matricule)}</h3>${erreur}<p class="mute">Affectation RH principale, datée. Si le pont atelier est activé, le poste et l’activité sont résolus à la date du jour (Tunis), sans changer les tâches d’OF ni les pointages existants.</p><div class="grille2">
   ${choix('poste_id','Usine / poste',postes[0].id,postes.map(p=>[p.id,`${p.usine} — ${p.libelle}`]))}${champ('debut','Début *','','date','required')}${champ('fin','Fin','','date')}${champ('motif','Motif *','','text','minlength="3" maxlength="300" required')}</div>${pied('Enregistrer l’affectation')}`,async f=>{
    await api('POST',racine(s.id)+'/affectations',{version:s.version,poste_id:+f.elements.namedItem('poste_id').value,debut:f.elements.namedItem('debut').value,fin:f.elements.namedItem('fin').value||null,motif:f.elements.namedItem('motif').value.trim()});apres(s.id);return true;
   });
  }
  function formPont(s){
   grandeFenetre(`<h3>Pont atelier — ${esc(s.matricule)}</h3>${erreur}<p>Cette liaison est conservée. Aucun rapprochement par nom. Indiquez l’identifiant de l’ouvrier existant (RH › Personnes / Atelier), ou laissez vide pour créer volontairement un ouvrier technique. S’il existe déjà un lien, la création sera refusée.</p><p class="mute">Sans affectation RH en cours, ou si la personne, le poste ou l’usine est inactif, l’ouvrier lié sera indisponible. Les anciens OF et pointages restent inchangés.</p><div class="grille2">${champ('ouvrier_id','Identifiant de l’ouvrier existant (facultatif)','','number','min="1" step="1"')}${champ('motif','Motif *','','text','required minlength="3" maxlength="300"')}</div>${pied('Confirmer la liaison atelier')}`,async f=>{
    const o=f.elements.namedItem('ouvrier_id').value;await api('POST',racine(s.id)+'/pont-atelier',{version:s.version,ouvrier_id:o?+o:null,motif:f.elements.namedItem('motif').value.trim()});apres(s.id);return true;
   });
  }
 function cloturer(s,part,l){
  grandeFenetre(`<h3>Clôturer la période — ${esc(s.matricule)}</h3>${erreur}<p>Cette clôture conserve la ligne et son historique. Elle ne constitue pas une rupture juridique du contrat.</p><div class="grille2">${champ('fin','Dernier jour inclus *',l.fin||'','date',`required min="${esc(l.debut)}"`)}${champ('motif','Motif *','','text','required minlength="3" maxlength="300"')}</div>${pied('Clôturer la période')}`,async f=>{
   await api('POST',racine(s.id)+`/${part}/${l.id}/cloturer`,{version:s.version,fin:f.elements.namedItem('fin').value,motif:f.elements.namedItem('motif').value.trim()});apres(s.id);return true;
  });
 }
 async function fiche(id){
  const g=generation,s=await api('GET',racine(id)),mod=peut('paie.salaries','modifier'),cre=peut('paie.salaries','creer');if(g!==generation)return;
  const hist=(l,part)=>l.length?`<div style="overflow:auto"><table><thead><tr><th>Période</th><th>${part==='contrats'?'Rémunération':'Poste'}</th><th>Détails</th><th></th></tr></thead><tbody>${l.map(x=>`<tr><td>${esc(x.debut)} → ${esc(x.fin||'sans fin')}</td><td>${part==='contrats'?`${esc(x.type)} · ${md(x.salaire)} DT / ${esc(x.mode)}`:`${esc(x.usine)} · ${esc(x.poste)}`}</td><td>${part==='contrats'?`${esc(x.profil)} · ${x.regime} h/semaine · diviseur ${x.diviseur_hs}<br>${esc(x.convention)} · ${esc(x.categorie)} · ${esc(x.echelon)}`:esc(x.motif)}</td><td>${mod?`<button type="button" class="btn ghost sm" data-part="${part}" data-clot="${x.id}">Clôturer</button>`:''}</td></tr>`).join('')}</tbody></table></div>`:'<p class="mute">Aucune période enregistrée.</p>';
  grandeFenetre(`<h3>${esc(s.matricule)} — ${esc(s.prenom)} ${esc(s.nom)}</h3><p class="mute">Dossier ${s.dossier?'renseigné':'à compléter'} · version ${s.version} · accès confidentiel</p>
   <div class="row-f">${mod?'<button type="button" class="btn ghost" id="rp-dossier">Identité et coordonnées</button>':''}${cre?'<button type="button" class="btn" id="rp-contrat">+ Contrat / rémunération</button>':''}${mod?'<button type="button" class="btn ghost" id="rp-affectation">+ Affectation</button>':''}</div>
   <h3 style="margin-top:24px">Contrats et rémunérations</h3>${hist(s.contrats,'contrats')}<h3 style="margin-top:24px">Affectations aux postes</h3>${hist(s.affectations,'affectations')}${pied('')}`,()=>true);
   const pont=document.createElement('div');pont.className='msg info';pont.textContent=s.pont_atelier?`Pont atelier actif : ouvrier n° ${s.pont_atelier.ouvrier_id}. Le poste suit les dates RH ; les anciens pointages restent inchangés.`:'Aucun pont atelier : les affectations RH ne changent pas encore le registre des ouvriers.';
   $('#fen-form').append(pont);
   if(mod&&!s.pont_atelier){const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent='Lier au registre atelier';b.onclick=()=>editer(id,formPont);pont.append(document.createElement('br'),b);}
   if(mod){$('#rp-dossier').onclick=()=>editer(id,formDossier);$('#rp-affectation').onclick=()=>editer(id,x=>formAffectation(x).catch(e=>toast(e.message,true)));}
  if(cre)$('#rp-contrat').onclick=()=>editer(id,formContrat);
  document.querySelectorAll('[data-clot]').forEach(b=>b.onclick=()=>editer(id,x=>cloturer(x,b.dataset.part,x[b.dataset.part].find(l=>String(l.id)===b.dataset.clot))));
  }
  async function preparatoires(id,periode){
   const g=generation,liste=await api('GET',racine(id)+`/preparatoires/${periode}`);if(g!==generation)return;
   grandeFenetre(`<h3>Bulletins préparatoires — ${esc(periode)}</h3>${erreur}${avertissement}<p>Chaque révision conserve les données enregistrées, le contrat, les règles et le résultat de sa création. Une nouvelle saisie ne réécrit jamais un ancien préparatoire.</p><div id="rp-historique">${liste.length?`<table><thead><tr><th>Révision</th><th>Création</th><th>Motif</th><th></th></tr></thead><tbody>${liste.map(x=>`<tr><td>${x.revision}</td><td>${esc(x.cree_le)}</td><td>${esc(x.motif)}</td><td><button type="button" class="btn ghost sm" data-instantane="${x.id}">Consulter</button> <a class="btn ghost sm" href="${racine(id)}/preparatoires/${periode}/${x.id}.pdf" target="_blank" rel="noopener">PDF préparatoire</a></td></tr>`).join('')}</tbody></table>`:'<p>Aucun préparatoire figé pour ce mois.</p>'}</div><div id="rp-instantane"></div>${peut('paie.bulletins','creer')?`${champ('motif','Motif de la nouvelle révision *','','text','minlength="3" maxlength="300" required')}<p class="mute">Figer utilise seulement les variables déjà enregistrées en base. Fermez et enregistrez d’abord toute saisie non sauvegardée.</p>`:''}${pied(peut('paie.bulletins','creer')?'Figer un nouveau préparatoire':'')}`,async f=>{
     const proprietaire={id};try{
      await api('POST',racine(id)+'/verrou',{});bail=proprietaire;
     if(g!==generation)return false;
     const x=await api('GET',racine(id)+'/version-preparatoire');if(g!==generation)return false;
     await api('POST',racine(id)+`/preparatoires/${periode}`,{version:x.version,motif:f.elements.namedItem('motif').value.trim()});toast('Instantané préparatoire conservé. Aucun paiement ni déclaration.');return true;
     }finally{liberer(proprietaire);}
   });
   $('#rp-historique').onclick=async e=>{const b=e.target.closest('[data-instantane]');if(!b)return;try{const x=await api('GET',racine(id)+`/preparatoires/${periode}/${b.dataset.instantane}`);if(g!==generation||!$('#rp-instantane'))return;$('#rp-instantane').innerHTML=`<h3>Révision ${x.revision} — données figées</h3>`+resultat(x.instantane.resultat);}catch(e){toast(e.message,true);}};
  }
  async function etatPreparatoire(periode){
   const g=generation,x=await api('GET','/api/paie/etat-preparatoire?periode='+encodeURIComponent(periode));if(g!==generation)return;
   grandeFenetre(`<h3>État préparatoire — ${esc(periode)}</h3>${avertissement}<p>${esc(x.base)}</p><p>${x.salaries.length} salarié(s) préparé(s). Les personnes sans instantané ne sont pas comptées.</p><table><thead><tr><th>Salarié</th><th>Révision</th><th>Brut indicatif</th><th>Net indicatif</th></tr></thead><tbody>${x.salaries.map(s=>`<tr><td>${esc(s.salarie.matricule)} — ${esc(s.salarie.nom)}</td><td>${s.revision}</td><td>${md(s.resultat.brut)}</td><td>${md(s.resultat.net)}</td></tr>`).join('')}</tbody><tfoot><tr><th colspan="2">Total indicatif DT</th><th>${md(x.totaux.brut)}</th><th>${md(x.totaux.net)}</th></tr></tfoot></table><p class="mute">Coût partiel : ${md(x.totaux.cout)} DT. Régularisation annuelle absente ; aucun export déclaratif.</p>${pied('')}`,()=>true);
  }
  const rgChamp=(nom,label,type='text',val='',extra='')=>`<div class="champ"><label for="rg-${nom}">${label}</label><input id="rg-${nom}" name="${nom}" type="${type}" value="${esc(val)}" ${extra}></div>`;
  const rgMotif=()=>rgChamp('motif','Motif obligatoire','text','','required minlength="3" maxlength="300"');
  function rgForm(id,version,titre,contenu,url,collecter){
   const g=generation;
   grandeFenetre(`<h3>${esc(titre)}</h3>${erreur}${avertissement}${contenu}${rgMotif()}${pied('Confirmer l’enregistrement')}`,async f=>{
    if(!f.reportValidity())return false;
    const b={version,motif:f.elements.namedItem('motif').value.trim(),...collecter(f)};
    const proprietaire={id};try{await api('POST',racine(id)+'/verrou',{});bail=proprietaire;if(g!==generation)return false;await api('POST',racine(id)+url,b);toast('Registre préparatoire enregistré. Aucune paie définitive.');return true;}finally{liberer(proprietaire);}
   });
  }
  async function rgApercu(id,version,periode,type){
   const g=generation,url=type==='import'?`/presences/${periode}/import-atelier`:`/retenues/${periode}`,x=await api('GET',racine(id)+url);if(g!==generation)return;
   const bloque=x.blocages.length||type==='import'&&!x.jours.length||type==='retenues'&&x.deja_applique;
   const detail=type==='import'?`<p>Heures constatées seulement : aucune absence, HS ou variable de paie déduite automatiquement.</p>${x.jours.length?`<table><thead><tr><th>Date</th><th>Heures constatées</th></tr></thead><tbody>${x.jours.map(j=>`<tr><td>${esc(j.date)}</td><td>${md(j.heures)}</td></tr>`).join('')}</tbody></table>`:'<p>Aucun pointage clos à importer.</p>'}`:`<p>Avances : ${md(x.avances)} DT · Prêts : ${md(x.prets)} DT.</p><p>${x.deja_applique?'Échéances déjà appliquées : aucun ajout supplémentaire.':'Remplacement des zéros explicitement enregistrés uniquement. Aucun cumul avec une retenue manuelle. Cette application préparatoire ne constate pas un paiement.'}</p>`;
   if(bloque){grandeFenetre(`<h3>Aperçu ${type==='import'?'atelier':'des retenues'}</h3>${avertissement}${detail}<ul>${x.blocages.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>${pied('')}`,()=>true);return;}
   rgForm(id,version,type==='import'?'Confirmer la copie des pointages':'Confirmer les retenues du mois',`${detail}<p>L’aperçu sera revérifié côté serveur. Aucun pointage OF ne sera modifié.</p><label><input type="checkbox" id="rg-confirmer" name="confirmer" required> Je confirme explicitement cette opération pour ${esc(periode)}.</label>`,url,f=>({confirmer:f.elements.namedItem('confirmer').checked,empreinte:x.empreinte}));
  }
  async function registres(id,periode){
   const g=generation,x=await api('GET',racine(id)+`/registres/${periode}`);if(g!==generation)return;
   const mod=peut('paie.elements','modifier'),val=peut('paie.elements','valider');
   const action=(code,label,autorise=mod)=>autorise?`<button type="button" class="btn ghost sm" data-rg-action="${code}">${label}</button>`:'';
   grandeFenetre(`<h3>Registres RH — ${esc(periode)}</h3>${avertissement}<p>Version ${x.version}. Aucun report automatique vers la paie, sauf les échéances explicitement confirmées. Les pointages d’OF restent intacts.</p>
    <h3>Présences journalières</h3><div class="row-f">${action('presence','Saisir / corriger un jour')}${action('import','Aperçu pointages atelier')}</div>${x.presences.length?`<table><thead><tr><th>Date</th><th>État</th><th>Heures constatées</th><th>Source</th></tr></thead><tbody>${x.presences.map(p=>`<tr><td>${esc(p.date)}</td><td>${esc(p.etat)}</td><td>${md(p.heures)}</td><td>${esc(p.source)}</td></tr>`).join('')}</tbody></table>`:'<p>Aucune présence saisie pour ce mois.</p>'}
    <h3>Congés</h3><p id="rg-solde">Crédités au ${esc(x.conges.date_solde)} : ${md(x.conges.credites)} j · Validés réservés : ${md(x.conges.debites)} j · Disponible : ${md(x.conges.solde)} j.</p><p class="mute">${esc(x.conges.avertissement)}</p><div class="row-f">${action('credit','Créditer des droits explicites',val)}${action('demande','Nouvelle demande')}</div>
    <details><summary>Crédits sourcés (${x.conges.credits.length})</summary><ul>${x.conges.credits.map(c=>`<li>${esc(c.date)} : ${md(c.jours)} j — ${esc(c.source)}</li>`).join('')}</ul></details>
    <table><thead><tr><th>Demande</th><th>Jours explicitement demandés</th><th>État</th><th>Décision</th></tr></thead><tbody>${x.conges.demandes.map(d=>`<tr><td>${esc(d.id)}</td><td>${d.jours.map(j=>`${esc(j.date)} (${md(j.quotite)} j)`).join('<br>')}</td><td>${esc(d.statut)}</td><td>${val?(['demandee','validee'].includes(d.statut)?`${d.statut==='demandee'?['valider','refuser'].map(a=>`<button type="button" class="btn ghost sm" data-rg-decision="${a}" data-ligne="${d.id}">${a==='valider'?'Valider':'Refuser'}</button>`).join(''):''}<button type="button" class="btn ghost sm" data-rg-decision="annuler" data-ligne="${d.id}">Annuler</button>`:''):''}</td></tr>`).join('')}</tbody></table>
    <h3>Avances et prêts préparatoires</h3><div class="row-f">${action('financement','Nouvel échéancier')}${action('retenues','Aperçu / appliquer les retenues')}</div><p class="mute">Capital et échéances explicitement saisis ; aucun décaissement ni règlement constaté. Une échéance appliquée est protégée contre le double cumul.</p>
    <table><thead><tr><th>Nature / capital DT</th><th>Échéances</th><th>État</th><th></th></tr></thead><tbody>${x.financements.map(f=>`<tr><td>${f.nature==='pret'?'Prêt':'Avance'} ${md(f.capital)}</td><td>${f.echeances.map(e=>`${esc(e.periode)} : ${md(e.montant)} DT${e.applique?' (appliquée)':''}`).join('<br>')}</td><td>${f.annule?'Annulé':'Enregistré'}</td><td>${mod&&!f.annule&&!f.echeances.some(e=>e.applique)?`<button type="button" class="btn ghost sm" data-rg-annuler="${f.id}">Annuler</button>`:''}</td></tr>`).join('')}</tbody></table>${pied('')}`,()=>true);
   $('#fen-form').onclick=async e=>{try{
    const b=e.target.closest('[data-rg-action],[data-rg-decision],[data-rg-annuler]');if(!b)return;
    const a=b.dataset.rgAction;
    if(a==='presence')rgForm(id,x.version,'Présence journalière',`${rgChamp('date','Date','date',periode+'-01','required')}<div class="champ"><label>État</label><select id="rg-etat" name="etat"><option value="presence">Présence</option><option value="absence">Absence constatée</option><option value="repos">Repos</option></select></div>${rgChamp('heures','Heures constatées (sans classification HS)','number',0,'required min="0" max="24" step="0.001"')}`,'/presences',f=>({date:f.elements.namedItem('date').value,etat:f.elements.namedItem('etat').value,heures:+f.elements.namedItem('heures').value}));
    if(a==='credit')rgForm(id,x.version,'Crédit explicite de congés',`<p>Aucune acquisition automatique. Saisissez seulement les droits accordés et leur source vérifiée. Le crédit est conservé en ajout seul.</p>${rgChamp('date','Date d’effet','date',periode+'-01','required')}${rgChamp('jours','Jours crédités','number','','required min="0.001" max="366" step="0.001"')}${rgChamp('source','Source / décision','text','','required minlength="3" maxlength="300"')}`,'/conges/credits',f=>({date:f.elements.namedItem('date').value,jours:+f.elements.namedItem('jours').value,source:f.elements.namedItem('source').value.trim()}));
    if(a==='demande')rgForm(id,x.version,'Demande de congé',`<p>Une ligne par jour : date;quotité (1 ou 0.5). Ne comptez que les jours explicitement demandés ; aucun calendrier légal n’est supposé.</p><div class="champ"><label for="rg-lignes">Jours demandés</label><textarea id="rg-lignes" name="lignes" required rows="6" maxlength="8000" placeholder="2026-11-03;1"></textarea></div>`,'/conges/demandes',f=>({jours:rgLignes(f).map(([date,q])=>({date,quotite:+q}))}));
    if(a==='financement')rgForm(id,x.version,'Échéancier préparatoire',`<div class="champ"><label>Nature</label><select id="rg-nature" name="nature"><option value="avance">Avance</option><option value="pret">Prêt</option></select></div>${rgChamp('capital','Capital DT','number','','required min="0.001" max="1000000000" step="0.001"')}<p>Une ligne par mois : année-mois;montant DT. La somme exacte doit égaler le capital. Aucun intérêt, taux ou échéancier légal inventé.</p><div class="champ"><label for="rg-lignes">Échéances</label><textarea id="rg-lignes" name="lignes" required rows="6" maxlength="2000" placeholder="2026-11;50.000"></textarea></div>`,'/financements',f=>({nature:f.elements.namedItem('nature').value,capital:+f.elements.namedItem('capital').value,echeances:rgLignes(f).map(([periode,m])=>({periode,montant:+m}))}));
    if(a==='import'||a==='retenues')await rgApercu(id,x.version,periode,a);
    if(b.dataset.rgDecision)rgForm(id,x.version,'Décision sur la demande',`<p>Décision : ${esc(b.textContent)}. Le solde et les chevauchements seront contrôlés côté serveur. Aucun effet automatique sur les variables de paie.</p>`,`/conges/demandes/${b.dataset.ligne}/decision`,()=>({decision:b.dataset.rgDecision}));
    if(b.dataset.rgAnnuler)rgForm(id,x.version,'Annuler cet échéancier','<p>Possible seulement avant toute application ; l’historique reste conservé.</p>',`/financements/${b.dataset.rgAnnuler}/annuler`,()=>({}));
   }catch(e){toast(e.message,true);}};
  }
  function rgLignes(f){return f.elements.namedItem('lignes').value.trim().split(/\r?\n/).filter(x=>x.trim()).map(x=>{const p=x.trim().split(';').map(v=>v.trim());if(p.length!==2||!p[0]||!p[1]||!Number.isFinite(Number(p[1])))throw new Error('Chaque ligne doit contenir une date ou un mois ; une valeur numérique.');return p;});}
 ECRANS.salariesRh=async m=>{
  if(!voit('salaires')){m.innerHTML='<div class="msg err">Accès aux salaires individuels requis.</div>';return;}
  const g=generation,L=await api('GET','/api/paie/salaries');if(g!==generation)return;
  m.innerHTML=entete('Dossiers salariés','Identité confidentielle, contrats et rémunérations datés, affectations aux postes. Créez d’abord la personne dans RH › Personnes.',rechercheHtml('Matricule, nom, prénom…'))+'<div class="panneau" id="rp-liste" style="overflow:auto"></div>';
  const dess=()=>{const q=$('#recherche').value.toLowerCase(),l=L.filter(x=>`${x.matricule} ${x.nom} ${x.prenom}`.toLowerCase().includes(q));$('#rp-liste').innerHTML=l.length?`<table><thead><tr><th>Matricule</th><th>Salarié</th><th>Dossier</th><th>État</th><th></th></tr></thead><tbody>${l.map(s=>`<tr><td>${esc(s.matricule)}</td><td><b>${esc(s.nom)} ${esc(s.prenom)}</b></td><td>${s.dossier_renseigne?'Renseigné':'À compléter'}</td><td>${s.actif?'Actif':'Inactif'}</td><td><button class="btn ghost sm" data-salarie="${s.id}">Ouvrir le dossier</button></td></tr>`).join('')}</tbody></table>`:'<div class="vide">Aucune personne. Utilisez RH › Personnes.</div>';};
  $('#recherche').oninput=dess;dess();m.onclick=e=>{const b=e.target.closest('[data-salarie]');if(b)fiche(+b.dataset.salarie).catch(x=>toast(x.message,true));};
 };
 const nombres=[['absence_jours','Absences non rémunérées (jours)'],['conge_jours','Congés rémunérés (jours, suivi seulement)'],['jours_payes','Jours payés (mode journalier)'],['heures_normales','Heures normales (mode horaire)'],['heures_payees','Heures payées non travaillées (horaire)'],['hs0','HS sans majoration'],['hs25','HS +25 %'],['hs50','HS +50 %'],['hs75','HS +75 %'],['hs100','HS +100 %'],['avances','Avances à retenir (DT)'],['prets','Échéance prêt à retenir (DT)']];
 function resultat(x){return `${avertissement}<div class="chiffres">${[['Brut indicatif',x.brut],['Net indicatif',x.net],['Coût patronal partiel',x.cout]].map(([l,v])=>`<div class="chiffre"><b>${md(v)} DT</b><span>${l}</span></div>`).join('')}</div><ul>${x.blocages.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>`;}
 async function formVariables(s,periode){
  const g=generation,x=await api('GET',racine(s.id)+`/variables/${periode}`),v=x.variables;if(g!==generation)return;s=x.salarie;
  if(!x.contrat){liberer();grandeFenetre(`<h3>Variables enregistrées — ${esc(periode)}</h3><p>${esc(x.controles.join(' '))}</p><pre>${esc(JSON.stringify(v,null,2))}</pre>${pied('')}`,()=>true);return;}
  let lignes=(v.rubriques||[]).map(l=>({...l}));const mod=peut('paie.elements','modifier');
  grandeFenetre(`<h3>Préparation ${esc(periode)} — ${esc(s.matricule)}</h3>${erreur}${avertissement}<p>${esc(x.contrat.profil)} · ${esc(x.contrat.mode)} · base ${md(x.contrat.salaire)} DT. Ne saisissez pas les mêmes heures en heures normales et en HS. Jours payés et heures normales : saisie explicite obligatoire selon le mode.</p><div class="grille2">${nombres.map(([k,l])=>champ(k,l,v[k]??'','number',`min="0" max="${k.endsWith('jours')?26:k==='jours_payes'?31:['avances','prets'].includes(k)?1000000000:744}" step="0.001" ${(k==='heures_normales'&&x.contrat.mode==='horaire')||(k==='jours_payes'&&x.contrat.mode==='journalier')?'required':''} ${mod?'':'disabled'}`)).join('')}
   ${choix('revenus_externes','Autres revenus à examiner',v.revenus_externes?'oui':'non',[['non','Non'],['oui','Oui — calcul incomplet']])}${choix('regime_special','Régime spécial / situation à examiner',v.regime_special?'oui':'non',[['non','Non'],['oui','Oui — calcul incomplet']])}</div>
   <h3>Primes, remboursements et avantages</h3><p class="mute small">Les caractères cotisable, imposable et avantage en nature doivent être déterminés par le responsable paie. Aucune exonération n’est présumée.</p><div id="rp-rubriques"></div>${mod?'<button type="button" class="btn ghost sm" id="rp-plus">+ Rubrique</button>':''}
   ${champ('note','Note de contrôle',x.note,'text','maxlength="500"')}<div id="rp-resultat"></div><div class="pied">${peut('paie.bulletins','creer')?'<button type="button" class="btn ghost" id="rp-simuler">Simuler la saisie affichée</button>':''}<button class="btn ghost" value="annuler" formnovalidate>Fermer</button>${mod?'<button class="btn" value="ok">Enregistrer les variables</button>':''}</div>`,async f=>{
    if(!f.reportValidity())return false;await api('POST',racine(s.id)+'/verrou',{});await api('PUT',racine(s.id)+`/variables/${periode}`,{version:s.version,variables:lireVariables(f),note:f.elements.namedItem('note').value.trim()});apres(s.id);return true;
   });
  function lireLignes(){document.querySelectorAll('#rp-rubriques [data-ligne]').forEach(row=>{const l=lignes[+row.dataset.ligne];for(const k of ['libelle','montant'])l[k]=row.querySelector(`[data-k="${k}"]`).value;for(const k of ['nature','cotisable','imposable'])l[k]=row.querySelector(`[data-k="${k}"]`).checked;});}
  function dess(){ $('#rp-rubriques').innerHTML=lignes.map((l,i)=>`<div class="panneau" data-ligne="${i}" style="padding:12px;margin-bottom:10px"><div class="grille2"><div class="champ"><label>Libellé</label><input aria-label="Libellé rubrique ${i+1}" data-k="libelle" value="${esc(l.libelle)}" required maxlength="100" ${mod?'':'disabled'}></div><div class="champ"><label>Montant DT</label><input aria-label="Montant rubrique ${i+1}" data-k="montant" type="number" min="0" step="0.001" value="${esc(l.montant)}" required ${mod?'':'disabled'}></div></div><div class="row-f">${[['nature','Avantage en nature'],['cotisable','Cotisable'],['imposable','Imposable']].map(([k,t])=>`<label><input data-k="${k}" type="checkbox" ${l[k]?'checked':''} ${mod?'':'disabled'}> ${t}</label>`).join('')}${mod?`<button class="btn ghost sm" type="button" data-retirer="${i}">Retirer</button>`:''}</div></div>`).join('');}
  function lireVariables(f){lireLignes();const b={};for(const [k] of nombres){const val=f.elements.namedItem(k).value;if(val!=='')b[k]=+val;}b.revenus_externes=f.elements.namedItem('revenus_externes').value==='oui';b.regime_special=f.elements.namedItem('regime_special').value==='oui';b.rubriques=lignes.map(l=>({...l,montant:+l.montant}));return b;}
  dess();if(mod){$('#rp-plus').onclick=()=>{lireLignes();if(lignes.length>=100)return;lignes.push({libelle:'',montant:0,nature:false,cotisable:true,imposable:true});dess();};$('#rp-rubriques').onclick=e=>{const b=e.target.closest('[data-retirer]');if(b){lireLignes();lignes.splice(+b.dataset.retirer,1);dess();}};}
  if($('#rp-simuler'))$('#rp-simuler').onclick=async()=>{try{const f=$('#rp-simuler').closest('form');if(!f.reportValidity())return;const r=await api('POST','/api/paie/simuler',{periode,contrat:{mode:x.contrat.mode,profil:x.contrat.profil,salaire:x.contrat.salaire,regime:x.contrat.regime,diviseur_hs:x.contrat.diviseur_hs,debut:x.contrat.debut,fin:x.contrat.fin},variables:lireVariables(f)});$('#rp-resultat').innerHTML=resultat(r);}catch(e){toast(e.message,true);}};
 }
  function importerPresences(periode){
   const url='/api/paie/presences/import-excel/'+encodeURIComponent(periode);
   const lireFichier=f=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('Lecture du fichier impossible.'));r.readAsDataURL(f);});
   let revisionFichier=0;
   grandeFenetre(`<h3>Importer les présences — ${esc(periode)}</h3>${erreur}${avertissement}<p>Utilisez l’onglet <b>Presences</b> du modèle Excel : Matricule, Date, Etat, Heures, Motif. Une ligne par salarié et par date du mois sélectionné. Fichier .xlsx uniquement, 2 Mio et 5000 lignes maximum, sans formule ni macro.</p><p>Aucun jour omis ne devient une absence. Aucun congé, pointage d’OF ou variable de paie modifié. Les corrections de lignes existantes demanderont une confirmation distincte.</p><div class="champ"><label for="ri-fichier">Fichier Excel des présences</label><input id="ri-fichier" type="file" accept=".xlsx" required></div>${pied('Contrôler le fichier / aperçu')}`,async f=>{
    const fichier=f.querySelector('#ri-fichier')?.files[0];if(!fichier)throw new Error('Choisissez un fichier Excel.');
    if(!/\.xlsx$/i.test(fichier.name)||fichier.size>2*1024*1024)throw new Error('Fichier .xlsx de 2 Mio maximum requis.');
    const courant=contexte(),r=revisionFichier,contenu=await lireFichier(fichier);if(!courant()||r!==revisionFichier)return false;
    const source={nom:fichier.name,contenu},x=await api('POST',url+'/apercu',source);if(!courant()||r!==revisionFichier)return false;
    const erreurs=x.erreurs.length?`<div class="msg err" role="alert"><b>Import interdit : corrigez toutes les erreurs puis choisissez à nouveau le fichier.</b><ul>${x.erreurs.map(e=>`<li>Ligne ${esc(e.ligne)} : ${esc(e.message)}</li>`).join('')}</ul></div>`:'';
    const valide=!x.erreurs.length&&x.lignes.length;
    grandeFenetre(`<h3>Aperçu des présences — ${esc(periode)}</h3>${erreur}<p>Fichier : <b>${esc(source.nom)}</b></p>${erreurs}<p>${x.nouvelles} nouvelle(s) · ${x.corrections} correction(s) · ${x.identiques} identique(s), sans modification.</p><p>Aucune écriture avant confirmation. Si les données RH changent, recommencez l’aperçu. Les lignes absentes du fichier restent intactes.</p><div style="overflow:auto;max-height:45vh"><table><thead><tr><th>Ligne</th><th>Matricule / date</th><th>Existant</th><th>Proposition</th><th>Action / motif</th></tr></thead><tbody>${x.lignes.map(l=>`<tr><td>${esc(l.ligne)}</td><td>${esc(l.matricule)}<br>${esc(l.date)}</td><td>${l.avant?`${esc(l.avant.etat)} · ${esc(l.avant.heures)} h<br>${esc(l.avant.source)}<br>${esc(l.avant.motif)}`:'—'}</td><td>${esc(l.etat)} · ${esc(l.heures)} h</td><td>${esc({nouvelle:'Nouvelle',correction:'Correction',identique:'Identique'}[l.action])}<br>${esc(l.motif)}</td></tr>`).join('')}</tbody></table></div>${valide?`${x.corrections?'<p><label><input id="ri-remplacer" type="checkbox" required> J’autorise explicitement le remplacement des présences existantes indiquées ci-dessus, y compris les saisies manuelles ou atelier.</label></p>':''}<p><label><input id="ri-confirmer" type="checkbox" required> Je confirme l’import collectif pour ${esc(periode)}.</label></p>`:''}${pied(valide?'Confirmer l’import collectif':'')}`,async f2=>{
     if(!valide)return true;
     if(!f2.querySelector('#ri-confirmer')?.checked||x.corrections&&!f2.querySelector('#ri-remplacer')?.checked)return false;
     const courant2=contexte(),res=await api('POST',url+'/confirmer',{...source,empreinte:x.empreinte,confirmer:true,remplacer:!!f2.querySelector('#ri-remplacer')?.checked});if(!courant2())return false;
     toast(`${res.enregistrees} présence(s) enregistrée(s) ; ${res.identiques} identique(s) ignorée(s). Aucune variable de paie modifiée.`);route();return true;
    });
    return false; // Le nouvel aperçu remplace le formulaire de sélection partagé.
   });
   $('#ri-fichier').onchange=()=>{revisionFichier++;};
  }
  ECRANS.preparationPaie=async m=>{
  if(!voit('salaires')){m.innerHTML='<div class="msg err">Accès aux salaires individuels requis.</div>';return;}
  let periode=iso().slice(0,7);if(!periode.startsWith('2026-'))periode='2026-11';
  m.innerHTML=entete('Préparation de paie','Variables mensuelles, contrôles communs au calcul et simulation. Les pointages atelier ne sont pas importés automatiquement.',`<div class="champ" style="margin:0"><label for="rp-periode">Mois de préparation</label><input id="rp-periode" type="month" min="2026-01" max="2026-12" value="${periode}"></div>`)+avertissement+'<div id="rp-bilan"></div><div class="panneau" id="rp-preparation" style="overflow:auto"></div>';
   let salaries=[];async function charger(){const req=++revision,g=generation,mois=$('#rp-periode').value;periode=mois;$('#rp-preparation').replaceChildren();try{const x=await api('GET','/api/paie/preparation?periode='+encodeURIComponent(mois));if(req!==revision||g!==generation)return;salaries=x.salaries;$('#rp-bilan').innerHTML=`<p><b>${salaries.length}</b> salarié(s) actif(s) · <b>${salaries.filter(s=>s.saisie).length}</b> saisie(s) enregistrée(s) · <b>${salaries.filter(s=>s.controles.length).length}</b> dossier(s) avec contrôle(s).</p>`;$('#rp-preparation').innerHTML=salaries.length?`<table><thead><tr><th>Salarié</th><th>Profil</th><th>Saisie</th><th>Contrôles</th><th></th></tr></thead><tbody>${salaries.map(s=>`<tr><td><b>${esc(s.nom)} ${esc(s.prenom)}</b><div class="mute small">${esc(s.matricule)}</div></td><td>${esc(s.profil||'—')}</td><td>${s.saisie?'Enregistrée':'À saisir'}</td><td><details><summary>${s.controles.length} point(s)</summary><ul>${s.controles.map(t=>`<li>${esc(t)}</li>`).join('')}</ul></details></td><td><button class="btn ghost sm" data-mois="${mois}" data-variables="${s.id}">Variables du mois</button></td></tr>`).join('')}</tbody></table>`:'<div class="vide">Aucun salarié actif.</div>';}catch(e){if(e.message!==obsolete&&req===revision&&g===generation&&$('#rp-preparation'))$('#rp-preparation').textContent=e.message;}}
   const enrichir=()=>{document.querySelectorAll('#rp-preparation [data-variables]').forEach(b=>{if(b.parentNode.querySelector('[data-registres]'))return;const r=document.createElement('button');r.type='button';r.className='btn ghost sm';r.textContent='Présences / congés / prêts';r.dataset.registres=b.dataset.variables;r.dataset.mois=b.dataset.mois;b.parentNode.append(r);if(peut('paie.bulletins','lire')){const p=document.createElement('button');p.type='button';p.className='btn ghost sm';p.textContent='Préparatoires / PDF';p.dataset.preparatoires=b.dataset.variables;p.dataset.mois=b.dataset.mois;b.parentNode.append(p);}});};
   const etat=document.createElement('button');etat.type='button';etat.className='btn ghost';etat.textContent='État préparatoire du mois';etat.hidden=!peut('paie.bulletins','lire');etat.onclick=()=>etatPreparatoire($('#rp-periode').value).catch(e=>toast(e.message,true));$('#rp-bilan').before(etat);
    if(peut('paie.elements','modifier')){const actions=document.createElement('div');actions.className='row-f';actions.innerHTML='<a id="ri-modele" class="btn ghost" href="/api/paie/presences/modele.xlsx" download="modele-presences.xlsx">Modèle Excel</a><button id="ri-importer" type="button" class="btn">Importer les présences</button>';$('#rp-bilan').before(actions);$('#ri-importer').onclick=()=>importerPresences($('#rp-periode').value);}
    $('#rp-periode').onchange=async()=>{if($('#fen')?.open)$('#fen').close();await charger();enrichir();};await charger();enrichir();m.onclick=async e=>{const r=e.target.closest('[data-registres]');if(r){try{await registres(+r.dataset.registres,r.dataset.mois);}catch(e){toast(e.message,true);}return;}const p=e.target.closest('[data-preparatoires]');if(p){try{await preparatoires(+p.dataset.preparatoires,p.dataset.mois);}catch(e){toast(e.message,true);}return;}const b=e.target.closest('[data-variables]');if(!b)return;const id=+b.dataset.variables,mois=b.dataset.mois;if(peut('paie.elements','modifier'))await editer(id,s=>formVariables(s,mois),true);else try{await formVariables({id},mois);}catch(e){toast(e.message,true);}};
 };
})();
