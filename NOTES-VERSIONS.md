# Notes de version — ERP DIGITAL-TEX

## 0.22.37 — 09/12/2026 22:10 Tunis (nginx + scripts) — CSP report-only, COOP, Permissions-Policy ; sauvegarde hors site prête
- EN-TETES : nouveau fichier `nginx/conf.d/entetes.conf`, inclus par le serveur et par chaque location qui
  definit ses propres en-tetes (nginx n'herite pas des qu'un `add_header` existe au niveau courant). Il porte
  les cinq en-tetes existants plus trois nouveaux :
  - `Content-Security-Policy-Report-Only` : default-src 'self', script 'self' 'unsafe-inline' 'unsafe-eval'
    'wasm-unsafe-eval' blob:, worker blob:, img/font data: blob:, frame-src 'self', object-src 'none',
    base-uri/form-action 'self'. VOLONTAIREMENT en report-only : la coquille a des scripts inline et le
    Studio utilise WebAssembly + workers. Rien n'est bloque ; les violations apparaissent dans la console.
  - `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()` — la camera reste
    autorisee pour la tablette atelier (photo sur l'OF).
  - `Cross-Origin-Opener-Policy: same-origin`.
- Verifie : `nginx -t` OK, rechargement a chaud, en-tetes presents sur `/`, ecran de connexion intact dans un
  vrai Chrome apres le changement.
- SAUVEGARDE HORS SITE : `scripts/sauvegarde-hors-site.sh` (chiffrement par cle PUBLIQUE GPG, envoi SSH ou
  rclone) + `scripts/SAUVEGARDE-HORS-SITE.md` (mode d'emploi, restauration). Il chiffre la derniere sauvegarde
  de la base ET des fichiers, verifie que le resultat est bien un message OpenPGP, journalise chaque etape, et
  s'arrete avec un message clair en cas d'echec. Teste : aller-retour chiffrement/dechiffrement sur un fichier
  de 200 Ko (identique apres dechiffrement), chemin « non configure », chemin « rclone absent ».
  Ligne de cron ecrite mais COMMENTEE : il manque la destination et la cle publique du proprietaire
  (`/opt/erp/.env.sauvegarde`). Rien n'a ete invente.
- DURCISSEMENT : `scripts/DURCISSEMENT-SERVEUR.md` — commandes exactes a coller pour ufw (deny incoming,
  22/80/443, enable), SSH (plus de root, plus de mot de passe) et fail2ban, avec les controles attendus et le
  retour arriere. Constat : ufw installe sans aucune regle, fail2ban absent, `PermitRootLogin yes`.
- Sauvegarde nginx : /opt/erp/sauvegardes/code/app.conf.avant-lot7-*


## 0.22.19 — 09/12/2026 21:25 Tunis (API) — /api/sante ne renseigne plus la pile + 3e copie morte sortie
- `/api/sante` (public) ne renvoie plus que l'etat : `{statut, service, base, base_studio}`. La version de l'API et
  celle de PostgreSQL (16.15) sont retirees : elles renseignaient un visiteur sans compte sur la pile et ses mises
  a jour. La surveillance garde un indicateur simple (`statut: ok|degrade`, HTTP 200 / 503) et le HEALTHCHECK Docker
  continue de fonctionner. La version reste dans les journaux de demarrage et dans ce fichier.
- WEB 0.22.36 : la pastille serveur et la carte de connexion de la coquille affichent « base ok » / « base Studio ok »
  au lieu de « API 0.22.x · PostgreSQL 16.15 ». `erp-coquille.js?v=0.22.36`.
- 3e copie morte sortie de `api/` : `api/studio-src` (208 Ko, copie ancienne de `/opt/erp/studio-src`, non utilisee
  par le Dockerfile ni par les tests — le montage des tests pointe sur `/opt/erp/studio-src`). Meme operation que
  le lot precedent : archive dans `archives/`, puis retrait.
- Tests : 337 cas, 336 OK, 1 echec preexistant (fiche-unique, PDF). Deploiement verifie : image 0.22.19 saine,
  `/api/sante` sans version ni PostgreSQL, `index.html` sert `erp-coquille.js?v=0.22.36`, md5 conteneur = disque.


## 0.22.35 — 09/12/2026 20:35 Tunis (web seul) — DOCS A LA DEMANDE + NOYAU SORTI DE LA PAGE
- `docs-dt.js` (446 Ko, module d'impression des documents) n'est plus charge au demarrage : il ne sert qu'a
  imprimer une facture, un devis, une proforma ou un avoir. Nouveau `chargerDocsDT()` dans `erp-coquille.js`
  (promesse unique, rechargeable apres un echec, message clair si le reseau manque) ; les deux appelants
  (`imprimerFactureDT` de la coquille, `imprimerVente` des ventes) l'attendent au lieu de lever une erreur
  « Module d'impression non charge ». URL versionnee : `/docs-dt.js?v=0.22.35` (cache immuable).
- Les 44 Ko de noyau ecrits en clair dans `index.html` (connexion, `api()`, session, routage des ecrans) partent
  dans `web/erp-noyau.js`, charge en premier et versionne (`?v=0.22.35`). `index.html` : 79 329 -> 34 895 octets.
- Fichiers non versionnes desormais versionnes (convention `?v=`) : `refpick.js`, `grille.js`, `erp-stocks.js`,
  `erp-rh-paie.js`, `erp-production.js`, `erp-fiches.js`, `erp-commandes-studio.js`, `erp-visuels.js`.
  `erp-coquille.js` et `erp-ventes.js` passent a `?v=0.22.35` (modifies).
- MESURE du chargement initial (13 fichiers + HTML, gzip) : 1 070 622 o au depart de l'audit -> 181 392 o,
  soit **-83 %**. Detail : HTML 9 216 o, noyau 13 389 o, coquille 50 275 o, ventes 17 847 o, docs-dt 0 (a la demande).
- Verifie : `node --check` sur les trois fichiers, md5 conteneur nginx = disque pour les 4 fichiers, les 13 scripts
  de la page repondent 200, `/docs-dt.js?v=0.22.35` 200, et l'ecran de connexion s'affiche dans un vrai Chrome
  (titre, champs Identifiant / Mot de passe, bouton « Se connecter ») — preuve que le noyau sorti de la page
  s'execute bien.
- Sauvegarde : /opt/erp/sauvegardes/web-avant-noyau-20261209-174244 (index.html, erp-coquille.js, erp-ventes.js)
- NON VERIFIE : impression d'un document apres connexion (demande un compte) ; parcours complet des ecrans.


## 0.22.34 — 09/12/2026 19:45 Tunis (nginx seul) — COMPRESSION gzip + CACHE IMMUTABLE des fichiers versionnes
- AVANT (mesure du 09/12) : aucun en-tete `content-encoding` — 13 scripts + HTML = 1 070 622 octets transmis en clair.
  Tous les statiques en `cache-control: no-cache`, y compris ceux dont l'URL porte deja une version.
- gzip active (niveau 6, min 800 o) pour texte, CSS, JS, JSON, XML, SVG, wasm ; `gzip_vary on` (Vary: Accept-Encoding).
  Les images et les .glb (deja compresses) restent hors compression.
- NOUVEAU `map $arg_v $cache_versionne` : URL avec `?v=…` -> `public, max-age=31536000, immutable` ;
  sans version -> `no-cache` (revalidation ETag, 304). Applique a la coquille et aux bundles du Studio,
  qui portent tous `?v=` dans leurs pages.
- Fichiers de police (`/fonts/*.woff2`) : nom deja une empreinte -> immutable un an. `fonts.css` reste no-cache.
- APRES, memes URL mesurees : `/` 79 329 -> 21 969 o (-72 %) ; `docs-dt.js` 445 922 -> 185 499 o (-58 %) ;
  `erp-coquille.js?v=0.22.33` 181 727 -> 50 012 o (-72 %) ; `erp-ventes.js?v=0.21.21` 62 816 -> 17 839 o (-72 %).
  Chargement initial total : 1 070 622 -> 365 984 o, soit -66 %.
- Verifie : `nginx -t` OK, rechargement a chaud (aucune coupure), `/` 200, `/studio/` 302 sans session (inchange),
  `/api/sante` no-store (inchange), polices 200 + immutable, `Vary: Accept-Encoding` present.
- Sauvegarde : /opt/erp/sauvegardes/code/app.conf.avant-lot2-20261209-174007
- NON VERIFIE : navigateur reel (pas de Chromium dans la sandbox) ; aucun changement de rendu attendu (en-tetes seuls).


## 0.22.18 — 09/12/2026 18:40 Tunis (API + migrations) — MODULE QUALITE FERME : plus aucune route sans session
- FAILLE CORRIGEE : les 21 routes `/api/qualite/*` repondaient SANS SESSION (audit du jour). Verifie de l'exterieur
  avant correction : `GET /api/qualite/documents` 200 (1 618 o), `/indicateurs` 200, `/revue/2026` 200 (PV de revue
  de direction), `POST /api/qualite/nc` atteignait le controleur (400 au lieu de 401). Apres : les 21 routes -> 401.
- CAUSE : `lib/routes-qualite.js` testait `app.verifierDroit` (fonction inexistante) puis retombait sur
  `Array.isArray(req.droits)` — or `req.droits` est un OBJET `{super_admin, droits, visibilites}` : le test etait
  toujours faux, donc aucun controle. Aucune session n'etait meme chargee.
- CORRECTIF : `app.addHook('preHandler', S.exigerConnexion())` en tete du module (session reelle, mot de passe
  provisoire bloque) + un garde-fou par route avec les actions du catalogue `etat.qualite` :
  `lire` (11 routes de consultation), `creer` (publier un document, NC, action, risque, evaluation fournisseur,
  audit), `modifier` (PATCH d'une NC), `valider` (approbation d'un document, efficacite d'une action, objectif).
  Le journal qualite enregistre desormais l'auteur REEL de la session, plus une valeur du corps de requete.
- MIGRATION 034 : la fonction `etat.qualite` n'existait pas au catalogue. Module 13 « Qualite (ISO 9001) »
  + fonction `etat.qualite` + 5 actions, et attribution a la direction (toutes les actions). Le super administrateur
  a tout par construction. `lib/droits-catalogue.js` est mis a jour en meme temps (source unique, test a l'appui).
- MIGRATION 035 — ECARTS ENTRE LA PROD ET UNE BASE RECONSTRUITE (trouvaille de l'audit) : le schema `qualite`
  complet (9 tables, 8 sequences, 2 vues, 6 fonctions), les tables `reprise.enregistrements` / `reprise.imports`,
  les colonnes `noyau.utilisateurs.pin_maj_le|pin_maj_par` et `prod.of_declarations.rebuts|motif_rebut` (+ contrainte
  et index) avaient ete crees A LA MAIN : une base reconstruite depuis `api/migrations` les perdait. 035 les verse,
  tout en IF NOT EXISTS / CREATE OR REPLACE. PREUVE : schema d'une base neuve migree == schema de production
  (0 objet et 0 colonne d'ecart, comparaison pg_dump des deux bases).
- PIEGE RENCONTRE : `tests/parametres.test.js` fabrique une base `reprise` ancienne (sans `numero`) pour simuler la
  3.3.0 ; 035 complete donc les colonnes manquantes des deux tables avant de poser les index, sinon la migration
  casse sur cette base. `tests/_base.js` remet aussi le schema `qualite` a zero entre deux fichiers de test.
- Tests : 337/337 dont 1 echec PREEXISTANT (fiche-unique, PDF 4 pages au lieu de 2 — reproduit a l'identique sur
  l'image 0.22.17, hors perimetre). Nouveau `tests/qualite-droits.test.js` : 4 tests, 21 routes en 401 sans session,
  403 nommant le droit attendu pour un compte connecte sans droit, catalogue `etat.qualite` present, migration rejouable.
- Sauvegarde : /opt/erp/sauvegardes/db/avant-0.22.18-20261209-165351.dump + sauvegardes/code/avant-0.22.18-*.tgz
- NON VERIFIE : parcours navigateur de `web/qualite.html` avec un compte reel (401 renvoye sans session, comportement
  attendu de la page : message « Session absente ou expiree »).

## Entrées 0.22.8 à 0.22.33 — reconstituées le 09/12/2026
> Ces entrées ont été reconstituées à partir de la compétence `erp-digitaltex`, qui consigne chaque livraison
> avec sa date. Le fichier d'origine a été écrasé par une fausse manœuvre le 09/12/2026 (copie de sécurité
> resynchronisée depuis l'archive du 16/11) : le texte ci-dessous reprend le contenu de la compétence, la mise
> en forme d'origine peut manquer, pas les faits.

## 0.22.33 — 09/12/2026 17:10 Tunis — (web seul) — le filet de 2 s NE purge PAS un chargement lent ; garde 12 s -> 25 s sans perdre la roue.
- Question utilisateur tranchée par test : le filet ne regarde que la **présence** de l'iframe (z2.querySelector('iframe[data-page="…"]')), jamais son état de chargement → une iframe qui charge encore garde sa roue (vérifié, 10 passages du filet pendant 20 s). VRAI défaut voisin corrigé : l'ancien garde de **12 s** REMPLAÇAIT la roue par « ne répond pas », alors que les pages du Studio (1,3 Mo) mettent **6 à 18 s** en réseau réel (journaux 15:36/15:50) → fausse panne. Désormais : garde à **25 s**, la roue est CONSERVÉE et un lien recharger est AJOUTÉ à côté (c.appendChild(b), ne détruit pas le <i>), garde annulé (clearTimeout) dès que load arrive. index.html → erp-coquille.js?v=0.22.33. Tests sur le code livré : **harnais « lent » 35 assertions / 0 échec** (filet ×10 pendant 20 s → roue conservée ; lien à 25 s sans perte de roue ; load à 30 s → message retiré et rien ne revient ; orphelin sans iframe purgé ; iframe déplacée dans une fenêtre .gf-corps → roue conservée) et **cycles+parallèle 539 / 0**. PIÈGES DE HARNAIS À RETENIR : fournir $ (aide de la coquille) et URLSearchParams au contexte vm ; horloge contrôlée obligatoire (avancer(ms) avec timers triés par date) sinon le garde de 25 s ne peut pas être testé ; une assertion « 1 cadre » après une série de cycles doit compter les cadres encore ouverts (le studio reste mémorisé). NON vérifié : navigateur réel.

## 0.22.31/0.22.32 — 09/12/2026 17:05 Tunis — (web seul) — aucune entrée « retiré » ni message « chargement… » résiduel, VÉRIFIÉ PAR TEST.
- Deux fuites trouvées et corrigées dans erp-coquille.js : (a) un cadre RECRÉÉ laissait l'ancien .charge de la même page (plusieurs messages empilés) → zone.querySelectorAll('​.charge[data-page="…"]').forEach(c=>c.remove()) juste avant d'en créer un ; (b) un cadre retiré du DOM par un autre chemin que la croix laissait son message → oublierCadre purge aussi le .charge, et le filet de 2 s supprime tout .charge dont l'iframe n'existe plus (z2.querySelector('iframe[data-page=…]')). Harnais de test (faux DOM minimal, className + dataset camelCase obligatoires, sinon les sélecteurs [data-page] ne matchent jamais) : harness.js sur le VPS (/tmp/harness.js, exécuté dans erp-api) — 4 pages × 10 cycles ouverture → chargement → fermeture + 2 cas de cadre détaché = **TOUT_OK**, 0 échec ; assertions : 1 seul message pendant le chargement, 0 après, etatCadres() vide après fermeture (jamais de retire:true présent), filet de sécurité ne laisse rien. PIÈGE DE TEST : journalctl-style, un faux DOM sans className (affecté directement par le code) rend le test FAUX-négatif ; et le harnais doit extraire le code LIVRÉ (slice('const CADRES = {};' → 'const versCadres')) pour tester ce qui est réellement en ligne. index.html → erp-coquille.js?v=0.22.32, studio-fenetres.js?v=0.22.30.

## 0.22.30 — 09/12/2026 16:02 Tunis — (web seul) — garde-fou « cadre détaché » GÉNÉRALISÉ à tous les cadres.
- erp-coquille.js : montrerCadre recrée tout cadre mémorisé mais absent du DOM (!document.contains(f), dataset.retire='1', contentWindow===null) ; window.oublierCadre marque retire=1 avant de détruire ; window.etatCadres() pour le diagnostic ; window.redessiner() (= route) ; viderCadres détache et purge tous les .charge ; **filet de sécurité toutes les 2 s** : tout cadre mémorisé qui n'est plus dans la page est oublié. studio-fenetres.js : NOM couvre les QUATRE cadres (studio, catalogue, **gestion, produits**) et synchroniser boucle sur tous (redemande le cadre à la coquille s'il a disparu alors que son écran est à l'ancre) ; fermer une fenêtre Gestion / Produits finis redirige vers un écran NATIF du module (#commercial/devis, #commercial/articles) au lieu de laisser la zone vide — sinon route() recréerait la fenêtre à l'infini. index.html → erp-coquille.js?v=0.22.30 + studio-fenetres.js?v=0.22.30. Sauvegarde /opt/erp/sauvegardes/web-avant-cadres-general-20261209-160011/. Vérifié : node --check OK, md5 nginx = disque, /api/sante ok. NON vérifié : parcours navigateur. PIÈGE À RETENIR : fermer une fenêtre sur un écran qui EST un cadre sans rediriger vers un écran natif provoque soit un blanc, soit une réouverture immédiate.

## 0.22.29 — 09/12/2026 16:35 Tunis — (web seul) — écran « Infographie › Paramètres produit 3D » VIDE, cause trouvée.
- Symptôme utilisateur : zone centrale entièrement blanche, menu et fil d'Ariane corrects. DIAGNOSTIC (par les journaux) : à 16:25, 16:27, 16:28 la coquille se recharge et crée le cadre Studio (patron-studio.js…), mais **aucune requête parametres.html** depuis 15:36 → le cadre Catalogue n'était jamais (re)chargé. CAUSE : studio-fenetres.js retirer(page) (croix ✕ de la fenêtre) retire l'iframe du DOM **mais CADRES[page] dans erp-coquille.js garde la référence** ; au retour, montrerCadre réutilise un iframe DÉTACHÉ (if (!f) faux) → rien à l'écran, aucune requête. CORRECTIF : (1) coquille : if (f && !f.isConnected) { delete CADRES[page]; f = null; } ; window.oublierCadre(page) exposé et appelé par retirer ; si le cadre ne charge pas en 12 s le message devient « … ne répond pas — recharger » (bouton [data-recharger] délégué) ; (2) fenêtres : une fenêtre réduite se rouvre automatiquement quand on revient sur son écran (ancre location.hash). index.html → erp-coquille.js?v=0.22.29 + studio-fenetres.js?v=0.22.29. Sauvegarde /opt/erp/sauvegardes/web-avant-cadres-vide-20261209-153131/. Vérifié : node --check OK, md5 nginx = disque. NON vérifié : parcours navigateur (à confirmer par l'utilisateur). RÈGLE DURABLE : tout module qui retire un iframe de #cadres doit appeler window.oublierCadre(page) — un cadre détaché encore mémorisé produit un écran blanc SILENCIEUX, sans erreur ni requête (visible seulement dans les journaux nginx par l'ABSENCE de requête).

## 0.22.28 — 09/12/2026 15:35 Tunis — (web seul) — Studio 3D : couleurs blanches + références filtrées par article.
- (1) Couleur par défaut des modèles 3D = BLANC : patron-studio.js this.color="#ffffff" + palette gl avec « Blanc » en premier, parametres.js couleur par défaut et aperçu 3D en blanc ; base STUDIO reglages3d.catalogue.donnees.startColor passé de #161616 à #ffffff, originalColors=false sur les 14 modèles. (2) Étape 2 du Studio : la liste [data-cprod] (xt) filtre les produits finis sur l'ARTICLE du modèle choisi — familyLabel/family + gender comparés à la désignation normalisée (accents retirés), catalogue_id du modèle toujours accepté, repli sur la liste complète si 0 correspondance, P.prod remis à null si la référence sort du filtre, note « Références de l'article X seulement ». PIÈGES : dans ces bundles les accents sont des \xE9 LITTÉRAUX (chercher « Blanc cass », pas « Blanc cassé ») ; une ancre contenant plusieurs espaces doit être une REGEX (</select></div>\s*\$\{xt\.length) ; node n'existe pas sur l'hôte → docker cp + docker exec erp-api node --check. Sauvegarde /opt/erp/sauvegardes/web-avant-blanc3d-20261209-143158/. **VALIDÉ UTILISATEUR le 09/12/2026 15:37 : « le Studio affiche bien les modèles en blanc et la liste filtrée par article » — les deux points sont CLOS.** Vérifié : syntaxe OK, md5 nginx = disque, filtre testé sur base réelle (Polo homme → P00226H ; Veste de cuisine femme → V00226F, V00326F), plus contrôle visuel navigateur par l'utilisateur après Ctrl+F5. CONTRÔLE D'ÉTENDUE (09/12 15:47) : preuve par reconstruction — sauvegarde + les 4 remplacements == fichier en ligne (byte pour byte) pour patron-studio.js, et parametres.js inversé (2 chaînes de couleur) == sauvegarde exactement : aucune autre ligne n'a bougé ; produits-finis.js (fiche article), pont-erp.js (liste references-disponibles du modal de liaison), gestion.js, fiches-bandeau.js NON modifiés (mtime 31/10-08/12) ; _refFiltre n'existe que dans patron-studio.js ; API intacte (santé 0.22.17, base+base_studio ok, 0 erreur 45 min, 0 5xx nginx, routes /api/produits et /api/modeles-3d/references-disponibles en 401 sans jeton). MÉTHODE À RETENIR pour prouver l'étendue d'un patch sur un bundle minifié : réappliquer les mêmes remplacements à la sauvegarde en mémoire et comparer au fichier en ligne (identique = aucune autre modification) ; un diff par blocs de 4 Ko est TROMPEUR (décalage de 730 o après insertion). name: erp-digitaltex description: Use for ANY work on the DIGITAL-TEX ERP (évolution réseau de Uniform Studio 3D, app.vethypro.com) — serveur VPS, API Node.js/PostgreSQL, rôles et droits, gestion commerciale, comptabilité clients/fournisseurs, paie tunisienne, production (OF en 3 parties, tablette PWA), BOM, stocks, lookbook, paramètres. Holds the cahier des charges v1.1, the decided architecture, the lot plan and the non-negotiable rules so they never have to be re-explained. ---

## 0.22.27 — 09/12/2026 15:12 Tunis — l'en-tête ERP grandit vraiment (piste auto) + planTravail adapté.
- web/index.html : .app passe de grid-template-rows:56px 1fr à **minmax(56px,auto) 1fr** ; .top reçoit min-height:56px, flex-wrap:wrap, row-gap:6px et padding:6px 14px 6px 0 (box-sizing:border-box → en une seule ligne la hauteur reste 56 px, aucun changement visuel) ; .qui reçoit flex-wrap:wrap. Résultat : quand brand + Pastille serveur + boutons ne tiennent plus (mobile, zoom > ~120 %, fenêtre étroite), les éléments passent à la ligne et la PISTE DE GRILLE grandit d'elle-même — le contenu en dessous se décale en conséquence (1fr restant). web/studio-fenetres.js : planTravail() lit toujours getBoundingClientRect().bottom de header.top (jamais 56/58 en dur), avec r.top > -2 comme garde (en-tête encore ancré en haut) et Math.min(r.bottom, vh) ; retour {x:0, y:haut, w:vw, h:vh - haut} — le bas de la fenêtre tombe EXACTEMENT sur innerHeight, et haut est plafonné à vh - 120 pour ne jamais produire de fenêtre vide. Comme le ResizeObserver (0.22.26) observe header.top, tout passage à la ligne recalcule automatiquement les fenêtres en plein cadre. index.html → studio-fenetres.js?v=0.22.27. Vérifié : node --check OK, grid-template-rows:minmax(56px,auto) 1fr et min-height:56px;padding:6px 14px présents dans le fichier du conteneur nginx, ERP 0.22.17 base ok. NON vérifié : mesure réelle de hauteur dans un navigateur (pas de Playwright ni de Chromium dans la sandbox, le rendu server-side n'exécute pas les iframes de mesure) — la croissance à l'écran reste à confirmer côté utilisateur.

## 0.22.26 — 09/12/2026 15:20 Tunis — recalcul du plein cadre quand l'en-tête ERP change de hauteur.
- Défaut trouvé dans 0.22.25 : le handler resize ne rappelait appliquer() que pour ETAT[p].max, jamais pour ETAT[p].plein → au redimensionnement du navigateur (ou si l'en-tête passait de 56 px à 2 lignes), la fenêtre gardait ses anciens pixels et le gris réapparaissait. CORRECTIF : fonction replacer() qui recouvre max || plein, branchée sur resize + orientationchange (avec 220 ms de délai), plus un ResizeObserver sur header.top via surveillerEntete() (re-sondé toutes les 1 500 ms pour attraper un en-tête remplacé par le routeur). index.html → studio-fenetres.js?v=0.22.26. À RETENIR sur la coquille : .app{grid-template-rows:56px 1fr} fige la piste à 56 px et .top n'a aucune hauteur propre — l'en-tête ne grandit donc pas en pratique, mais planTravail() lit getBoundingClientRect().bottom (jamais la valeur 56) et reste juste si la piste change, si le zoom dépasse ~120 % ou sur mobile. Test logique exécuté dans erp-api sur 5 cas (1920×1080/58, 1366×768/58, 1024×768/96, zoom 1280×720/84, mobile 390×844/120) : dans les 5 cas y + h = innerHeight et x = 0, donc la fenêtre couvre exactement tout le fond gris, sans débordement.

## 0.22.25 — 09/12/2026 15:18 Tunis — la fenêtre Studio 3D s'ouvre en PLEIN CADRE.
- Demande utilisateur : la taille initiale doit couvrir la totalité du fond gris. Ajout de planTravail() dans web/studio-fenetres.js : il lit header.top (en-tête ERP) et renvoie la zone visible {x:0, y:bas de l'en-tête, w:innerWidth, h:innerHeight − y}. defaut() renvoie {...p, plein:true} ; appliquer() traite e.plein en priorité (bords à 0, borderRadius:0, aucune marge). Glisser ou redimensionner calcule d'abord la géométrie courante puis passe plein=false (sinon la fenêtre se remettrait en plein à chaque mouvement). Le bouton □ restaure désormais en plein=true (retour au plein cadre), pas à une taille arbitraire. Mémoire bumpée studio.fenetres.v1 → **v2** pour invalider les anciennes géométries étroites déjà enregistrées chez l'utilisateur. index.html → studio-fenetres.js?v=0.22.25. Vérifié : node --check OK, planTravail ×5 et plein: true présents dans le fichier du conteneur nginx, index 200.

## 0.22.24 — 09/12/2026 15:12 Tunis — fenêtres Windows pour les DIALOGUES INTERNES du Studio (correctif d'un bug 0.22.23).
- Défaut trouvé : studio-fenetres-interne.js définissait les styles #dlg.gf-mod … mais ne posait JAMAIS la classe gf-mod sur #dlg → .dlg-b restait centré par le flex du fond, les left/top du glisser n'avaient aucun effet visible : les sous-fenêtres ne bougeaient pas. CORRECTIF : c.fond.classList.add('gf-mod') dans habiller(), retirée par nettoyer() (appelée par l'observateur et par l'intervalle de 700 ms quand #dlg repasse hidden). Ajouts : bouton **–** (repli à 37 px, contenu conservé), **□** (plein écran 8 px / restauration), **✕** (clique le bouton « Annuler/Fermer » existant pour respecter la logique du bundle), poignée de redimensionnement par coin, mémorisation par TITRE (h3) dans localStorage['studio.dlg.v1'] = {x,y,w,h,max,min} ; double-clic sur la barre = agrandir. Le module est maintenant chargé dans **index.html, parametres.html, produits-finis.html et gestion.html** (les 3 derniers ont bien un #dlg, index.html n'en a pas — sans effet). PIÈGE À RETENIR : un sélecteur CSS conditionné par une classe que le JS n'ajoute jamais ne produit AUCUNE erreur — il faut vérifier la présence effective de la classe dans le fichier servi, pas seulement le CSS.

## 0.22.23 — 09/12/2026 15:05 Tunis — FENÊTRES STYLE WINDOWS DANS LE STUDIO 3D.
- Deux modules remplacent studio-fenetre.js (fenêtre fixe) et studio-tiroir.js (tiroir), **retirés de index.html** : web/studio-fenetres.js (gestionnaire côté coquille) et web/studio/studio-fenetres-interne.js (boîtes de dialogue internes, chargé DANS studio/index.html et studio/parametres.html). FONCTIONS : déplacer (pointer capture sur la barre), redimensionner (8 poignées), réduire → pastille dans une barre des tâches flottante + restauration, agrandir/restaurer (bouton □ et double-clic sur la barre), fermer (✕) ; géométrie mémorisée par fenêtre dans localStorage['studio.fenetres.v1']. Le gestionnaire DÉPLACE l'iframe d'origine dans .gf-corps (jamais de clone : la session et l'état du Studio sont conservés) et la remet dans #cadres quand la coquille la cache. Fermer le Studio garde le dialogue 3 choix (Enregistrer via postMessage enregistrer-maintenant + réponse brouillon-etat, 6 s max) ; fermer Paramètres produit 3D revient au Studio et envoie modele-3d-maj. INTERNE : MutationObserver sur document → dès qu'un #dlg apparaît, .dlg-b reçoit une barre de titre (texte du h3), le déplacement, le redimensionnement par coin, □ et ✕ : la croix CLIQUE le bouton « Annuler/Fermer » existant pour respecter la logique du bundle (aucun accès aux données). PIÈGES : #dlg est en position:fixed;inset:0 (fond) et .dlg-b est centré par flex → passer .dlg-b en position:fixed avec left/top calculés AVANT d'habiller ; les classes .dlg-f/.row doivent rester intactes pour que le bundle retrouve ses boutons ; TiroirModele n'est plus appelé nulle part (vérifié). Vérifié : node --check OK sur les deux fichiers, index.html sans ancien script (0 occurrence), modules présents dans le conteneur nginx (19 065 o / 6 863 o), index + studio en 200 dans le navigateur. NOTE : curl sur /studio/*.html renvoie 302 → / (règle nginx préexistante, sans effet en iframe).

## ? — 09/12/2026 14:56 Tunis — tudio › Paramètres produit 3D — tailles et prix retirés de la fenêtre modèle.
- Décision métier : les **tailles et les prix viennent de la référence reliée** (Commercial › Produits finis) et sont lus après le choix de la référence — plus rien à saisir dans les paramètres du modèle 3D. Modifs dans web/studio/parametres.js (bundle minifié, patcher par SLICES entre ancres ASCII, jamais par regex sur des zones contenant des \xE9 échappés) : (1) bloc <h3>Tailles et prix</h3> → <h3>Fiche technique</h3> remplacé par un simple message d'information (donc : plus de champ « Prix de base », plus de colonne « Prix », plus de « + Ajouter une taille », plus de « Même prix pour toutes », plus de liste « Ajout rapide / grille des tailles ») ; (2) validation d'enregistrement « Ajoutez au moins une taille à … » SUPPRIMÉE — inutile désormais, les tailles ne sont plus saisies ici. PIÈGE : la suppression laisse let n=OS(), orphelin → let n=OS(); sinon SyntaxError: Unexpected token '('. Le gabarit de ligne de la liste des modèles ne contenait déjà aucun prix (vérifié dans le fichier servi) ; le prix qui s'affichait venait du formulaire supprimé. parametres.html → parametres.js?v=0.22.22. TIROIR : web/studio-tiroir.js élargi pour couvrir le gris (innerWidth − 24, innerHeight − 56, marges 12/44 px, #cadres.fn-tiroir padding 0). Vérifié : fichier dans le conteneur nginx = fichier disque (1 193 326 o), node --check OK, ERP 0.22.17 intact. NOTE : curl -I https://app.vethypro.com/studio/parametres.js renvoie 302 vers / (règle nginx) alors que le fichier est bien servi au navigateur via /studio/parametres.html — vérifier la présence dans le conteneur, pas seulement par curl.

## ? — 09/12/2026 14:32 Tunis — orrectif affichage TIROIR « Paramètres produit 3D ».
- Le tiroir (web/studio-tiroir.js) s'affichait comme une bande de ~150 px. CAUSE : une **IFRAME est un élément remplacé** — avec position:absolute + top/bottom + height:auto, la hauteur n'est PAS calculée pour remplir : le navigateur retombe sur la hauteur intrinsèque de 150 px. Ne jamais compter sur height:auto/inset pour dimensionner une iframe. CORRECTIF : ajusterHauteur() calcule la géométrie en pixels (position:fixed, top/right/width/height, min 360 px) depuis zone.getBoundingClientRect(), appelée à l'ouverture (+120 ms, +500 ms), toutes les 400 ms tant que le tiroir est ouvert, et au resize ; relacher() efface les styles inline à la fermeture pour ne pas polluer l'affichage normal des cadres. Vérifié par maquette locale (structure #cadres + 2 iframes) rendue à 1024×640 : le tiroir occupe toute la hauteur utile. index.html → studio-tiroir.js?v=0.22.21.

## 0.22.21 — 09/12/2026 14:10 Tunis — (API + web) — GESTION COMPLÈTE DES CODES PIN TABLETTE, SUPER ADMIN SEULEMENT.
- Colonnes noyau.utilisateurs.pin_maj_le / pin_maj_par. Routes ajoutées dans api/lib/routes-utilisateurs.js, toutes sous ADMIN = S.exigerConnexion({ roles: ['super_admin'] }) (NON délégable — c'est la règle voulue : un rôle personnalisé ne peut pas s'attribuer la gestion des PIN) : GET /api/utilisateurs/pins (état par compte : PIN défini, échecs, verrouillé, sessions ouvertes, rôles — **jamais pin_hash**), GET /api/utilisateurs/pins/journal (audit pin_defini|pin_retire|pin_deverrouille, 80 dernières), DELETE /api/utilisateurs/:id/pin (retrait + révocation des sessions), POST /api/utilisateurs/:id/pin/deverrouiller (PIN seulement, ne touche pas au verrouillage du mot de passe). POST /:id/pin existant complète désormais pin_maj_le/pin_maj_par. WEB : entrée parametres › pins (adminSeul: true) + ECRANS.pins → pagePins() en fin de web/erp-coquille.js ; fonctionsVues filtre sur adminSeul && !estSuperAdmin() et le routeur affiche « réservé à l'administrateur » même par accès direct à l'ancre. estSuperAdmin() lit MOI.roles (codes ou objets). pagePins : cartes PIN actifs / sans PIN / verrouillés, tableau avec actions Définir-Remplacer / Retirer / Déverrouiller, formulaire à double saisie avec refus des PIN triviaux (0000, 1234, répétitions), journal des opérations. index.html → erp-coquille.js?v=0.22.21. Vérifié en production : 10 comptes listés, pin_hash absent de la réponse, 401 sans jeton, déverrouillage OK, journal à 1 ligne, déconnexion 200, ERP 0.22.17 intact. PIÈGE : toute nouvelle fonction de menu doit exister dans ACC.modules[].fonctions sinon fonctionsVues la masque — d'où le adminSeul traité AVANT la vérification lisibles.has(k).

## 0.22.20-bis — 09/12/2026 13:55 Tunis — (tablette) — CLAVIER TACTILE ET REBUT.
- Trois défauts liés, tous corrigés dans web/atelier/atelier.js : (1) type="number" n'ouvre pas le pavé numérique sur iPad/PWA Android → passer à type="text" inputmode="numeric" pattern="[0-9]*" autocomplete/autocorrect/spellcheck="false" enterkeyhint="next", filtrer les non-chiffres à l'input, et rendre TOUTE la cellule cliquable (td pointerup → input.focus()), champs à min-height:52px ; (2) le champ « Motif du rebut » était SOUS le tableau : le clavier tactile le recouvrait → il est remonté AU-DESSUS du tableau (dans formDeclarer), et l'erreur fait scrollIntoView({block:'center'}) ; (3) le service worker met atelier.js en cache avec ignoreSearch: true — il IGNORE donc ?v= : bumper le paramètre ne sert à rien, **il faut changer const CACHE** (atelier-v5 → v6 → v7). PIÈGE DE TEST : display:grid écrase l'attribut hidden (ajouter [hidden]{display:none}). Pour tester la tablette depuis un PC : page de simulation web/atelier/parcours-test.html (publiée, aucun appel réseau) avec un interrupteur « Clavier tactile simulé » qui recouvre le bas de l'écran et un journal du JSON réellement envoyé.

## 0.22.18-bis — 08/12/2026 23:25 Tunis — REBUT DÉCLARÉ À LA TABLETTE (ISO 9001 §8.7 / 9.1).
- Colonnes prod.of_declarations.rebuts (jsonb) + motif_rebut (texte ; CHECK : motif >= 3 car. dès qu'un rebut existe) — migration 003_rebut.sql. RÈGLE DE CALCUL RETENUE : le rebut est **inclus dans qtes** de la déclaration fait (les pièces sont consommées, sinon l'étape n'atteint jamais son objectif) et **exclu** de l'entrée PF de finition, des paquets et des envois. recalculer : objectif d'une étape = total OF − rebuts des étapes précédentes ; étape terminée si nf >= objectif et (finition ou envoyé + rebut de l'étape >= fait). genererPaquets retire le rebut ; annuler une finition ne ressort que les bonnes pièces. Route : rebuts + motif_rebut dans le schéma (QTES) ; codes motif_rebut_manquant, rebut_sur_envoyer, quantite_trop_grande. Tablette web/atelier/atelier.js (?v=0.22.18) : colonne « dont rebut » + champ motif ; contrôle client fait + rebut <= reste. Indicateurs qualite.v_indicateurs_prod : taux de rebut = rebuts / pièces lancées en coupe (12 mois) — PAS l'ancien lancé − validé qui donnait −91 %. Testé sur copie erp_rebut_test (transaction annulée) : 3 refus OK, déclaration fait=25 / rebuts=2 / motif OK, indicateurs 2 pièces / 1 OF. PIÈGES : node absent de l'hôte → docker exec erp-api node ; script dans /tmp ne trouve pas pg → NODE_PATH=/app/node_modules ; /app refuse la copie d'un dossier absent (« marked read-only ») mais accepte un fichier ; sed + apostrophes → Python.

## 0.22.17-bis — 08/12/2026 22:32 Tunis — chemin complet « Rouvrir → fiche en modification » VÉRIFIÉ dans le code.
- Chaîne réelle : bandeau → clic [data-a="cmdvoir"] → fenêtre (les lignes portent data-cedit) ; commande terminee → bouton data-cact="rouvrir" → POST /api/studio/commandes/:id/rouvrir (corps {version, motif}, motif ≥ 3 caractères, **obligatoire**, tracé par ST.auditer('commande_studio_rouverte')) ; la route renvoie vueComplete avec statut = 'en_modification' et incrémente version. Le bandeau ne devine pas : il interroge GET /api/studio/commandes/:id toutes les 1,2 s (90 essais max) et, dès que le statut devient modifiable, clique la ligne ([data-cedit]) puis referme la fenêtre ([data-close], 900 ms après). Garde-fous serveur découverts à cette occasion : le Studio REFUSE la réouverture si la commande est déjà validée côté Gestion sans droit commercial.commandes:valider, ou si elle est engagée (BL / facture / OF) → commande_engagee. D2 refuse aussi toute modification hors en_preparation / en_modification. Version servie : fiches-bandeau.js?v=0.22.17c.

## 0.22.17-bis — 08/12/2026 22:30 Tunis — « Version introuvable » en ouvrant une fiche du bandeau.
- CAUSE (piège majeur, à retenir absolument) : il existe DEUX magasins de versions qui n'ont RIEN à voir. studio.versions (base erp_studio, compositions du Studio, IDs 1…52) et fiches.versions (base erp, module fiches historique, 4 lignes) portent **les mêmes noms de champs** — version_id, numero, config_studio/composition — avec des IDs différents. Le message ouvrir-fiche du bundle lit GET /api/fiches/versions/:id, donc un id de la GESTION ; le bandeau lui envoyait ligne.version_id, un id du STUDIO → 404 « Version introuvable » en rouge (toast oe(x.message,true)). CORRECTIF : ne plus utiliser ouvrir-fiche ; le bandeau passe par le chemin propre du Studio — clic sur [data-a="cmdvoir"] (Voir la commande) puis [data-cedit="<idLigne>"], ce qui déclenche la fonction interne D2 → GET /api/studio/commandes/:id/lignes/:lid → composition correcte. Réessais toutes les 120 ms (8 fois) car la fenêtre se dessine après le clic. RÈGLE MÉTIER découverte : ks() n'autorise la modification que si statut ∈ {en_preparation, en_modification} ; une commande **terminee** (= envoyée à la Gestion commerciale) est figée → il faut « Voir la commande » → « Rouvrir ». Le bandeau affiche désormais ce message clair au lieu d'une erreur rouge. Scripts bumpés ?v=0.22.17b (fiches-bandeau.js, defilement.js).

## 0.22.17-bis — 08/12/2026 22:20 Tunis — (web seul) — bouton « Suivant » du Studio inaccessible.
- Constat utilisateur (capture) : la barre de défilement du panneau de gauche est déjà en bas, mais le bouton « Suivant » reste caché sous le bord. Deux causes possibles couvertes ensemble : il manque de la place sous le dernier bouton, et/ou le panneau dépasse le bas de la fenêtre (contenu coupé). Correctif SANS toucher au bundle : web/studio/defilement.js, chargé dans studio/index.html après bouton-modele.js, injecte son CSS **dans le shadow root de #ps** (l'interface du Studio y vit — un style posé sur document.head ne l'atteint PAS) : il mesure le vrai bouton .next, ajoute l'espace manquant au padding-bottom du .panel (marge 22 px) et plafonne le panneau par max-height s'il dépasse innerHeight ; MutationObserver + intervalle 700 ms. RÈGLE DURABLE : pour styler l'UI du Studio, écrire dans document.getElementById('ps').shadowRoot, jamais dans document.head. Sauvegarde web/studio/index-avant-defilement-*.html.

## 0.22.17 — 08/12/2026 22:05 Tunis — (API + web) — Studio 3D : brouillon automatique, fenêtre, tiroir, promotion. Trois manques corrigés : (1) on ne pouvait pas choisir la fiche à modifier dans une commande multi-fiches ; (2) sortir créer un modèle 3D dans Paramètres produit 3D fermait le Studio et perdait les fiches saisies ; (3) après « Terminer », les fiches restaient des brouillons orphelins. LIVRÉ : table `studio.fiches_brouillon` (base STUDIO, migration `api/migrations-studio/003_fiches_brouillon.sql`) — une ligne par fiche et par auteur, `cle` = `ligne:<id>` ou `nouvelle:<n>`, `etat` brouillon/promu/abandonne, verrou de version, index unique partiel ; routes `GET/PUT/DELETE /api/studio/brouillons` + `POST /purger` (`api/lib/routes-studio-brouillons.js`, exports `promouvoirBrouillons`, `promouvoirCommande`, `purgerBrouillonsAnciens`). WEB, quatre modules POSÉS PAR-DESSUS le bundle (jamais dedans) : `web/studio/fiches-bandeau.js` (bandeau des fiches + autosave 20 s recopiant la clé locale `…autosave`), `web/studio/bouton-modele.js` (« + Créer ce modèle 3D » → renvoie `relier-reference`, donc l'assistant `creerProduitDepuisStudio()` existant, produit resélectionné à la fin), `web/studio-fenetre.js` (Studio en fenêtre avec croix → Enregistrer / Ne pas enregistrer / Annuler), `web/studio-tiroir.js` (Paramètres produit 3D en tiroir 72vw par-dessus le Studio, Échap/croix → `modele-3d-maj`). PROMOTION : `RB.promouvoirCommande(cs, id)` appelée dans la transaction de « Terminer » (`api/lib/routes-commandes-studio.js:290`) → tous les brouillons de la commande passent `promu` avec `ligne_id` (SQL avec sous-requête, vérifié en base réelle : `ligne:47 → ligne_id 47`, `nouvelle:9 → ligne_id NULL`). Tests `studio-brouillons` + `commandes-studio` + `migration-v2` : 14/14. PIÈGES RETENUS : (a) ne PAS modifier `patron-studio.js` pour ces besoins — quatre modules séparés suffisent et se remplacent sans rebuild du bundle ; (b) un test de migration (`migration-v2.test.js`) compare la LISTE des migrations Studio : toute nouvelle migration impose de la mettre à jour ; (c) toute détection d'écran par un drapeau `window.__xxx` doit vérifier qu'il est réellement posé — préférer la présence/visibilité réelle du cadre ; (d) l'UPDATE de promotion doit utiliser une sous-requête, pas un `FROM … LEFT JOIN` avec `coalesce(l.id, …)` (échec silencieux). Écart restant connu : le test `fiche-unique` « lancement d'OF » (`4 !== 2`, `tests/fiche-unique.test.js:150`) est rouge AVANT ce lot, non analysé. Méthode confirmée avec l'utilisateur : travailler DIRECTEMENT sur le VPS, ne plus livrer de fichiers à télécharger ; répondre en français simple et court ; dialoguer court pour réfléchir ensemble au choix technique. Brouillons = 0 en production après le lot ; image `erp-api:0.22.17` ; `/api/sante` → version 0.22.17, base ok, base_studio ok.
- MAJ 08/12/2026 20:22 Tunis : 0.22.16 (web seul) — VALIDÉE UTILISATEUR « ça marche enfin ». Champ Client du Studio 3D : la liste de « Nouvelle commande » est construite par le BUNDLE web/studio/patron-studio.js, PAS par la page — quatre tentatives sur les pages (balise, inline, injection iframe, combo runtime) ne pouvaient rien changer. Correctif : input[data-ncli-txt][list=dl-ncli] + datalist des noms + select[data-ncli] caché portant l'id ; résolution nom→id à la création ; patron-studio.js?v=0.22.16. Config nginx vérifiée : /opt/erp/web monté sur /usr/share/nginx/html, location /studio/ root /usr/share/nginx/html — correcte. Sauvegarde /opt/erp/sauvegardes/web-avant-02216-20261208-191944/. RÈGLES : (1) avant de patcher une page, grep le libellé/placeholder pour savoir QUI construit l'élément ; (2) jamais deux écouteurs de clic concurrents sur un select ; (3) pour un bundle, changer son ?v= dans la page. MAJ 08/12/2026 19:59 Tunis : 0.22.13 (web seul) — cause réelle du « pas de saisie » : deux écouteurs de clic concurrents (pointerdown ouvrait, mousedown qui suit refermait) → un seul gestionnaire, mousedown ignoré <600 ms après un pointerdown. Module INLINE dans les 4 pages studio + balise externe ?v=0.22.13 en secours + any-pointer. RS_VERSION='0.22.13' vérifié dans les pages servies par nginx. Sauvegarde /opt/erp/sauvegardes/web-avant-02213-20261208-185928/. Règles : jamais deux écouteurs de clic concurrents sur un select ; pour une page en iframe, écrire le module DANS la page (le cache navigateur ignore la balise). Note de version pas encore poussée dans NOTES-VERSIONS.md sur le VPS (clé déjà retirée) — à faire à la prochaine session. MAJ 08/12/2026 19:37 Tunis : 0.22.11-ter (web seul) — la recherche clavier atteint enfin les CADRES : le Studio 3D, la Gestion et le Catalogue sont des iframes (/studio/index.html?prix=1), servies depuis le cache du navigateur — cause du « champ Client sans recherche ». Correctif : balise versionnée ?v=0.22.11 + injection du module DANS chaque iframe depuis la coquille ERP (évènement load, MutationObserver, garde data-rs-pose, même origine). Fichiers : web/index.html 942a8c5a… + 4 pages studio ; recherche-select.js inchangé. Sauvegarde /opt/erp/sauvegardes/web-avant-frames-20261208-183718/. Règle à retenir : toute page chargée en iframe doit recevoir le module — soit par sa propre balise versionnée, soit par cette injection. MAJ 08/12/2026 19:22 Tunis : 0.22.11-bis (web seul) — même recherche au clavier dans les écrans STUDIO 3D / INFOGRAPHIE EN LIGNE (/opt/erp/web/studio) : seule la balise <script src="/recherche-select.js"> a été ajoutée avant le premier script de studio/index.html, gestion.html, parametres.html, produits-finis.html — AUCUN bundle recompilé, studio-src intact. 43 listes concernées (parametres.js 19, patron-studio.js 13, gestion.js 11, produits-finis.js 10, produits-finis.html 1). Sauvegarde /opt/erp/sauvegardes/studio-avant-recherche-20261208-182119/. L'application Windows Studio 3D n'est PAS concernée (l'utilisateur parle uniquement de l'ERP en ligne). MAJ 08/12/2026 19:20 Tunis : 0.22.11 DÉPLOYÉE (web seul, API 0.22.10 inchangée, aucune migration) — recherche au clavier dans TOUTES les listes déroulantes : module web/recherche-select.js chargé avant erp-coquille.js (délégation globale, couvre les fenêtres créées après coup) ; on tape les premières lettres, la liste se filtre à chaque frappe (accents ignorés, recherche par code), ↑ ↓ / Entrée / Échap, surlignage, compteur, optgroup conservés, change émis normalement ; clic souris = même liste sur pointeur fin, tablette = natif, data-natif pour neutraliser. 83 listes inventoriées. Tests jsdom 31/31 ; recette navigateur authentifiée à confirmer par l'utilisateur (Ctrl+F5). Sauvegarde /opt/erp/sauvegardes/web-avant-recherche-20261208-181515/. Étapes suivantes possibles : mêmes listes dans Studio 3D Windows et tablette. Avant : MAJ 05/11/2026 13:30 Tunis : 0.22.8 DÉPLOYÉE — fiche client : « Modifier client » → « Enregistrer » avec message, suppression réparée (archivage en bloc annoncé ; échec historique 108 résolu, suite 288/289, recette jetable 16/16) ; inclut en-tête documents (groupe → nom → livraison → Code TVA → téléphone) et 0.22.7 présences. Paie toujours préparatoire ; 0.23.0 en pause. Bis 13:45 : aide déplacée sous le bandeau — boutons Modifier/Supprimer en haut à droite constants (web). VALIDÉE utilisateur 14:03. 14:40 : import champs manquants clients depuis ancien ERP fait (988/1131, audit en base, 6 non trouvés rapportés). 15:55 : fiche client complète dans l'écran (type, devise, FODEC, groupe, RC, pays) et création SANS fenêtre (+ Client = formulaire intégré). 16:40 : devis/proforma — saisie du client avec filtrage alphabétique (datalist) au lieu de la liste déroulante, déployée et vérifiée dans le fichier servi (tar sur canal SSH, SFTP refusait). 16:50 : nouvel avoir — facture d'origine choisie après recherche du client (ses factures, récentes en premier), déployé et vérifié. 17:30 : Stock PF — bouton « Nouveau produit fini » (même API que Commercial, référence P… serveur), déployé et vérifié.**


## 0.22.7 — 01/11/2026 — LOCAL UNIQUEMENT — Import collectif des présences Excel
- Correctifs de revue avant livraison : scanner d’entités XML strict linéaire, recherche bornée et rejet des XML contenant des esperluettes malformées ; tokenizer/attributs sticky et analyse des formats personnalisés linéaire. Formats horaires intégrés 18..21/45..47 et personnalisés heures seules refusés comme dates numériques. Dates 1900/1904/ISO conservées, formules avec cache et gardes ZIP toujours refusées. Cinq tests supplémentaires : lecteur13/13, ciblés65/65, DOM22/22, suite287/289 avec seulement les deux échecs historiques. Aucun déploiement ni modification de compétence.
- Préparation de paie : boutons « Modèle Excel » et « Importer les présences », aperçu serveur, erreurs par ligne, confirmation globale et case distincte obligatoire pour remplacer une présence existante manuelle/atelier.
- Modèle .xlsx sans données : onglet Presences, colonnes Matricule / Date / Etat / Heures / Motif, 300 lignes vides formatées et validations ; aide et exemples strictement fictifs dans Mode d'emploi uniquement. Téléchargement protégé par les droits paie.elements modifier + visibilité salaires.
- Fichiers .xlsx uniquement, 2 Mio, 5000 lignes de données (indices de ligne limités à 10000), ZIP 100 entrées et 16 Mio décompressés ; formules (même avec cache), macros, objets et liens externes refusés. Lecteur OOXML restreint sans nouvelle dépendance. Dates Excel / AAAA-MM-JJ / JJ/MM/AAAA ; mois sélectionné 2026, heures 0..24 à trois décimales (virgule acceptée), zéro hors présence, motif 3..300 caractères. Matricule obligatoirement texte exact, zéros conservés, inconnu/inactif/ambigu refusé.
- Import tout ou rien : empreinte du fichier normalisé + état/version personnes et dossiers + présences du mois, reprise des contrôles sous verrous salariés ordonnés, aucun bail d’un autre compte volé. Réimport identique ignoré sans version ni historique supplémentaire. Corrections historisées confidentiellement ; audit général sans détails sensibles. Source « manuel », provenance Excel en historique, pour empêcher un écrasement ultérieur automatique par l’atelier.
- Aucune ligne omise convertie en absence ; aucun effacement, variable de paie, congé ou pointage OF modifié. Aucune migration, 031/032 et fiscalité inchangées. Version package/verrou npm 0.22.7 ; aucun commit, envoi Git ou déploiement. Production reste 0.22.6.
- Vérifications locales : suite complète 282/284, uniquement les deux échecs historiques fiche-unique (4 pages/2) et metier (client_utilise absent) ; 22/22 DOM différés dont 7 scénarios Excel ; recette DOM avec API et bases réelles fictives incluant sélection Excel→aperçu→confirmation réussie ; audit npm 0 vulnérabilité. Tests d’import : 8 lecteur + 8 API, dont rollback après écriture du premier salarié et erreur forcée du second. Rendu visuel authentifié et revue indépendante à faire par le parent avant livraison/déploiement.

## 0.22.6 — 01/11/2026 — DÉPLOYÉ à 22:15 Tunis — Pont atelier et paie préparatoire figée
- Déploiement explicitement autorisé ce tour ; vérifications après bascule réussies à 22:15:11 Tunis : image `erp-api:0.22.6`, conteneur sain, santé publique200 Gestion/Studio OK ; neuf routes401 sans session ; JavaScript servi identique SHA256 `24b0b0b5863e1147b35700c14a0b1af7f6fffed68ce704c76fa7b19b101e0a7c`.
- Recette VPS séparée : 266/268, uniquement fiche-unique:167 (4 pages/2) et metier:215 (`client_utilise` absent) ;15/15 DOM différés et parcours DOM réel fictif réussis. Aucun navigateur Chromium préinstallé trouvé : rendu écran/PDF non validé visuellement.
- Sauvegardes complètes sous arrêt des écritures, permissions600 ; Gestion92 tables et Studio11 tables restaurées et empreintes logiques identiques. Migration032, rejeu migrateur et deux rejeux SQL réussis sur restauration, sans mutation des données antérieures. Archives code/configuration/fichiers extraites et vérifiées par SHA256. Preuves : `/opt/erp/deploiement-rh-0226/` et `sauvegardes.json`.
- Production : migration032 appliquée et empreinte vérifiée ;030 absente ;031/moteur fiscal inchangés ; neuf nouvelles tables vides, douze protections032 actives, aucune mutation des données RH/atelier antérieures et aucun pont automatique. Paie strictement préparatoire. Douze fichiers applicatifs/tests déployés, Compose image modifiée ; code644, dossiers concernés755. Aucun commit/tag/push ; clé SSH laissée au parent.
- Les mentions « local/non déployé » dans les puces suivantes décrivent les étapes historiques de développement, désormais remplacées par le statut ci-dessus.
- Correctifs après revue indépendante : rattachement d'un ouvrier inactif refusé avec instruction de le réactiver dans Atelier AVANT le pont ; aucun changement silencieux d'activité. Test intégration refus sans mutation puis réactivation/liaison réussie.
- Fenêtres RH : contrôle commun de génération de session et d'identité/révision du dialogue sur toutes les attentes réseau locales, fermeture invalidante, réponses/erreurs obsolètes ignorées et baux liés à leur propriétaire. Aucun ancien résultat de simulation/instantané ni aperçu tardif injecté dans une nouvelle fenêtre.
- Vérifications après correctifs : 41/41 ciblés, 15/15 tests DOM différés, recette DOM réelle complète réussie ; suite complète 266/268 avec les mêmes 2 échecs de référence. Aucun déploiement, version/migration/fiscalité inchangées. Rendu visuel non validé.
- Extension locale dans la même migration 032 NON déployée : présences journalières avec corrections historisées et import confirmé des pointages atelier clos (bornes civiles Tunis, détection chevauchement/pointages ouverts, conflits avec saisies manuelles). Aucune modification des OF/pointages et aucune classification automatique des HS.
- Congés : crédits datés et sourcés explicitement par un compte validateur, demandes par jour/quotité, validation/refus/annulation, réservation des jours validés et solde sans acquisition légale présumée.
- Avances/prêts : capital et échéances explicites au millime, total exact, annulation avant application ; aperçu puis confirmation idempotente des retenues mensuelles. Refus de cumul avec retenues manuelles, protection API et SQL des montants appliqués. Aucun décaissement/remboursement constaté.
- Vérifications après extension : 265/267 suite complète (mêmes 2 échecs), 40/40 ciblés RH/atelier, recette DOM réelle étendue réussie (dont import/réimport et pointages source inchangés), 6 syntaxes valides. Moteur fiscal/031/coquille inchangés. Recette visuelle et revue indépendante restent au parent.
- Migration additive et rejouable `032_rh_preparatoires.sql`. Aucun changement de 031 ; 030/coupe reste en pause et absente des sources actives.
- Pont volontaire personne RH → ouvrier : réutilisation par identifiant explicite ou création technique, sans rapprochement par nom. Poste et disponibilité résolus par affectation datée, personne/poste/usine actifs ; registre historique, OF et pointages conservés. Gestion du registre liée réservée au RH.
- Révisions de bulletins strictement PRÉPARATOIRES, en ajout seul : contrat, variables enregistrées, règles non validées et résultat figés côté serveur. Consultation historique, PDF individuel et état mensuel utilisant seulement la dernière révision par personne. Aucun définitif, paiement ou déclaratif.
- Droits `paie.bulletins` + visibilité `salaires`, bail et version obligatoires en écriture, audit général sans montants et historique confidentiel. Pas de CIN/RIB dans les instantanés.
- Vérifications locales fictives : 254/256 suite complète (mêmes échecs PDF OF et suppression client), 29/29 ciblés, recette DOM avec API/base réelle réussie, 7 syntaxes valides, audit npm : 0 vulnérabilité. Rendu visuel écran/PDF non validé ; revue indépendante à faire par le parent.
- Reportés après extension : acquisition légale des congés, alimentation automatique des variables par présence/congé, replanification après application, régularisation annuelle, conformité et paie définitive. Voir `dev/REPRISE-RH-032-20261101.md`. Aucun déploiement, commit, tag ou push.

## 0.22.5 — 01/11/2026 — Tri des salariés par matricule
- RH › Personnes, Paie › Dossiers salariés et préparation mensuelle : matricule numérique croissant avant nom et statut ; plus petit matricule en premier. Aucun changement des identités ni des paies.
- Matricules non numériques conservés après les matricules numériques ; grands matricules pris en charge sans conversion JavaScript imprécise. Test de non-régression sur les trois listes.

## 0.22.4 — 01/11/2026 — Dossiers RH et préparation de paie
- Dossiers confidentiels, contrats/rémunérations et affectations aux postes datés ; profils 22/26 jours, modes mensuel/journalier/horaire.
- Préparation mensuelle 2026 : absences, congés, heures supplémentaires, rubriques, avances/prêts et simulation indicative. Aucun bulletin définitif, PDF, virement ou déclaration.
- Migration additive 031_rh_paie ; 030 reste réservée à la coupe 0.23.0 non déployée. Aucun salarié fictif ajouté par cette migration.
- Accès : droits paie.salaries / paie.elements et visibilité salaires. Verrou, version, historique confidentiel, nettoyage à la déconnexion.
- Avant déploiement : 242/244 tests réussis, deux échecs préexistants (PDF OF et suppression client). Recette DOM réussie ; rendu visuel à confirmer.
- Paramètres sociaux/fiscaux provisoires à valider avec le comptable ; calcul annuel complet et paie définitive bloqués.

Une courte note par version (ce qui change pour l'utilisateur, migration, points à vérifier).
Le guide PDF complet n'est refait qu'aux grandes étapes (fin d'un module majeur) ou à la demande.

## 0.21.2 — 29/10/2026 — Cinq nouvelles icônes de sous-catégorie (tenue de foot, short, gants, jogging, demi-tablier)
- Ajout de cinq dessins au choix d'icônes de **Paramètres produit 3D › Sections & catégories** (colonne « Icône » des sous-catégories,
  ou champ « Icône » de « + Sous-catégorie ») : **Tenue de football (maillot et short)** — maillot à col avec le n° 10 et short,
  **Gants** — gant à quatre doigts avec pouce et revers, **Short de sport** — short à taille élastique, cordon et bandes latérales,
  **Jogging** — pantalon à cordon de serrage et bandes latérales,
  **Demi-tablier** — tablier de taille avec poche, ourlet et liens noués.
- Le choix d'icônes passe de 33 à **38 dessins**, même style que les autres (trait 1,6, aucune couleur codée en dur).
- Aucune migration, aucune modification serveur : le catalogue 3D stocke seulement la clé de l'icône. Écran seul :
  `web/studio/parametres.js` (sources `~/build/src/icons.json` et `admin.js`). Tests : 202/202 (inchangés).

## 0.21.1 — 29/10/2026 — Bouton « Supprimer » sur une commande en préparation (Infographie › Commandes clients)
- Dans la liste **Commandes clients**, chaque ligne au statut **En préparation** a maintenant un bouton **Supprimer** (à côté de
  « Voir » et « Ouvrir dans le Studio »). Le même bouton est dans la fenêtre de la commande (bouton « Voir »).
- Confirmation explicite avant suppression : « Seule une commande encore EN PRÉPARATION peut être supprimée : rien n'est encore passé
  dans la Gestion. La suppression est définitive (elle reste tracée dans l'audit). » Puis la liste se met à jour, la commande disparaît.
- Le serveur applique la règle (route existante `DELETE /api/studio/commandes/:id`) : une commande **terminée** (numéro CMD attribué,
  présente dans la Gestion) est **refusée** avec le message qui propose d'**archiver** à la place ; le bouton n'est d'ailleurs jamais
  affiché pour ces statuts. L'archivage reste donc la voie pour une commande déjà envoyée en Gestion.
- Aucune migration, aucune modification serveur. Écran seul : `web/erp-commandes-studio.js`. Tests : 202/202 (inchangés).

## 0.21.0 — 29/10/2026 — « Paramètres produit 3D » remplace « Produits 3D » + corrections du contrôle 0.20.0
- **Menu Infographie** : « Produits 3D » est supprimé ; « Paramètres produit 3D » (même adresse, `#infographie/catalogue`) ouvre directement
  l'écran des réglages. On y **ajoute, modifie, duplique et supprime un modèle 3D**, et on le **relie à une ou plusieurs références** de
  produits finis existants (section « Références reliées » : recherche, relier, délier).
- **Suppression protégée** : un modèle déjà utilisé dans une commande du Studio ou un visuel client est refusé (409 `modele_utilise`, liste des
  usages) avec la proposition de le **masquer** dans le Studio à la place. Un modèle seulement relié à des références est supprimé avec ses liaisons (tracées).
- **Une référence (produit fini) se crée uniquement dans Commercial › Produits finis.** La création et la modification y sont réservées au commercial
  (comptabilité et super admin inchangés) ; **l'infographiste garde la lecture** et peut relier / délier un modèle. `/api/produits-3d` répond 410 `remplace_v2` avec la marche à suivre.
- **Nom du modèle indépendant** : renommer un produit fini ne renomme plus le modèle 3D ; le Studio, les visuels et les fiches affichent la désignation commerciale.
- **Studio 3D** : sur une référence sans modèle, « Ajouter un modèle 3D » ouvre Paramètres produit 3D avec le bandeau « Relier à … » ; après liaison,
  retour automatique au Studio et le modèle est proposé dans la liste.
- **Corrections (contrôle 0.20.0)** : démarrage en **mode dégradé** si la base Studio est indisponible (`/api/sante` → `statut: degrade`,
  `base_studio: indisponible`, 503 `studio_indisponible`, nouvel essai toutes les 60 s ; les migrations Gestion restent bloquantes) · **audit du Studio
  sans trou** (table d'attente `studio.audit_attente` dans la même transaction, recopie idempotente via `noyau.audit.cle_studio`) · plus aucune écriture
  dans `fiches.*` · PDF écrits en temporaire et rangés après validation (aucun orphelin) · **version obligatoire** sur valider / archiver / désarchiver /
  suppression de ligne · audit du changement d'en-tête d'une commande · saison inactive jamais proposée par défaut · `/api/studio/produits` sans
  `client_id` ne montre plus les produits réservés à un client.
- Migrations : **025** (droits infographiste) et **026** (audit Studio) côté Gestion, **migrations-studio/002** (audit en attente) côté Studio.
  Tests : **202/202**.
- À vérifier à l'écran : parcours Studio complet (référence sans modèle → liaison → Terminer), refus de suppression d'un modèle utilisé,
  écran Paramètres produit 3D avec un compte infographiste (pas de bouton Nouveau sur les produits finis).

## 0.20.0 — 28/10/2026 — Architecture v2 : base Studio séparée + parcours commande Studio → Gestion
- Deux bases : Gestion (`erp`, source de vérité) et Studio (`erp_studio`, créée automatiquement au démarrage : réglages 3D, commandes en préparation, VC). `/api/sante` affiche `base_studio`.
- Bascule automatique et rejouable des données 0.19 vers la v2 (rapport dans `public.bascule_v2`) ; prod : 31 lignes copiées, totaux conformes (7 commandes, 6 lignes, 4 fiches, 4 versions, 9 liaisons modèle↔produit, 1 catalogue, 1 saison).
- Studio : client d'abord → référence produit → saison → modèle 3D → quantités couleur × taille → « Terminer ». La commande apparaît en Gestion « En attente accord client » (n° CMD attribué une seule fois, rejouable sans doublon), avec VC (sans quantités ni prix), FC et FF (jamais de prix).
- Gestion › Commandes : « Valider » par le commercial → « En cours » ; BL/facture/OF refusés tant que non validée ; OF lancés à la main. Rouvrir depuis le Studio garde le même n° CMD (refus si BL, facture ou OF).
- Paramètres › Saisons (`parametres.saisons`) ; RH › Personnes. Visuels des fiches : filtre saison, ids préfixés g-/s-/a-.
- Anciennes fiches techniques : consultation seule (les écritures renvoient 410 `remplace_v2`).
- Contrôle indépendant : fuite du prix de revient en vente à perte corrigée, rejeu de « Terminer » après panne corrigé, double n° CMD sur commande 0.19 rouverte corrigé.
- Migrations : 024 (Gestion) + migrations-studio/001. Tests : 185/185 (sandbox et VPS).
- À reprendre (0.21.0) : 2 écritures restantes dans `fiches.*` (lancement d'OF sur commandes d'avant 0.20), audit Studio hors transaction, arrêt de l'API si la base Studio ne peut être créée, PDF orphelins en cas d'annulation, version non obligatoire sur quelques actions, saison inactive proposée par défaut.

## 0.19.1 — 28/10/2026 — Tailles séparées par des espaces partout + suppression / recréation des codes-barres
- Règle unique de saisie des tailles : séparées par un ESPACE (« S M L XL XXL »), dans le module 02 (Produits finis), Produits 3D, Nouvelle fiche technique, Nouveau produit du catalogue 3D, création de produit depuis une commande Studio, et fiche du Studio 3D.
- Sous chaque champ, une aide en petit : « Séparez les tailles par un espace. Ex. : S M L XL XXL · 36 38 40 42 · 2A 4A 6A · TU (taille unique). »
- Serveur (`normaliserTaillant`, lib/produits-finis.js) : virgules et points-virgules acceptés et convertis, majuscules (xl → XL), doublons retirés, 30 tailles max. Une taille déjà enregistrée garde son écriture d'origine.
- Fiche produit : bouton « Supprimer les codes-barres » (efface de la base, audit `codes_barres_supprimes`). « Créer les codes-barres » les recrée avec de NOUVEAUX numéros (jamais réutilisés). Pas de recréation automatique tant qu'on ne clique pas.
- Si des étiquettes déjà générées portent ces codes : confirmation obligatoire (409 `codes_imprimes`). Les étiquettes restent dans l'historique.
- API : `DELETE /api/produits/:id/codes-barres[?confirmer_etiquettes=true]`. Droit `commercial.codes_barres:supprimer` (migration 023) : commercial et super admin.
- Correctif base : le contrôle anti-suppression évaluait des colonnes absentes de certaines tables (`record "old" has no field "produit_id"`, trouvé par les tests) ; conditions imbriquées.
- Tests : 164/164.

## 0.19.0 — 28/10/2026 — Codes-barres dans la fiche produit + suppression d'un produit fini
- Fiche produit fini (module 02) : nouvelle section « Codes-barres » — image du code par taille (Code 128 interne, EAN-13 dès qu'un préfixe GS1 est saisi), boutons « Créer les codes manquants » et « Imprimer les codes-barres ».
- Les codes sont créés automatiquement à la création du produit et quand une taille est ajoutée au taillant (les codes existants ne changent jamais).
- API : `GET /api/codes-barres/:code/image.svg`.
- Nouveau bouton « Supprimer le produit » : suppression réelle SEULEMENT si le produit n'a jamais été utilisé (commande, devis, facture, BL, OF, stock, inventaire, fiche technique, commande Studio, visuel, étiquette, article lié). Sinon refus avec la liste des usages → « Annuler le produit ».
- Effacés : produit, historique, BOM/gammes, codes-barres (jamais réattribués, comme la référence). Modèle 3D conservé (redevient « à compléter »). Audit `produit_supprime` avec l'état complet avant.
- API : `GET /api/produits/:id/utilisations`, `DELETE /api/produits/:id?version=N`.
- Droit `commercial.produits_finis:supprimer` (migration 022) : commercial, comptabilité, super admin. L'infographiste ne supprime pas.
- Base : le trigger anti-suppression reste actif ; il ne laisse passer que la suppression lancée par l'API dans sa transaction.
- Tests : 160/160.

## 0.18.1 — 28/10/2026 — Prix de revient industriel dans la fenêtre produit fini
- Module 02 > Produits finis > Nouveau / ouvrir un produit fini : bloc « Prix » refait.
- Le PRI (matières + industrialisation + marquages, perte comprise) s'affiche tout seul dès que la BOM et la gamme sont saisies, et se recalcule à chaque changement.
- Nouveau bouton « Calculer le prix de revient industriel ».
- Respecte « Source du prix » : Calculé → prix de vente = PRI × marge (rempli automatiquement) ; Saisi à la main / Devis → le prix saisi est retenu, marge réelle affichée, alerte vente à perte.
- Champ « Marge % » prérempli avec la marge par défaut (40 %, Paramètres), modifiable par produit.
- API : `POST /api/produits/calculer-prix` (calcul serveur, rien n'est enregistré). PRI, coûts et marge envoyés seulement avec la visibilité « coûts » ; prix seulement avec « prix » ; infographiste refusé (403).
- Correctif : les cases Coût minute / Perte / Marge par défaut affichaient « — ».
- Tests : 158/158.

## Outillage (21/10/2026) — sans changement fonctionnel
- `dev/preparer-env.sh` : remet en place l'environnement de développement en une commande (`--tests`, `--serveur`).
- `dev/tester.sh` : tests de l'API, bilan court ; `dev/relancer.sh` : serveur de dev (port 8092) avec données de démonstration dans `dev/donnees/`.
- Tests automatiques sur le VPS à chaque envoi (`dev/ci/`) : résultat dans `/opt/erp/journaux/tests/dernier.txt`, sur une base jetable séparée de la production.

## 0.7.0 (21/10/2026) — migration 006
Comptabilité générale (module 11) : retenues à la source à part, journaux, plan NC 01, CMUP ; encaissements et relances clients ;
factures et règlements fournisseurs ; articles créés par le comptable ; exports CSV/Excel ; factures export EUR/USD TVA 0 %, mentions art. 18.
Guide v1.5.

## 0.8.0 (21/10/2026) — migration 007
Produit fini : référence attribuée par le serveur (ex. P00126H), BOM, gamme, marquages, prix de revient (PRI) et prix de vente
(marge 40 %) ; contrôle « vente à perte » confirmé et tracé ; masquage des prix et coûts selon les droits ; 40 codes article ;
conversion des articles 0.7.0 ; clients Local / Export avec devise ; journaux et tableau de bord par devise ; écran « Produits finis ».

## 0.9.0 (21/10/2026) — Ventes complètes, migration 008
- **Devis (DEV)** et **proformas (PRO)** : nouveaux écrans dans Commercial ; numéro donné par le serveur (sans doublon ni trou) ;
  statuts émis / envoyé / accepté / refusé / expiré (validité dépassée) / transformé / annulé (motif obligatoire).
- **Transformation en un clic**, sans ressaisie : devis → proforma, devis ou proforma → commande (la commande arrive dans la Gestion,
  avec la référence du document d'origine). Un document transformé ne peut plus l'être une seconde fois.
- **Avoirs (AV)** partiels (quelques lignes, quelques pièces) ou totaux, rattachés à la facture ; impossible de créditer plus que facturé ;
  l'avoir est imputé sur le reste dû, le surplus est affiché « à rembourser ». Une facture qui a un avoir ne peut plus être annulée.
  Annulation d'un avoir : comptabilité seulement, avec motif. Les avoirs passent au journal des ventes (écriture inverse) et sont
  déduits du chiffre d'affaires dans le tableau de bord et l'export comptable.
- **Export** : devise du client (EUR / USD), TVA 0 %, sans timbre, taux de change mémorisé, Incoterms 2020 avec lieu, document en
  français ou en anglais (QUOTATION, PROFORMA INVOICE, CREDIT NOTE), **liste de colisage** (packing list) sur proforma et sur
  facture export (nouvel écran « Documents export »).
- **Vente à perte** : contrôle ligne par ligne sur chaque produit fini, y compris en devise (prix × taux de change) ; confirmation
  tracée à l'audit. Le contrôle s'applique aussi aux commandes en devise de la Gestion.
- **Modification sur plusieurs postes** : un devis ou une proforma ouvert est réservé 30 minutes à la personne qui l'a ouvert ;
  les autres le voient en lecture seule avec son nom. Un enregistrement fait sur une version ancienne est refusé.
- Menu Commercial : ajout de « Produits finis » (écran 0.8.0 qui n'était pas encore relié au menu) et « Documents export ».
- Sans le droit « voir les prix », le serveur n'envoie aucun montant (quantités seulement).
- **À faire confirmer par le comptable** : pas de droit de timbre sur un avoir ; texte de la mention légale export (champ
  « Mentions » de Paramètres › Société). **Hors périmètre** : facture électronique TEIF / TTN.
- Tests automatiques : 80 (dont 9 nouveaux sur les ventes).

## 0.9.1 (22/10/2026) — lignes modifiables, impression DIGITAL-TEX, FODEC, migration 009
- **Facture** : bouton « Modifier les lignes » dans la Gestion — désignation, quantité (par taille), prix, remise, suppression d'une ligne.
  Autorisé **tant que la facture n'est pas réglée** (aucun règlement, aucun avoir, aucun encaissement comptable, pas de référence TTN).
  Le numéro, la date, le client, les taux et le timbre ne changent pas ; une ligne issue d'une commande ne dépasse jamais le reste à facturer ;
  au moins une ligne ; contrôle vente à perte ; chaque modification est tracée (lignes avant / après, action `facture_lignes_modifiees`).
- **BL** : quantité modifiable et ligne supprimable **tant que le BL n'est pas facturé** (plafond : commandé − livré par les autres BL).
  Un BL facturé ne s'annule plus (annuler d'abord la facture) — contrôlé par le serveur.
- **Avoir** : bouton « Modifier » (Commercial › Avoirs) — quantités, prix baissé (erreur de prix, jamais au-dessus du prix facturé), ligne retirée ;
  montant recalculé, imputation sur la facture refaite, verrou 30 min + version, audit `avoir_modifie`. Un avoir annulé ne se modifie plus.
- **Impression au format DIGITAL-TEX** (modèle WinDev fourni) dans tous les modules : factures et BL (Gestion), devis, proformas et avoirs (Ventes),
  bouton « PDF » dans le journal des ventes et le relevé client (Comptabilité). Pagination automatique (folio 1/2…), montant en lettres,
  nombre total de pièces, BC client, Livreur / Matricule sur le BL, filigrane « ANNULÉ ». La liste de colisage garde sa mise en page.
- **FODEC 1 %** sur les ventes locales en dinars (produits, hors prestations), ajouté avant la TVA (TVA sur HT + FODEC), jamais à l'export.
  Taux daté dans Paramètres › Fiscalité (1 % au 01/01/2026), figé sur chaque facture à sa création ; les factures déjà émises ne changent pas.
  Compte proposé 4471 (Comptabilité générale › Plan). Colonne FODEC dans le journal des ventes. **À confirmer par le comptable** (taux, assiette, compte).

## 0.9.2 (22/10/2026) — timbre sur les avoirs, sans migration
- **L'avoir comporte le timbre et le FODEC de sa facture** (décision de l'utilisateur du 22/10/2026) : net de l'avoir = HT + FODEC + TVA + timbre.
  Facture export : ni timbre ni FODEC. Un avoir total solde donc exactement la facture.
- Écriture de l'avoir : timbre au débit du compte timbre (4472), à côté du FODEC (4471) et de la TVA ; colonne Timbre négative dans le journal des ventes.
- Écrans « Nouvel avoir » et « Modifier l'avoir » : FODEC et timbre indiqués dans l'estimation (montant exact calculé par le serveur).
- Les avoirs déjà émis ne sont pas recalculés (ils gardent leur montant d'origine).
- Confirmé par l'utilisateur : la modification d'une facture émise non réglée reste autorisée telle quelle.

## 0.10.0 (22/10/2026) — migration 010
Stocks (modules 8 et 9, lot 6 du CDC). Décisions de l'utilisateur : valorisation FIFO (à confirmer par le comptable),
lots et rouleaux de tissu dès maintenant, sortie automatique du stock PF à la validation d'un BL.
- Stock MP : état (physique, réservé, disponible, seuil, alertes), réceptions numérotées RMP (un lot par ligne, une ligne par
  rouleau pour le tissu : n° de lot, bain, métrage), sorties rouleau par rouleau ou FIFO, retours, transferts d'emplacement,
  ajustements justifiés ; jamais de stock matières négatif ; annulation d'une réception tant que rien n'en est sorti.
- Stock PF : par référence, taille et couleur ; entrées manuelles, retours clients, sorties, ajustements. Un BL créé, modifié
  ou annulé met le stock à jour dans la même transaction ; stock insuffisant → le BL passe, alerte affichée et `stock_pf_negatif` au journal.
- Inventaires MP et PF (INV), périodiques ou tournants : écart justifié obligatoire, passé en mouvement « Inventaire ».
- Valeurs (coûts FIFO) visibles seulement avec le droit « coûts de revient » ; le magasin voit les quantités.
- Compta générale › Valorisation : valeur des stocks MP + PF (FIFO). Exports CSV/Excel. Mouvements jamais supprimés ni modifiés.
- Non fait dans ce lot : écritures comptables de variation de stock (comptes à valider), réservations (lot 7 avec les OF).

## 0.10.1 (22/10/2026) — corrections Gestion commerciale, migration 011
Demandes de l'utilisateur du 22/10/2026 (module 02).
- **Bande de gauche** : bouton « « / » » pour passer en mode icônes (bande étroite, libellé au survol) ou détaillé ; mémorisé sur le poste.
- **Fenêtres de saisie** plein écran avec ─ (réduire en bas de l'écran, saisie conservée), ☐ (fenêtre / plein écran), ✕ (fermer). Le mot « libre » disparaît (« + Facture »).
- **Saisie par référence** : tableau Réf | Désignation | Service | Qté | PRIX H.T. | Remise % | Total H.T. ; en tapant une référence ou un mot, liste des produits finis et articles (Réf, désignation, type, PRIX H.T.).
- **PRIX H.T. partout** (commandes, BL, factures, devis, proformas, avoirs). Nouveaux documents saisis H.T. ; les documents déjà émis gardent leur mode (affichage converti en H.T.). Les commandes restent stockées TTC (format Studio), affichées H.T.
- **Remise par ligne** sur facture, devis, proforma.
- **Convertir en facture** : depuis un devis, une proforma (la commande est créée en même temps, le stock sort au BL) et depuis un BL.
- **Facture directe** et **BL direct** (la commande est créée automatiquement, origine « BL direct »). Lignes venant d'une commande saisie en **Infographie** : seuls le prix et la remise se modifient (contrôlé aussi par le serveur).
- **Fiches techniques** : double-clic sur une ligne (commande, BL, facture, devis, proforma, avoir, écrans sans prix) → PDF des fiches du Studio 3D (enregistré automatiquement à la génération) ou PDF / JPEG joint à la commande (« Joindre une fiche technique ») ou au produit fini, sinon l'illustration du produit fini.
- **Règlements et avances** : n° de document (chèque, effet, virement), banque (liste BCT 2026 : 25 établissements + Autre), échéance, **scan** (photo ou PDF, appareil photo sur tablette/téléphone).
- **Nouvel écran Commercial › Moyens de paiement** : recherche par client, type, mode, banque, n° de document, dates, échéance, montants, avec/sans scan ; totaux, export CSV, ouverture du scan.
- Migration 011 : `parametres.banques`, `commercial.fichiers` (fichiers stockés dans `/data/fichiers`, jamais effacés : retrait tracé au journal d'audit).

## 0.11.0 — 23/10/2026 — Production : OF en 3 parties + BOM versionnée (lot 7, partie web)
- BOM et gammes versionnées (pf.boms/pf.bom_lignes, pf.gammes/pf.gamme_operations) : modifier crée une nouvelle version, les OF lancés gardent la leur ; les BOM/gammes jsonb existantes sont reprises en version 1 (migration 012). Le PRI du produit est recalculé quand son prix est « calculé ».
- Ordres de fabrication (schéma prod) : création depuis une commande validée, numéro OF-AAAA-NNNN en transaction, quantités par taille/couleur, fiche technique figée SANS aucun prix ; signal « fiche modifiée » si le produit évolue après lancement.
- Réservations de matières au lancement de l'OF (stocks.reservations_mp) ; disponible = physique − réservé.
- 3 parties validées dans l'ordre (coupe → marquage → assemblage et finition), validation partielle possible ; OF sans marquage : partie 2 sans objet. Coupe validée = sorties MP réelles (rouleau/FIFO) + consommation des réservations ; assemblage validé = entrée PF au PRI. Annulation d'une validation par un responsable autorisé avec motif : mouvements inverses dans la même transaction. Tout est tracé à l'audit.
- Calcul des besoins (commande ou produit) : besoin (perte 9 % incluse) vs stock, « à commander » mis en évidence.
- Écrans web : Production › Ordres de fabrication + Calcul des besoins ; BOM › Nomenclatures versionnées + Gammes versionnées ; menus Stock mis à jour (entrées OF automatiques, réservations MP).
- Décisions du 23/10/2026 : lot 7 découpé — tablette PWA + pointage des heures + affectation simple au lot 0.12.0. Photos des validations : envoi prévu avec la tablette (le champ est prêt côté serveur).
- Tests : 105/105 (11 nouveaux). Prochaine migration : 013.

## 0.12.0 — 23/10/2026 — Atelier : tablette PWA, affectation et pointage (version simple)
- Migration 013 : prod.ouvriers, prod.of_affectations, prod.pointages, prod.signalements (triggers anti-suppression) ; utilisateurs.pin_hash / pin_echecs / pin_verrouille_jusqu (PIN 4 chiffres haché scrypt, jamais renvoyé, verrouillage 5 échecs / 15 min, déverrouillage admin).
- API : POST /api/auth/connexion-pin (mêmes sessions et droits) ; /api/prod/ouvriers (liste, création, modification) ; /api/prod/of/:id/affectations + /api/prod/affectations/:id/annuler (une affectation active par partie et ouvrier, index partiel) ; /api/prod/pointages (création début/fin par le responsable, correction versionnée tracée, annulation avec motif, liste du jour avec temps prévu de la gamme) ; /api/prod/of/:id/signalements + liste + résolution. Le détail OF renvoie affectations, pointages et signalements.
- Fichiers : nature photo_atelier sur cible of (photo des validations, CDC §4.6.2) — écriture pour production.etapes valider, lecture pour production.of lire.
- Web : écrans Production › Affectation (ouvriers aux parties, gestion des ouvriers) et Production › Pointage (du jour, par ouvrier, corrections) ; menus taches/pointage devenus natifs.
- PWA : /atelier/ (index.html, atelier.js, atelier.css, manifest.webmanifest, sw.js, icônes 192/512) — connexion identifiant + PIN (pavé numérique), liste des OF avec filtres CDC, fiche OF (3 parties, Commencer / Valider / Signaler un problème, fiche technique plein écran), pointage début/fin, photo de validation via l'appareil, file d'attente hors ligne rejouée au retour du réseau, déconnexion automatique après 15 min d'inactivité. Aucun prix ni donnée sensible.
- Décisions utilisateur du 23/10/2026 : affectation depuis le web ; le responsable pointe pour tous (les ouvriers n'ont pas de session) ; PIN 4 chiffres ; Wi-Fi atelier vérifié, 3 tablettes ou plus.
- Tests : api/tests/atelier.test.js (6 nouveaux : PIN et verrouillage, ouvriers, affectations, pointages, signalements, flux tablette avec photo et absence de tout prix) — 111/111.

## 0.13.0 — 26/10/2026 — Facture de plusieurs BL + recherche produit (module 02), migration 014
- **Facturer des BL** (Commercial › Factures) : choisir le client, cocher un ou plusieurs de ses BL non facturés (même client obligatoire), puis facture habituelle (type local/export, avance, mention). Depuis un BL, « Convertir en facture » ouvre le même choix avec ce BL coché.
- Sur la facture (écran et PDF DIGITAL-TEX) : lignes **groupées par BL** sous un sous-titre « BL n° … du … — Commande n° … — BC client … », **une ligne par BL (jamais fusionnées)**, et **récapitulatif** des BL et commandes ; en-tête Références : BL et commandes ; BC client cumulés. Liens cliquables vers chaque BL et chaque commande. La liste des BL indique « à facturer » ou le n° de facture.
- Prestations (transport…) d'une commande : reprises avec son premier BL. Avance : disponible de toutes les commandes, répartie par commande (advanceBy).
- Serveur : BL existants, non annulés, d'un même client, jamais déjà facturés (verrou par BL contre deux postes), quantités ≤ livrées par chaque BL et ≤ reste à facturer de chaque commande ; BL et commandes d'une facture émise figés ; modification des lignes et avoirs fonctionnent sur les factures multi-BL ; annuler la facture libère ses BL.
- **Paramètres › Factures** (nouveau) : interrupteur « Facturation multi-BL » (activée par défaut, droit Paramètres › Société › modifier, audité `parametre_factures_modifie`). Désactivée : bouton « Facturer un BL », un seul BL par facture, refus serveur `multi_bl_desactive`.
- **Recherche produit** dans toutes les saisies de lignes (commande, BL direct, facture ; devis et proformas) : au clic dans Réf., liste de tous les produits enregistrés (produits finis, articles, prestations) ; filtre à chaque caractère (plusieurs mots possibles, texte surligné) ; 6 lignes visibles avec ascenseur ; ↑ ↓ / Page préc. suiv. pour le curseur, Entrée pour choisir, Échap pour fermer ; le curseur passe ensuite à la Qté.
- Correctif : écrans Production (web) bloqués par une double déclaration de `qteF` (erp-production.js) ; serveur de dev : schéma `prod` remis à zéro.
- Tests : 113/113 (2 nouveaux : facture multi-BL, interrupteur). Prochaine migration : 015.

## 0.13.1 — 26/10/2026 — Réglage multi-BL pris en compte sans recharger
- La Gestion relit les réglages (dont Paramètres › Factures › Facturation multi-BL) à chaque rafraîchissement et au clic sur « Facturer des BL » : plus besoin de F5 après un changement, y compris fait sur un autre poste. Vérifié au navigateur : activation, désactivation, persistance, refus pour un compte non administrateur.

## 0.14.0 — 26/10/2026 — Fenêtre « couleurs × tailles » (commande, BL, facture, devis, proforma)
- Bouton **▦** dans la case Qté de chaque ligne (ou **F2** dans la ligne) ; s'ouvre tout seul après le choix d'un produit fini qui a plusieurs tailles.
- Tableau : une ligne par **couleur** (liste des couleurs du catalogue ou « Autre couleur… »), colonnes = **tailles du produit** (taillant), sinon grilles au choix : lettres XS→3XL / XS→4XL, numériques 36→56, enfant 2→16 ans, taille unique. Totaux par couleur, par taille et général en direct ; Tab / flèches / Entrée comme un tableur ; **saisie rapide** « M12 L10 XL5 » (ou « 42:5 ») sur la dernière couleur ; « Tout à zéro ». **Valider → Qté N** met le total dans Qté ; le résumé (« Blanc M×12 L×10 · Bleu marine M×8 ») s'affiche dans la ligne et se rouvre pour corriger.
- Commande et BL direct : une ligne par couleur × taille (stock produits finis et livraisons partielles par taille). Facture libre, devis, proforma : une seule ligne avec le détail et le résumé dans la désignation (PDF). Devis/proforma → commande : éclatée par couleur × taille ; → facture : une ligne reliée à ses lignes de commande.
- Serveur (devis/proforma) : détail contrôlé (quantités entières, pas de doublon couleur × taille, Qté = total du détail).
- Fichiers : studio-src/grille.js (nouveau, aussi compilé en web/grille.js → window.Grille). Tests 114/114.

## 0.14.1 — 26/10/2026 — Fenêtre « couleurs × tailles » partout où l'on saisit des quantités de produits
- Grille en **mode plafonné** (couleurs et tailles fixes, reste affiché sous chaque case, saisie ramenée au maximum, bouton « Tout livrer / Tout facturer / Tout créditer ») :
  - **BL d'une commande** : les lignes d'un même produit sont regroupées, bouton ▦ → au plus le reste à livrer de chaque couleur × taille ;
  - **Facture d'une commande / d'un BL / multi-BL** et **modification de facture** : le bouton ▦ remplace les invites taille par taille (au plus le reste à facturer) ; tailles à 0 retirées de la ligne ;
  - **Avoirs** (nouveau et modification) : bouton ▦ sur les lignes de facture à plusieurs couleurs / tailles → avoir par couleur × taille. Serveur : cases de la facture (détail saisi, ou tailles de la commande d'une ligne regroupée), au plus le facturé non encore crédité de chaque case (cumul des avoirs), quantité recalculée = total du détail ; GET creditable renvoie `cases`.
- Saisie libre (commande, BL direct, facture libre, devis, proforma) : inchangée depuis 0.14.0. Tests 115/115.

## 0.15.0 — 26/10/2026 — Fiches techniques versionnées, commandes à compléter, étiquettes — migration 015
- **Infographie › Bibliothèque des fiches** : une fiche par produit fini (référence = nom du produit et du patronage .MDL), « Basique » (sans client) toujours en tête. Versions jamais écrasées : un brouillon modifiable (verrou 30 min entre postes), une version proposée / validée est figée ; la modifier = « Nouvelle version » avec motif. Comparer deux versions, dupliquer pour un autre client (nouvelle référence), ouvrir un PDF de fiche (identifiant caché + QR).
- **Studio 3D** : « Ouvrir en 3D » depuis la fiche → barre « Fiche · v… » dans le studio : « Enregistrer dans la fiche » (composition 3D + vignette sur le serveur) et « Proposer au commercial ». La commande atelier garde aussi la composition 3D.
- **Commercial › Commandes à compléter** : la proposition crée une commande **sans numéro ni prix** ; le commercial saisit couleurs × tailles et prix puis « Valider » → numéro CMD attribué à ce moment, PDF de la fiche tamponné « VALIDÉE par … le … · CMD-… » (cartouche bas de page), OF lancés — **bloqués** pour un produit sans nomenclature ni gamme (motif affiché). « Basique » n'est jamais client d'une commande, d'un BL ou d'une facture.
- **Production › Étiquettes** : une étiquette de composition par pièce (40 × 120 mm pliée : taille, fibres FR/AR, 5 symboles d'entretien, « Fabriqué en Tunisie » / « صنع في تونس », code-barres, OF, commande, date MM/AAAA, QR de traçabilité) et autocollants d'emballage 60 × 40 mm (code sachet distinct si plusieurs pièces). Aperçu PDF (planche A4), **Imprimer sur rouleau** (format exact pour la TSC TTP-244 Pro, une étiquette par page, impression notée ; réimpression = motif), Excel `CMD-AAAA-NNNN.xlsx`.
- **QR** : `app.vethypro.com/t/CODE` → fiche de traçabilité (connexion obligatoire, sans montant) ; `/f/ID` → fiche technique.
- **Commercial › Codes-barres** (un code par taille × couleur, Code 128 interne tant qu'aucun préfixe GS1 n'est saisi, EAN-13 ensuite), **Stock MP › Composition des tissus** (fibres = 100 %, entretien), **Paramètres › Étiquettes** (origine FR/AR, préfixe GS1, fibres).
- **Bouton « Imprimer »** à côté de chaque PDF et sur les listes ; dans la Gestion (factures, BL, reçus) une barre « Ouvrir le PDF / Imprimer / Télécharger » apparaît.
- Droits : 61 fonctions (+ commercial.codes_barres, production.etiquettes, parametres.etiquettes). Tests 125/125.
- Reporté : application Windows séparée « DT Étiquettes » (impression silencieuse) — l'impression rouleau passe par le pilote Windows de la TSC depuis l'ERP.

## 0.16.0 — 27/10/2026 · Infographie et produits unifiés (décisions du 27/10)
- « Basique » supprimé : colonne `pf.produits.etat` retirée (migration 016), libellés, filtres et PDF corrigés.
- Client obligatoire sur toute fiche technique (contrôle serveur + interface) ; les 2 fiches existantes sans
  client passent en « à régulariser » (aucun client inventé) et se rattachent depuis la fiche.
- Quantités par taille saisies en Infographie (`fiches.versions.quantites`), reprises dans la commande à
  compléter ; le commercial vérifie et ajuste, sans double saisie.
- Catalogue 3D relié au même produit fini que le module 02 : `pf.produits.catalogue_id`, nom obligatoire,
  icône 3D dans la liste, écran « Produits du catalogue 3D » avec Nomenclature/BOM et Assemblage
  (mêmes données pf.produits, aucun doublon).
- Fiches : Archiver (réversible, filtre « Fiches archivées ») et Supprimer (refusé si version proposée/validée,
  copie, OF, commande, BL ou facture → proposition d'archivage ; garde-fous en base et dans l'API).
- Commandes : suppression toujours impossible (trigger conservé), archivage réversible
  (`POST /api/commercial/orders/:id/archiver`), commande archivée en lecture seule, liens conservés.

## 0.17.0 (27/10/2026) — Flux Studio 3D → Catalogue 3D → Gestion commerciale, migration 018
Spec SPEC-FLUX-STUDIO-3D v1.0, validée le 27/10/2026 (décisions 12.1 à 12.6).
- **Commandes clients** (Infographie, en tête du menu) : une commande = un client choisi à l'ouverture, plusieurs produits ;
  statuts *en préparation → envoyée au client → acceptée par le client → validée* (+ abandonnée, archivée). Les anciennes
  commandes « à compléter » passent en « acceptée par le client » (tracé à l'audit).
- **Studio 3D** : l'étape 4 devient « Tailles et quantités » (couleur × taille, saisies une seule fois) puis « Ajouter à la commande » ;
  vue de la commande (envoyer le visuel, accord du client, rouvrir, abandonner, PDF). Le produit doit exister dans le Catalogue 3D :
  sinon « Créer le produit » ouvre le Catalogue puis revient à la commande avec le produit sélectionné.
- **Deux PDF** : *visuel client* (prix unitaire net, sans quantités ni total, « bon pour accord », V1/V2… figés) et *fiches
  techniques* (quantités par taille, aucun prix, cartouche + QR), un seul PDF par commande.
- **Fiche technique par client × produit**, versionnée, réutilisée aux réassorts.
- **Prix** : visibles par l'infographiste (nouvelle visibilité « prix des produits » : jamais les coûts, PRI, marges ni montants
  de documents) ; prix de ligne modifiable par l'infographiste et le commercial, chaque modification tracée.
- **À valider** = commandes acceptées par le client ; la validation exige l'accord du client. **Les OF ne sont plus lancés à la
  validation** (12.6) : « Lancer la production » proposé juste après, et bouton dans la fenêtre Gestion d'une commande validée.
- **Catalogue 3D** : création de produit reliée à un vrai modèle 3D (variante « modèle-nom » si le modèle est déjà relié).
- **Bibliothèque des fiches** : plus de saisie des quantités ni de « Proposer au commercial » (remplacés par la commande).
- Tests : 141/141 (12 nouveaux, critères § 13), en dev et sur le VPS (base jetable).
- Points à vérifier à l'écran : parcours complet Studio → visuel → accord → validation → lancement OF ; impression des deux PDF.

## 0.18.0 (27/10/2026) — migration 021 — fiche technique unique + visuels des fiches
- **Fiche technique UNIQUE, A4 paysage** (format validé le 27/10/2026), même gabarit partout, en trois positions :
  **VC** proposition client (prix unitaire net, sans quantités, « Bon pour accord »), **FC** fiche commerciale (quantités, codes par
  taille, prix et montant — droit « prix » obligatoire), **FF** fiche de fabrication (quantités, codes, QR de l'OF, **jamais de prix**).
  Code document `VC|FC|FF-référence-couleur-vN`. Illustration : **4 vues** (devant, dos, côté gauche, côté droit) capturées par le Studio.
- Générées aux mêmes moments qu'avant : envoi du visuel (VC), aperçu des fiches d'une commande (FF, ou FC avec `?type=FC`),
  validation commerciale (FF par fiche + FF et FC de la commande), **lancement d'un OF (FF avec n° et QR de l'OF, rangée dans l'OF)**,
  modification après OF (FF de la nouvelle version). Tablette : bouton « Fiche de fabrication (PDF) ».
- **Visuels des fiches** (Infographie, Commercial, Production) : vignettes, filtres combinés **client × collection × type**, recherche,
  historique ; ouvert pré-filtré depuis la commande du Studio, la commande à valider et l'OF. Chaque compte ne voit que les types permis.
- Produits 3D : champ **Collection** (ex. PE 2027), reprise sur la fiche et dans les filtres.
- Correctif : modifier un produit sans renvoyer son nom effaçait sa désignation.
- Tests : 157/157 (5 nouveaux : gabarit, VC/FF/FC indexées, filtres et droits, OF). Rendu vérifié dans Chromium (dev).
- À vérifier à l'écran : capture des vues gauche/droite dans le Studio sur un vrai modèle GLB ; impression A4 paysage.## 0.21.24 — 30/10/2026 — Client : boutons Modifier / Enregistrer / Supprimer et archivage complet
- Fiche client : trois boutons explicites. Champs en LECTURE SEULE par défaut ; « Modifier » les ouvre ;
  « Enregistrer » écrit la fiche en une fois (plus d'enregistrement champ par champ).
- « Supprimer » : sans aucun document, le client est réellement supprimé. Avec des documents, RIEN n'est effacé —
  tout est ARCHIVÉ dans la même transaction : commandes, bons de livraison, factures, devis, proformas, avoirs,
  fiches techniques, et le client lui-même (qui sort des listes, l'historique reste).
- Les commandes archivées passent en lecture seule (règle existante) ; devis / proformas / avoirs gardent leur statut
  (la comptabilité ne bouge pas) ; fiches techniques : archive_le / archive_par / archive_motif.
- Migration 027 : `ventes.documents.archive jsonb` (ajout seul) + index partiel.
- Le serveur renvoie le décompte exact de ce qui a été archivé ; l'écran l'affiche (« 3 factures, 2 bons livraison… »).
- Suite : 201/202 (n° 67, rouge antérieur).

## 0.21.23 — 30/10/2026 — Client : type et devise visibles, et la facture ne demande plus de devise
- Constat : la fiche client n'affichait ni le type ni la devise, et la facture demandait encore « Type de facture :
  dinars / euros / dollars ». Un client « export / euro » repartait donc en dinars.
- Écran client (`web/studio/gestion.js`) : bloc « Type de client et devise » en tête de fiche, en lecture seule
  (type et devise réellement appliqués) + champ « Groupe / maison mère ».
- Création d'un client : le type (définitif) et la devise sont explicites ; Local → DT imposé, Export → EUR/USD.
- Facture : le dialogue « Type de facture » est SUPPRIMÉ ; TVA 0, FODEC 0, timbre 0 et Incoterm découlent du client,
  `currency` = devise de la fiche client. Facture libre : recalcul dès le choix du client.
- `gestion.html` : script en `?v=0.21.23` (ancien écran en cache = anciens formulaires).
- Suite : 201/202 (n° 67, rouge antérieur).


## 0.21.25 — 30/10/2026 — Enregistrer en bloc, fenêtres de confirmation, archives et désarchivage
- Plus de sauvegarde à chaque frappe : fiche client (Modifier puis Enregistrer), champs de la commande (client, BC, dates)
  et quantités du BL passent en « modification en attente », appliquées seulement par le bouton ENREGISTRER.
- Après chaque enregistrement, une fenêtre confirme (« Commande enregistrée », « BL enregistré », « Fiche client
  enregistrée ») avec un bouton OK pour la fermer ; plus de simple bandeau qui disparaît tout seul.
- Suppression d'un client : fenêtre de confirmation à cocher ; si le client a des documents, TOUT est archivé en bloc
  (devis, proformas, commandes, BL, factures, fiches techniques) et une fenêtre « tous les documents du client sont
  archivés » s'affiche avec OK.
- Nouvelle entrée « Archives » (Commercial › Clients) : liste des clients archivés avec le décompte de leurs documents,
  sélection multiple et bouton « Désarchiver la sélection ».
- `POST /api/commercial/archives/desarchiver` : contrôle AVANT de rétablir — refus si un client actif porte le même nom,
  refus si un numéro de commande / BL / facture existe déjà en double. Le résultat indique ce qui a été rétabli et ce
  qui a été refusé, document par document. Tout est audité.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.26 — 30/10/2026 — Les documents archivés sortent des listes actives
- Constat (capture du 30/10 à 16:13) : après archivage du client SAS BESNARD, sa facture FAC-2026-0005 restait dans
  la liste « Factures » comme une facture normale. L'archivage avait bien eu lieu (client + 1 commande + 1 facture
  + 1 proforma, même horodatage 16:12:11) mais l'écran ne filtrait rien.
- Écran Gestion : les listes Commandes, Bons de livraison et Factures n'affichent plus les documents archivés
  (`filter(actif)`), comme la liste des clients. Les documents restent consultables dans « Archives ».
- `GET /api/commercial/archives` renvoie désormais, pour chaque client archivé, la LISTE de ses documents
  (genre, numéro, date) en plus du décompte.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.27 — 30/10/2026 — « Cannot read properties of null (reading 'clients') » après une action client
- Cause : après enregistrement / suppression / archivage, l'écran appelait `os()`, qui recharge les données via `Q.db.get()`
  — la base LOCALE de l'application Windows. Dans l'ERP web, cet appel renvoie `null` : `q` devenait nul et le rendu
  suivant plantait sur `q.clients`.
- Correctif : `os()` n'écrase plus les données avec une réponse vide ; si la base locale ne répond pas, il recharge depuis
  le serveur (`GET /api/commercial/gestion`). `xe()` ne rend plus rien tant que les données ne sont pas chargées.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.28 — 30/10/2026 — Un client archivé ne bloque plus la création du même nom
- Constat : SAS BESNARD archivé (donc absent de la liste), mais impossible de recréer un client de ce nom :
  « Ce client existe déjà ». Le contrôle de doublon regardait TOUS les clients, archivés compris.
- Correctif : seuls les clients ACTIFS comptent comme doublons. Si le nom appartient à un client archivé, le message
  le dit et indique la marche à suivre : bouton Archives → cocher → « Désarchiver la sélection ».
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.29 — 30/10/2026 — Fiche client : une seule saisie, type et devise modifiables tant qu'aucun document
- Demande : création, modification et suppression d'un client dans la fenêtre blanche, en une seule saisie avec
  « Enregistrer » ; et pouvoir corriger le TYPE de client (erreur de sélection « local » au lieu d'« export »).
- Fiche client réécrite : tous les champs modifiables directement (raison sociale, groupe, contact, téléphone, e-mail,
  matricule fiscal, TYPE et DEVISE en listes, siège, livraison, adresses imprimées, patente) + Enregistrer / Supprimer.
- Type et devise modifiables TANT QUE le client n'a aucun document. Dès le premier document, ils sont verrouillés
  (message 409 `type_verrouille`) pour ne pas changer la monnaie de documents déjà émis.
- Le formulaire indique pourquoi : « Ce client a déjà des documents : son type et sa devise ne changent plus ».
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.30 — 30/10/2026 — « Cannot read properties of undefined (reading 'id') » à l'ouverture de Clients
- Cause : le calcul du verrou type/devise lisait `t.id` alors qu'aucun client n'est sélectionné au chargement
  (`t` indéfini) → l'écran Clients plantait et laissait le tableau de bord affiché.
- Correctif : verrou calculé seulement si un client est sélectionné (`t ? … : 0`).
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.31 — 30/10/2026 — Fenêtre « Nouveau client » : lisible, champs obligatoires, devise masquée hors export
- Mise en page en deux colonnes (fenêtre large), type de client puis devise en pleine largeur en tête, groupe, identité,
  siège puis livraison ; adresses reprises telles que saisies (elles étaient forcées à vide à l'enregistrement).
- Champs obligatoires marqués d'un astérisque rouge : type, devise (si export), raison sociale, groupe, contact,
  téléphone, e-mail (format contrôlé), matricule fiscal, adresse du siège, code postal et ville. Refus explicite listant
  les champs manquants.
- La liste « Devise » est MASQUÉE tant que le type « Export » n'est pas choisi ; elle apparaît dès la sélection Export.
- Le moteur de fenêtres accepte désormais `req` (obligatoire) et `showIf` (champ conditionnel) : réutilisable ailleurs.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.32 — 30/10/2026 — Fenêtre client : charte du formulaire de référence, nouveaux champs, mentions Obligatoire / Facultatif
- Habillage : en-tête bleu pétrole (#1c3d5a) sur titre blanc, corps gris très clair (#f7f9fb), champs en cartes blanches
  à bordure fine et coins arrondis, boutons alignés à droite (Annuler / Enregistrer), ombre portée. Mise en page deux colonnes.
- Chaque champ porte la mention « Obligatoire » (rouge #B4442F) ou « Facultatif » (gris), plus de simple astérisque.
- Sections : Identification · Contacts · Adresses.
- Nouveaux champs : pays, ville, code postal (séparés), 3 téléphones fixes, fax, Contact 1 / Contact 2, GSM 1 / GSM 2,
  registre de commerce, n° patente, assujetti au FODEC (Oui / Non).
- Adresses du siège et de livraison en zone de texte sur deux lignes.
- Ville + code postal recomposés dans le champ `city` existant (aucune migration, aucune rupture avec les documents).
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.32 — 30/10/2026 — Fenêtre client : charte du formulaire de référence, nouveaux champs, mentions Obligatoire / Facultatif
- Habillage : en-tête bleu pétrole (#1c3d5a) sur titre blanc, corps gris très clair (#f7f9fb), champs en cartes blanches
  à bordure fine et coins arrondis, boutons alignés à droite (Annuler / Enregistrer), ombre portée, deux colonnes.
- Chaque champ porte la mention « Obligatoire » (rouge #B4442F) ou « Facultatif » (gris).
- Sections : Identification · Contacts · Adresses.
- Nouveaux champs : pays, ville, code postal (séparés), 3 téléphones fixes, fax, Contact 1 / Contact 2, GSM 1 / GSM 2,
  registre de commerce, n° patente, assujetti au FODEC (Oui / Non).
- Adresses du siège et de livraison en zone de texte sur deux lignes.
- Ville + code postal recomposés dans le champ `city` existant (aucune migration, aucune rupture avec les documents).
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.33 — 30/10/2026 — Correctif : la charte de la fenêtre (0.21.32) cassait le script
- 0.21.32 avait inséré la feuille de style en CSS brut au milieu du JavaScript : tout l'écran Gestion plantait.
- Correctif : la charte est portée par une constante `CSS_DLG` (chaîne JS) ajoutée au rendu du dialogue.
- Aucune autre modification : champs, mentions Obligatoire / Facultatif et sections de 0.21.32 sont conservés.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.34 — 30/10/2026 — Patente = matricule fiscal : suppression du doublon
- Le formulaire de création proposait « N° patente » en plus du « Matricule fiscal ». Ce sont les mêmes identifiants :
  le champ est SUPPRIMÉ (saisie unique : matricule fiscal).
- Le bloc de la fiche client devient « Patente (scan du document) » : il ne concerne que la pièce jointe PDF/JPEG/PNG.
- Garde-fou serveur : la clé `patente` ne contient QUE le scan (`{id, nom}`). Un texte envoyé par erreur n'écrase plus
  le scan existant.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.35 — 31/10/2026 — Une seule fenêtre client : création et modification dans le même panneau
- « + Client » n'ouvre plus une fenêtre de saisie séparée : il ouvre LE panneau client habituel, en mode création
  (titre « Nouveau client », badge « Nouveau », champs vides et modifiables). Mêmes champs, même charte, mêmes contrôles.
- « Enregistrer » crée le client (ou met à jour celui sélectionné) ; « Supprimer » pendant une création annule,
  avec le message « Création annulée ».
- Les blocs Patente et Historique sont masqués tant que le client n'existe pas encore.
- Type et devise : Local force DT, Export impose EUR/USD — contrôlé à l'enregistrement.
- Suite : 201/202 (n° 67, rouge antérieur).
## 0.21.36 — 31/10/2026 — Le panneau client porte TOUS les champs, avec la charte « cartes »
- La version 0.21.35 ouvrait bien le panneau pour créer un client, mais le panneau n'avait que les anciens champs
  (nom, groupe, contact, téléphone, e-mail, matricule fiscal) : les champs ajoutés au dialogue (pays, ville, code
  postal, 3 fixes, fax, contact 2, GSM 2, registre de commerce, FODEC, adresses sur deux lignes) n'y étaient pas.
- Le panneau est réécrit avec les mêmes sections (Identification · Contacts · Adresses), les mêmes mentions
  « Obligatoire » / « Facultatif » et la même charte en cartes que la fenêtre.
- Suite : 201/202 (n° 67, rouge antérieur).

## 0.22.7 — bis : en-tête client des documents DIGITAL-TEX (05/11/2026, local, déploiement web uniquement)
- Demande : sur devis, facture, proforma et BL, l'en-tête client doit afficher dans l'ordre — nom du groupe, nom du client, adresse de livraison, code TVA, téléphone ; ces informations ne s'imprimaient pas.
- studio-src/docs-dt.js : cadre client réécrit (groupe à côté du code client, puis nom, puis adresse de livraison + ville/pays, puis ligne « Code TVA : … · Tél : … » à la place du seul matricule fiscal) ; adressesDoc : l'adresse de livraison gagne dès qu'elle existe sur tous les documents (« les deux » conserve les deux adresses, sinon siège social) ; dataFacture/dataBL/dataVente acceptent la fiche client complète (option client) et la fusionnent avec l'instantané du document (les documents anciens en profitent aussi).
- Appelants : studio-src/gestion.js (factures et BL de la Gestion), web/erp-ventes.js (devis, proformas, avoirs), web/erp-coquille.js (factures de la Comptabilité) transmettent la fiche déjà chargée. Bundles recompilés : web/docs-dt.js, web/studio/gestion.js.
- Vérifications : PDF d'essai généré hors navigateur (client fictif groupe/hôtel), ordre contrôlé par extraction de texte et contrôle visuel du rendu ; suite API 287/289 (mêmes deux échecs historiques). Aucune modification API : déploiement des fichiers web uniquement.


## 0.22.9 — Sauvegarde technique des paramètres produit 3D — 16/11/2026

- Le droit catalogue/modifier permet les réglages techniques sans accorder la visibilité prix. Les tarifs masqués sont repris exclusivement par identifiant depuis la ligne Studio verrouillée ; les valeurs client sont ignorées, y compris lors d’une réinitialisation usine.
- Masquage usine, validation des conteneurs, conflits de version et protection des modèles utilisés conservés. Aucun rôle, compte, migration, dépendance ni bundle web modifié.
- Revue indépendante et tests isolés avant déploiement ; sauvegardes Gestion/Studio restaurées dans PostgreSQL séparé. Détails et journaux dans le dossier de revue daté.
- Limites : affichage de prix locaux trompeurs dans l’éditeur non corrigé ; aucune recette navigateur utilisateur. Échec PDF historique 4 pages au lieu de 2 présent dans la référence et le candidat.
# 0.22.10 — Fournisseurs — CANDIDAT NON DÉPLOYÉ (16/11/2026)
- Fiche dédiée dans les couleurs ERP : lecture, Modifier fournisseur, Enregistrer, suppression confirmée sans usage sinon désactivation explicite. Contacts multiples et contact principal synchronisé avec les champs historiques.
- Catégories gérées depuis Fournisseurs : ajout, renommage, désactivation, suppression si inutilisée. Service/Teinturier normalisés, Tissu/Tissus historiques conservés à reclasser, nouveaux choix triés dont Machines et accessoires, Tissus finis et Tissus écru.
- Codes F001 automatiques transactionnels ; codes réservés définitivement, y compris après suppression, sans modifier les existants. Baux 30 min, version et audit côté serveur.
- Liaison fournisseur_id additive sur les nouvelles réceptions/articles : aucun rapprochement historique automatique, texte inconnu compatible ; noms ambigus/inactifs refusés. Documents et instantanés comptables historiques inchangés ; règlements des dettes existantes restent possibles.
- Migration additive 033 uniquement ; 030/coupe reste absente. Aucun nouveau paquet. Revue indépendante parent obligatoire avant bascule.
