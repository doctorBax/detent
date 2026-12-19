package com.detent.app;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

import io.nekohasekai.libbox.CommandServer;
import io.nekohasekai.libbox.CommandServerHandler;
import io.nekohasekai.libbox.InterfaceUpdateListener;
import io.nekohasekai.libbox.Libbox;
import io.nekohasekai.libbox.OverrideOptions;
import io.nekohasekai.libbox.SystemProxyStatus;

/**
 * Measures server latency through each server's proxy, Happ-style ("keep-alive ping").
 *
 * The probe sing-box instance is started with the config built by JS buildConfig({mode:'probe'})
 * plus one local mixed inbound per target, each routed straight to that server's outbound (rule
 * `inbound: [ka-N] → outbound serverTag`). Targets are probed in parallel: for each server one
 * SOCKS5 connection + TLS handshake is opened through its local inbound to the probe URL (gstatic
 * generate_204). That warms up the tunnel and the TLS session once; the next 3 HTTP/1.1 GET
 * requests reuse the SAME connection, so each sample costs ~1 RTT through the proxy (instead of the
 * 3–4 RTT of a cold URL-test, and instead of a direct TCP connect that bypasses the tunnel entirely
 * and shows a bogus 1–2 ms). The best sample is reported (clamped to >= 1 ms).
 *
 * The probe core's outbound sockets are protected from our own tun (ProbePlatform →
 * DetentVpnService.protectFd), so the measurement is independent of whether the VPN is currently up.
 *
 * One result event per server ("probe"), then "probeDone".
 */
final class ProbeRunner implements Runnable {
    private static final String TAG = "DetentProbe";
    private static final int TCP_PING_TIMEOUT_MS = 4000;
    private static final int KEEPALIVE_SAMPLES = 3;
    private static final int KEEPALIVE_TIMEOUT_MS = 8000;

    static final class ProbePlatform implements PlatformDefaults {
        private final AndroidNet.Monitor monitor = new AndroidNet.Monitor();

        @Override
        public void startDefaultInterfaceMonitor(InterfaceUpdateListener listener) throws Exception {
            monitor.start(listener);
        }

        @Override
        public void closeDefaultInterfaceMonitor(InterfaceUpdateListener listener) throws Exception {
            monitor.close();
        }

        @Override
        public void autoDetectInterfaceControl(int fd) throws Exception {
            // While the VPN is up, protect probe sockets from being routed into our own tun.
            DetentVpnService.protectFd(fd);
        }
    }

    static final class ProbeHandler implements CommandServerHandler {
        @Override
        public void serviceStop() {}

        @Override
        public void serviceReload() {}

        @Override
        public SystemProxyStatus getSystemProxyStatus() {
            SystemProxyStatus s = new SystemProxyStatus();
            s.setAvailable(false);
            s.setEnabled(false);
            return s;
        }

        @Override
        public void setSystemProxyEnabled(boolean enabled) {}

        @Override
        public void triggerNativeCrash() {}

        @Override
        public void writeDebugMessage(String message) {
            Log.d(TAG, String.valueOf(message));
        }

        @Override
        public int connectSSHAgent() {
            return -1;
        }
    }

    private final Context ctx;
    private final String id;
    private final String config;
    private final int clashPort;
    private final String secret;
    private final String targetsJson;

    ProbeRunner(Context ctx, String id, String config, int clashPort, String secret, String targetsJson) {
        this.ctx = ctx.getApplicationContext();
        this.id = id;
        this.config = config;
        this.clashPort = clashPort;
        this.secret = secret;
        this.targetsJson = targetsJson;
    }

