# Dizo Analytics Server

Opt-in error analytics for Dizo. The desktop app only sends error reports when the user turns on
**Настройки → Данные и диагностика → Отправлять отчёты об ошибках** (off by default).

## Deployment (Proxmox)

- LXC container `137` (`dizo-analytics`), Debian 13, IP `192.168.0.140`, 1 vCPU / 512 MB / 4 GB.
- Service: `dizo-analytics.service` → `/usr/bin/python3 /opt/dizo-analytics/server.py`
  listening on `192.168.0.140:8787` (standard library only, SQLite at
  `/var/lib/dizo-analytics/analytics.db`). The dashboard uses Dizo's Onest brand font served from
  `/opt/dizo-analytics/Onest-Variable.ttf` (`src/assets/fonts/Onest-Variable.ttf` in the repo;
  falls back to the system font if the file is absent).
- HTTPS reverse proxy: NPM on CT101 (`192.168.0.101`), config block appended to
  `/opt/npm/data/nginx/custom/http.conf` (see `nginx-dizo-analytics.conf`).
- Public endpoint: `https://dizo.188.244.41.92.sslip.io`
  - `POST /v1/errors` — ingest (JSON, max 32 KB, rate-limited per IP).
  - `GET /health` — liveness probe.
  - `GET /?token=…` — HTML dashboard; `GET /api/stats?token=…` — JSON stats.
- Let's Encrypt certificate: certbot `cert-name dizo-analytics` inside the NPM container, webroot
  `/data/letsencrypt-acme-challenge` (auto-renewed with the other NPM certificates).

## Dashboard token

The server generates a random token on first start and stores it server-side at
`/var/lib/dizo-analytics/admin-token` (mode 600, owned by `dizo-analytics`). It is never logged or
embedded in the app. Read it on Proxmox with:

```sh
pct exec 137 -- cat /var/lib/dizo-analytics/admin-token
```

Then open `https://dizo.188.244.41.92.sslip.io/?token=<token>`.

## Privacy

- The toggle is off by default; nothing is sent until the user enables it.
- The app strips URL paths/query strings (subscription tokens), home directory names and control
  characters before sending; only source, message, app version, platform/arch, OS release,
  language and a small primitive context object are sent.
- Reports are stored for 180 days; no client IP addresses are stored in SQLite.
