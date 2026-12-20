#!/usr/bin/env python3
"""Dizo analytics server: collects opt-in error reports in SQLite and serves a small admin dashboard.

Pure Python standard library (no third-party dependencies). Intended to run behind the NPM reverse
proxy with HTTPS; the app only sends reports when the user explicitly enables the setting.
"""
from __future__ import annotations

import hmac
import html
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from collections import defaultdict, deque
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

DATA_DIR = Path(os.environ.get("DIZO_ANALYTICS_DATA", "/var/lib/dizo-analytics"))
TOKEN_FILE = Path(os.environ.get("DIZO_ANALYTICS_TOKEN_FILE", "/var/lib/dizo-analytics/admin-token"))
HOST = os.environ.get("DIZO_ANALYTICS_HOST", "192.168.0.140")
PORT = int(os.environ.get("DIZO_ANALYTICS_PORT", "8787"))
DB_PATH = DATA_DIR / "analytics.db"
FONT_PATH = Path(os.environ.get("DIZO_ANALYTICS_FONT", "/opt/dizo-analytics/Onest-Variable.ttf"))
MAX_BODY = 32 * 1024
RATE_LIMIT = 90  # requests per IP per minute
RETENTION_DAYS = 180

SCHEMA = """
CREATE TABLE IF NOT EXISTS error_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  app_version TEXT NOT NULL,
  platform TEXT NOT NULL,
  arch TEXT NOT NULL,
  os_release TEXT NOT NULL,
  language TEXT NOT NULL,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  context TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_error_events_received ON error_events(received_at);
CREATE INDEX IF NOT EXISTS idx_error_events_platform ON error_events(platform);
CREATE INDEX IF NOT EXISTS idx_error_events_version ON error_events(app_version);
"""

_RATE_LOCK = threading.Lock()
_RATE: dict[str, deque[float]] = defaultdict(deque)


def utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=5)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=NORMAL")
    return con


@contextmanager
def connect():
    con = db()
    try:
        yield con
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def init_db() -> None:
    with connect() as con:
        con.executescript(SCHEMA)


def prune_old() -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        with connect() as con:
            con.execute("DELETE FROM error_events WHERE received_at < ?", (cutoff,))
    except sqlite3.Error:
        pass


def rate_ok(ip: str) -> bool:
    now = time.monotonic()
    with _RATE_LOCK:
        q = _RATE[ip]
        while q and now - q[0] > 60.0:
            q.popleft()
        if len(q) >= RATE_LIMIT:
            return False
        q.append(now)
        # Keep the map bounded if the endpoint is scanned from many addresses.
        if len(_RATE) > 5000:
            for key in [k for k, v in _RATE.items() if not v or now - v[-1] > 60.0][:2000]:
                _RATE.pop(key, None)
        return True


def clean(value: object, max_len: int, *, multiline: bool = False) -> str:
    if not isinstance(value, str):
        return ""
    if multiline:
        text = "".join(ch if (ch in "\n\t" or ord(ch) >= 32) else " " for ch in value)
    else:
        text = "".join(ch if ord(ch) >= 32 else " " for ch in value)
    text = re.sub(r"[ \t]+", " ", text)
    if not multiline:
        text = text.replace("\n", " ")
    return text.strip()[:max_len]


def load_token() -> str:
    try:
        return TOKEN_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def ensure_token() -> None:
    """Create a random dashboard token on first start (stored server-side, never logged)."""
    if load_token():
        return
    try:
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        token = secrets.token_hex(24)
        fd = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(token + "\n")
        print(f"Generated dashboard token at {TOKEN_FILE}", flush=True)
    except OSError as e:
        print(f"Could not create dashboard token: {e}", flush=True)


def client_ip(handler: BaseHTTPRequestHandler) -> str:
    # NPM sets X-Real-IP from the real public client; fall back to the socket address.
    real = handler.headers.get("X-Real-IP", "").strip()
    if real and re.fullmatch(r"[0-9a-fA-F.:]{2,45}", real):
        return real
    return handler.client_address[0]


