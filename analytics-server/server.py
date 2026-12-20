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
from urllib.parse import parse_qs, urlsplit

DATA_DIR = Path(os.environ.get("DIZO_ANALYTICS_DATA", "/var/lib/dizo-analytics"))
TOKEN_FILE = Path(os.environ.get("DIZO_ANALYTICS_TOKEN_FILE", "/var/lib/dizo-analytics/admin-token"))
HOST = os.environ.get("DIZO_ANALYTICS_HOST", "192.168.0.140")
PORT = int(os.environ.get("DIZO_ANALYTICS_PORT", "8787"))
DB_PATH = DATA_DIR / "analytics.db"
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


def render_dashboard(stats: dict, token: str) -> str:
    e = html.escape

    def cards(items: list[dict], label: str) -> str:
        if not items:
            return f'<p class="muted">Нет данных по {label}</p>'
        rows = "".join(f"<tr><td>{e(str(x['key']))}</td><td class='num'>{x['count']}</td></tr>" for x in items)
        return f"<table><thead><tr><th>{e(label)}</th><th class='num'>Кол-во</th></tr></thead><tbody>{rows}</tbody></table>"

    daily_max = max([d["count"] for d in stats["daily"]] or [1])
    day_rows = "".join(
        f"<tr><td>{e(d['key'])}</td><td><span class='bar' style='width:{max(2, round(d['count'] * 160 / daily_max))}px'></span>"
        f" <span class='num'>{d['count']}</span></td></tr>"
        for d in stats["daily"]
    )
    recent_rows = []
    for r in stats["recent"]:
        ctx = e(json.dumps(r["context"], ensure_ascii=False)) if r["context"] else ""
        recent_rows.append(
            "<tr>"
            f"<td class='mono'>{e(r['receivedAt'])}</td>"
            f"<td>{e(r['appVersion'])}</td>"
            f"<td>{e(r['platform'])}/{e(r['arch'])}</td>"
            f"<td>{e(r['source'])}</td>"
            f"<td class='msg'>{e(r['message'])}"
            + (f"<div class='ctx mono'>{ctx}</div>" if ctx else "")
            + "</td></tr>"
        )
    recent_html = "".join(recent_rows) or "<tr><td colspan='5' class='muted'>Ошибок пока нет</td></tr>"
    api_url = f"/api/stats?token={e(token)}"
    return f"""<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>Dizo Analytics</title>
<style>
:root{{color-scheme:dark}}
*{{box-sizing:border-box}}
body{{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0b0c10;color:#e8eaf0}}
main{{max-width:1200px;margin:0 auto;padding:24px 18px 60px}}
h1{{font-size:22px;margin:0 0 4px}} h2{{font-size:15px;margin:24px 0 10px;color:#b7bdd0}}
.muted{{color:#7f879b}} .mono{{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:18px 0}}
.card{{background:#151821;border:1px solid #252a39;border-radius:12px;padding:14px}}
.card .v{{font-size:28px;font-weight:650;letter-spacing:-.02em}} .card .l{{color:#8b93a8;font-size:12px;margin-top:2px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}}
table{{width:100%;border-collapse:collapse;background:#151821;border:1px solid #252a39;border-radius:10px;overflow:hidden}}
th,td{{text-align:left;padding:8px 10px;border-bottom:1px solid #222735;vertical-align:top}}
th{{font-size:12px;color:#8b93a8;font-weight:600;background:#12151d}} tr:last-child td{{border-bottom:0}}
.num{{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}}
.bar{{display:inline-block;height:8px;border-radius:4px;background:#5b8cff;vertical-align:middle}}
.msg{{white-space:pre-wrap;word-break:break-word;max-width:620px}} .ctx{{color:#8991a8;margin-top:4px;word-break:break-word}}
a{{color:#82a7ff}} code{{background:#1b2030;padding:2px 6px;border-radius:5px}}
</style></head><body><main>
<h1>Dizo Analytics</h1>
<div class="muted">Отчёты об ошибках · обновлено {e(stats['generatedAt'])} · <a href="{api_url}">JSON API</a> · автообновление 30 с</div>
<div class="cards">
<div class="card"><div class="v">{stats['total']}</div><div class="l">Всего ошибок</div></div>
<div class="card"><div class="v">{stats['last24h']}</div><div class="l">За 24 часа</div></div>
<div class="card"><div class="v">{stats['uniqueSignatures']}</div><div class="l">Уникальных сигнатур</div></div>
</div>
<h2>По дням (14 дней)</h2>
<table><thead><tr><th>День</th><th>Ошибок</th></tr></thead><tbody>{day_rows or "<tr><td colspan='2' class='muted'>Нет данных</td></tr>"}</tbody></table>
<div class="grid">
<div><h2>Платформы</h2>{cards(stats['byPlatform'], 'Платформа')}</div>
<div><h2>Версии</h2>{cards(stats['byVersion'], 'Версия')}</div>
<div><h2>Источники</h2>{cards(stats['bySource'], 'Источник')}</div>
</div>
<h2>Последние 100 ошибок</h2>
<table><thead><tr><th>Время (UTC)</th><th>Версия</th><th>Система</th><th>Источник</th><th>Ошибка</th></tr></thead><tbody>{recent_html}</tbody></table>
</main></body></html>"""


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
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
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
        if path in ("/", "/dashboard"):
            if not self._authorized(query):
                self._json(401, {"ok": False, "error": "unauthorized"})
                return
            token = (query.get("token") or [""])[0]
            body = render_dashboard(query_stats(), token).encode("utf-8")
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
