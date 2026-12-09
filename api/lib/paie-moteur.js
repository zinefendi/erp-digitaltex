'use strict';

// Pure calculation only: no database, no network and no implicit legal approval.
const PROFILS = Object.freeze({
  '26j': Object.freeze({jours:26,heures:208,semaine:[1,2,3,4,5,6]}),
  '22j': Object.freeze({jours:22,heures:176,semaine:[1,2,3,4,5]})
});
const arrondi = x => Math.round((Number(x)+Number.EPSILON)*1000)/1000;
function dateValide(x,nom) {
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x))throw new Error(`${nom} : date invalide`);
  const d=new Date(x+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==x)throw new Error(`${nom} : date inexistante`);
}
function nombre(x,nom,max=1e9) {
  if (x === null || x === '' || typeof x === 'boolean' || !['number','string'].includes(typeof x)) throw new Error(`${nom} : nombre requis`);
  const n=Number(x);
  if (!Number.isFinite(n)||n<0||n>max) throw new Error(`${nom} : valeur hors limites`);
  return n;
}
function periode(mois) {
  if (typeof mois!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(mois)) throw new Error('période invalide');
  return {debut:mois+'-01',fin:new Date(Date.UTC(Number(mois.slice(0,4)),Number(mois.slice(5)),0)).toISOString().slice(0,10)};
}
function calendrier(mois,profil) {
  const p=PROFILS[profil];if(!p)throw new Error('profil inconnu');
  const {debut,fin}=periode(mois);const jours=[];
  for(let d=new Date(debut+'T00:00:00Z');d.toISOString().slice(0,10)<=fin;d.setUTCDate(d.getUTCDate()+1)) {
    jours.push({date:d.toISOString().slice(0,10),travaille:p.semaine.includes(d.getUTCDay())});
  }
  return jours;
}
function proposition2026() {
  // WORKING PROPOSAL ONLY. Every figure must be reviewed before integration.
  return {debut:'2026-01-01',fin:'2026-12-31',valide:false,source:'Proposition de travail — validation comptable et conventionnelle requise',
    cnss_salarie:9.18,fonds_salarie:0.5,cnss_employeur:16.57,fonds_employeur:0.5,at:null,tfp:1,foprolos:1,
    frais_taux:10,frais_plafond:2000,css:0.5,css_exoneration:5000,
    bareme:[[5000,0],[10000,15],[20000,25],[30000,30],[40000,33],[50000,36],[70000,38],[null,40]]};
}
function verifierRegles(r) {
  if(!r||typeof r!=='object'||!Array.isArray(r.bareme)||!r.bareme.length)throw new Error('règles ou barème absent');
  for(const k of ['cnss_salarie','fonds_salarie','cnss_employeur','fonds_employeur','tfp','foprolos','frais_taux','css'])nombre(r[k],k,100);
  for(const k of ['frais_plafond','css_exoneration'])nombre(r[k],k);
  if(r.at!==null)nombre(r.at,'at',100);
  let precedent=0;
  r.bareme.forEach(([limite,taux],i)=>{
    nombre(taux,'taux du barème',100);
    if(limite===null){if(i!==r.bareme.length-1)throw new Error('barème : tranche ouverte non finale');}
    else {nombre(limite,'borne du barème');if(limite<=precedent)throw new Error('barème : bornes non croissantes');precedent=limite;}
  });
  if(r.bareme.at(-1)[0]!==null)throw new Error('barème : tranche finale ouverte requise');
}
function impotAnnuel(revenu,r) {
  verifierRegles(r);revenu=nombre(revenu,'revenu');let total=0,precedent=0;
  for(const [limite,taux] of r.bareme){const haut=limite===null?revenu:Math.min(revenu,limite);total+=Math.max(0,haut-precedent)*taux/100;if(limite===null||revenu<=limite)break;precedent=limite;}
  return arrondi(total);
}
function classerHeures(heures,regime,partiel=false) {
  heures=nombre(heures,'heures hebdomadaires',168);regime=nombre(regime,'régime',48);
  if(regime===0)throw new Error('régime nul');
  if(typeof partiel!=='boolean')throw new Error('temps partiel : booléen requis');
  const x={normales:Math.min(heures,regime),hs25:0,hs50:0,hs75:0};
  if(partiel)x.hs50=Math.max(0,heures-regime);
  else if(regime===48)x.hs75=Math.max(0,heures-48);
  else {x.hs25=Math.max(0,Math.min(heures,48)-regime);x.hs50=Math.max(0,heures-48);}
  return x;
}
function calculer(c,v,r,mois) {
  const dates=periode(mois);verifierRegles(r);
  dateValide(r.debut,'règles début');dateValide(r.fin,'règles fin');
  if(!r.debut||!r.fin||r.debut>dates.debut||r.fin<dates.fin)throw new Error('règles non applicables à la période');
  dateValide(c.debut,'contrat début');if(c.fin)dateValide(c.fin,'contrat fin');
  if(c.fin&&c.fin<c.debut)throw new Error('contrat : dates inversées');
  if(c.debut>dates.fin||(c.fin&&c.fin<dates.debut))throw new Error('contrat hors de la période');
  const p=PROFILS[c.profil];if(!p)throw new Error('profil inconnu');
  if(!['mensuel','journalier','horaire'].includes(c.mode))throw new Error('mode de rémunération non pris en charge');
  const salaire=nombre(c.salaire,'salaire');
  const absence=nombre(v.absence_jours??0,'absence',p.jours);
  nombre(v.conge_jours??0,'congé',p.jours);
  if(absence+Number(v.conge_jours??0)>p.jours)throw new Error('Absences et congés dépassent le profil mensuel');
  if(['heures_normales','heures_payees','hs0','hs25','hs50','hs75','hs100'].reduce((s,k)=>s+nombre(v[k]??0,k,744),0)>744)throw new Error('Total des heures du mois excessif');
  const diviseur=nombre(c.diviseur_hs,'diviseur HS');if(!diviseur)throw new Error('diviseur HS nul');
  const regime=nombre(c.regime,'régime',48);if(!regime)throw new Error('régime nul');
  const blocages=[];
  if(r.valide!==true||!r.source?.trim())blocages.push('Règles non validées ou source absente');
  if(r.at===null)blocages.push('Taux accident du travail absent : coût incomplet');
  if(!c.debut||c.debut>dates.debut||(c.fin&&c.fin<dates.fin))blocages.push('Entrée ou sortie en cours de mois : proratisation à traiter explicitement');
  if(v.revenus_externes||v.regime_special)blocages.push('Situation fiscale ou régime spécial non pris en charge');
  let base;
  if(c.mode==='mensuel')base=salaire*(p.jours-absence)/p.jours;
  else if(c.mode==='horaire')base=salaire*(nombre(v.heures_normales,'heures normales',744)+nombre(v.heures_payees??0,'heures payées',744));
  else base=salaire*nombre(v.jours_payes,'jours payés',31);
  base=arrondi(base);
  const horaire=c.mode==='horaire'?salaire:c.mode==='journalier'?salaire/8:salaire/diviseur;
  let hs=0;
  for(const [cle,taux] of [['hs0',1],['hs25',1.25],['hs50',1.5],['hs75',1.75],['hs100',2]])hs+=nombre(v[cle]??0,cle,744)*horaire*taux;
  hs=arrondi(hs);
  let brut=base+hs,assiette_cnss=brut,imposable=brut,nature=0;
  if(v.rubriques!==undefined&&!Array.isArray(v.rubriques))throw new Error('rubriques : liste requise');
  for(const ligne of v.rubriques??[]){
    if(!ligne||!ligne.libelle?.trim())throw new Error('rubrique sans libellé');
    for(const flag of ['nature','cotisable','imposable'])if(typeof ligne[flag]!=='boolean')throw new Error(`rubrique : ${flag} doit être explicite`);
    const m=nombre(ligne.montant,'montant de rubrique');brut+=m;
    if(ligne.cotisable)assiette_cnss+=m;if(ligne.imposable)imposable+=m;if(ligne.nature)nature+=m;
  }
  brut=arrondi(brut);assiette_cnss=arrondi(assiette_cnss);nature=arrondi(nature);
  const cnss=arrondi(assiette_cnss*r.cnss_salarie/100),fonds=arrondi(assiette_cnss*r.fonds_salarie/100);
  // Flat monthly annualisation only. Cumulative regularisation is not implemented.
  const apres_social=Math.max(0,imposable-cnss-fonds);
  const frais_annuels=Math.min(apres_social*12*r.frais_taux/100,r.frais_plafond);
  const deductions_annuelles=nombre(v.deductions_annuelles??0,'déductions annuelles');
  const revenu_annuel=Math.max(0,apres_social*12-frais_annuels-deductions_annuelles);
  const irpp=arrondi(impotAnnuel(revenu_annuel,r)/12);
  const css=apres_social*12-deductions_annuelles<=r.css_exoneration?0:arrondi(revenu_annuel*r.css/100/12);
  const avances=nombre(v.avances??0,'avances'),prets=nombre(v.prets??0,'prêts');
  const net=arrondi(brut-cnss-fonds-irpp-css-nature-avances-prets);
  if(net<0)blocages.push('Net négatif : retenues à réexaminer');
  const detail_charges={cnss:arrondi(assiette_cnss*r.cnss_employeur/100),fonds:arrondi(assiette_cnss*r.fonds_employeur/100),
    at:r.at===null?null:arrondi(assiette_cnss*r.at/100),tfp:arrondi(brut*r.tfp/100),foprolos:arrondi(brut*r.foprolos/100)};
  const charges=arrondi(Object.values(detail_charges).reduce((s,x)=>s+(x??0),0));
  blocages.push('Annualisation mensuelle simplifiée : régularisation annuelle et référence comptable non implémentées');
  return {periode:mois,profil:c.profil,base,hs,brut,assiette_cnss,nature,cnss,fonds,frais_annuels:arrondi(frais_annuels),revenu_annuel:arrondi(revenu_annuel),irpp,css,avances,prets,net,detail_charges,charges,cout:arrondi(brut+charges),cout_complet:r.at!==null,blocages,definitif_autorise:false};
}
module.exports={PROFILS,arrondi,calendrier,proposition2026,impotAnnuel,classerHeures,calculer};