def query_stats() -> dict:
    now = datetime.now(timezone.utc)
    cutoff_24h = (now - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cutoff_14d = (now - timedelta(days=13)).strftime("%Y-%m-%d")
    with connect() as con:
        total = con.execute("SELECT COUNT(*) FROM error_events").fetchone()[0]
        last_24h = con.execute("SELECT COUNT(*) FROM error_events WHERE received_at >= ?", (cutoff_24h,)).fetchone()[0]

        def grouped(sql: str, params: tuple = ()) -> list[dict]:
            return [{"key": r[0], "count": r[1]} for r in con.execute(sql, params).fetchall()]

        by_platform = grouped("SELECT platform, COUNT(*) FROM error_events GROUP BY platform ORDER BY COUNT(*) DESC LIMIT 20")
        by_version = grouped("SELECT app_version, COUNT(*) FROM error_events GROUP BY app_version ORDER BY COUNT(*) DESC LIMIT 20")
        by_source = grouped("SELECT source, COUNT(*) FROM error_events GROUP BY source ORDER BY COUNT(*) DESC LIMIT 30")
        daily = grouped(
            "SELECT substr(received_at, 1, 10) AS day, COUNT(*) FROM error_events WHERE substr(received_at, 1, 10) >= ? GROUP BY day ORDER BY day",
            (cutoff_14d,),
        )
        recent = [
            {
                "id": r["id"],
                "receivedAt": r["received_at"],
                "occurredAt": r["occurred_at"],
                "appVersion": r["app_version"],
                "platform": r["platform"],
                "arch": r["arch"],
                "osRelease": r["os_release"],
                "language": r["language"],
                "source": r["source"],
                "message": r["message"],
                "context": json.loads(r["context"] or "{}"),
            }
            for r in con.execute("SELECT * FROM error_events ORDER BY id DESC LIMIT 100").fetchall()
        ]
        unique_signatures = con.execute("SELECT COUNT(DISTINCT source || '|' || message) FROM error_events").fetchone()[0]
    return {
        "generatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "total": total,
        "last24h": last_24h,
        "uniqueSignatures": unique_signatures,
        "byPlatform": by_platform,
        "byVersion": by_version,
        "bySource": by_source,
        "daily": daily,
        "recent": recent,
    }


def plural_ru(n: int, one: str, few: str, many: str) -> str:
    n = abs(int(n))
    if 11 <= n % 100 <= 19:
        return many
    d = n % 10
    if d == 1:
        return one
    if 2 <= d <= 4:
        return few
    return many


def fmt_num(n: int) -> str:
    return f"{int(n):,}".replace(",", " ")


def count_ru(n: int, one: str, few: str, many: str) -> str:
    return fmt_num(n) + " " + plural_ru(int(n), one, few, many)


def _parse_iso(iso: str) -> datetime | None:
    s = iso.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def fmt_iso_utc(iso: str) -> str:
    dt = _parse_iso(iso)
    return dt.strftime("%d.%m в %H:%M UTC") if dt else iso


def fmt_event_time(iso: str) -> str:
    dt = _parse_iso(iso)
    return dt.strftime("%d.%m %H:%M:%S") if dt else iso


DASHBOARD_CSS = """
:root{color-scheme:dark;--bg:#000;--text:#f5f5f7;--text-2:rgba(235,235,245,.68);--text-3:rgba(235,235,245,.62);--hairline:rgba(255,255,255,.09);--hairline-strong:rgba(255,255,255,.16);--danger:#ff453a;--focus:#f5f5f7;--font:'Onest','Golos Text',-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme: light){:root{color-scheme:light;--bg:#fff;--text:#111113;--text-2:rgba(50,50,56,.82);--text-3:rgba(60,60,67,.74);--hairline:rgba(0,0,0,.09);--hairline-strong:rgba(0,0,0,.16);--danger:#d70015;--focus:#111113}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 var(--font);-webkit-font-smoothing:antialiased}
main{max-width:1120px;margin:0 auto;padding:36px 24px 72px}
.top{margin-bottom:28px}
h1{margin:0 0 6px;font-size:24px;line-height:30px;font-weight:650;letter-spacing:-.01em}
.status{margin:0;font-size:13px;line-height:19px;color:var(--text-2)}
.status time{font-variant-numeric:tabular-nums}
.links{display:inline-flex;gap:16px;margin-left:8px;vertical-align:top}
.links a{display:inline-flex;align-items:center;min-height:24px;padding:2px 0;text-underline-offset:3px;text-decoration-thickness:1px;text-decoration-color:var(--text-2)}
a{color:var(--text);text-underline-offset:3px}
a:hover{text-decoration-color:var(--text)}
a:focus-visible{outline:2px solid var(--focus);outline-offset:3px;border-radius:4px}
.summary{margin:14px 0 0;font-size:15px;line-height:22px;color:var(--text-2)}
.summary strong{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}
section{margin-top:32px}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:10px}
h2{margin:0;font-size:14px;line-height:20px;font-weight:600;letter-spacing:0;color:var(--text)}
.section-note{font-size:12px;line-height:16px;color:var(--text-3);font-variant-numeric:tabular-nums;white-space:nowrap}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top}
table.errors th{padding:0 12px 8px 0;font-size:12px;line-height:16px;font-weight:500;color:var(--text-3);border-bottom:1px solid var(--hairline-strong);white-space:nowrap}
table.errors td{padding:12px 12px 12px 0;font-size:14px;line-height:20px;border-bottom:1px solid var(--hairline)}
table.errors th:last-child,table.errors td:last-child{padding-right:0}
.c-time{width:128px;white-space:nowrap;color:var(--text-2);font-variant-numeric:tabular-nums}
.c-ver{width:72px;white-space:nowrap;font-variant-numeric:tabular-nums}
.c-sys{width:132px;white-space:nowrap;color:var(--text-2)}
.c-src{width:112px;white-space:nowrap;color:var(--text-2)}
.c-msg{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.ctx{margin-top:4px;font-family:var(--mono);font-size:12px;line-height:16px;color:var(--text-3);white-space:pre-wrap;overflow-wrap:anywhere}
.empty{padding:20px 0 8px;border-top:1px solid var(--hairline)}
.empty__title{margin:0 0 4px;font-size:17px;line-height:22px;font-weight:600}
.empty__hint{margin:0;max-width:56ch;font-size:14px;line-height:20px;color:var(--text-2)}
.days{position:relative;display:grid;grid-template-columns:repeat(14,minmax(0,1fr));gap:6px;padding:8px 0 10px;border-bottom:1px solid var(--hairline)}
.days::before{content:"";position:absolute;left:0;right:0;bottom:28px;border-top:1px solid var(--hairline-strong);pointer-events:none}
.day{display:grid;grid-template-rows:14px 64px 14px;row-gap:4px;align-items:end;justify-items:center;min-width:0}
.day__count{font-size:11px;line-height:14px;color:var(--text-2);font-variant-numeric:tabular-nums}
.day__bar{width:min(18px,100%);background:var(--danger);opacity:.45;border-radius:2px 2px 0 0}
.day--today .day__bar{opacity:1}
.day__label{font-size:11px;line-height:14px;color:var(--text-3);font-variant-numeric:tabular-nums}
.breakdown{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px;margin-top:32px}
.breakdown h2{margin-bottom:8px}
table.kv th,table.kv td{padding:8px 0;font-size:14px;line-height:20px;border-bottom:1px solid var(--hairline);font-weight:400}
table.kv th{color:var(--text);overflow-wrap:anywhere}
table.kv td.num{width:52px;text-align:right;font-variant-numeric:tabular-nums}
@media (max-width: 760px){
main{padding:24px 16px 56px}
.top{margin-bottom:22px}
h1{font-size:22px;line-height:28px}
.links{margin-left:0;margin-top:4px;display:flex;gap:20px;width:max-content}
.links a{min-height:36px;padding:0}
table.errors thead{display:none}
table.errors,table.errors tbody{display:block;width:100%}
table.errors tr{display:block;padding:12px 0;border-bottom:1px solid var(--hairline)}
table.errors td{display:inline-block;width:auto;margin:0 12px 0 0;padding:0;border:0;font-size:12px;line-height:18px;color:var(--text-2);white-space:nowrap;vertical-align:baseline}
table.errors td[data-label]::before{content:attr(data-label) " ";color:var(--text-3);font-size:11px}
table.errors td.c-ver{color:var(--text);font-weight:600}
table.errors td.c-msg{display:block;margin:4px 0 0;font-size:14px;line-height:20px;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.breakdown{grid-template-columns:1fr;gap:24px}
.days{gap:3px}
.days::before{bottom:27px}
.day{grid-template-rows:12px 48px 14px;row-gap:3px}
.day__count{font-size:11px;line-height:12px}
.day__label{font-size:11px}
.section-head{flex-wrap:wrap;gap:4px 12px}
}
@media (prefers-reduced-motion: reduce){*{scroll-behavior:auto}}
"""

DASHBOARD_JS = """
(function(){
  var refreshUrl = new URL(location.href);
  refreshUrl.searchParams.set('partial','1');
  async function refresh(){
    if (document.hidden) return;
    var cur = document.querySelector('main');
    if (!cur || cur.contains(document.activeElement)) return;
    try {
      var res = await fetch(refreshUrl.toString(), {cache:'no-store'});
      if (!res.ok) return;
      var tpl = document.createElement('template');
      tpl.innerHTML = await res.text();
      var next = tpl.content.querySelector('main');
      if (next && cur.isConnected) cur.replaceWith(next);
    } catch (e) {}
  }
  setInterval(refresh, 30000);
})();
"""

FONT_FACE = "@font-face{font-family:'Onest';src:url('/assets/onest.ttf') format('truetype');font-weight:100 900;font-style:normal;font-display:swap}"


def render_dashboard_main(stats: dict, token: str) -> str:
    e = html.escape
    tok = quote(token, safe="")
    api_url = f"/api/stats?token={tok}"
    refresh_url = f"/?token={tok}"
    total = int(stats["total"])
    last24 = int(stats["last24h"])
    sigs = int(stats["uniqueSignatures"])
    updated_iso = e(str(stats["generatedAt"]))
    updated = e(fmt_iso_utc(str(stats["generatedAt"])))
    summary = (
        f"Всего <strong>{count_ru(total, 'ошибка', 'ошибки', 'ошибок')}</strong>, "
        f"за 24 часа <strong>{fmt_num(last24)}</strong>, "
        f"уникальных сигнатур <strong>{fmt_num(sigs)}</strong>."
    )

    recent_rows = []
    for r in stats["recent"]:
        iso = e(str(r.get("receivedAt") or ""))
        when = e(fmt_event_time(str(r.get("receivedAt") or "")))
        ver = e(str(r.get("appVersion") or "unknown"))
        plat = str(r.get("platform") or "unknown")
        arch = str(r.get("arch") or "")
        sys_label = e(plat if not arch or arch == plat else f"{plat} / {arch}")
        src = e(str(r.get("source") or "unknown"))
        msg = e(str(r.get("message") or ""))
        ctx_raw = r.get("context") or {}
        ctx_html = ""
        if isinstance(ctx_raw, dict) and ctx_raw:
            ctx_html = f'<div class="ctx">{e(json.dumps(ctx_raw, ensure_ascii=False, sort_keys=True))}</div>'
        recent_rows.append(
            "<tr>"
            f'<td class="c-time"><time datetime="{iso}">{when}</time></td>'
            f'<td class="c-ver" data-label="версия">{ver}</td>'
            f'<td class="c-sys" data-label="система">{sys_label}</td>'
            f'<td class="c-src" data-label="источник">{src}</td>'
            f'<td class="c-msg">{msg}{ctx_html}</td>'
            "</tr>"
        )

    if recent_rows:
        recent_html = (
            '<section aria-labelledby="recent-h">'
            '<div class="section-head"><h2 id="recent-h">Последние ошибки</h2></div>'
            '<table class="errors"><thead><tr><th>Время (UTC)</th><th>Версия</th><th>Система</th><th>Источник</th><th>Ошибка</th></tr></thead>'
            f'<tbody>{"".join(recent_rows)}</tbody></table></section>'
        )
    else:
        recent_html = (
            '<section aria-labelledby="recent-h">'
            '<div class="section-head"><h2 id="recent-h">Последние ошибки</h2></div>'
            '<div class="empty"><p class="empty__title">Ошибок пока нет</p>'
            '<p class="empty__hint">Они появятся здесь, когда пользователь включит «Отправлять отчёты об ошибках» в настройках Dizo и что-то сломается.</p></div>'
            "</section>"
        )

    daily_html = ""
    breakdown_html = ""
    if total > 0:
        today = datetime.now(timezone.utc).date()
        counts = {str(d["key"]): int(d["count"]) for d in stats["daily"]}
        days = []
        for i in range(13, -1, -1):
            day = today - timedelta(days=i)
            days.append((day, counts.get(day.strftime("%Y-%m-%d"), 0)))
        peak = max((c for _, c in days), default=0)
        day_blocks = []
        for idx, (day, c) in enumerate(days):
            h = 0 if not peak or not c else max(3, round(c * 64 / peak))
            cls = "day day--today" if idx == len(days) - 1 else "day"
            title = f"{day.strftime('%d.%m')}: {count_ru(c, 'ошибка', 'ошибки', 'ошибок')}"
            day_blocks.append(
                f'<div class="{cls}" title="{e(title)}">'
                f'<span class="day__count">{c if c else ""}</span>'
                f'<span class="day__bar" style="height:{h}px"></span>'
                f'<span class="day__label">{day.strftime("%d")}</span></div>'
            )
        aria = "; ".join(f"{day.strftime('%d.%m')}: {c}" for day, c in days)
        start_lbl = days[0][0].strftime("%d.%m")
        end_lbl = days[-1][0].strftime("%d.%m")
        daily_html = (
            '<section aria-labelledby="days-h">'
            f'<div class="section-head"><h2 id="days-h">Ошибки за 14 дней</h2><span class="section-note">с {start_lbl} по {end_lbl} UTC</span></div>'
            f'<div class="days" role="img" aria-label="Ошибки по дням: {e(aria)}">{"".join(day_blocks)}</div>'
            "</section>"
        )

        def kv_table(items: list[dict]) -> str:
            if not items:
                return '<p class="empty__hint">Нет записей</p>'
            rows = "".join(
                f'<tr><th scope="row">{e(str(x["key"]))}</th><td class="num">{fmt_num(int(x["count"]))}</td></tr>'
                for x in items
            )
            return f'<table class="kv"><tbody>{rows}</tbody></table>'

        breakdown_html = (
            '<div class="breakdown">'
            f'<div><h2>Платформы</h2>{kv_table(stats["byPlatform"])}</div>'
            f'<div><h2>Версии</h2>{kv_table(stats["byVersion"])}</div>'
            f'<div><h2>Источники</h2>{kv_table(stats["bySource"])}</div>'
            "</div>"
        )

    return (
        "<main>"
        '<header class="top">'
        "<h1>Dizo Analytics</h1>"
        f'<p class="status">Отчёты об ошибках. Обновлено <time datetime="{updated_iso}">{updated}</time>. '
        f'Автообновление каждые 30 с.<span class="links"><a href="{refresh_url}">Обновить</a><a href="{api_url}">JSON API</a></span></p>'
        f'<p class="summary">{summary}</p>'
        "</header>"
        f"{recent_html}{daily_html}{breakdown_html}"
        "</main>"
    )


def render_dashboard(stats: dict, token: str) -> str:
    style = (FONT_FACE if FONT_PATH.exists() else "") + DASHBOARD_CSS
    favicon = (
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E"
        "%3Crect width='32' height='32' rx='7' fill='%23000'/%3E%3Ccircle cx='16' cy='16' r='6.5' fill='%23f5f5f7'/%3E%3C/svg%3E"
    )
    return (
        '<!doctype html>\n<html lang="ru"><head><meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f'<link rel="icon" href="{favicon}">\n'
        '<title>Dizo Analytics</title>\n'
        f"<style>{style}</style></head><body>\n"
        f"{render_dashboard_main(stats, token)}\n"
        f"<script>{DASHBOARD_JS}</script>\n"
        "</body></html>"
    )

class Handler(BaseHTTPRequestHandler):
    server_version = "DizoAnalytics/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        # Never log query strings (the dashboard token is passed in the query).
        path = urlsplit(self.path).path
        print(f"{self.client_address[0]} {self.command} {path} -> {args[1] if len(args) > 1 else ''}", flush=True)

    def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        extra = extra or {}
        if not any(k.lower() == "cache-control" for k in extra):
            self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, payload: dict, extra: dict | None = None) -> None:
        self._send(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", extra)

    def _authorized(self, query: dict[str, list[str]]) -> bool:
        expected = load_token()
        if not expected:
            return False
        supplied = (query.get("token") or [""])[0]
        if not supplied:
            auth = self.headers.get("Authorization", "")
            if auth.lower().startswith("bearer "):
                supplied = auth[7:].strip()
        return bool(supplied) and hmac.compare_digest(supplied, expected)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(204, b"", "text/plain")

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        parts = urlsplit(self.path)
        path = parts.path
        query = parse_qs(parts.query)
        if path == "/health":
            self._json(200, {"ok": True, "receivedAt": utcnow()})
            return
        if path == "/assets/onest.ttf":
            try:
                font = FONT_PATH.read_bytes()
            except OSError:
                self._json(404, {"ok": False, "error": "not_found"})
                return
            self._send(200, font, "font/ttf", {"Cache-Control": "public, max-age=86400"})
            return
        if path in ("/", "/dashboard"):
            if not self._authorized(query):
                self._json(401, {"ok": False, "error": "unauthorized"})
                return
            token = (query.get("token") or [""])[0]
            stats = query_stats()
            if (query.get("partial") or ["0"])[0] == "1":
                body = render_dashboard_main(stats, token).encode("utf-8")
            else:
                body = render_dashboard(stats, token).encode("utf-8")
            self._send(200, body, "text/html; charset=utf-8")
            return
        if path == "/api/stats":
            if not self._authorized(query):
                self._json(401, {"ok": False, "error": "unauthorized"})
                return
            self._json(200, query_stats())
            return
        self._json(404, {"ok": False, "error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        parts = urlsplit(self.path)
        if parts.path != "/v1/errors":
            self._json(404, {"ok": False, "error": "not_found"})
            return
        ip = client_ip(self)
        if not rate_ok(ip):
            self._json(429, {"ok": False, "error": "rate_limited"}, {"Retry-After": "60"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length <= 0 or length > MAX_BODY:
            self._json(413 if length > MAX_BODY else 400, {"ok": False, "error": "bad_size"})
            return
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._json(400, {"ok": False, "error": "bad_json"})
            return
        if not isinstance(data, dict):
            self._json(400, {"ok": False, "error": "bad_json"})
            return
        message = clean(data.get("message"), 4000, multiline=True)
        if not message:
            self._json(400, {"ok": False, "error": "message_required"})
            return
        context = data.get("context")
        if not isinstance(context, dict):
            context = {}
        try:
            context_json = json.dumps(context, ensure_ascii=False)
        except (TypeError, ValueError):
            context_json = "{}"
        if len(context_json.encode("utf-8")) > 4000:
            context_json = json.dumps({"truncated": True}, ensure_ascii=False)
        occurred = clean(data.get("occurredAt"), 40) or utcnow()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z", occurred):
            occurred = utcnow()
        row = (
            utcnow(),
            occurred,
            clean(data.get("appVersion"), 32) or "unknown",
            clean(data.get("platform"), 16) or "unknown",
            clean(data.get("arch"), 16) or "unknown",
            clean(data.get("osRelease"), 64) or "unknown",
            clean(data.get("language"), 16) or "unknown",
            clean(data.get("source"), 64) or "unknown",
            message,
            context_json,
        )
        try:
            with connect() as con:
                cur = con.execute(
                    "INSERT INTO error_events(received_at, occurred_at, app_version, platform, arch, os_release, language, source, message, context) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    row,
                )
                row_id = cur.lastrowid
        except sqlite3.Error:
            self._json(500, {"ok": False, "error": "storage_failed"})
            return
        self._json(201, {"ok": True, "id": row_id})


def main() -> None:
    init_db()
    ensure_token()
    prune_old()
    stop = threading.Event()

    def prune_loop() -> None:
        while not stop.wait(3600):
            prune_old()

    threading.Thread(target=prune_loop, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Dizo analytics listening on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        server.server_close()


if __name__ == "__main__":
    main()
