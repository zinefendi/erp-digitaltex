#!/bin/bash
# Vérifie toutes les 5 min : conteneurs, API, disque, fraîcheur de la sauvegarde, expiration du certificat.
# Écrit une ligne ALERTE dans journaux/alertes.log en cas de problème (envoi e-mail : à brancher quand un compte SMTP sera fourni).
cd /opt/erp || exit 1
A=()
for c in erp-db erp-api erp-nginx; do
  s=$(docker inspect -f '{{.State.Status}}' $c 2>/dev/null); [ "$s" = running ] || A+=("conteneur $c: ${s:-absent}")
done
curl -sf -m 10 http://127.0.0.1:3000/api/sante | grep -q '"statut":"ok"' || A+=("API ou base injoignable")
d=$(df --output=pcent / | tail -1 | tr -dc 0-9); [ "$d" -lt 85 ] || A+=("disque plein a ${d}%")
f=$(ls -1t sauvegardes/db/erp_*.dump 2>/dev/null | head -1)
[ -n "$f" ] && [ $(( $(date +%s) - $(stat -c %Y "$f") )) -lt 93600 ] || A+=("aucune sauvegarde de moins de 26 h")
e=$(echo | timeout 10 openssl s_client -connect 127.0.0.1:443 -servername app.vethypro.com 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
[ -n "$e" ] && [ $(( ($(date -d "$e" +%s) - $(date +%s)) / 86400 )) -gt 14 ] || A+=("certificat HTTPS expire dans moins de 14 jours")
if [ ${#A[@]} -gt 0 ]; then printf '%s ALERTE: %s\n' "$(date '+%F %T')" "$(IFS='; '; echo "${A[*]}")" >> journaux/alertes.log; exit 1; fi
date '+%F %T OK' > journaux/derniere-verification.txt
