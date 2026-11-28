# SHERZ → London VPS (about 30 minutes)

**Before:** a VPS in London (Ubuntu 22.04/24.04, 2 vCPU / 2–4 GB is plenty), a domain with an A record pointing to the VPS IP, and the Neon project in eu-west-2.

1. `ssh root@SERVER_IP`, upload this `deploy/` folder, run `bash setup-server.sh sherz.yourdomain.com`.
2. Upload the project into `/opt/sherz` (without `node_modules` and `.env`):
   `scp -r ./* sherz@SERVER_IP:/opt/sherz/`  (or `git clone`).
3. On the server: `cp deploy/.env.production.example .env`, fill it in (`nano .env`).
4. As user `sherz`: `cd /opt/sherz && bash deploy/deploy.sh` → it must print `OK — server is up`.
5. Check from your laptop: open `https://sherz.yourdomain.com/health`, then a voice turn. The `[voice-timing]` numbers should drop clearly (memory+context was 0.5–1.3 s from your laptop).

**Updates:** upload changed files, run `bash deploy/deploy.sh` again (≈10 s). Logs: `pm2 logs sherz`. Restart: `pm2 restart sherz`.

**Do not:** open port 3000 in the firewall (Caddy is the only public entry), or commit `.env`.
