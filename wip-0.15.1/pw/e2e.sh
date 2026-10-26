set -e
U=localhost:8092; A="curl -s -b cj -H content-type:application/json"
curl -s -c cj -XPOST $U/api/auth/connexion -H 'content-type: application/json' -d '{"identifiant":"zine","mot_de_passe":"Provisoire-1234"}' >/dev/null
curl -s -b cj -XPOST $U/api/auth/mot-de-passe -H 'content-type: application/json' -d '{"actuel":"Provisoire-1234","nouveau":"Nouveau-Mdp-2026x"}' >/dev/null || true
CL=$($A $U/api/fiches/clients | python3 -c "import sys,json;l=json.load(sys.stdin);print([c['id'] for c in l if c['id']][0])")
F=$($A -XPOST $U/api/fiches -d "{\"code_article\":\"P\",\"sexe\":\"H\",\"taillant\":[\"S\",\"M\",\"L\"],\"client_id\":\"$CL\",\"designation\":\"Polo piqué manches courtes\"}")
echo "$F" | head -c 200; echo
FID=$(echo "$F" | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
VID=$($A $U/api/fiches/$FID | python3 -c "import sys,json;print(json.load(sys.stdin)['versions'][0]['id'])")
BR=$($A -XPOST $U/api/fiches/versions/$VID/proposer -d '{}' | python3 -c "import sys,json;print(json.load(sys.stdin)['brouillon_id'])")
B=$($A $U/api/commandes-a-completer/$BR)
VER=$(echo "$B" | python3 -c "import sys,json;print(json.load(sys.stdin)['version'])")
VER=$($A -XPUT $U/api/commandes-a-completer/$BR -d "{\"version\":$VER,\"lignes\":[{\"fiche_version_id\":$VID,\"pu\":30,\"detail\":[{\"couleur\":\"Blanc\",\"taille\":\"M\",\"qte\":3},{\"couleur\":\"Blanc\",\"taille\":\"L\",\"qte\":2}]}]}" | python3 -c "import sys,json;print(json.load(sys.stdin)['version'])")
PID=$($A $U/api/fiches/$FID | python3 -c "import sys,json;print(json.load(sys.stdin)['produit_id'])")
$A -XPOST $U/api/pf/boms -d "{\"produit_id\":$PID,\"lignes\":[{\"article_id\":3,\"qte_base\":1.2}]}" >/dev/null
$A -XPOST $U/api/pf/gammes -d "{\"produit_id\":$PID,\"operations\":[{\"operation\":\"Assemblage\",\"temps_min\":20}]}" >/dev/null
R=$($A -XPOST $U/api/commandes-a-completer/$BR/valider -d "{\"version\":$VER}"); echo "$R" | head -c 300; echo
OF=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['lancement']['lances'][0]['id'])")
C=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['commande']['id'])")
V=$($A $U/api/registres/articles_mp | python3 -c "import sys,json;print([a for a in json.load(sys.stdin) if a['id']==3][0]['version'])")
$A -XPUT $U/api/stocks/mp/articles/3/composition -d "{\"version\":$V,\"fibres\":[{\"fibre\":\"coton\",\"pct\":35},{\"fibre\":\"polyester\",\"pct\":65}],\"entretien\":{\"lavage\":\"lav40\",\"blanchiment\":\"blanch_non\",\"sechage\":\"tamb_doux\",\"repassage\":\"rep2\",\"pro\":\"sec_p\"}}" >/dev/null
$A -XPUT $U/api/produits/$PID/conditionnement -d '{"pieces_par_sachet":2}' >/dev/null
curl -s -b cj -XPOST $U/api/prod/of/$OF/etiquettes | head -c 200; echo
curl -s -b cj "$U/api/etiquettes/pdf?of_id=$OF" -o etiq.pdf; curl -s -b cj "$U/api/etiquettes/excel?commande_id=$C" -o etiq.xlsx
curl -s -b cj "$U/api/etiquettes?of_id=$OF" > etiq.json
