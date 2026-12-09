#!/bin/bash
# Renouvelle le certificat Let's Encrypt si besoin (moins de 30 jours), puis recharge Nginx.
cd /opt/erp || exit 1
docker run --rm -v /opt/erp/certbot/conf:/etc/letsencrypt -v /opt/erp/certbot/www:/var/www/certbot \
  certbot/certbot:latest renew --webroot -w /var/www/certbot --quiet \
  && docker exec erp-nginx nginx -s reload
echo "$(date '+%F %T') renouvellement verifie (code $?)"
