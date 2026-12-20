package com.dizo.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.util.Base64;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.Collator;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Single-screen WebView shell. The Android WebView runs the same React UI as the desktop app
 * (assets/web = esbuild bundle of src/App.tsx); a JS bridge (window.dizo) adapts that UI's
 * DizoBridge contract onto the DizoNative interface implemented here. State lives in the
 * WebView (localStorage) and the config JSON is produced by the shared TypeScript builders.
 */
public class MainActivity extends Activity implements Events.Sink {
    private static final int REQ_VPN = 1001;
    private static final int REQ_NOTIF = 1002;
    private static final String TAG = "DizoMain";
    private static final int MAX_BODY = 8 * 1024 * 1024;
    static final String EXTRA_TILE_TOGGLE = "dizo_tile_toggle";

    private WebView webView;
    private String pendingConfig = null;
    private int pendingPort = 0;
    private boolean pendingTileToggle = false;
    private boolean pageLoaded = false;
    private boolean pendingKillSwitch = false;
    private ConnectivityManager.NetworkCallback networkCallback;
    private HandlerThread networkThread;
    private Handler networkHandler;
    private final Object networkLock = new Object();
    private final Set<Network> upstreamNetworks = new HashSet<>();
    private volatile Network currentNetwork;
    private boolean networkFirst = true;
    private volatile String appsListCache = null;
    private volatile String pendingUpdateUrl = null;
    private volatile boolean updateDownloading = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Events.sink = this;
        AndroidNet.init(getApplicationContext());

        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return true; // the app never navigates away from the bundled assets
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                dispatchPendingToggle();
            }
        });
        webView.addJavascriptInterface(new Bridge(), "DizoNative");
        setContentView(webView);
        if (getIntent() != null && getIntent().getBooleanExtra(EXTRA_TILE_TOGGLE, false)) {
            pendingTileToggle = true;
            getIntent().removeExtra(EXTRA_TILE_TOGGLE);
        }
        startNetworkMonitor();
        requestNotificationPermission();
        // Persistent foreground notification with the selected server and Start/Stop action.
        DizoVpnService.startIdle(this);
        webView.loadUrl("file:///android_asset/web/index.html");
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        try {
            if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
            }
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIF) DizoVpnService.refreshNotificationStatic();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra(EXTRA_TILE_TOGGLE, false)) {
            intent.removeExtra(EXTRA_TILE_TOGGLE);
            pendingTileToggle = true;
            dispatchPendingToggle();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Returning from the "install unknown apps" settings screen: continue the pending update.
        final String pending = pendingUpdateUrl;
        if (pending != null) {
            pendingUpdateUrl = null;
            if (Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls()) {
                downloadAndInstallApk(pending);
            } else {
                emitUpdateEvent("permission_denied", null);
            }
        }
        // The WebView can be frozen while the app is in the background and miss network/VPN events;
        // let the bridge re-check the live state when the user returns to the app.
        WebView w = webView;
        if (w != null && pageLoaded) {
            try {
                w.evaluateJavascript("window.__dizoResume&&window.__dizoResume()", null);
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    /** True when at least one upstream (non-VPN) internet network is currently available. */
    private boolean hasUpstreamNetwork() {
        synchronized (networkLock) {
            if (!upstreamNetworks.isEmpty()) return true;
        }
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network[] all = cm.getAllNetworks();
            if (all != null) {
                for (Network n : all) {
                    if (isUpstream(cm, n)) return true;
                }
            }
        } catch (Throwable ignored) {
            /* ignore */
        }
        return false;
    }

    private void dispatchPendingToggle() {
        if (!pendingTileToggle || !pageLoaded) return;
        WebView w = webView;
        if (w == null) return;
        pendingTileToggle = false;
        try {
            w.evaluateJavascript("window.__dizoTileToggle&&window.__dizoTileToggle()", null);
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    // ------------------------------------------------------------ network changes

    private void emitNetwork(boolean online, boolean changed) {
        try {
            JSONObject o = new JSONObject();
            o.put("online", online);
            o.put("changed", changed);
            Events.emit("network", o);
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    /**
     * Tracks the underlying (non-VPN) internet networks only. A default-network callback would also
     * fire when our own VPN comes up or is reloaded, which looks like a "network changed" event to
     * the bridge and causes an endless reconnect loop: vpnStart -> tun established -> onAvailable(vpn)
     * -> connect(reconnect) -> vpnStart ... VPN networks are therefore filtered out by transport.
     */
    private static boolean isUpstream(ConnectivityManager cm, Network network) {
        if (network == null) return false;
        try {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            if (caps == null) return false;
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return false;
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Throwable e) {
            return false;
        }
    }

    private void onUpstreamAvailable(ConnectivityManager cm, Network network) {
        if (!isUpstream(cm, network)) return;
        boolean changed;
        synchronized (networkLock) {
            if (upstreamNetworks.contains(network)) return;
            upstreamNetworks.add(network);
            changed = !networkFirst && (currentNetwork == null || !network.equals(currentNetwork));
            networkFirst = false;
            if (currentNetwork == null) currentNetwork = network;
        }
        emitNetwork(true, changed);
    }

    private void onUpstreamLost(Network network) {
        boolean online = true;
        boolean changed = false;
        synchronized (networkLock) {
            if (!upstreamNetworks.remove(network)) return;
            if (currentNetwork != null && network.equals(currentNetwork)) {
                currentNetwork = upstreamNetworks.isEmpty() ? null : upstreamNetworks.iterator().next();
                changed = true;
            }
            if (currentNetwork == null) {
                networkFirst = false;
                online = false;
                changed = true;
            }
        }
        emitNetwork(online, changed);
    }

    private void startNetworkMonitor() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            HandlerThread ht = new HandlerThread("dizo-netmon");
            ht.start();
            networkThread = ht;
            networkHandler = new Handler(ht.getLooper());
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    onUpstreamAvailable(cm, network);
                }

                @Override
                public void onLost(Network network) {
                    onUpstreamLost(network);
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    if (isUpstream(cm, network)) onUpstreamAvailable(cm, network);
                    else onUpstreamLost(network);
                }
            };
            NetworkRequest request = new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)
                    .build();
            cm.registerNetworkCallback(request, networkCallback, networkHandler);
            // No usable network at startup (airplane mode etc.): report offline once.
            networkHandler.postDelayed(() -> {
                boolean offline;
                synchronized (networkLock) {
                    offline = networkFirst && currentNetwork == null;
                    if (offline) networkFirst = false;
                }
                if (offline) emitNetwork(false, false);
            }, 1500);
        } catch (Throwable e) {
            Log.w(TAG, "network monitor", e);
        }
    }

    private void stopNetworkMonitor() {
        ConnectivityManager.NetworkCallback cb = networkCallback;
        networkCallback = null;
        Handler h = networkHandler;
        networkHandler = null;
        if (h != null) {
            try {
                h.removeCallbacksAndMessages(null);
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        if (cb != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) cm.unregisterNetworkCallback(cb);
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        HandlerThread ht = networkThread;
        networkThread = null;
        if (ht != null) {
            try {
                ht.quitSafely();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        synchronized (networkLock) {
            upstreamNetworks.clear();
            currentNetwork = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (Events.sink == this) Events.sink = null;
        stopNetworkMonitor();
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("DizoNative");
                webView.destroy();
            } catch (Throwable ignored) {
                /* ignore */
            }
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void emit(final String type, final String json) {
        runOnUiThread(() -> {
            WebView w = webView;
            if (w == null) return;
            try {
                w.evaluateJavascript(
                        "window.__dizoFromNative&&window.__dizoFromNative(" + JSONObject.quote(type) + "," + JSONObject.quote(json) + ")",
                        null);
            } catch (Throwable ignored) {
                /* ignore */
            }
        });
    }

    @Override
    public void onBackPressed() {
        WebView w = webView;
        if (w != null) {
            w.evaluateJavascript("window.__dizoBack&&window.__dizoBack()", null);
        } else {
            super.onBackPressed();
        }
    }

    // ------------------------------------------------------------ VPN start/stop

    private void vpnStart(String config, int clashPort, boolean killSwitch) {
        Intent prep;
        try {
            prep = VpnService.prepare(this);
        } catch (Throwable e) {
            DizoVpnService.emitState("failed", "vpn_prepare: " + e.getMessage());
            return;
        }
        if (prep != null) {
            pendingConfig = config;
            pendingPort = clashPort;
            pendingKillSwitch = killSwitch;
            try {
                startActivityForResult(prep, REQ_VPN);
            } catch (Throwable e) {
                pendingConfig = null;
                DizoVpnService.emitState("failed", "vpn_prepare: " + e.getMessage());
            }
            return;
        }
        startVpnService(config, clashPort, killSwitch);
    }

    private void startVpnService(String config, int clashPort, boolean killSwitch) {
        try {
            Intent i = new Intent(this, DizoVpnService.class);
            i.setAction(DizoVpnService.ACTION_START);
            i.putExtra(DizoVpnService.EXTRA_CONFIG, config);
            i.putExtra(DizoVpnService.EXTRA_CLASH_PORT, clashPort);
            i.putExtra(DizoVpnService.EXTRA_KILL_SWITCH, killSwitch);
            startForegroundService(i);
        } catch (Throwable e) {
            Log.e(TAG, "startVpnService", e);
            DizoVpnService.emitState("failed", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    private void vpnStop() {
        try {
            Intent i = new Intent(this, DizoVpnService.class);
            i.setAction(DizoVpnService.ACTION_STOP);
            startService(i);
        } catch (Throwable e) {
            // Service is not running: make sure the UI is not stuck in "disconnecting".
            DizoVpnService.emitState("disconnected", null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_VPN) return;
        String cfg = pendingConfig;
        int port = pendingPort;
        boolean ks = pendingKillSwitch;
        pendingConfig = null;
        pendingKillSwitch = false;
        if (resultCode == RESULT_OK && cfg != null) {
            startVpnService(cfg, port, ks);
        } else {
            DizoVpnService.permissionDenied();
        }
    }

    // ------------------------------------------------------------ async HTTP (subscription fetch)

    private void httpFetchAsync(final String id, final String url, final String headersJson) {
        httpFetchAsync(id, url, headersJson, "GET", 25000);
    }

    private void httpFetchAsync(final String id, final String url, final String headersJson, final String method, final int timeoutMs) {
        new Thread(() -> {
            JSONObject res = new JSONObject();
            HttpURLConnection c = null;
            try {
                res.put("id", id);
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestMethod(method);
                c.setInstanceFollowRedirects(false);
                int t = timeoutMs > 0 ? timeoutMs : 25000;
                c.setConnectTimeout(Math.min(t, 15000));
                c.setReadTimeout(t);
                c.setUseCaches(false);
                JSONObject h = new JSONObject(headersJson != null && !headersJson.isEmpty() ? headersJson : "{}");
                java.util.Iterator<String> keys = h.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = h.optString(k, "");
                    // Let HttpURLConnection send its own Accept-Encoding and decode gzip/deflate
                    // transparently; an explicit header disables that and returns raw compressed bytes.
                    if (k == null || k.equalsIgnoreCase("accept-encoding")) continue;
                    if (!v.isEmpty()) c.setRequestProperty(k, v);
                }
                int status = c.getResponseCode();
                res.put("status", status);
                JSONObject outHeaders = new JSONObject();
                Map<String, List<String>> hf = c.getHeaderFields();
                if (hf != null) {
                    for (Map.Entry<String, List<String>> e : hf.entrySet()) {
                        if (e.getKey() == null || e.getValue() == null) continue;
                        String name = e.getKey().toLowerCase(Locale.ROOT);
                        StringBuilder sb = new StringBuilder();
                        for (String v : e.getValue()) {
                            if (sb.length() > 0) sb.append(", ");
                            sb.append(v);
                        }
                        outHeaders.put(name, sb.toString());
                    }
                }
                res.put("headers", outHeaders);
                InputStream is = status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream();
                res.put("body", readBody(is));
            } catch (Throwable e) {
                try {
                    res.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                } catch (Throwable ignored) {
                    /* ignore */
                }
            } finally {
                if (c != null) {
                    try {
                        c.disconnect();
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                }
            }
            Events.emit("http", res);
        }, "dizo-http").start();
    }

    private static Bitmap iconToBitmap(Drawable d, int size) {
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        try {
            d.setBounds(0, 0, size, size);
            d.draw(c);
        } catch (Throwable ignored) {
            /* leave transparent */
        }
        return bmp;
    }

    /** Launcher apps with their user-visible names and icons for the per-app routing picker. */
    private String listAppsJson() {
        String cached = appsListCache;
        if (cached != null) return cached;
        JSONArray arr = new JSONArray();
        try {
            final PackageManager pm = getPackageManager();
            Intent intent = new Intent(Intent.ACTION_MAIN, null);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = new ArrayList<>(pm.queryIntentActivities(intent, 0));
            final Collator collator = Collator.getInstance(Locale.getDefault());
            Collections.sort(apps, new Comparator<ResolveInfo>() {
                @Override
                public int compare(ResolveInfo a, ResolveInfo b) {
                    CharSequence la = a.loadLabel(pm);
                    CharSequence lb = b.loadLabel(pm);
                    return collator.compare(String.valueOf(la), String.valueOf(lb));
                }
            });
            String self = getPackageName();
            java.util.HashSet<String> seen = new java.util.HashSet<>();
            for (ResolveInfo ri : apps) {
                if (ri.activityInfo == null) continue;
                String pkg = ri.activityInfo.packageName;
                if (pkg == null || pkg.equals(self) || !seen.add(pkg)) continue;
                JSONObject o = new JSONObject();
                o.put("name", pkg);
                o.put("label", String.valueOf(ri.loadLabel(pm)));
                try {
                    Drawable icon = ri.loadIcon(pm);
                    Bitmap bmp = iconToBitmap(icon, 72);
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.PNG, 100, bos);
                    bmp.recycle();
                    o.put("icon", "data:image/png;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
                } catch (Throwable ignored) {
                    o.put("icon", "");
                }
                arr.put(o);
            }
        } catch (Throwable e) {
            Log.w(TAG, "listApps", e);
        }
        String json = arr.toString();
        appsListCache = json;
        return json;
    }

    private void emitUpdateEvent(String status, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("status", status);
            if (error != null) o.put("error", error);
            Events.emit("update", o);
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    /** Check install permission; ask for it in Settings if needed, otherwise download the APK. */
    private void startUpdateFlow(final String url) {
        if (url == null || !url.startsWith("https://")) {
            emitUpdateEvent("error", "bad_update_url");
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            pendingUpdateUrl = url;
            try {
                Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        android.net.Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                emitUpdateEvent("permission", null);
            } catch (Throwable e) {
                pendingUpdateUrl = null;
                emitUpdateEvent("error", String.valueOf(e.getMessage()));
            }
            return;
        }
        downloadAndInstallApk(url);
    }

    private void downloadAndInstallApk(final String url) {
        if (updateDownloading) {
            emitUpdateEvent("already_downloading", null);
            return;
        }
        updateDownloading = true;
        emitUpdateEvent("downloading", null);
        new Thread(() -> {
            HttpURLConnection c = null;
            InputStream in = null;
            FileOutputStream out = null;
            try {
                File dest = new File(getCacheDir(), "update.apk");
                File tmp = new File(getCacheDir(), "update.apk.part");
                if (tmp.exists()) tmp.delete();
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", "Dizo-Updater");
                c.setRequestProperty("Accept", "application/octet-stream");
                int status = c.getResponseCode();
                if (status < 200 || status >= 300) throw new IOException("HTTP " + status);
                in = c.getInputStream();
                out = new FileOutputStream(tmp);
                byte[] buf = new byte[65536];
                int n;
                long total = 0;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > 300L * 1024 * 1024) throw new IOException("APK too large");
                    out.write(buf, 0, n);
                }
                out.close();
                out = null;
                in.close();
                in = null;
                if (tmp.length() < 1024) throw new IOException("empty APK");
                if (dest.exists()) dest.delete();
                if (!tmp.renameTo(dest)) throw new IOException("rename failed");
                emitUpdateEvent("downloaded", null);
                runOnUiThread(() -> launchInstaller(dest));
            } catch (Throwable e) {
                if (out != null) try { out.close(); } catch (Throwable ignored) {}
                if (in != null) try { in.close(); } catch (Throwable ignored) {}
                emitUpdateEvent("error", e.getMessage() != null ? e.getMessage() : e.toString());
            } finally {
                if (c != null) try { c.disconnect(); } catch (Throwable ignored) {}
                updateDownloading = false;
            }
        }, "dizo-update").start();
    }

    private void launchInstaller(File apk) {
        try {
            android.net.Uri uri = ApkProvider.uriFor();
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.setClipData(ClipData.newRawUri("update.apk", uri));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            emitUpdateEvent("installer", null);
        } catch (Throwable e) {
            emitUpdateEvent("error", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    private static String readBody(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) {
                if (bos.size() + n > MAX_BODY) throw new IllegalStateException("Ответ слишком большой");
                bos.write(buf, 0, n);
            }
        } finally {
            try {
                is.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        return new String(bos.toByteArray(), "UTF-8");
    }

    private void probeStartAsync(final String id, final String config, final int clashPort, final String secret, final String targetsJson) {
        new Thread(new ProbeRunner(getApplicationContext(), id, config, clashPort, secret, targetsJson), "dizo-probe").start();
    }

    // ------------------------------------------------------------ JS bridge

    final class Bridge {
        @JavascriptInterface
        public String getInfo() {
            JSONObject o = new JSONObject();
            try {
                o.put("version", "0.1.16");
                o.put("coreVersion", LibboxInit.coreVersion());
                o.put("filesDir", getFilesDir().getAbsolutePath());
                o.put("sdkInt", Build.VERSION.SDK_INT);
                o.put("locale", Locale.getDefault().toLanguageTag());
                o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
            } catch (Throwable ignored) {
                /* ignore */
            }
            return o.toString();
        }

        @JavascriptInterface
        public void httpFetch(String id, String url, String headersJson) {
            httpFetchAsync(id, url, headersJson);
        }

        @JavascriptInterface
        public void httpFetch(String id, String url, String headersJson, int timeoutMs) {
            httpFetchAsync(id, url, headersJson, "GET", timeoutMs);
        }

        @JavascriptInterface
        public void httpDelete(String id, String url, String headersJson, int timeoutMs) {
            httpFetchAsync(id, url, headersJson, "DELETE", timeoutMs);
        }

        @JavascriptInterface
        public String listApps() {
            return listAppsJson();
        }

        @JavascriptInterface
        public void installUpdate(final String url) {
            runOnUiThread(() -> startUpdateFlow(url));
        }

        @JavascriptInterface
        public void copyToClipboard(final String text) {
            runOnUiThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Dizo", text != null ? text : ""));
                } catch (Throwable ignored) {
                    /* ignore */
                }
            });
        }

        @JavascriptInterface
        public String readClipboard() {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                    CharSequence t = cm.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this);
                    return t != null ? t.toString() : "";
                }
            } catch (Throwable ignored) {
                /* ignore */
            }
            return "";
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Throwable ignored) {
                    /* ignore */
                }
            });
        }

        @JavascriptInterface
        public void setTheme(final boolean dark) {
            runOnUiThread(() -> {
                try {
                    int bg = dark ? Color.BLACK : Color.WHITE;
                    getWindow().setStatusBarColor(bg);
                    getWindow().setNavigationBarColor(bg);
                    View decor = getWindow().getDecorView();
                    int flags = decor.getSystemUiVisibility();
                    if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                        else flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                    decor.setSystemUiVisibility(flags);
                    if (webView != null) webView.setBackgroundColor(bg);
                } catch (Throwable ignored) {
                    /* ignore */
                }
            });
        }

        @JavascriptInterface
        public void vpnStart(final String id, final String config, final int clashPort) {
            runOnUiThread(() -> MainActivity.this.vpnStart(config, clashPort, false));
        }

        @JavascriptInterface
        public void vpnStart(final String id, final String config, final int clashPort, final boolean killSwitch) {
            runOnUiThread(() -> MainActivity.this.vpnStart(config, clashPort, killSwitch));
        }

        @JavascriptInterface
        public void setServerName(final String name) {
            runOnUiThread(() -> DizoVpnService.updateServerName(name));
        }

        @JavascriptInterface
        public void vpnStop() {
            runOnUiThread(MainActivity.this::vpnStop);
        }

        @JavascriptInterface
        public String vpnStatus() {
            return DizoVpnService.statusJson().toString();
        }

        @JavascriptInterface
        public boolean networkStatus() {
            return MainActivity.this.hasUpstreamNetwork();
        }

        @JavascriptInterface
        public void probeStart(String id, String config, int clashPort, String secret, String targetsJson) {
            probeStartAsync(id, config, clashPort, secret, targetsJson);
        }

        @JavascriptInterface
        public void reportError(final String url, final String json) {
            if (url == null || json == null || !url.startsWith("https://") || json.length() > 32768) return;
            new Thread(() -> {
                HttpURLConnection c = null;
                try {
                    byte[] data = json.getBytes(StandardCharsets.UTF_8);
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setRequestMethod("POST");
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(8000);
                    c.setUseCaches(false);
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(data.length);
                    c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    c.setRequestProperty("Accept", "application/json");
                    try (OutputStream os = c.getOutputStream()) {
                        os.write(data);
                    }
                    int status = c.getResponseCode();
                    InputStream is = status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream();
                    if (is != null) {
                        try {
                            is.close();
                        } catch (Throwable ignored) {
                            /* ignore */
                        }
                    }
                } catch (Throwable ignored) {
                    /* best-effort analytics */
                } finally {
                    if (c != null) {
                        try {
                            c.disconnect();
                        } catch (Throwable ignored) {
                            /* ignore */
                        }
                    }
                }
            }, "dizo-analytics").start();
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::finish);
        }
    }
}
