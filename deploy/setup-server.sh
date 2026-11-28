#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 22.04/24.04 VPS (London) for SHERZ.  Run as root:  bash setup-server.sh sherz.yourdomain.com
set -euo pipefail
DOMAIN="${1:?usage: bash setup-server.sh your.domain.com}"
APP_DIR=/opt/sherz
APP_USER=sherz

apt-get update -y && apt-get upgrade -y
apt-get install -y curl git ufw ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

# Node 20 LTS + pm2
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
npm install -g pm2

# Caddy (automatic HTTPS, proxies WebSockets with no extra config)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy

# app user + folder
id -u "$APP_USER" >/dev/null 2>&1 || adduser --disabled-password --gecos "" "$APP_USER"
mkdir -p "$APP_DIR" && chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# firewall: SSH + web only (the app itself listens on 127.0.0.1:3000 behind Caddy)
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable

# Caddy config
sed "s/YOUR_DOMAIN/$DOMAIN/g" "$(dirname "$0")/Caddyfile" > /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

# pm2 starts on reboot
env PATH=$PATH:/usr/bin pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null

echo
echo "Server ready. Next: copy the project to $APP_DIR, create $APP_DIR/.env (see .env.production.example), then run deploy.sh as user $APP_USER."