    @Override
    public void run() {
        ExecutorService pool = null;
        try {
            LibboxInit.ensure(ctx);
            JSONObject spec = new JSONObject(targetsJson);
            JSONArray targets = spec.optJSONArray("targets");
            final String url = spec.optString("url", "https://www.gstatic.com/generate_204");
            final int legacyMixedPort = spec.optInt("mixedPort", 0);
            if (targets == null) targets = new JSONArray();
            List<JSONObject> all = new ArrayList<>();
            boolean hasKeepAlivePort = false;
            for (int i = 0; i < targets.length(); i++) {
                JSONObject tgt = targets.optJSONObject(i);
                if (tgt == null) continue;
                all.add(tgt);
                if (tgt.optInt("proxyPort", 0) > 0) hasKeepAlivePort = true;
            }
            if (!all.isEmpty() && (hasKeepAlivePort || legacyMixedPort > 0)) {
                runKeepAliveTests(all, url, legacyMixedPort);
                return;
            }
            // Fallback for legacy callers without a mixed inbound: TCP-connect ping + Clash delay test.
            List<JSONObject> tcpTargets = new ArrayList<>();
            final List<JSONObject> urlTargets = new ArrayList<>();
            for (JSONObject tgt : all) {
                String host = tgt.optString("host", "");
                int port = tgt.optInt("port", 0);
                if (tgt.optBoolean("tcp", false) && !host.isEmpty() && port > 0) tcpTargets.add(tgt);
                else urlTargets.add(tgt);
            }
            final CountDownLatch pending = new CountDownLatch(tcpTargets.size() + (urlTargets.isEmpty() ? 0 : 1));
            if (!tcpTargets.isEmpty()) {
                pool = Executors.newFixedThreadPool(Math.min(8, tcpTargets.size()));
                for (final JSONObject tgt : tcpTargets) {
                    pool.execute(() -> {
                        try {
                            tcpPingTarget(tgt);
                        } finally {
                            pending.countDown();
                        }
                    });
                }
            }
            if (!urlTargets.isEmpty()) {
                Thread t = new Thread(() -> {
                    try {
                        runUrlTests(urlTargets, url);
                    } finally {
                        pending.countDown();
                    }
                }, "detent-probe-url");
                t.start();
            }
            pending.await();
        } catch (Throwable e) {
            Log.e(TAG, "probe failed", e);
        } finally {
            if (pool != null) pool.shutdownNow();
            try {
                JSONObject d = new JSONObject();
                d.put("id", id);
                Events.emit("probeDone", d);
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    // ------------------------------------------------------------------ keep-alive ping (Happ-style)

    private void runKeepAliveTests(final List<JSONObject> list, final String url, final int legacyMixedPort) {
        CommandServer cs = null;
        ExecutorService pool = null;
        try {
            LibboxInit.ensure(ctx);
            cs = Libbox.newCommandServer(new ProbeHandler(), new ProbePlatform());
            if (cs == null) throw new IllegalStateException("newCommandServer returned null");
            cs.start();
            OverrideOptions o = new OverrideOptions();
            o.setAutoRedirect(false);
            cs.startOrReloadService(config, o);

            final CommandServer server = cs;
            final CountDownLatch pending = new CountDownLatch(list.size());
            pool = Executors.newFixedThreadPool(Math.min(6, Math.max(1, list.size())));
            for (final JSONObject tgt : list) {
                final int proxyPort = tgt.optInt("proxyPort", legacyMixedPort);
                pool.execute(() -> {
                    try {
                        String tag = tgt.optString("tag", "");
                        String sid = tgt.optString("id", tag);
                        JSONObject res = new JSONObject();
                        try {
                            res.put("id", id);
                            res.put("tag", tag);
                            res.put("serverId", sid);
                            int ms = keepAlivePing(proxyPort, url, KEEPALIVE_TIMEOUT_MS);
                            res.put("ms", ms);
                        } catch (Throwable e) {
                            res = new JSONObject();
                            try {
                                res.put("id", id);
                                res.put("tag", tag);
                                res.put("serverId", sid);
                                res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                            } catch (Throwable ignored) {
                                /* ignore */
                            }
                        }
                        Events.emit("probe", res);
                    } catch (Throwable e) {
                        Log.e(TAG, "keep-alive target failed", e);
                    } finally {
                        pending.countDown();
                    }
                });
            }
            pending.await();
            closeCommandServer(server);
            cs = null;
        } catch (Throwable e) {
            Log.e(TAG, "keep-alive probe failed", e);
            for (JSONObject tgt : list) {
                try {
                    JSONObject res = new JSONObject();
                    res.put("id", id);
                    res.put("tag", tgt.optString("tag", ""));
                    res.put("serverId", tgt.optString("id", tgt.optString("tag", "")));
                    res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                    Events.emit("probe", res);
                } catch (Throwable ignored) {
                    /* ignore */
                }
            }
        } finally {
            if (pool != null) pool.shutdownNow();
            closeCommandServer(cs);
        }
    }

    private static void closeCommandServer(CommandServer cs) {
        if (cs == null) return;
        try {
            cs.closeService();
        } catch (Throwable ignored) {
            /* ignore */
        }
        try {
            cs.close();
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    private static final class ProbeUrl {
        final boolean https;
        final String host;
        final int port;
        final String path;
        final String hostHeader;

        ProbeUrl(boolean https, String host, int port, String path, String hostHeader) {
            this.https = https;
            this.host = host;
            this.port = port;
            this.path = path;
            this.hostHeader = hostHeader;
        }
    }

    private static ProbeUrl parseProbeUrl(String url) throws Exception {
        URL u = new URL(url);
        String scheme = u.getProtocol().toLowerCase(Locale.ROOT);
        boolean https;
        if ("https".equals(scheme)) https = true;
        else if ("http".equals(scheme)) https = false;
        else throw new Exception("unsupported probe url scheme: " + scheme);
        String host = u.getHost();
        if (host == null || host.isEmpty()) throw new Exception("probe url has no host");
        int port = u.getPort() > 0 ? u.getPort() : (https ? 443 : 80);
        int defaultPort = https ? 443 : 80;
        String path = u.getFile();
        if (path == null || path.isEmpty()) path = "/";
        String hostHeader = port == defaultPort ? host : host + ":" + port;
        return new ProbeUrl(https, host, port, path, hostHeader);
    }

    /**
     * Opens one connection through the target's local mixed inbound (SOCKS5 → sing-box → that
     * server's outbound → probe target), completes the TLS handshake, then sends KEEPALIVE_SAMPLES
     * HTTP/1.1 GET requests over that same connection and returns the fastest
     * request→response-header time.
     */
    static int keepAlivePing(int mixedPort, String url, int timeoutMs) throws Exception {
        ProbeUrl pu = parseProbeUrl(url);
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        Socket sock = new Socket();
        try {
            sock.connect(new InetSocketAddress("127.0.0.1", mixedPort), remainingMs(deadline, 3000));
            sock.setSoTimeout(remainingMs(deadline, timeoutMs));
            sock.setTcpNoDelay(true);
            socks5Connect(sock, pu.host, pu.port);

            Socket io = sock;
            if (pu.https) {
                SSLSocketFactory sf = (SSLSocketFactory) SSLSocketFactory.getDefault();
                SSLSocket ssl = (SSLSocket) sf.createSocket(sock, pu.host, pu.port, true);
                ssl.setSoTimeout(remainingMs(deadline, timeoutMs));
                ssl.setUseClientMode(true);
                ssl.startHandshake();
                io = ssl;
            } else {
                sock.setSoTimeout(remainingMs(deadline, timeoutMs));
            }

            ConnReader reader = new ConnReader(io.getInputStream());
            OutputStream out = io.getOutputStream();
            String req = "GET " + pu.path + " HTTP/1.1\r\n"
                    + "Host: " + pu.hostHeader + "\r\n"
                    + "Connection: keep-alive\r\n"
                    + "User-Agent: Detent/0.1\r\n"
                    + "Accept: */*\r\n\r\n";
            byte[] reqBytes = req.getBytes(StandardCharsets.US_ASCII);

            long best = Long.MAX_VALUE;
            int samples = 0;
            boolean serverClosed = false;
            for (int i = 0; i < KEEPALIVE_SAMPLES && !serverClosed; i++) {
                long left = deadline - System.nanoTime();
                if (left <= 0) throw new IOException("timeout");
                int timeoutLeft = (int) Math.max(1, TimeUnit.NANOSECONDS.toMillis(left));
                sock.setSoTimeout(timeoutLeft);
                io.setSoTimeout(timeoutLeft);

                long t0 = System.nanoTime();
                out.write(reqBytes);
                out.flush();
                String status = reader.readLine();
                if (status == null) throw new IOException("connection closed");
                if (!status.startsWith("HTTP/")) throw new IOException("bad response: " + status);
                int code = parseStatusCode(status);
                long contentLength = -1;
                boolean chunked = false;
                boolean close = false;
                while (true) {
                    String line = reader.readLine();
                    if (line == null) throw new IOException("unexpected EOF in headers");
                    if (line.isEmpty()) break;
                    int colon = line.indexOf(':');
                    if (colon <= 0) continue;
                    String k = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                    String v = line.substring(colon + 1).trim();
                    if (k.equals("content-length")) {
                        try {
                            contentLength = Long.parseLong(v);
                        } catch (NumberFormatException ignored) {
                            /* ignore */
                        }
                    } else if (k.equals("transfer-encoding") && v.toLowerCase(Locale.ROOT).contains("chunked")) {
                        chunked = true;
                    } else if (k.equals("connection") && v.toLowerCase(Locale.ROOT).contains("close")) {
                        close = true;
                    }
                }
                long t1 = System.nanoTime();
                if (code < 200 || code >= 400) throw new IOException("HTTP " + code);
                long ms = TimeUnit.NANOSECONDS.toMillis(t1 - t0);
                if (ms < 1) ms = 1;
                if (ms < best) best = ms;
                samples++;

                // Consume the body (if any) so the next request can reuse this connection.
                boolean noBody = code == 204 || code == 304 || (code >= 100 && code < 200);
                if (!noBody) {
                    if (chunked) {
                        skipChunked(reader);
                    } else if (contentLength > 0) {
                        reader.skip(contentLength);
                    } else if (contentLength < 0) {
                        close = true;
                    }
                }
                if (close) serverClosed = true;
            }
            if (samples == 0) throw new IOException("no samples");
            return (int) best;
        } finally {
            try {
                sock.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    private static int parseStatusCode(String statusLine) throws IOException {
        int sp = statusLine.indexOf(' ');
        if (sp < 0 || sp + 4 > statusLine.length()) throw new IOException("bad status line: " + statusLine);
        try {
            return Integer.parseInt(statusLine.substring(sp + 1, sp + 4));
        } catch (NumberFormatException e) {
            throw new IOException("bad status line: " + statusLine);
        }
    }

    private static void skipChunked(ConnReader reader) throws IOException {
        while (true) {
            String sizeLine = reader.readLine();
            if (sizeLine == null) throw new IOException("unexpected EOF in chunked body");
            int semi = sizeLine.indexOf(';');
            if (semi >= 0) sizeLine = sizeLine.substring(0, semi);
            long size;
            try {
                size = Long.parseLong(sizeLine.trim(), 16);
            } catch (NumberFormatException e) {
                throw new IOException("bad chunk size: " + sizeLine);
            }
            if (size <= 0) {
                // Trailer lines until blank line.
                while (true) {
                    String trailer = reader.readLine();
                    if (trailer == null || trailer.isEmpty()) break;
                }
                return;
            }
            reader.skip(size);
            String crlf = reader.readLine();
            if (crlf == null) throw new IOException("unexpected EOF after chunk");
        }
    }

    private static int remainingMs(long deadlineNanos, int maxMs) {
        long left = deadlineNanos - System.nanoTime();
        if (left <= 0) return 1;
        long ms = TimeUnit.NANOSECONDS.toMillis(left);
        if (ms < 1) ms = 1;
        return (int) Math.min(maxMs, ms);
    }

    /** SOCKS5 CONNECT (no-auth, domain-name target) through the local mixed inbound. */
    private static void socks5Connect(Socket sock, String host, int port) throws IOException {
        InputStream in = sock.getInputStream();
        OutputStream out = sock.getOutputStream();
        out.write(new byte[]{0x05, 0x01, 0x00});
        out.flush();
        byte[] greet = readExact(in, 2);
        if (greet[0] != 0x05 || greet[1] != 0x00) {
            throw new IOException("socks5 auth rejected (" + (greet[1] & 0xff) + ")");
        }
        byte[] hostBytes = host.getBytes(StandardCharsets.UTF_8);
        if (hostBytes.length > 255) throw new IOException("host too long");
        ByteArrayOutputStream req = new ByteArrayOutputStream();
        req.write(0x05);
        req.write(0x01);
        req.write(0x00);
        req.write(0x03);
        req.write(hostBytes.length);
        req.write(hostBytes);
        req.write((port >> 8) & 0xff);
        req.write(port & 0xff);
        out.write(req.toByteArray());
        out.flush();
        byte[] head = readExact(in, 4);
        if (head[0] != 0x05) throw new IOException("socks5 bad version");
        if (head[1] != 0x00) throw new IOException("socks5 connect failed (" + (head[1] & 0xff) + ")");
        int atyp = head[3] & 0xff;
        int skip;
        if (atyp == 0x01) skip = 4 + 2;
        else if (atyp == 0x04) skip = 16 + 2;
        else if (atyp == 0x03) {
            byte[] l = readExact(in, 1);
            skip = (l[0] & 0xff) + 2;
        } else {
            throw new IOException("socks5 bad atyp " + atyp);
        }
        readExact(in, skip);
    }

    private static byte[] readExact(InputStream in, int n) throws IOException {
        byte[] buf = new byte[n];
        int off = 0;
        while (off < n) {
            int r = in.read(buf, off, n - off);
            if (r < 0) throw new IOException("unexpected EOF");
            off += r;
        }
        return buf;
    }

    /** Tiny buffered reader for HTTP response lines/bodies over the keep-alive connection. */
    private static final class ConnReader {
        private final InputStream in;
        private final byte[] buf = new byte[2048];
        private int pos = 0;
        private int len = 0;

        ConnReader(InputStream in) {
            this.in = in;
        }

        int readByte() throws IOException {
            if (pos >= len) {
                len = in.read(buf);
                pos = 0;
                if (len <= 0) return -1;
            }
            return buf[pos++] & 0xff;
        }

        String readLine() throws IOException {
            StringBuilder sb = new StringBuilder();
            while (true) {
                int c = readByte();
                if (c < 0) {
                    if (sb.length() == 0) return null;
                    break;
                }
                if (c == '\n') break;
                if (c != '\r') sb.append((char) c);
                if (sb.length() > 8192) throw new IOException("line too long");
            }
            return sb.toString();
        }

        void skip(long n) throws IOException {
            while (n > 0) {
                int avail = len - pos;
                if (avail <= 0) {
                    len = in.read(buf);
                    pos = 0;
                    if (len <= 0) throw new IOException("unexpected EOF");
                    avail = len;
                }
                int take = (int) Math.min(n, avail);
                pos += take;
                n -= take;
            }
        }
    }

    // ------------------------------------------------------------------ legacy fallback paths

    private void tcpPingTarget(JSONObject tgt) {
        String tag = tgt.optString("tag", "");
        String sid = tgt.optString("id", tag);
        String host = tgt.optString("host", "");
        int port = tgt.optInt("port", 0);
        JSONObject res = new JSONObject();
        try {
            res.put("id", id);
            res.put("tag", tag);
            res.put("serverId", sid);
            long ms = tcpPing(host, port, TCP_PING_TIMEOUT_MS);
            res.put("ms", (int) Math.max(1, ms));
        } catch (Throwable e) {
            try {
                res.put("id", id);
                res.put("tag", tag);
                res.put("serverId", sid);
                res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        Events.emit("probe", res);
    }

    /** Time of a TCP connect to host:port (all resolved addresses, total budget timeoutMs). */
    static long tcpPing(String host, int port, int timeoutMs) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        InetAddress[] addresses = InetAddress.getAllByName(host);
        Exception last = null;
        for (InetAddress address : addresses) {
            long leftNanos = deadline - System.nanoTime();
            if (leftNanos <= 0) break;
            int leftMs = (int) Math.max(1, TimeUnit.NANOSECONDS.toMillis(leftNanos));
            Socket socket = new Socket();
            try {
                DetentVpnService.protectSocket(socket);
                long t0 = System.nanoTime();
                socket.connect(new InetSocketAddress(address, port), leftMs);
                return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
            } catch (Exception e) {
                last = e;
            } finally {
                try {
                    socket.close();
                } catch (Throwable ignored) {
                    /* ignore */
                }
            }
        }
        if (last != null) throw last;
        throw new Exception("timeout");
    }

    private void runUrlTests(List<JSONObject> list, String url) {
        CommandServer cs = null;
        try {
            LibboxInit.ensure(ctx);
            cs = Libbox.newCommandServer(new ProbeHandler(), new ProbePlatform());
            if (cs == null) throw new IllegalStateException("newCommandServer returned null");
            cs.start();
            OverrideOptions o = new OverrideOptions();
            o.setAutoRedirect(false);
            cs.startOrReloadService(config, o);

            for (JSONObject tgt : list) {
                String tag = tgt.optString("tag", "");
                String sid = tgt.optString("id", tag);
                JSONObject res = new JSONObject();
                res.put("id", id);
                res.put("tag", tag);
                res.put("serverId", sid);
                try {
                    int ms = clashDelay(clashPort, secret, tag, url);
                    res.put("ms", ms);
                } catch (Throwable e) {
                    res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                }
                Events.emit("probe", res);
            }
        } catch (Throwable e) {
            Log.e(TAG, "url-test probe failed", e);
            for (JSONObject tgt : list) {
                try {
                    JSONObject res = new JSONObject();
                    res.put("id", id);
                    res.put("tag", tgt.optString("tag", ""));
                    res.put("serverId", tgt.optString("id", tgt.optString("tag", "")));
                    res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                    Events.emit("probe", res);
                } catch (Throwable ignored) {
                    /* ignore */
                }
            }
        } finally {
            closeCommandServer(cs);
        }
    }

    static int clashDelay(int port, String secret, String tag, String url) throws Exception {
        String u = "http://127.0.0.1:" + port + "/proxies/" + URLEncoder.encode(tag, "UTF-8")
                + "/delay?url=" + URLEncoder.encode(url, "UTF-8") + "&timeout=5000";
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setRequestMethod("GET");
        c.setConnectTimeout(4000);
        c.setReadTimeout(9000);
        c.setUseCaches(false);
        c.setRequestProperty("Authorization", "Bearer " + secret);
        int code;
        try {
            code = c.getResponseCode();
        } catch (Exception e) {
            throw new Exception("Clash API unreachable: " + e.getMessage());
        }
        InputStream is = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        String body = readAll(is);
        c.disconnect();
        if (code == 200) {
            JSONObject j = new JSONObject(body);
            int delay = j.optInt("delay", -1);
            if (delay > 0) return delay;
            throw new Exception("empty delay");
        }
        throw new Exception("HTTP " + code + (body.isEmpty() ? "" : ": " + body));
    }

    private static String readAll(InputStream is) {
        if (is == null) return "";
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 65536) break;
            }
            return new String(bos.toByteArray(), "UTF-8");
        } catch (Throwable e) {
            return "";
        } finally {
            try {
                is.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }
}
