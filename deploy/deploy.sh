#!/usr/bin/env bash
# Deploy / update.  Run as the "sherz" user inside /opt/sherz after the project files are there:  bash deploy/deploy.sh
set -euo pipefail
cd /opt/sherz
[ -f .env ] || { echo "Missing /opt/sherz/.env — copy deploy/.env.production.example and fill it in."; exit 1; }
sudo mkdir -p /var/log/sherz && sudo chown "$USER" /var/log/sherz
npm ci --omit=dev
npx prisma generate
npx prisma migrate deploy 2>/dev/null || echo "(no migrations applied — fine if you use db push)"
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
pm2 save
sleep 3
curl -fsS http://127.0.0.1:3000/health && echo && echo "OK — server is up" || { echo "Health check FAILED — see: pm2 logs sherz"; exit 1; }
