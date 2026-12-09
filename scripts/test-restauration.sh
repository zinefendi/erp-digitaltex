#!/bin/bash
# Restaure la DERNIÈRE sauvegarde dans une base temporaire "erp_test_restauration", compte les tables, puis la supprime.
cd /opt/erp || exit 1
F=$(ls -1t sauvegardes/db/erp_*.dump | head -1) || exit 1
docker exec erp-db psql -U erp -d postgres -qc "DROP DATABASE IF EXISTS erp_test_restauration;" -c "CREATE DATABASE erp_test_restauration;"
docker exec -i erp-db pg_restore -U erp -d erp_test_restauration --no-owner < "$F" && R=OK || R=ECHEC
N=$(docker exec erp-db psql -U erp -d erp_test_restauration -tAc "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema');")
docker exec erp-db psql -U erp -d postgres -qc "DROP DATABASE erp_test_restauration;"
echo "$(date '+%F %T') restauration $R depuis $(basename $F) : $N table(s)"
