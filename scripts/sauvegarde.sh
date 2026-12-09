#!/bin/bash
# Sauvegarde quotidienne : base PostgreSQL (format compressé) + fichiers. Conservation 30 jours.
set -o pipefail
cd /opt/erp || exit 1
umask 077
D=$(date +%F_%H%M)
docker exec erp-db pg_dump -U erp -d erp -Fc > sauvegardes/db/erp_$D.dump || { echo "$(date '+%F %T') ECHEC pg_dump"; exit 1; }
tar -czf sauvegardes/fichiers/fichiers_$D.tar.gz -C /opt/erp fichiers || { echo "$(date '+%F %T') ECHEC archive fichiers"; exit 1; }
mkdir -p sauvegardes/code
git -C code-source/uniform-studio-3d.git bundle create /opt/erp/sauvegardes/code/code_$D.bundle --all 2>/dev/null || { echo "$(date '+%F %T') ECHEC sauvegarde code"; exit 1; }
git -C code-source/erp.git bundle create /opt/erp/sauvegardes/code/erp_$D.bundle --all 2>/dev/null || { echo "$(date '+%F %T') ECHEC sauvegarde code ERP"; exit 1; }
find sauvegardes/code -name '*.bundle' -mtime +30 -delete
find sauvegardes/db -name 'erp_*.dump' -mtime +30 -delete
find sauvegardes/fichiers -name 'fichiers_*.tar.gz' -mtime +30 -delete
echo "$(date '+%F %T') OK base=$(du -h sauvegardes/db/erp_$D.dump | cut -f1) fichiers=$(du -h sauvegardes/fichiers/fichiers_$D.tar.gz | cut -f1) code=$(du -h sauvegardes/code/code_$D.bundle | cut -f1)"
